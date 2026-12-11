/* Repos, files, syntax trees and code models, held in memory for the life of the server.
   A repo is pinned to one commit. The Supabase cache is used first, then GitHub. */
import lstCore from "../../core/lst-core.js";
import modelCore from "../../core/model-core.js";
import { parseRepoRef } from "./github.js";

const { MAX_BYTES, grammarFor, buildLst, printLst, firstDiff } = lstCore;
const { MODEL_SCHEMA, isCodeFile, pickCodeFiles, extractFileModel, makeResolver, assembleGraph } = modelCore;
const FETCH_CONCURRENCY = 8;
const MAX_REPOS = 10;
const MAX_FILES_PER_REPO = 100;

/** Map that drops the oldest entry when it is full. */
function boundedMap(limit) {
  const map = new Map();
  return {
    get: (k) => map.get(k),
    has: (k) => map.has(k),
    delete: (k) => map.delete(k),
    set(k, v) {
      if (map.size >= limit && !map.has(k)) map.delete(map.keys().next().value);
      map.set(k, v);
      return v;
    },
  };
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const k = next++; out[k] = await fn(items[k], k); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * @param {{ github: ReturnType<import("./github.js").createGithub>,
 *           cache: ReturnType<import("./cache.js").createCache>,
 *           parse: (source: string, grammar: string) => Promise<any> }} deps
 */
export function createRepoStore({ github, cache, parse }) {
  const repos = boundedMap(MAX_REPOS);

  async function fetchRepo(input) {
    const { owner, repo, ref } = parseRepoRef(input);
    const row = await cache.getRepo(`${owner}/${repo}`);
    const isPinned = row && row.commit_sha && Array.isArray(row.tree) && (!ref || row.commit_sha.startsWith(ref));
    const base = isPinned
      ? { full_name: row.full_name, url: row.url, description: row.description, stars: row.stars, commit: row.commit_sha,
        files: row.tree, truncated: false, source: "supabase" }
      : { ...(await github.fetchTree(owner, repo, ref)), source: "github" };
    const graph = isPinned && row.graph && row.graph.schema === MODEL_SCHEMA && row.graph.commit === row.commit_sha ? row.graph : null;
    return {
      ...base,
      codePaths: base.files.filter(isCodeFile).map((f) => f.path),
      cachedGraph: graph,
      sources: boundedMap(MAX_FILES_PER_REPO),
      graphPromise: null,
    };
  }

  /** Repo at one commit. Parallel calls for the same input share one fetch. A failed fetch is not kept. */
  function loadRepo(input) {
    const { owner, repo, ref } = parseRepoRef(input);
    const key = `${owner}/${repo}`.toLowerCase() + (ref ? `@${ref}` : "");
    if (!repos.has(key)) {
      const pending = fetchRepo(input);
      pending.catch(() => repos.delete(key));
      repos.set(key, pending);
    }
    return repos.get(key);
  }

  function fileEntry(repo, path) {
    const file = repo.files.find((f) => f.path === path);
    if (!file) throw new Error(`File "${path}" is not in ${repo.full_name} at ${repo.commit.slice(0, 7)}. Use list_files to see the paths.`);
    if (file.size > MAX_BYTES) throw new Error(`File "${path}" is ${Math.round(file.size / 1024)} KB. The limit is ${MAX_BYTES / 1000} KB.`);
    return file;
  }

  /** File text at the pinned commit. Only paths in the repo tree are fetched. `keep` false skips the cache. */
  function getSource(repo, path, keep = true) {
    fileEntry(repo, path);
    if (repo.sources.has(path)) return repo.sources.get(path);
    const pending = github.fetchFile(repo.full_name, repo.commit, path);
    if (!keep) return pending;
    pending.catch(() => repo.sources.delete(path));
    return repo.sources.set(path, pending);
  }

  /** Parse one file, give the tree-sitter root to `use`, then free the tree. */
  async function withParsed(repo, path, use, keep = true) {
    const grammar = grammarFor(path);
    if (!grammar) throw new Error(`No grammar for "${path}". Supported: .js .ts .tsx .py .go .rs .java .c .cpp .rb .php .cs .css .html .json .sh`);
    const source = await getSource(repo, path, keep);
    const tree = await parse(source, grammar);
    try { return use({ source, grammar, root: tree.rootNode }); }
    finally { tree.delete(); }
  }

  /** Lossless tree of one file, with the round-trip proof. */
  function getLst(repo, path) {
    return withParsed(repo, path, ({ source, grammar, root }) => {
      const { tree, stats } = buildLst(root, source);
      const diff = firstDiff(printLst(tree), source);
      return { source, grammar, tree, stats, roundTrip: { identical: diff === -1, chars: source.length, firstDiff: diff } };
    });
  }

  /** Symbols and imports of one code file (JS, TS or Python). */
  function getFileModel(repo, path) {
    if (!isCodeFile({ path })) throw new Error(`"${path}" is not a JavaScript, TypeScript or Python source file.`);
    return withParsed(repo, path, ({ source, root }) => ({
      source, ...extractFileModel(path, source, root, makeResolver(repo.codePaths)),
    }));
  }

  async function buildGraph(repo) {
    const { picked, total } = pickCodeFiles(repo.files);
    if (!picked.length) throw new Error("No JavaScript, TypeScript or Python files found in this repo.");
    const resolve = makeResolver(repo.codePaths);
    const failed = [];
    const models = await mapLimit(picked, FETCH_CONCURRENCY, async (f) => {
      try {
        return await withParsed(repo, f.path, ({ source, root }) => extractFileModel(f.path, source, root, resolve), false);
      } catch (err) {
        failed.push({ path: f.path, error: err.message });
        return null;
      }
    });
    const parsed = models.filter(Boolean);
    if (!parsed.length) throw new Error(`No code file could be read (${failed.length} failed, first error: ${failed[0].error}). Try again later.`);
    return assembleGraph({ repo: repo.full_name, commit: repo.commit, total, failed, models: parsed });
  }

  /** Whole-repo code model: from the Supabase cache when it matches the commit, else built once. */
  function getGraph(repo) {
    if (repo.cachedGraph) return Promise.resolve(repo.cachedGraph);
    if (!repo.graphPromise) {
      const pending = buildGraph(repo);
      repo.graphPromise = pending;
      // Keep only a complete model. A model with failed files is built again on the next call.
      pending.then((g) => { if (g.failed.length) repo.graphPromise = null; }, () => { repo.graphPromise = null; });
    }
    return repo.graphPromise;
  }

  return { loadRepo, getSource, getLst, getFileModel, getGraph };
}
