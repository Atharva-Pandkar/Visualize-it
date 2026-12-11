/* Code model pipeline for the browser: fetch each file at the fixed commit, parse it with
   tree-sitter (see lst.js), and build the model with core/model-core.js. */
const FETCH_CONCURRENCY = 8;
const { MODEL_SCHEMA, isCodeFile, pickCodeFiles, extractFileModel, makeResolver, assembleGraph } = window.modelCore;

/* ---------- Pipeline ---------- */

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const k = next++; out[k] = await fn(items[k], k); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const rawUrl = (repo, path) => `https://raw.githubusercontent.com/${repo.full_name}/${repo.commit || "HEAD"}/${path}`;

async function parseFile(parser, repo, path, resolve) {
  const res = await fetch(rawUrl(repo, path));
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  const src = await res.text();
  parser.setLanguage(await getLanguage(GRAMMARS[extOf(path)]));
  const tree = parser.parse(src);
  try { return extractFileModel(path, src, tree.rootNode, resolve); }
  finally { tree.delete(); }
}

/** Whole-repo model at repo.commit. */
async function buildCodeGraph(repo, onProgress) {
  const { picked, total } = pickCodeFiles(repo.files);
  if (!picked.length) throw new Error("No JavaScript, TypeScript or Python files found in this repo.");
  const parser = await initParser();
  const resolve = makeResolver(repo.files.filter(isCodeFile).map((f) => f.path));
  const failed = [];
  let done = 0;
  const parsed = await mapLimit(picked, FETCH_CONCURRENCY, async (f) => {
    try { return await parseFile(parser, repo, f.path, resolve); }
    catch (err) { failed.push({ path: f.path, error: err.message }); return null; }
    finally { done += 1; onProgress(done, picked.length); }
  });
  return assembleGraph({ repo: repo.full_name, commit: repo.commit, total, failed, models: parsed.filter(Boolean) });
}

window.buildCodeGraph = buildCodeGraph;
window.codeModel = { extractFileModel, makeResolver, isCodeFile, MODEL_SCHEMA };
