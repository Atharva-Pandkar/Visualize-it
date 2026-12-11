/* The MCP tools. Each tool takes a `repo` (owner/repo, owner/repo@ref, or a GitHub URL) and
   returns compact JSON. Every answer is bounded: no tool returns a whole syntax tree. */
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import lstCore from "../../core/lst-core.js";
import layersCore from "../../core/layers-core.js";
import { lineStarts, lineColOf, offsetOf, pathTo, describe, prune } from "./lst-query.js";

const { grammarFor, extOf } = lstCore;
const { layerFilesFromModel, computeLayers, layerName } = layersCore;
const MAX_OUTPUT_CHARS = 60000;
const MAX_SYMBOL_SOURCE = 12000;
const MAX_TOKEN_TEXT = 200;
const READ_ONLY = { readOnlyHint: true, openWorldHint: true };

const repoArg = z.string().min(3).describe("GitHub repo: owner/repo, owner/repo@<branch|tag|sha>, or https://github.com/owner/repo");
const pathArg = z.string().min(1).describe("File path in the repo, for example src/index.ts");

function reply(data) {
  const text = JSON.stringify(data);
  if (text.length > MAX_OUTPUT_CHARS) {
    throw new Error(`The answer is ${text.length} characters, more than the limit of ${MAX_OUTPUT_CHARS}. Ask for less: a smaller depth, max_nodes or limit, or a path prefix.`);
  }
  return { content: [{ type: "text", text }] };
}

/** Run a tool body. An error goes back to the model as a tool error, not as a protocol failure. */
function safe(fn) {
  return async (args) => {
    try {
      return reply(await fn(args));
    } catch (err) {
      return { isError: true, content: [{ type: "text", text: err instanceof Error ? err.message : String(err) }] };
    }
  };
}

const lineSpan = (r) => (r.startLine === r.endLine ? `${r.startLine}` : `${r.startLine}-${r.endLine}`);

function compactSymbol(s) {
  return { id: s.id, kind: s.kind, name: s.qualifiedName, parentId: s.parentId, lines: lineSpan(s.range), ...(s.bases ? { bases: s.bases } : {}) };
}

function compactImport(i) {
  return {
    spec: i.spec, status: i.status, line: i.range.startLine,
    ...(i.target ? { target: i.target } : {}), ...(i.package ? { package: i.package } : {}),
    ...(i.confidence ? { confidence: i.confidence } : {}), reason: i.reason,
    ...(i.names && i.names.length ? { names: i.names } : {}),
  };
}

function reach(start, edges) {
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length) for (const w of edges[queue.shift()]) if (!seen.has(w)) { seen.add(w); queue.push(w); }
  seen.delete(start);
  return seen;
}

function graphNote(graph) {
  const read = graph.files.length + graph.failed.length;
  const notes = [];
  if (graph.total > read) notes.push(`Only the first ${read} of ${graph.total} code files are analyzed.`);
  if (graph.failed.length) notes.push(`${graph.failed.length} files could not be read, so results can be incomplete. Call again to retry them.`);
  return notes.length ? notes.join(" ") : undefined;
}

/** File path of a symbol id. Paths can contain "#" and so can JS private names, so match against the repo files. */
function pathOfSymbol(repo, id) {
  const match = repo.codePaths.filter((p) => id.startsWith(`sym:${p}#`)).sort((a, b) => b.length - a.length)[0];
  if (!match) throw new Error(`No code file in ${repo.full_name} matches the symbol id "${id}".`);
  return match;
}

/** Layer view of the whole repo, from the code model. */
async function layerView(store, repo) {
  const graph = await store.getGraph(repo);
  const files = layerFilesFromModel(graph);
  return { graph, files, layers: computeLayers(files) };
}

/**
 * @param {ReturnType<import("./repo-store.js").createRepoStore>} store
 * @returns {McpServer}
 */
export function createMcpServer(store) {
  const server = new McpServer({ name: "visualize-it", version: "0.1.0" });

  server.registerTool("load_repo", {
    title: "Load a repository",
    description: "Pin a public GitHub repo to one commit and summarize it: file count, languages, and whether the Supabase cache has its code model. Call this first. Other tools load the repo on demand too.",
    inputSchema: { repo: repoArg },
    annotations: READ_ONLY,
  }, safe(async ({ repo }) => {
    const r = await store.loadRepo(repo);
    const counts = new Map();
    r.files.forEach((f) => { const e = extOf(f.path) || "(none)"; counts.set(e, (counts.get(e) || 0) + 1); });
    const languages = Object.fromEntries([...counts].sort((a, b) => b[1] - a[1]).slice(0, 12));
    return {
      repo: r.full_name, url: r.url, description: r.description || undefined, commit: r.commit, loadedFrom: r.source,
      files: r.files.length, codeFiles: r.codePaths.length, truncatedByGitHub: r.truncated || undefined,
      languages, codeModelCached: Boolean(r.cachedGraph),
    };
  }));

  server.registerTool("list_files", {
    title: "List files",
    description: "List file paths and sizes in the repo at the pinned commit. `lst` is true when get_lst can parse the file. `model` is true when get_file_symbols can read it (JS, TS, Python).",
    inputSchema: {
      repo: repoArg,
      prefix: z.string().optional().describe("Only paths that start with this text, for example src/"),
      code_only: z.boolean().default(false).describe("Only JS, TS and Python source files"),
      limit: z.number().int().min(1).max(500).default(300),
    },
    annotations: READ_ONLY,
  }, safe(async ({ repo, prefix, code_only: codeOnly, limit }) => {
    const r = await store.loadRepo(repo);
    const codeSet = new Set(r.codePaths);
    const matched = r.files.filter((f) => (!prefix || f.path.startsWith(prefix)) && (!codeOnly || codeSet.has(f.path)));
    return {
      repo: r.full_name, commit: r.commit, total: matched.length, shown: Math.min(limit, matched.length),
      files: matched.slice(0, limit).map((f) => ({ path: f.path, size: f.size, lst: Boolean(grammarFor(f.path)), model: codeSet.has(f.path) })),
    };
  }));

  server.registerTool("get_lst", {
    title: "Lossless syntax tree",
    description: "Lossless syntax tree (LST) of one file: every token, space and comment, with a round-trip check that the tree prints back to the identical source. Without `line` you get the top of the tree. With `line` (and `column`) you get the smallest syntax node at that position, its ancestors, and the token there. Large subtrees are cut at `depth` and `max_nodes`. Cut nodes say `truncated` and keep their childCount.",
    inputSchema: {
      repo: repoArg,
      path: pathArg,
      line: z.number().int().min(1).optional().describe("1-based line to focus on"),
      column: z.number().int().min(1).default(1).describe("1-based column on that line"),
      depth: z.number().int().min(1).max(12).default(3).describe("Levels of children to include below the focus node"),
      max_nodes: z.number().int().min(10).max(400).default(200),
      include_trivia: z.boolean().default(true).describe("Include whitespace and comment leaves"),
    },
    annotations: READ_ONLY,
  }, safe(async ({ repo, path, line, column, depth, max_nodes: maxNodes, include_trivia: includeTrivia }) => {
    const r = await store.loadRepo(repo);
    const lst = await store.getLst(r, path);
    const starts = lineStarts(lst.source);
    let focus = lst.tree;
    let ancestors = [];
    let at;
    if (line !== undefined) {
      const offset = offsetOf(starts, lst.source.length, line, column);
      const chain = pathTo(lst.tree, offset);
      const leaf = chain[chain.length - 1];
      const nodeIndex = Math.max(leaf.children ? chain.length - 1 : chain.length - 2, 0);
      focus = chain[nodeIndex];
      ancestors = chain.slice(0, nodeIndex).map((n) => ({ type: n.type, lines: `${lineColOf(starts, n.start).line}-${lineColOf(starts, n.end).line}` }));
      at = { line, column, offset, ...(leaf.children ? {} : { token: { ...describe(leaf, starts), text: leaf.text.length > MAX_TOKEN_TEXT ? `${leaf.text.slice(0, MAX_TOKEN_TEXT)}…` : leaf.text } }) };
    }
    const { tree, truncated } = prune(focus, starts, { depth, maxNodes, includeTrivia });
    return {
      repo: r.full_name, commit: r.commit, path, grammar: lst.grammar, roundTrip: lst.roundTrip, stats: lst.stats,
      ...(at ? { at, ancestors } : {}), node: tree, truncated,
    };
  }));

  server.registerTool("get_file_symbols", {
    title: "Symbols and imports of a file",
    description: "Classes, methods, functions, interfaces and objects in one JS, TS or Python file, with stable ids (sym:<path>#Class.method), parent ids and line ranges. Also every import with its status: resolved (with target and confidence), external (with package), or unresolved (with reason).",
    inputSchema: { repo: repoArg, path: pathArg },
    annotations: READ_ONLY,
  }, safe(async ({ repo, path }) => {
    const r = await store.loadRepo(repo);
    const m = await store.getFileModel(r, path);
    return {
      repo: r.full_name, commit: r.commit, path, lang: m.file.lang, lines: m.file.lines,
      symbols: m.symbols.map(compactSymbol), imports: m.imports.map(compactImport),
    };
  }));

  server.registerTool("get_symbol", {
    title: "One symbol with its source",
    description: "One symbol by its id (from get_file_symbols or find_symbol): kind, parent, range, base classes, child methods, and its exact source text.",
    inputSchema: {
      repo: repoArg,
      id: z.string().regex(/^sym:.+#.+$/).describe("Symbol id, for example sym:src/app.ts#Server.start"),
      include_source: z.boolean().default(true),
    },
    annotations: READ_ONLY,
  }, safe(async ({ repo, id, include_source: includeSource }) => {
    const r = await store.loadRepo(repo);
    const path = pathOfSymbol(r, id);
    const m = await store.getFileModel(r, path);
    const sym = m.symbols.find((s) => s.id === id);
    if (!sym) throw new Error(`No symbol "${id}" in ${path}. Use get_file_symbols to see the ids.`);
    const text = m.source.slice(sym.range.start, sym.range.end);
    const isLong = text.length > MAX_SYMBOL_SOURCE;
    return {
      repo: r.full_name, commit: r.commit, symbol: { ...compactSymbol(sym), range: sym.range },
      children: m.symbols.filter((s) => s.parentId === id).map(compactSymbol),
      ...(includeSource ? { source: isLong ? `${text.slice(0, MAX_SYMBOL_SOURCE)}…` : text, sourceTruncated: isLong } : {}),
    };
  }));

  server.registerTool("find_symbol", {
    title: "Find a symbol in the repo",
    description: "Search classes, methods, functions, interfaces and objects by name across the repo's JS, TS and Python files. Exact name matches come first. The first call on a repo that is not cached parses up to 250 files, so it can take some seconds.",
    inputSchema: {
      repo: repoArg,
      query: z.string().min(1).describe("Name or part of a name, case-insensitive. Matches Class.method too."),
      kind: z.enum(["class", "method", "function", "interface", "object"]).optional(),
      limit: z.number().int().min(1).max(200).default(30),
    },
    annotations: READ_ONLY,
  }, safe(async ({ repo, query, kind, limit }) => {
    const r = await store.loadRepo(repo);
    const graph = await store.getGraph(r);
    const q = query.toLowerCase();
    const rank = (s) => (s.name.toLowerCase() === q ? 0 : s.qualifiedName.toLowerCase() === q ? 1 : s.name.toLowerCase().startsWith(q) ? 2 : 3);
    const hits = graph.symbols
      .filter((s) => (!kind || s.kind === kind) && s.qualifiedName.toLowerCase().includes(q))
      .sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
    return {
      repo: r.full_name, commit: r.commit, total: hits.length,
      matches: hits.slice(0, limit).map((s) => ({ ...compactSymbol(s), path: s.path })), note: graphNote(graph),
    };
  }));

  server.registerTool("get_dependencies", {
    title: "Dependencies of a file",
    description: "How one code file connects to the rest of the repo: its imports with status and confidence, the repo files it depends on, the files that use it, its external packages, its layer, and how many files it reaches in total in each direction.",
    inputSchema: { repo: repoArg, path: pathArg },
    annotations: READ_ONLY,
  }, safe(async ({ repo, path }) => {
    const r = await store.loadRepo(repo);
    const { graph, files, layers } = await layerView(store, r);
    const v = files.findIndex((f) => f.path === path);
    if (v === -1) throw new Error(`"${path}" is not in the code model. It is not a JS, TS or Python file, or it is past the 250-file limit.`);
    const f = files[v];
    const layer = layers.layerOf[v];
    return {
      repo: r.full_name, commit: r.commit, path,
      layer: { index: layer, name: layerName(layer, layers.maxDepth, layers.hasIsolated) },
      dependsOn: f.deps.map((d) => ({ path: d, confidence: f.depConfidence.get(d) })),
      usedBy: layers.preds[v].map((w) => files[w].path),
      externals: f.externals,
      imports: graph.imports.filter((i) => i.path === path).map(compactImport),
      reach: { downstream: reach(v, layers.adj).size, upstream: reach(v, layers.preds).size },
    };
  }));

  server.registerTool("get_layers", {
    title: "Architecture layers",
    description: "Every analyzed code file in dependency layers. Layer 0 holds the entry points (no repo file imports them). The highest layer holds the foundations. Files in an import cycle share a layer and are listed in `cycles`.",
    inputSchema: { repo: repoArg },
    annotations: READ_ONLY,
  }, safe(async ({ repo }) => {
    const r = await store.loadRepo(repo);
    const { graph, files, layers } = await layerView(store, r);
    const rows = new Map();
    files.forEach((f, v) => { const i = layers.layerOf[v]; rows.set(i, [...(rows.get(i) || []), f.path]); });
    const members = new Map();
    layers.comp.forEach((c, v) => members.set(c, [...(members.get(c) || []), files[v].path]));
    return {
      repo: r.full_name, commit: r.commit, files: files.length,
      layers: [...rows.keys()].sort((a, b) => a - b).map((i) => ({ index: i, name: layerName(i, layers.maxDepth, layers.hasIsolated), files: rows.get(i).sort() })),
      cycles: [...members.values()].filter((m) => m.length > 1),
      failed: graph.failed.length ? graph.failed : undefined, note: graphNote(graph),
    };
  }));

  return server;
}
