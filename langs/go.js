/* Go: structs, interfaces, functions, methods (attached by receiver); imports resolved through go.mod. */
(() => {
  const FUNCTIONS = new Set(["function_declaration", "method_declaration", "method_spec", "method_elem"]);
  const TYPE_KIND = { struct_type: "struct", interface_type: "interface" };

  const typeKind = (n) => {
    const t = n.childForFieldName("type");
    return t ? TYPE_KIND[t.type] || null : null;
  };

  /** "(s *Server[T])" -> "Server" */
  function receiver(n, src) {
    const r = n.type === "method_declaration" ? n.childForFieldName("receiver") : null;
    if (!r) return null;
    return textOf(src, r).replace(/[()]/g, "").trim().split(/\s+/).pop().replace(/^\*/, "").replace(/\[.*$/, "") || null;
  }

  function imports(root, src) {
    const out = [];
    (function visit(n) {
      if (n.type === "import_spec") {
        const p = n.childForFieldName("path");
        if (p) out.push({ spec: stringValue(src, p), node: n });
        return;
      }
      if (n.type === "function_declaration" || n.type === "method_declaration") return;
      namedChildren(n).forEach(visit);
    })(root);
    return out;
  }

  const goFiles = (ctx, dir) => (ctx.byDir.get(dir) || []).filter((p) => p.endsWith(".go") && !p.endsWith("_test.go"));

  /** Go imports a package, which is a folder. Every non-test .go file in it is a target. */
  function resolve(imp, ctx) {
    const { spec } = imp;
    const mods = [...ctx.goModules].sort((a, b) => b.module.length - a.module.length);
    const mod = mods.find((m) => spec === m.module || spec.startsWith(`${m.module}/`));
    if (mod) {
      const files = goFiles(ctx, joinPath(mod.dir, spec.slice(mod.module.length + 1)));
      return files.length ? resolved(files, "confirmed", `module path from go.mod (${mod.module})`) : unresolved("package folder from go.mod not found");
    }
    const dirs = [...ctx.byDir.keys()].filter((d) => d && (spec === d || spec.endsWith(`/${d}`)))
      .sort((a, b) => b.length - a.length);
    const dir = dirs.find((d) => goFiles(ctx, d).length);
    if (dir) return resolved(goFiles(ctx, dir), "inferred", "import path ends with a repo folder (go.mod not read)");
    const parts = spec.split("/");
    return external(parts[0].includes(".") ? parts.slice(0, 3).join("/") : spec, parts[0].includes(".") ? "module outside this repo" : "standard library");
  }

  registerLang({
    id: "go", exts: ["go"], grammar: () => "go", imports, resolve,
    symbols: (root, src) => walkSymbols(root, src, { containers: { type_spec: typeKind }, functions: FUNCTIONS, receiver }),
  });
})();
