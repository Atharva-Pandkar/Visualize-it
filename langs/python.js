/* Python: classes, functions, dict objects, imports and module resolution. */
(() => {
  function imports(root, src) {
    const out = [];
    (function visit(n) {
      if (n.type === "import_statement") {
        namedChildren(n).forEach((c) => {
          const mod = c.type === "aliased_import" ? c.childForFieldName("name") : c;
          if (mod) out.push({ spec: textOf(src, mod), node: n });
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

  function symbolsOf(n, src) {
    const def = n.type === "decorated_definition" ? n.childForFieldName("definition") : n;
    if (!def) return [];
    const name = def.childForFieldName("name");
    if (def.type === "function_definition" && name) return [{ kind: "function", name: textOf(src, name), node: n }];
    if (def.type === "class_definition" && name) {
      const body = def.childForFieldName("body");
      const sup = def.childForFieldName("superclasses");
      const children = body ? namedChildren(body).flatMap((m) => {
        const f = m.type === "decorated_definition" ? m.childForFieldName("definition") : m;
        const fname = f && f.type === "function_definition" ? f.childForFieldName("name") : null;
        return fname ? [{ kind: "method", name: textOf(src, fname), node: m }] : [];
      }) : [];
      const bases = sup ? namedChildren(sup).filter((c) => c.type !== "keyword_argument").map((c) => textOf(src, c)) : [];
      return [{ kind: "class", name: textOf(src, name), node: n, bases, children }];
    }
    if (def.type === "expression_statement") {
      const a = def.namedChild(0);
      const left = a && a.type === "assignment" ? a.childForFieldName("left") : null;
      const right = a && a.type === "assignment" ? a.childForFieldName("right") : null;
      if (left && right && left.type === "identifier" && right.type === "dictionary") return [{ kind: "object", name: textOf(src, left), node: n }];
    }
    return [];
  }

  /** "a/b/c" (also any shorter tail of a path) -> the shallowest .py file for it. */
  function moduleIndex(ctx) {
    if (ctx.cache.pyModules) return ctx.cache.pyModules;
    const index = new Map();
    ctx.paths.filter((p) => p.endsWith(".py")).forEach((p) => {
      const parts = p.slice(0, -3).replace(/\/__init__$/, "").split("/");
      parts.forEach((_, i) => {
        const key = parts.slice(i).join("/");
        const prev = index.get(key);
        if (!prev || prev.depth > i) index.set(key, { path: p, depth: i });
      });
    });
    ctx.cache.pyModules = index;
    return index;
  }

  function resolveModule(spec, dir, ctx) {
    const dots = spec.match(/^\.*/)[0].length;
    const rest = spec.slice(dots).replace(/\./g, "/");
    if (dots) {
      const base = joinPath(dir, `${"../".repeat(dots - 1)}${rest}`);
      const found = [`${base}.py`, `${base}/__init__.py`].find((c) => ctx.known.has(c));
      return found ? resolved([found], "confirmed", "relative module path") : unresolved("relative module not found in repo");
    }
    const mod = moduleIndex(ctx).get(rest);
    if (mod && mod.depth === 0) return resolved([mod.path], "confirmed", "module path from repo root");
    if (mod) return resolved([mod.path], "inferred", "module matched by path suffix (source root guessed)");
    return external(spec.split(".")[0], "not in repo: standard library or third-party package");
  }

  /** `from pkg import name`: pkg resolves, and each name that is itself a module adds a target. */
  function resolve(imp, ctx) {
    const dir = dirOf(imp.path);
    const base = resolveModule(imp.spec, dir, ctx);
    const subs = imp.names.map((nm) => resolveModule(imp.spec.endsWith(".") ? imp.spec + nm : `${imp.spec}.${nm}`, dir, ctx))
      .filter((s) => s.status === "resolved");
    if (!subs.length) return base;
    const all = base.status === "resolved" ? [base, ...subs] : subs;
    const confidence = all.every((s) => s.confidence === "confirmed") ? "confirmed" : "inferred";
    return resolved(all.flatMap((s) => s.targets), confidence, all[0].reason);
  }

  registerLang({
    id: "python", exts: ["py"], grammar: () => "python",
    symbols: (root, src) => namedChildren(root).flatMap((n) => symbolsOf(n, src)), imports, resolve,
  });
})();
