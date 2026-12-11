/* Lossless Syntax Tree (LST) view: parse one file with tree-sitter, keep every byte
   (tokens + trivia), and prove it by printing the tree back to identical text. */
const TS_BASE = "https://cdn.jsdelivr.net/npm/web-tree-sitter@0.20.8/";
const GRAMMAR_BASE = "https://cdn.jsdelivr.net/npm/tree-sitter-wasms@0.1.12/out/";
const MAX_BYTES = 150000;
const OPEN_DEPTH = 2;
const GRAMMARS = {
  js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "tsx",
  py: "python", go: "go", rs: "rust", java: "java", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp",
  rb: "ruby", css: "css", html: "html", json: "json", sh: "bash", php: "php", cs: "c_sharp",
};

let parserReady = null;
const languages = new Map();

function initParser() {
  if (!parserReady) {
    parserReady = window.TreeSitter.init({ locateFile: (f) => TS_BASE + f }).then(() => new window.TreeSitter());
  }
  return parserReady;
}

async function getLanguage(name) {
  if (!languages.has(name)) languages.set(name, window.TreeSitter.Language.load(`${GRAMMAR_BASE}tree-sitter-${name}.wasm`));
  return languages.get(name);
}

/** Build a lossless tree: every gap between tokens becomes a trivia leaf, so no byte is lost. */
function buildLst(root, source) {
  let cursor = 0;
  const stats = { nodes: 0, tokens: 0, trivia: 0, errors: 0 };
  const gapLeaf = (end) => {
    if (end <= cursor) return null;
    const text = source.slice(cursor, end);
    const leaf = { kind: /^\s*$/.test(text) ? "trivia" : "unowned", type: "whitespace", text, start: cursor, end };
    cursor = end;
    stats.trivia += 1;
    return leaf;
  };
  function walk(node) {
    stats.nodes += 1;
    const isError = node.type === "ERROR" || node.isMissing();
    if (isError) stats.errors += 1;
    const out = { type: node.type, start: node.startIndex, end: node.endIndex, error: isError };
    if (node.childCount === 0 || node.type === "comment") {
      const lead = gapLeaf(node.startIndex);
      const text = source.slice(Math.max(cursor, node.startIndex), node.endIndex);
      cursor = Math.max(cursor, node.endIndex);
      const isComment = node.type.includes("comment");
      if (isComment) stats.trivia += 1; else stats.tokens += 1;
      const tok = { ...out, kind: isComment ? "trivia" : "token", text };
      return lead ? [lead, tok] : [tok];
    }
    const children = [];
    for (let i = 0; i < node.childCount; i += 1) children.push(...walk(node.child(i)));
    return [{ ...out, kind: "node", children }];
  }
  const [tree] = walk(root);
  const tail = gapLeaf(source.length);
  const full = tail ? { ...tree, children: [...(tree.children || []), tail] } : tree;
  return { tree: full, stats };
}

function printLst(n) { return n.children ? n.children.map(printLst).join("") : n.text; }

function showChar(text) { return text.replace(/ /g, "·").replace(/\t/g, "→").replace(/\n/g, "↵"); }

function el(tag, cls, text) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function highlight(srcEl, source, start, end) {
  const mark = el("mark", null, source.slice(start, end) || " ");
  srcEl.replaceChildren(source.slice(0, start), mark, source.slice(end));
  mark.scrollIntoView({ block: "center", behavior: "smooth" });
}

function leafLabel(n) {
  if (n.kind === "token") return n.type;
  if (n.kind === "unowned") return "unowned";
  return n.type.includes("comment") ? "comment" : "trivia";
}

function renderNode(n, depth, srcEl, source) {
  const bind = (row) => row.addEventListener("click", (e) => { e.stopPropagation(); highlight(srcEl, source, n.start, n.end); });
  if (!n.children) {
    const row = el("div", `lst-leaf lst-${n.kind}`);
    const isWs = n.kind === "trivia" && !n.type.includes("comment");
    row.append(el("span", "lst-type", leafLabel(n)), el("code", null, isWs ? showChar(n.text) : n.text.slice(0, 80)));
    bind(row);
    return row;
  }
  const det = el("details", n.error ? "lst-err" : "");
  det.open = depth < OPEN_DEPTH;
  const sum = el("summary", null);
  sum.append(el("span", "lst-type", n.type), el("span", "lst-range", ` [${n.start}..${n.end})`));
  bind(sum);
  det.append(sum, ...n.children.map((c) => renderNode(c, depth + 1, srcEl, source)));
  return det;
}

/** Symbols and imports of this one file, from the same model the layered view uses. No repo-wide pass needed. */
function renderFileSymbols(symEl, srcEl, source, repo, path, root) {
  const model = window.codeModel ? window.codeModel.inspectFile(repo, path, source, root) : null;
  if (!model) return;
  const glyph = { class: "C", struct: "S", module: "M", method: ".", function: "ƒ", object: "{}", interface: "I" };
  const chip = (label, title, range, cls) => {
    const c = el("span", `chip ${cls || ""}`, label);
    c.title = title;
    c.addEventListener("click", () => highlight(srcEl, source, range.start, range.end));
    return c;
  };
  const symChips = model.symbols.map((s) => chip(`${glyph[s.kind] || ""} ${s.qualifiedName} L${s.range.startLine}`,
    `${s.id}\nparent: ${s.parentId}\nlines ${s.range.startLine}-${s.range.endLine}`, s.range));
  const impChips = model.imports.map((i) => chip(`→ ${i.spec}`,
    `${i.status}${i.confidence ? ` (${i.confidence})` : ""}: ${i.targets.join(", ") || i.package || ""}\n${i.reason}`, i.range,
    i.status === "unresolved" ? "unresolved" : i.confidence === "inferred" ? "inferred" : ""));
  symEl.replaceChildren(...symChips, ...impChips);
}

function closeLst() { document.getElementById("lst").hidden = true; }

function firstDiff(a, b) {
  const len = Math.max(a.length, b.length);
  for (let i = 0; i < len; i += 1) if (a[i] !== b[i]) return i;
  return -1;
}

let sourceRequest = 0;
async function openLst(repo, path, selection = null) {
  const request = ++sourceRequest;
  const panel = document.getElementById("lst");
  const badge = document.getElementById("lst-badge");
  const statsEl = document.getElementById("lst-stats");
  const srcEl = document.getElementById("lst-src");
  const treeEl = document.getElementById("lst-tree");
  panel.hidden = false;
  document.getElementById("lst-title").textContent = path;
  const ref = repo.commit || "HEAD";
  document.getElementById("lst-gh").href = `${repo.url}/blob/${ref}/${path}`;
  const symEl = document.getElementById("lst-symbols");
  symEl.replaceChildren();
  badge.className = "badge";
  badge.textContent = "Parsing…";
  statsEl.textContent = "";
  srcEl.textContent = "";
  treeEl.replaceChildren();

  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  const grammar = GRAMMARS[ext];
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${repo.full_name}/${ref}/${path}`);
    if (!res.ok) throw new Error(`Could not fetch file (${res.status})`);
    const source = await res.text();
    if (request !== sourceRequest) return;
    srcEl.textContent = source;
    if (source.length > MAX_BYTES) throw new Error(`File is ${Math.round(source.length / 1024)} KB. The limit is ${MAX_BYTES / 1000} KB.`);
    if (!grammar) { badge.textContent = `Source preview · no syntax outline for .${ext}`; return; }
    const parser = await initParser();
    parser.setLanguage(await getLanguage(grammar));
    if (request !== sourceRequest) return;
    const parsed = parser.parse(source);
    const { tree, stats } = buildLst(parsed.rootNode, source);
    renderFileSymbols(symEl, srcEl, source, repo, path, parsed.rootNode);
    parsed.delete();
    const diff = firstDiff(printLst(tree), source);
    badge.className = `badge ${diff === -1 ? "ok" : "bad"}`;
    badge.textContent = diff === -1 ? `Round trip identical: ${source.length} chars` : `Round trip broke at offset ${diff}`;
    statsEl.textContent = `${grammar} · ${stats.nodes} nodes · ${stats.tokens} tokens · ${stats.trivia} trivia${stats.errors ? ` · ${stats.errors} syntax errors` : ""}`;
    srcEl.textContent = source;
    treeEl.replaceChildren(renderNode(tree, 0, srcEl, source));
    if (selection) highlight(srcEl, source, selection.start, selection.end);
  } catch (err) {
    if (request !== sourceRequest) return;
    badge.className = "badge bad";
    badge.textContent = err.message;
  }
}

window.openLst = openLst;
document.getElementById("lst-close").addEventListener("click", closeLst);
document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeLst(); });
