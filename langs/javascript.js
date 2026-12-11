/* JavaScript and TypeScript: classes, functions, objects, imports and path resolution. */
(() => {
  const JS_EXTS = [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"];
  const FN_VALUES = new Set(["arrow_function", "function", "function_expression", "generator_function"]);
  const METHODS = new Set(["method_definition", "method_signature", "abstract_method_signature"]);
  const FIELDS = new Set(["field_definition", "public_field_definition"]);

  function imports(root, src) {
    const out = [];
    (function visit(n) {
      if (n.type === "import_statement" || n.type === "export_statement") {
        const s = n.childForFieldName("source");
        if (s) out.push({ spec: stringValue(src, s), node: n });
      } else if (n.type === "call_expression") {
        const fn = n.childForFieldName("function");
        const args = n.childForFieldName("arguments");
        const first = args && args.namedChildCount ? args.namedChild(0) : null;
        const isLoader = fn && (fn.type === "import" || textOf(src, fn) === "require");
        if (isLoader && first && first.type === "string") out.push({ spec: stringValue(src, first), node: n });
      }
      namedChildren(n).forEach(visit);
    })(root);
    return out;
  }

  function classOf(n, src, fallbackName, rangeNode) {
    const nameNode = n.childForFieldName("name");
    const body = n.childForFieldName("body");
    const heritage = namedChildren(n).find((c) => c.type === "class_heritage");
    const children = body ? namedChildren(body).flatMap((m) => {
      const name = m.childForFieldName("name") || m.childForFieldName("property");
      const value = m.childForFieldName("value");
      const isMethod = METHODS.has(m.type) || (FIELDS.has(m.type) && value && FN_VALUES.has(value.type));
      return isMethod && name ? [{ kind: "method", name: textOf(src, name), node: m }] : [];
    }) : [];
    return { kind: "class", name: nameNode ? textOf(src, nameNode) : fallbackName, node: rangeNode || n,
      bases: heritage ? splitBases(textOf(src, heritage), "extends", "implements") : [], children };
  }

  function symbolsOf(n, src) {
    const name = n.childForFieldName("name");
    const simple = (kind) => (name ? [{ kind, name: textOf(src, name), node: n }] : []);
    switch (n.type) {
      case "class_declaration": case "abstract_class_declaration": case "class": return [classOf(n, src, "default")];
      case "function_declaration": case "generator_function_declaration": return simple("function");
      case "interface_declaration": return simple("interface");
      case "enum_declaration": return simple("object");
      case "lexical_declaration": case "variable_declaration":
        return namedChildren(n).filter((d) => d.type === "variable_declarator").flatMap((d) => {
          const id = d.childForFieldName("name");
          const value = d.childForFieldName("value");
          if (!id || !value || id.type !== "identifier") return [];
          if (value.type === "class") return [classOf(value, src, textOf(src, id), d)];
          if (FN_VALUES.has(value.type)) return [{ kind: "function", name: textOf(src, id), node: d }];
          if (value.type === "object") return [{ kind: "object", name: textOf(src, id), node: d }];
          return [];
        });
      case "export_statement": {
        const inner = n.childForFieldName("declaration") || n.childForFieldName("value");
        return inner ? symbolsOf(inner, src) : [];
      }
      default: return [];
    }
  }

  function tryPath(ctx, base) {
    const stem = base.replace(/\.(m|c)?jsx?$/, "");
    return [base, ...JS_EXTS.map((e) => stem + e), ...JS_EXTS.map((e) => `${base}/index${e}`)].find((c) => ctx.known.has(c));
  }

  const packageOf = (spec) => (spec.startsWith("@") ? spec.split("/").slice(0, 2).join("/") : spec.split("/")[0]);

  function resolve(imp, ctx) {
    const { spec } = imp;
    const dir = dirOf(imp.path);
    if (spec.startsWith(".")) {
      const found = tryPath(ctx, joinPath(dir, spec));
      return found ? resolved([found], "confirmed", "relative path") : unresolved("relative path not found in repo");
    }
    if (/^[@~]\//.test(spec)) {
      const found = tryPath(ctx, `src/${spec.slice(2)}`) || tryPath(ctx, spec.slice(2));
      return found ? resolved([found], "inferred", `alias ${spec.slice(0, 2)} assumed to mean src/ or repo root`) : unresolved("path alias not found in repo");
    }
    if (spec.startsWith("/")) {
      const found = tryPath(ctx, spec.slice(1));
      return found ? resolved([found], "inferred", "root-relative path") : unresolved("root-relative path not found in repo");
    }
    const local = tryPath(ctx, spec) || tryPath(ctx, `src/${spec}`);
    if (local) return resolved([local], "inferred", "bare import matched a repo path (baseUrl guessed)");
    return external(packageOf(spec), "package import");
  }

  registerLang({
    id: "javascript", exts: ["js", "jsx", "mjs", "cjs", "ts", "tsx"], grammar: (ext) => GRAMMARS[ext],
    symbols: (root, src) => namedChildren(root).flatMap((n) => symbolsOf(n, src)), imports, resolve,
  });
})();
