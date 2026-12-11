/* Layered architecture view: files are cards stacked in dependency layers.
   Entry points sit on top, shared foundations at the bottom. Click a card to trace its flow. */
const CARD_W = 210;
const HEAD_H = 34;
const ROW_H = 15;
const MAX_ROWS = 8;
const GAP_X = 28;
const GAP_Y = 96;
const LABEL_H = 26;
const CARDS_PER_ROW = 8;
const WRAP_GAP = 18;
const KIND_GLYPH = { class: "C", struct: "S", module: "M", interface: "I", function: "ƒ", method: ".", object: "{}" };
const KIND_ORDER = { class: 0, struct: 0, module: 0, interface: 1, object: 2, function: 3, method: 3 };
const TYPE_KINDS = new Set(["class", "struct", "module"]);

/** Per-file view of the code model: top-level symbols with their methods, deps with confidence. */
function layerFilesFromModel(model) {
  const byId = new Map(model.symbols.map((s) => [s.id, s]));
  const children = d3.group(model.symbols, (s) => s.parentId);
  const remote = d3.group(model.relations.filter((r) => r.type === "method_of"), (r) => r.to);
  const movedAway = new Set(model.relations.filter((r) => r.type === "method_of").map((r) => r.from));
  const supers = d3.group(model.relations.filter((r) => r.type === "extends"), (r) => r.from);
  const rels = d3.group(model.relations.filter((r) => r.type === "imports"), (r) => r.from);
  const imps = d3.group(model.imports, (i) => i.fileId);
  return model.files.map((file) => {
    const depConfidence = new Map();
    (rels.get(file.id) || []).forEach((r) => {
      const path = r.to.slice("file:".length);
      if (depConfidence.get(path) !== "confirmed") depConfidence.set(path, r.confidence);
    });
    const fileImports = imps.get(file.id) || [];
    return {
      ...file,
      symbols: (children.get(file.id) || []).filter((s) => !movedAway.has(s.id)).map((s) => ({
        ...s, supers: supers.get(s.id) || [],
        methods: [...(children.get(s.id) || []).filter((m) => m.kind === "method"),
          ...(remote.get(s.id) || []).map((r) => ({ ...byId.get(r.from), name: `${byId.get(r.from).name.split(".").pop()} (${baseOf(byId.get(r.from).path)})` }))],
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
  return { adj, preds, layerOf, maxDepth, hasIsolated: isolated.some(Boolean) };
}

/** Order cards in each layer by the mean position of their neighbours (barycenter sweeps). */
function orderLayers(files, { adj, preds, layerOf }) {
  const rows = [];
  files.forEach((f, v) => { (rows[layerOf[v]] = rows[layerOf[v]] || []).push(v); });
  rows.forEach((r, i) => { rows[i] = (r || []).sort((a, b) => files[a].path.localeCompare(files[b].path)); });
  const pos = new Array(files.length).fill(0);
  const remember = () => rows.forEach((r) => r.forEach((v, i) => { pos[v] = i; }));
  const sweep = (neighbours) => rows.forEach((r, i) => {
    const score = (v) => (neighbours[v].length ? d3.mean(neighbours[v], (w) => pos[w]) : pos[v]);
    rows[i] = [...r].sort((a, b) => score(a) - score(b));
    remember();
  });
  remember();
  sweep(preds);
  sweep(adj);
  sweep(preds);
  return rows;
}

function layerName(i, maxDepth, hasIsolated) {
  if (hasIsolated && i === maxDepth + 1) return "Standalone · no internal imports";
  if (i === 0) return "Layer 0 · entry points (nothing imports them)";
  if (i === maxDepth) return `Layer ${i} · foundation`;
  return `Layer ${i}`;
}

function cardRows(file) {
  const sorted = [...file.symbols].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind]);
  const rows = sorted.slice(0, MAX_ROWS).map((s) => ({
    glyph: KIND_GLYPH[s.kind],
    kind: s.kind,
    text: TYPE_KINDS.has(s.kind) ? `${s.name}${s.methods.length ? ` · ${s.methods.length} methods` : ""}` : s.name,
  }));
  if (sorted.length > MAX_ROWS) rows.push({ glyph: "", kind: "more", text: `+${sorted.length - MAX_ROWS} more` });
  return rows;
}

function clip(text, max) { return text.length > max ? `${text.slice(0, max - 1)}…` : text; }

/** Every file reachable from `start` along `edges`. */
function reach(start, edges) {
  const seen = new Set();
  const queue = [start];
  while (queue.length) {
    for (const w of edges[queue.pop()]) if (!seen.has(w) && w !== start) { seen.add(w); queue.push(w); }
  }
  return seen;
}

function infoBlock(title, items) {
  const wrap = document.createElement("div");
  wrap.className = "info-block";
  const h = document.createElement("strong");
  h.textContent = `${title} (${items.length})`;
  wrap.append(h);
  items.forEach((t) => { const d = document.createElement("div"); d.className = "info-item"; d.textContent = t; wrap.append(d); });
  return wrap;
}

function showFileInfo(repo, files, v, graph, upstream, downstream) {
  const f = files[v];
  const head = document.createElement("div");
  head.textContent = `${f.path} · ${f.lines} lines · layer ${graph.layerOf[v]}`;
  const at = (s) => `L${s.range.startLine}-${s.range.endLine}`;
  const superText = (r) => (r.to ? `${r.to.split("#").pop()} [${r.confidence}]` : `${r.target} [unresolved]`);
  const classes = f.symbols.filter((s) => TYPE_KINDS.has(s.kind)).map((s) => [
    `${s.name} ${at(s)}${s.supers.length ? ` extends ${s.supers.map(superText).join(", ")}` : ""}`,
    `  id ${s.id}`,
    ...s.methods.map((m) => `  .${m.name} ${at(m)}`),
  ].join("\n"));
  const others = f.symbols.filter((s) => !TYPE_KINDS.has(s.kind)).map((s) => `${KIND_GLYPH[s.kind]} ${s.name} ${at(s)}`);
  const open = document.createElement("button");
  open.type = "button";
  open.className = "mini";
  open.textContent = "Open syntax tree";
  open.onclick = () => window.openLst(repo, f.path);
  infoEl.className = "";
  infoEl.replaceChildren(head, open,
    infoBlock("Flow", [`${downstream.size} files downstream`, `${upstream.size} files upstream`]),
    infoBlock("Types", classes), infoBlock("Functions and objects", others),
    infoBlock("Imports", graph.adj[v].map((w) => `${files[w].path} [${f.depConfidence.get(files[w].path)}]`)),
    infoBlock("Unresolved imports", f.unresolved.map((i) => `${i.spec} (line ${i.range.startLine}): ${i.reason}`)),
    infoBlock("Imported by", graph.preds[v].map((w) => files[w].path)),
    infoBlock("Packages", f.externals));
}

function drawCard(sel, dirColor) {
  sel.append("rect").attr("class", "card-bg").attr("width", CARD_W).attr("height", (d) => d.h).attr("rx", 6);
  sel.append("rect").attr("width", 4).attr("height", (d) => d.h).attr("rx", 2).attr("fill", (d) => dirColor(d.dir.split("/")[0]));
  sel.append("text").attr("class", "card-dir").attr("x", 12).attr("y", 13).text((d) => clip(d.dir || "/", 34));
  sel.append("text").attr("class", "card-name").attr("x", 12).attr("y", 27).text((d) => clip(d.name, 26));
  sel.append("circle").attr("cx", CARD_W - 12).attr("cy", 13).attr("r", 4).attr("fill", (d) => colorOf(d.name));
  sel.append("line").attr("class", "card-rule").attr("x1", 8).attr("x2", CARD_W - 8).attr("y1", HEAD_H).attr("y2", HEAD_H);
  const row = sel.selectAll("g.row").data((d) => d.rows).join("g").attr("class", (r) => `row k-${r.kind}`)
    .attr("transform", (_, i) => `translate(12,${HEAD_H + 13 + i * ROW_H})`);
  row.append("text").attr("class", "glyph").text((r) => r.glyph);
  row.append("text").attr("x", 18).text((r) => clip(r.text, 28));
}

function edgePath(e) {
  const sx = e.s.x + CARD_W / 2;
  const tx = e.t.x + CARD_W / 2;
  const sy = e.s.y + e.s.h;
  if (e.t.layer > e.s.layer) {
    const ty = e.t.y;
    const my = (sy + ty) / 2;
    return `M${sx},${sy} C${sx},${my} ${tx},${my} ${tx},${ty}`;
  }
  const ty = e.t.y + e.t.h;
  return `M${sx},${sy} C${sx},${sy + 50} ${tx},${ty + 50} ${tx},${ty}`;
}

/** Position cards: one row per layer, each layer as tall as its tallest card. */
function layoutCards(files, graph, rows) {
  const cards = files.map((f, v) => {
    const cut = f.path.lastIndexOf("/");
    const r = cardRows(f);
    return { v, path: f.path, name: f.path.slice(cut + 1), dir: cut > 0 ? f.path.slice(0, cut) : "",
      rows: r, h: HEAD_H + 10 + Math.max(1, r.length) * ROW_H, layer: graph.layerOf[v] };
  });
  const labels = [];
  let y = 0;
  rows.forEach((row, i) => {
    if (!row || !row.length) return;
    labels.push({ y, text: `${layerName(i, graph.maxDepth, graph.hasIsolated)} · ${row.length} files` });
    let top = y + LABEL_H;
    for (let k = 0; k < row.length; k += CARDS_PER_ROW) {
      const line = row.slice(k, k + CARDS_PER_ROW);
      line.forEach((v, j) => { cards[v].x = j * (CARD_W + GAP_X); cards[v].y = top; });
      top += d3.max(line, (v) => cards[v].h) + WRAP_GAP;
    }
    y = top - WRAP_GAP + GAP_Y;
  });
  return { cards, labels };
}

function addArrowMarker(svg) {
  svg.append("defs").append("marker").attr("id", "arrow").attr("viewBox", "0 0 8 8").attr("refX", 7).attr("refY", 4)
    .attr("markerWidth", 6).attr("markerHeight", 6).attr("orient", "auto")
    .append("path").attr("d", "M0,0 L8,4 L0,8 z").attr("fill", "context-stroke");
}

function addFlowKey() {
  const key = document.createElement("div");
  key.className = "flow-key";
  [["sel", "selected"], ["down", "uses (downstream)"], ["up", "used by (upstream)"], ["inf", "dashed = inferred link"]].forEach(([cls, label]) => {
    const sw = document.createElement("span");
    sw.className = `k ${cls}`;
    key.append(sw, label);
  });
  vizEl.append(key);
}

function renderLayerGraph(repo, graphData) {
  const files = layerFilesFromModel(graphData);
  const graph = computeLayers(files);
  const rows = orderLayers(files, graph);
  const { cards, labels } = layoutCards(files, graph, rows);
  const edges = graph.adj.flatMap((ws, v) => ws.map((w) => ({ s: cards[v], t: cards[w], confidence: files[v].depConfidence.get(files[w].path) })));
  const dirColor = d3.scaleOrdinal([...new Set(cards.map((c) => c.dir.split("/")[0]))], d3.schemeTableau10);

  vizEl.replaceChildren();
  const width = vizEl.clientWidth;
  const height = vizEl.clientHeight;
  const svg = d3.select(vizEl).append("svg").attr("viewBox", [0, 0, width, height]).attr("class", "layers");
  addArrowMarker(svg);
  const g = svg.append("g");
  const zoom = d3.zoom().scaleExtent([0.05, 3]).on("zoom", (e) => g.attr("transform", e.transform));
  const boundsW = d3.max(cards, (c) => c.x + CARD_W) || CARD_W;
  const scale = Math.max(0.3, Math.min(1, (width - 80) / boundsW));
  svg.call(zoom).call(zoom.transform, d3.zoomIdentity.translate(40, 30).scale(scale));
  svg.on("dblclick.zoom", null);

  g.append("g").selectAll("text").data(labels).join("text").attr("class", "layer-label")
    .attr("x", 0).attr("y", (d) => d.y + 14).text((d) => d.text);
  const edgeSel = g.append("g").selectAll("path").data(edges).join("path")
    .attr("class", "dep").classed("inferred", (d) => d.confidence === "inferred").attr("d", edgePath).attr("marker-end", "url(#arrow)");
  const cardSel = g.append("g").selectAll("g.card").data(cards).join("g").attr("class", "card")
    .attr("transform", (d) => `translate(${d.x},${d.y})`).call((sel) => drawCard(sel, dirColor));

  function clear() {
    cardSel.attr("class", "card");
    edgeSel.attr("class", (ed) => `dep${ed.confidence === "inferred" ? " inferred" : ""}`);
    infoEl.className = "muted";
    infoEl.textContent = "Click a file card.";
  }
  cardSel.on("click", (e, d) => {
    e.stopPropagation();
    const down = reach(d.v, graph.adj);
    const up = reach(d.v, graph.preds);
    const tag = (v) => (v === d.v ? "sel" : down.has(v) ? "down" : up.has(v) ? "up" : "dim");
    cardSel.attr("class", (c) => `card ${tag(c.v)}`);
    edgeSel.attr("class", (ed) => {
      const a = tag(ed.s.v);
      const b = tag(ed.t.v);
      const inf = ed.confidence === "inferred" ? " inferred" : "";
      if ((a === "sel" || a === "down") && b === "down") return `dep down${inf}`;
      if (a === "up" && (b === "up" || b === "sel")) return `dep up${inf}`;
      return `dep dim${inf}`;
    });
    showFileInfo(repo, files, d.v, graph, up, down);
  });
  cardSel.on("dblclick", (e, d) => { e.stopPropagation(); window.openLst(repo, d.path); });
  svg.on("click", clear);
  clear();
  addFlowKey();
  return { edges: edges.length, layers: labels.length };
}

/** Cache the graph in Supabase. Returns a note for the status line when the save fails. */
async function saveGraph(fullName, graphData) {
  if (!db) return "";
  return " Code model kept in this browser session.";
}

/** Show the layered view. `isCurrent` returns false when the user moves on, so stale work does not draw. */
async function renderLayers(repo, isCurrent) {
  const fresh = (g) => g && g.schema === window.codeModel.MODEL_SCHEMA && g.commit === repo.commit;
  let graphData = fresh(repo.graph) ? repo.graph : null;
  let cacheNote = "";
  if (!graphData) {
    graphData = await buildCodeGraph(repo, (done, total) => {
      if (isCurrent()) setStatus(`Parsing code files ${done}/${total}…`);
    });
    repo.graph = graphData;
    cacheNote = await saveGraph(repo.full_name, graphData);
  }
  if (!isCurrent()) return;
  const { edges, layers } = renderLayerGraph(repo, graphData);
  const read = graphData.files.length + graphData.failed.length;
  const capped = graphData.total > read ? ` (first ${read} of ${graphData.total} code files)` : "";
  const failed = graphData.failed.length ? `, ${graphData.failed.length} could not load` : "";
  const unresolved = graphData.imports.filter((i) => i.status === "unresolved").length;
  const inferred = graphData.relations.filter((r) => r.type === "imports" && r.confidence === "inferred").length;
  setStatus(`${repo.full_name}: ${graphData.files.length} files in ${layers} layers, ${edges} file links (${inferred} inferred), ${graphData.symbols.length} symbols, ${unresolved} unresolved imports, commit ${repo.commit.slice(0, 7)}${capped}${failed}. Click a card to trace its flow. Double-click to open its syntax tree.${cacheNote}`);
}

window.renderLayers = renderLayers;
