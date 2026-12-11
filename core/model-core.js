/* Code model core. No DOM and no network: the browser (extract.js) and the MCP server share it.
   From one parsed file it builds:
   - symbols: stable id, kind, name, file path, source range, parent id (file or class)
   - imports: every import statement, also the unresolved ones, with its status
   - relations: imports and extends edges, each "confirmed" or "inferred" with a reason */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory(require("./lst-core.js"));
  else root.modelCore = factory(root.lstCore);
})(typeof self !== "undefined" ? self : this, ({ extOf }) => {
const MODEL_SCHEMA = 1;
const CODE_EXT = new Set(["js", "jsx", "mjs", "cjs", "ts", "tsx", "py"]);
const SKIP_DIR = /(^|\/)(node_modules|dist|build|out|vendor|\.next|coverage|__pycache__|site-packages)\//;
const SKIP_FILE = /\.(min\.js|d\.ts)$/;
const TEST_PATH = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.\w+$/;
const MAX_GRAPH_FILES = 250;
const MAX_GRAPH_BYTES = 150000;
const JS_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
const JS_FN_VALUES = new Set(["arrow_function", "function", "function_expression", "generator_function"]);
const JS_METHODS = new Set(["method_definition", "method_signature", "abstract_method_signature"]);
const JS_FIELDS = new Set(["field_definition", "public_field_definition"]);

const isCodeFile = (f) => CODE_EXT.has(extOf(f.path)) && !SKIP_DIR.test(f.path) && !SKIP_FILE.test(f.path);

/** Map from key to the items with that key, in input order. */
function groupBy(items, keyOf) {
  const out = new Map();
  for (const item of items) {
    const k = keyOf(item);
    if (!out.has(k)) out.set(k, []);
    out.get(k).push(item);
  }
  return out;
}

/** Code files to analyze: source first, tests last, capped so the browser stays fast. */
function pickCodeFiles(files) {
  const code = files.filter((f) => isCodeFile(f) && f.size <= MAX_GRAPH_BYTES);
  const sorted = [...code.filter((f) => !TEST_PATH.test(f.path)), ...code.filter((f) => TEST_PATH.test(f.path))];
  return { picked: sorted.slice(0, MAX_GRAPH_FILES), total: code.length };
}

const textOf = (src, n) => src.slice(n.startIndex, n.endIndex);
const stringValue = (src, n) => src.slice(n.startIndex + 1, n.endIndex - 1);
const namedChildren = (n) => Array.from({ length: n.namedChildCount }, (_, i) => n.namedChild(i));
const fileId = (path) => `file:${path}`;

/** Source range: character offsets plus 1-based line and column. */
function rangeOf(n) {
  return {
    start: n.startIndex, end: n.endIndex,
    startLine: n.startPosition.row + 1, startCol: n.startPosition.column + 1,
    endLine: n.endPosition.row + 1, endCol: n.endPosition.column + 1,
  };
}

/* ---------- JavaScript / TypeScript ---------- */

function jsImports(root, src) {
  const out = [];
  (function visit(n) {
    if (n.type === "import_statement" || n.type === "export_statement") {
      const s = n.childForFieldName("source");
      if (s) out.push({ spec: stringValue(src, s), node: n, names: [] });
    } else if (n.type === "call_expression") {
      const fn = n.childForFieldName("function");
      const args = n.childForFieldName("arguments");
      const first = args && args.namedChildCount ? args.namedChild(0) : null;
      const isLoader = fn && (fn.type === "import" || textOf(src, fn) === "require");
      if (isLoader && first && first.type === "string") out.push({ spec: stringValue(src, first), node: n, names: [] });
    }
    namedChildren(n).forEach(visit);
  })(root);
  return out;
}

function jsClass(n, src, fallbackName, rangeNode) {
  const nameNode = n.childForFieldName("name");
  const body = n.childForFieldName("body");
  const heritage = namedChildren(n).find((c) => c.type === "class_heritage");
  const ext = heritage ? (textOf(src, heritage).match(/extends\s+([\w.$]+)/) || [])[1] : undefined;
  const children = body ? namedChildren(body).flatMap((m) => {
    const name = m.childForFieldName("name") || m.childForFieldName("property");
    const value = m.childForFieldName("value");
    const isMethod = JS_METHODS.has(m.type) || (JS_FIELDS.has(m.type) && value && JS_FN_VALUES.has(value.type));
    return isMethod && name ? [{ kind: "method", name: textOf(src, name), node: m }] : [];
  }) : [];
  return { kind: "class", name: nameNode ? textOf(src, nameNode) : fallbackName, node: rangeNode || n, bases: ext ? [ext] : [], children };
}

function jsSymbolsOf(n, src) {
  const name = n.childForFieldName("name");
  const simple = (kind) => (name ? [{ kind, name: textOf(src, name), node: n }] : []);
  switch (n.type) {
    case "class_declaration": case "abstract_class_declaration": case "class":
      return [jsClass(n, src, "default")];
    case "function_declaration": case "generator_function_declaration": return simple("function");
    case "interface_declaration": return simple("interface");
    case "enum_declaration": return simple("object");
    case "lexical_declaration": case "variable_declaration":
      return namedChildren(n).filter((d) => d.type === "variable_declarator").flatMap((d) => {
        const id = d.childForFieldName("name");
        const value = d.childForFieldName("value");
        if (!id || !value || id.type !== "identifier") return [];
        if (value.type === "class") return [jsClass(value, src, textOf(src, id), d)];
        if (JS_FN_VALUES.has(value.type)) return [{ kind: "function", name: textOf(src, id), node: d }];
        if (value.type === "object") return [{ kind: "object", name: textOf(src, id), node: d }];
        return [];
      });
    case "export_statement": {
      const inner = n.childForFieldName("declaration") || n.childForFieldName("value");
      return inner ? jsSymbolsOf(inner, src) : [];
    }
    default: return [];
  }
}

/* ---------- Python ---------- */

function pyImports(root, src) {
  const out = [];
  (function visit(n) {
    if (n.type === "import_statement") {
      namedChildren(n).forEach((c) => {
        const mod = c.type === "aliased_import" ? c.childForFieldName("name") : c;
        if (mod) out.push({ spec: textOf(src, mod), node: n, names: [] });
      });
    } else if (n.type === "import_from_statement") {
      const mod = n.childForFieldName("module_name");
      if (mod) {
        const names = namedChildren(n).filter((c) => c.id !== mod.id && (c.type === "dotted_name" || c.type === "aliased_import"))
          .map((c) => (c.type === "aliased_import" ? c.childForFieldName("name") : c)).filter(Boolean).map((c) => textOf(src, c));
        out.push({ spec: textOf(src, mod), node: n, names });
      }
    }
    namedChildren(n).forEach(visit);
  })(root);
  return out;
}

function pyBases(src, sup) {
  if (!sup) return [];
  return namedChildren(sup).filter((c) => c.type !== "keyword_argument").map((c) => textOf(src, c));
}

function pySymbolsOf(n, src) {
  const def = n.type === "decorated_definition" ? n.childForFieldName("definition") : n;
  if (!def) return [];
  const name = def.childForFieldName("name");
  if (def.type === "function_definition" && name) return [{ kind: "function", name: textOf(src, name), node: n }];
  if (def.type === "class_definition" && name) {
    const body = def.childForFieldName("body");
    const children = body ? namedChildren(body).flatMap((m) => {
      const f = m.type === "decorated_definition" ? m.childForFieldName("definition") : m;
      const fname = f && f.type === "function_definition" ? f.childForFieldName("name") : null;
      return fname ? [{ kind: "method", name: textOf(src, fname), node: m }] : [];
    }) : [];
    return [{ kind: "class", name: textOf(src, name), node: n, bases: pyBases(src, def.childForFieldName("superclasses")), children }];
  }
  if (def.type === "expression_statement") {
    const a = def.namedChild(0);
    const left = a && a.type === "assignment" ? a.childForFieldName("left") : null;
    const right = a && a.type === "assignment" ? a.childForFieldName("right") : null;
    if (left && right && left.type === "identifier" && right.type === "dictionary") return [{ kind: "object", name: textOf(src, left), node: n }];
  }
  return [];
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

/** Symbols and imports of one parsed file. `resolve` comes from makeResolver(). */
function extractFileModel(path, src, root, resolve) {
  const lang = extOf(path) === "py" ? "py" : "js";
  const raws = namedChildren(root).flatMap((n) => (lang === "py" ? pySymbolsOf(n, src) : jsSymbolsOf(n, src)));
  const rawImports = lang === "py" ? pyImports(root, src) : jsImports(root, src);
  const imports = rawImports.map((imp, i) => {
    const r = resolve(path, imp.spec, lang);
    const subTargets = lang === "py" ? imp.names.map((nm) => resolve(path, imp.spec.endsWith(".") ? imp.spec + nm : `${imp.spec}.${nm}`, lang))
      .filter((s) => s.target && s.target !== r.target) : [];
    return { id: `imp:${path}#${i + 1}`, fileId: fileId(path), path, spec: imp.spec, names: imp.names, range: rangeOf(imp.node), ...r,
      ...(subTargets.length ? { subTargets } : {}) };
  });
  return {
    file: { id: fileId(path), path, lang, lines: src.split("\n").length },
    symbols: assignSymbols(path, raws),
    imports,
  };
}

/* ---------- Import resolution ---------- */

function joinPath(dir, spec) {
  const parts = dir ? dir.split("/") : [];
  for (const p of spec.split("/")) {
    if (p === "..") parts.pop();
    else if (p && p !== ".") parts.push(p);
  }
  return parts.join("/");
}

/**
 * Resolver over every code path in the repo. Result fields:
 * status: "resolved" | "external" | "unresolved"; target (path); confidence: "confirmed" | "inferred"; reason; package.
 */
function makeResolver(paths) {
  const known = new Set(paths);
  const pyModules = new Map();
  for (const p of paths.filter((x) => x.endsWith(".py"))) {
    const parts = p.slice(0, -3).replace(/\/__init__$/, "").split("/");
    parts.forEach((_, i) => {
      const key = parts.slice(i).join("/");
      const prev = pyModules.get(key);
      if (!prev || prev.depth > i) pyModules.set(key, { path: p, depth: i });
    });
  }
  const tryJs = (base) => {
    const stem = base.replace(/\.(m|c)?jsx?$/, "");
    return [base, ...JS_EXTS.map((e) => stem + e), ...JS_EXTS.map((e) => `${base}/index${e}`)].find((c) => known.has(c));
  };
  const jsPackage = (spec) => (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);
  const hit = (target, confidence, reason) => ({ status: "resolved", target, confidence, reason });
  const miss = (reason) => ({ status: "unresolved", reason });

  function resolvePy(dir, spec) {
    const dots = spec.match(/^\.*/)[0].length;
    const rest = spec.slice(dots).replace(/\./g, "/");
    if (dots) {
      const base = joinPath(dir, `${"../".repeat(dots - 1)}${rest}`);
      const found = [`${base}.py`, `${base}/__init__.py`].find((c) => known.has(c));
      return found ? hit(found, "confirmed", "relative module path") : miss("relative module not found in repo");
    }
    const mod = pyModules.get(rest);
    if (mod && mod.depth === 0) return hit(mod.path, "confirmed", "module path from repo root");
    if (mod) return hit(mod.path, "inferred", "module matched by path suffix (source root guessed)");
    return { status: "external", package: spec.split(".")[0], reason: "not in repo: standard library or third-party package" };
  }

  return function resolve(from, spec, lang) {
    const dir = from.includes("/") ? from.slice(0, from.lastIndexOf("/")) : "";
    if (lang === "py") return resolvePy(dir, spec);
    if (spec.startsWith(".")) {
      const found = tryJs(joinPath(dir, spec));
      return found ? hit(found, "confirmed", "relative path") : miss("relative path not found in repo");
    }
    if (/^[@~]\//.test(spec)) {
      const found = tryJs(`src/${spec.slice(2)}`) || tryJs(spec.slice(2));
      return found ? hit(found, "inferred", `alias ${spec.slice(0, 2)} assumed to mean src/ or repo root`) : miss("path alias not found in repo");
    }
    if (spec.startsWith("/")) {
      const found = tryJs(spec.slice(1));
      return found ? hit(found, "inferred", "root-relative path") : miss("root-relative path not found in repo");
    }
    const local = tryJs(spec) || tryJs(`src/${spec}`);
    if (local) return hit(local, "inferred", "bare import matched a repo path (baseUrl guessed)");
    return { status: "external", package: jsPackage(spec), reason: "package import" };
  };
}

/* ---------- Relations ---------- */

function importRelations(imports) {
  return imports.flatMap((imp) => [imp, ...(imp.subTargets || [])]
    .filter((r) => r.status === "resolved" && r.target !== imp.path)
    .map((r) => ({ type: "imports", from: imp.fileId, to: fileId(r.target), confidence: r.confidence, reason: r.reason, importId: imp.id })));
}

/** extends edges. Same file: confirmed. A class with that name in an imported file: inferred. */
function extendsRelations(symbols, relations) {
  const classesByFile = groupBy(symbols.filter((s) => s.kind === "class"), (s) => s.fileId);
  const importsOf = groupBy(relations.filter((r) => r.type === "imports"), (r) => r.from);
  return symbols.filter((s) => s.bases).flatMap((s) => s.bases.map((base) => {
    const short = base.split(".").pop();
    const local = (classesByFile.get(s.fileId) || []).find((c) => c.name === short && c.id !== s.id);
    if (local) return { type: "extends", from: s.id, to: local.id, confidence: "confirmed", reason: "base class defined in same file" };
    const imported = (importsOf.get(s.fileId) || []).flatMap((r) => classesByFile.get(r.to) || []).find((c) => c.name === short);
    if (imported) return { type: "extends", from: s.id, to: imported.id, confidence: "inferred", reason: "base class name found in an imported file" };
    return { type: "extends", from: s.id, to: null, target: base, confidence: "unresolved", reason: "base class not found in analyzed files" };
  }));
}


/** Whole-repo model from the per-file models. Same shape as the Supabase `graph` column. */
function assembleGraph({ repo, commit, total, failed, models }) {
  const symbols = models.flatMap((m) => m.symbols);
  const imports = models.flatMap((m) => m.imports);
  const importRels = importRelations(imports);
  return {
    schema: MODEL_SCHEMA, repo, commit, total, failed,
    files: models.map((m) => m.file), symbols, imports,
    relations: [...importRels, ...extendsRelations(symbols, importRels)],
  };
}

return { MODEL_SCHEMA, isCodeFile, pickCodeFiles, groupBy, extractFileModel, makeResolver, assembleGraph };
});
