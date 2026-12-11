/* Layer core: per-file dependency view of the code model and the layer assignment.
   No DOM and no d3: the browser (layers.js) and the MCP server share it. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./model-core.js"));
  else root.layersCore = factory(root.modelCore);
})(typeof self !== "undefined" ? self : this, ({ groupBy }) => {
/** Per-file view of the code model: top-level symbols with their methods, deps with confidence. */
function layerFilesFromModel(model) {
  const children = groupBy(model.symbols, (s) => s.parentId);
  const supers = groupBy(model.relations.filter((r) => r.type === "extends"), (r) => r.from);
  const rels = groupBy(model.relations.filter((r) => r.type === "imports"), (r) => r.from);
  const imps = groupBy(model.imports, (i) => i.fileId);
  return model.files.map((file) => {
    const depConfidence = new Map();
    (rels.get(file.id) || []).forEach((r) => {
      const path = r.to.slice("file:".length);
      if (depConfidence.get(path) !== "confirmed") depConfidence.set(path, r.confidence);
    });
    const fileImports = imps.get(file.id) || [];
    return {
      ...file,
      symbols: (children.get(file.id) || []).map((s) => ({
        ...s, methods: (children.get(s.id) || []).filter((m) => m.kind === "method"), supers: supers.get(s.id) || [],
      })),
      deps: [...depConfidence.keys()],
      depConfidence,
      externals: [...new Set(fileImports.filter((i) => i.status === "external").map((i) => i.package))],
      unresolved: fileImports.filter((i) => i.status === "unresolved"),
    };
  });
}

/** Strongly connected components (Tarjan). Components come out in reverse topological order. */
function stronglyConnected(adj) {
  const n = adj.length;
  const index = new Array(n).fill(-1);
  const low = new Array(n).fill(0);
  const onStack = new Array(n).fill(false);
  const comp = new Array(n).fill(-1);
  const stack = [];
  let counter = 0;
  let count = 0;
  function strong(v) {
    index[v] = low[v] = counter++;
    stack.push(v);
    onStack[v] = true;
    for (const w of adj[v]) {
      if (index[w] === -1) { strong(w); low[v] = Math.min(low[v], low[w]); }
      else if (onStack[w]) low[v] = Math.min(low[v], index[w]);
    }
    if (low[v] !== index[v]) return;
    let w;
    do { w = stack.pop(); onStack[w] = false; comp[w] = count; } while (w !== v);
    count += 1;
  }
  for (let v = 0; v < n; v += 1) if (index[v] === -1) strong(v);
  return { comp, count };
}

/** Assign each file a layer: longest import chain from an entry point. Cycles share a layer. */
function computeLayers(files) {
  const id = new Map(files.map((f, i) => [f.path, i]));
  const adj = files.map((f) => f.deps.filter((d) => id.has(d)).map((d) => id.get(d)));
  const preds = files.map(() => []);
  adj.forEach((ws, v) => ws.forEach((w) => preds[w].push(v)));
  const { comp, count } = stronglyConnected(adj);
  const members = Array.from({ length: count }, () => []);
  comp.forEach((c, v) => members[c].push(v));
  const depth = new Array(count).fill(0);
  for (let c = count - 1; c >= 0; c -= 1) {
    for (const v of members[c]) for (const w of adj[v]) {
      if (comp[w] !== c) depth[comp[w]] = Math.max(depth[comp[w]], depth[c] + 1);
    }
  }
  const isolated = files.map((_, v) => adj[v].length === 0 && preds[v].length === 0);
  const maxDepth = Math.max(0, ...files.map((_, v) => (isolated[v] ? 0 : depth[comp[v]])));
  const layerOf = files.map((_, v) => (isolated[v] ? maxDepth + 1 : depth[comp[v]]));
  return { adj, preds, comp, layerOf, maxDepth, hasIsolated: isolated.some(Boolean) };
}


function layerName(i, maxDepth, hasIsolated) {
  if (hasIsolated && i === maxDepth + 1) return "Standalone · no internal imports";
  if (i === 0) return "Layer 0 · entry points (nothing imports them)";
  if (i === maxDepth) return `Layer ${i} · foundation`;
  return `Layer ${i}`;
}

return { layerFilesFromModel, computeLayers, layerName };
});
