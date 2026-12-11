/* Code model core. Each language registers itself (see langs/*.js) with:
     symbols(root, src)  -> raw symbols   imports(root, src) -> raw imports
     declares(root, src) -> packages or namespaces the file declares (optional)
     resolve(imp, ctx)   -> where an import points
   The model, analyzed at one fixed commit, has:
   - symbols: stable id, kind, name, file path, source range, parent id (file or class)
   - imports: every import statement, also the unresolved ones, with its status
   - relations: imports and extends edges, each "confirmed" or "inferred" with a reason
   inspectFile() works on one file, so file inspection does not wait for the whole repo. */
const MODEL_SCHEMA = 2;
const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|target|bin|obj|vendor|\.next|coverage|__pycache__|site-packages)\//;
const SKIP_FILE = /\.(min\.js|d\.ts)$/;
const TEST_PATH = /(^|\/)(tests?|__tests__|spec|testdata)\/|\.(test|spec)\.\w+$|_test\.\w+$|Tests?\.(java|cs)$/;
const MAX_GRAPH_FILES = 250;
const MAX_GRAPH_BYTES = 150000;
const FETCH_CONCURRENCY = 8;
const MAX_GO_MODULES = 10;

/* ---------- Language registry ---------- */

const LANGS = new Map();
function registerLang(spec) { spec.exts.forEach((e) => LANGS.set(e, spec)); }
const langOf = (path) => LANGS.get(extOf(path)) || null;
const isCodeFile = (f) => Boolean(langOf(f.path)) && !SKIP_DIR.test(f.path) && !SKIP_FILE.test(f.path);
const supportedExts = () => [...LANGS.keys()].map((e) => `.${e}`).join(" ");

/** Code files to analyze: source first, tests last, capped so the browser stays fast. */
function pickCodeFiles(files) {
  const code = files.filter((f) => isCodeFile(f) && f.size <= MAX_GRAPH_BYTES);
  const sorted = [...code.filter((f) => !TEST_PATH.test(f.path)), ...code.filter((f) => TEST_PATH.test(f.path))];
  return { picked: sorted.slice(0, MAX_GRAPH_FILES), total: code.length };
}

/* ---------- Shared helpers for language files ---------- */

const textOf = (src, n) => src.slice(n.startIndex, n.endIndex);
const stringValue = (src, n) => src.slice(n.startIndex + 1, n.endIndex - 1);
const namedChildren = (n) => Array.from({ length: n.namedChildCount }, (_, i) => n.namedChild(i));
const fileId = (path) => `file:${path}`;
const dirOf = (path) => (path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "");
const baseOf = (path) => path.slice(path.lastIndexOf("/") + 1);
const stemOf = (path) => baseOf(path).replace(/\.[^.]+$/, "");
const resolved = (targets, confidence, reason) => ({ status: "resolved", targets, confidence, reason });
const unresolved = (reason) => ({ status: "unresolved", targets: [], reason });
const external = (pkg, reason) => ({ status: "external", targets: [], package: pkg, reason });

/** Source range: character offsets plus 1-based line and column. */
function rangeOf(n) {
  return {
    start: n.startIndex, end: n.endIndex,
    startLine: n.startPosition.row + 1, startCol: n.startPosition.column + 1,
    endLine: n.endPosition.row + 1, endCol: n.endPosition.column + 1,
  };
}

function joinPath(dir, spec) {
  const parts = dir ? dir.split("/") : [];
  for (const p of spec.split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  return parts.join("/");
}

/** Repo paths equal to `suffix` or ending with "/suffix". */
function suffixMatches(ctx, suffix) {
  return ctx.paths.filter((p) => p === suffix || p.endsWith(`/${suffix}`));
}

/** "extends Base<T>, implements A, B" -> ["Base", "A", "B"]. */
function splitBases(text, ...keywords) {
  let t = text;
  keywords.forEach((k) => { t = t.replace(new RegExp(`\\b${k}\\b`, "g"), " "); });
  let prev;
  do { prev = t; t = t.replace(/<[^<>]*>/g, ""); } while (t !== prev);
  return t.replace(/^[\s:(<]+|[\s);{]+$/g, "").split(",")
    .map((s) => s.trim().split(/\s+/).pop()).filter(Boolean);
}

/**
 * Generic symbol walk. cfg: containers {nodeType: kind or (n, src) => kind|null}, functions Set, name?(n, src), bases?(n, src),
 * needsBody? Set (container types that count only with a body), receiver?(n, src) for methods declared
 * outside their type (Go, C++), scopes? {nodeType: (n, src) => typeName} for blocks such as Rust impl.
 * It does not look inside function bodies.
 */
function walkSymbols(root, src, cfg) {
  const top = [];
  const nameOf = cfg.name || ((n) => { const id = n.childForFieldName("name"); return id ? textOf(src, id) : null; });
  const visit = (n, parent, recv) => {
    const kindOf = cfg.containers[n.type];
    const kind = typeof kindOf === "function" ? kindOf(n, src) : kindOf;
    const bodyOk = !(cfg.needsBody && cfg.needsBody.has(n.type)) || n.childForFieldName("body");
    if (kind && bodyOk) {
      const name = nameOf(n, src);
      if (name) {
        const sym = { kind, name, node: n, bases: cfg.bases ? cfg.bases(n, src) : [], children: [] };
        (parent ? parent.children : top).push(sym);
        namedChildren(n).forEach((c) => visit(c, sym, null));
        return;
      }
    }
    if (cfg.functions.has(n.type)) {
      const name = nameOf(n, src);
      if (!name) return;
      const receiver = parent ? null : (cfg.receiver && cfg.receiver(n, src)) || recv;
      (parent ? parent.children : top).push({ kind: parent || receiver ? "method" : "function", name, node: n, receiver });
      return;
    }
    const scope = cfg.scopes && cfg.scopes[n.type];
    namedChildren(n).forEach((c) => visit(c, parent, scope ? scope(n, src) : recv));
  };
  visit(root, null, null);
  return attachReceivers(top);
}

/** Put methods declared outside their type (Go receivers, Rust impl, C++ Foo::bar) under that type. */
function attachReceivers(top) {
  const owners = new Map(top.filter((s) => s.children).map((s) => [s.name, s]));
  return top.flatMap((s) => {
    if (!s.receiver) return [s];
    const owner = owners.get(s.receiver);
    if (owner) { owner.children.push(s); return []; }
    return [{ ...s, name: `${s.receiver}.${s.name}` }];
  });
}

/* ---------- One file -> symbols and raw imports ---------- */

/** Give each symbol a stable id: sym:<path>#<Class.method>. A repeated name gets ~2, ~3 in source order. */
function assignSymbols(path, raws) {
  const used = new Map();
  const out = [];
  const add = (raw, parentId, prefix) => {
    const qual = prefix ? `${prefix}.${raw.name}` : raw.name;
    const base = `sym:${path}#${qual}`;
    const n = (used.get(base) || 0) + 1;
    used.set(base, n);
    const id = n > 1 ? `${base}~${n}` : base;
    out.push({ id, kind: raw.kind, name: raw.name, qualifiedName: qual, path, fileId: fileId(path), parentId,
      range: rangeOf(raw.node), ...(raw.bases && raw.bases.length ? { bases: raw.bases } : {}) });
    (raw.children || []).forEach((c) => add(c, id, qual));
  };
  raws.forEach((r) => add(r, fileId(path), ""));
  return out;
}

/** Symbols and unresolved imports of one parsed file. */
function extractFileModel(path, src, root) {
  const lang = langOf(path);
  const imports = lang.imports(root, src).map((imp, i) => ({
    id: `imp:${path}#${i + 1}`, fileId: fileId(path), path, spec: imp.spec, names: imp.names || [],
    kind: imp.kind || null, range: rangeOf(imp.node),
  }));
  return {
    file: { id: fileId(path), path, lang: lang.id, lines: src.split("\n").length, declares: lang.declares ? lang.declares(root, src) : [] },
    symbols: assignSymbols(path, lang.symbols(root, src)),
    imports,
  };
}

/* ---------- Resolution context ---------- */

/** Everything a resolver may look up. `files` are model files (for declared packages and namespaces). */
function makeContext(paths, files = [], goModules = []) {
  const declaredBy = new Map();
  const declaresOf = new Map();
  files.forEach((f) => {
    declaresOf.set(f.path, f.declares);
    f.declares.forEach((ns) => declaredBy.set(ns, [...(declaredBy.get(ns) || []), f.path]));
  });
  return {
    paths, known: new Set(paths), byStem: d3.group(paths, stemOf), byDir: d3.group(paths, dirOf),
    declaredBy, declaresOf, goModules, cache: {},
  };
}

function resolveImport(imp, ctx) {
  const r = langOf(imp.path).resolve(imp, ctx);
  const targets = [...new Set(r.targets)].filter((t) => t !== imp.path);
  return { ...r, targets };
}

/* ---------- Relations ---------- */

function importRelations(imports) {
  return imports.flatMap((imp) => (imp.status === "resolved" ? imp.targets : []).map((t) => ({
    type: "imports", from: imp.fileId, to: fileId(t), confidence: imp.confidence, reason: imp.reason, importId: imp.id,
  })));
}

/** extends edges. Same file: confirmed. A type with that name in an imported file: inferred. */
function extendsRelations(symbols, relations) {
  const typesByFile = d3.group(symbols.filter((s) => s.kind !== "function" && s.kind !== "method"), (s) => s.fileId);
  const importsOf = d3.group(relations.filter((r) => r.type === "imports"), (r) => r.from);
  return symbols.filter((s) => s.bases).flatMap((s) => s.bases.map((base) => {
    const short = base.split(/[.:\\]+/).pop();
    const local = (typesByFile.get(s.fileId) || []).find((c) => c.name === short && c.id !== s.id);
    if (local) return { type: "extends", from: s.id, to: local.id, confidence: "confirmed", reason: "base type defined in same file" };
    const viaImport = (importsOf.get(s.fileId) || []).flatMap((r) => (typesByFile.get(r.to) || [])
      .filter((c) => c.name === short).map((c) => ({ c, r })));
    const sure = viaImport.find(({ c, r }) => r.confidence === "confirmed" && c.parentId === r.to);
    if (sure) return { type: "extends", from: s.id, to: sure.c.id, confidence: "confirmed", reason: "top-level type in a file reached by a confirmed import" };
    if (viaImport.length) return { type: "extends", from: s.id, to: viaImport[0].c.id, confidence: "inferred", reason: "base type name found in an imported file" };
    return { type: "extends", from: s.id, to: null, target: base, confidence: "unresolved", reason: "base type not found in analyzed files" };
  }));
}

/**
 * Methods declared away from their type (Go receivers, Rust impl blocks in another file) -> method_of edges.
 * Go: the type must be in the same package folder, so a match there is confirmed. Elsewhere a name match is inferred.
 */
function methodOfRelations(symbols, files) {
  const langByFile = new Map(files.map((f) => [f.id, f.lang]));
  const types = symbols.filter((s) => s.kind === "struct" || s.kind === "class" || s.kind === "interface" || s.kind === "object");
  const typesByName = d3.group(types, (t) => t.name);
  return symbols.filter((s) => s.kind === "method" && s.parentId === s.fileId && s.name.includes(".")).flatMap((s) => {
    const owner = s.name.split(".")[0];
    const cands = typesByName.get(owner) || [];
    const sameDir = cands.filter((t) => dirOf(t.path) === dirOf(s.path));
    if (langByFile.get(s.fileId) === "go" && sameDir.length) {
      return [{ type: "method_of", from: s.id, to: sameDir[0].id, confidence: "confirmed", reason: "Go receiver type in the same package" }];
    }
    const pick = sameDir[0] || cands[0];
    return pick ? [{ type: "method_of", from: s.id, to: pick.id, confidence: "inferred", reason: "receiver type matched by name" }] : [];
  });
}

/* ---------- Pipeline ---------- */

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => { while (next < items.length) { const k = next++; out[k] = await fn(items[k], k); } };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

const rawUrl = (repo, path) => `https://raw.githubusercontent.com/${repo.full_name}/${repo.commit || "HEAD"}/${path}`;

async function fetchText(repo, path) {
  const res = await fetch(rawUrl(repo, path));
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  return res.text();
}

async function parseFile(parser, repo, path) {
  const src = await fetchText(repo, path);
  parser.setLanguage(await getLanguage(langOf(path).grammar(extOf(path))));
  const tree = parser.parse(src);
  try { return extractFileModel(path, src, tree.rootNode); }
  finally { tree.delete(); }
}

/** Go module paths from go.mod files: [{dir, module}]. */
async function loadGoModules(repo, failed) {
  const mods = repo.files.filter((f) => baseOf(f.path) === "go.mod").slice(0, MAX_GO_MODULES);
  const found = await Promise.all(mods.map(async (f) => {
    try {
      const m = (await fetchText(repo, f.path)).match(/^module\s+(\S+)/m);
      return m ? { dir: dirOf(f.path), module: m[1] } : null;
    } catch (err) { failed.push({ path: f.path, error: err.message }); return null; }
  }));
  return found.filter(Boolean);
}

/** Whole-repo model at repo.commit. Two passes: parse every file, then resolve imports. */
async function buildCodeGraph(repo, onProgress) {
  const { picked, total } = pickCodeFiles(repo.files);
  if (!picked.length) throw new Error(`No supported code files found. Supported: ${supportedExts()}`);
  const parser = await initParser();
  const failed = [];
  let done = 0;
  const parsed = await mapLimit(picked, FETCH_CONCURRENCY, async (f) => {
    try { return await parseFile(parser, repo, f.path); }
    catch (err) { failed.push({ path: f.path, error: err.message }); return null; }
    finally { done += 1; onProgress(done, picked.length); }
  });
  const models = parsed.filter(Boolean);
  const goModules = models.some((m) => m.file.lang === "go") ? await loadGoModules(repo, failed) : [];
  const ctx = makeContext(repo.files.filter(isCodeFile).map((f) => f.path), models.map((m) => m.file), goModules);
  const symbols = models.flatMap((m) => m.symbols);
  const imports = models.flatMap((m) => m.imports.map((imp) => ({ ...imp, ...resolveImport(imp, ctx) })));
  const importRels = importRelations(imports);
  return {
    schema: MODEL_SCHEMA, repo: repo.full_name, commit: repo.commit, total, failed,
    files: models.map((m) => m.file), symbols, imports,
    relations: [...importRels, ...extendsRelations(symbols, importRels), ...methodOfRelations(symbols, models.map((m) => m.file))],
  };
}

/** One file, without a repo pass. Packages declared in other files are not known yet. */
function inspectFile(repo, path, src, root) {
  if (!langOf(path)) return null;
  const model = extractFileModel(path, src, root);
  const ctx = makeContext(repo.files.filter(isCodeFile).map((f) => f.path), [model.file]);
  return { ...model, imports: model.imports.map((imp) => ({ ...imp, ...resolveImport(imp, ctx) })) };
}

window.buildCodeGraph = buildCodeGraph;
window.codeModel = { inspectFile, isCodeFile, langOf, MODEL_SCHEMA };
