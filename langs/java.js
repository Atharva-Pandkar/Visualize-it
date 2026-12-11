/* Java: classes, interfaces, enums, records, methods; imports resolved through package declarations. */
(() => {
  const CONTAINERS = {
    class_declaration: "class", interface_declaration: "interface", enum_declaration: "object",
    record_declaration: "class", annotation_type_declaration: "interface",
  };
  const FUNCTIONS = new Set(["method_declaration", "constructor_declaration", "compact_constructor_declaration"]);

  function bases(n, src) {
    const sup = n.childForFieldName("superclass");
    const ifs = n.childForFieldName("interfaces");
    const ext = namedChildren(n).find((c) => c.type === "extends_interfaces");
    return [
      ...(sup ? splitBases(textOf(src, sup), "extends") : []),
      ...(ifs ? splitBases(textOf(src, ifs), "implements") : []),
      ...(ext ? splitBases(textOf(src, ext), "extends") : []),
    ];
  }

  function imports(root, src) {
    return namedChildren(root).filter((n) => n.type === "import_declaration").map((n) => {
      const text = textOf(src, n).replace(/^import\s+/, "").replace(/;\s*$/, "").trim();
      const isStatic = /^static\s/.test(text);
      return { spec: text.replace(/^static\s+/, "").replace(/\s+/g, ""), node: n, kind: isStatic ? "static" : null };
    });
  }

  function declares(root, src) {
    const pkg = namedChildren(root).find((n) => n.type === "package_declaration");
    return pkg ? [textOf(src, pkg).replace(/^package\s+/, "").replace(/;\s*$/, "").trim()] : [];
  }

  /** Not found: unresolved if the repo declares this package (or a package inside it), external otherwise. */
  function outside(pkg, ctx) {
    const ours = [...ctx.declaredBy.keys()].some((ns) => ns === pkg || ns.startsWith(`${pkg}.`));
    return ours ? unresolved("package is in this repo, but the class is not in the analyzed files") : external(pkg, "package outside this repo");
  }

  function resolveWildcard(pkg, ctx) {
    const declared = (ctx.declaredBy.get(pkg) || []).filter((p) => p.endsWith(".java"));
    if (declared.length) return resolved(declared, "inferred", "wildcard import: every analyzed file in that package");
    const dir = pkg.replace(/\./g, "/");
    const byPath = ctx.paths.filter((p) => p.endsWith(".java") && (dirOf(p) === dir || dirOf(p).endsWith(`/${dir}`)));
    return byPath.length ? resolved(byPath, "inferred", "wildcard import: folder matches package path") : outside(pkg, ctx);
  }

  /** a.b.C -> the file C.java that declares package a.b. Static imports end in a member, so try shorter names. */
  function resolve(imp, ctx) {
    const parts = imp.spec.split(".");
    if (parts[parts.length - 1] === "*") return resolveWildcard(parts.slice(0, -1).join("."), ctx);
    for (let k = parts.length; k >= 2; k -= 1) {
      const cls = parts[k - 1];
      const pkg = parts.slice(0, k - 1).join(".");
      const cands = (ctx.byStem.get(cls) || []).filter((p) => p.endsWith(".java"));
      const declared = cands.filter((p) => (ctx.declaresOf.get(p) || []).includes(pkg));
      if (declared.length) return resolved(declared, "confirmed", "file name and package declaration match");
      const suffix = `${parts.slice(0, k).join("/")}.java`;
      const byPath = cands.filter((p) => p === suffix || p.endsWith(`/${suffix}`));
      if (byPath.length) return resolved(byPath, "inferred", "file path matches package (package declaration not checked)");
    }
    return outside(parts.slice(0, -1).join("."), ctx);
  }

  registerLang({
    id: "java", exts: ["java"], grammar: () => "java", imports, declares, resolve,
    symbols: (root, src) => walkSymbols(root, src, { containers: CONTAINERS, functions: FUNCTIONS, bases }),
  });
})();
