/* Rust: structs, enums, traits, modules, functions, impl methods; use and mod resolved through the module tree. */
(() => {
  const CONTAINERS = { struct_item: "struct", union_item: "struct", enum_item: "object", trait_item: "interface", mod_item: "module" };
  const FUNCTIONS = new Set(["function_item", "function_signature_item"]);
  const ROOT_FILES = new Set(["mod.rs", "lib.rs", "main.rs"]);

  /** impl<T> Trait for Type<T> -> "Type" */
  const implType = (n, src) => {
    const t = n.childForFieldName("type");
    return t ? textOf(src, t).replace(/<.*$/s, "").split("::").pop().trim() : null;
  };

  function imports(root, src) {
    const out = [];
    (function visit(n) {
      if (n.type === "use_declaration") {
        const arg = n.childForFieldName("argument");
        if (arg) {
          const text = textOf(src, arg).replace(/\s+/g, "");
          const brace = text.indexOf("{");
          const spec = (brace >= 0 ? text.slice(0, brace) : text).replace(/::$/, "").replace(/as\w+$/, "");
          const names = brace >= 0 ? text.slice(brace + 1, text.lastIndexOf("}")).split(",")
            .map((x) => x.split("::")[0].replace(/as\w+$/, "")).filter((x) => x && x !== "self" && x !== "*") : [];
          out.push({ spec, node: n, names });
        }
      } else if (n.type === "mod_item" && !n.childForFieldName("body")) {
        const name = n.childForFieldName("name");
        if (name) out.push({ spec: textOf(src, name), node: n, kind: "mod" });
      }
      if (n.type !== "function_item") namedChildren(n).forEach(visit);
    })(root);
    return out;
  }

  /** Files that start a crate: lib.rs, main.rs, and each file in tests/, examples/, benches/ or src/bin/. */
  const isCrateRoot = (path) => baseOf(path) === "lib.rs" || baseOf(path) === "main.rs"
    || /(^|\/)(tests|examples|benches|src\/bin)\/[^/]+\.rs$/.test(path);
  /** Folder that holds the child modules of this file's module. */
  const moduleDir = (path) => (ROOT_FILES.has(baseOf(path)) || isCrateRoot(path) ? dirOf(path) : joinPath(dirOf(path), stemOf(path)));
  const modFile = (ctx, dir, name) => [joinPath(dir, `${name}.rs`), joinPath(dir, `${name}/mod.rs`)].find((c) => ctx.known.has(c));

  /** Nearest folder at or above the file that holds lib.rs or main.rs. */
  function crateRoot(ctx, path) {
    if (isCrateRoot(path)) return { dir: dirOf(path), file: path };
    let dir = dirOf(path);
    for (;;) {
      const root = ["lib.rs", "main.rs"].map((f) => joinPath(dir, f)).find((c) => ctx.known.has(c));
      if (root) return { dir, file: root };
      if (!dir) return null;
      dir = dirOf(dir);
    }
  }

  /** Walk module names from `dir`. The longest prefix that is a file wins; the rest are items in it. */
  function walkModules(ctx, dir, segs, fallbackFile, reason) {
    for (let k = segs.length; k >= 1; k -= 1) {
      const f = modFile(ctx, joinPath(dir, segs.slice(0, k - 1).join("/")), segs[k - 1]);
      if (f) return resolved([f], "confirmed", reason);
    }
    return fallbackFile ? resolved([fallbackFile], "confirmed", `${reason} (item in that module)`) : unresolved("module not found in repo");
  }

  function resolvePath(spec, imp, ctx) {
    const segs = spec.split("::").filter(Boolean);
    const first = segs[0];
    if (first === "crate") {
      const root = crateRoot(ctx, imp.path);
      return root ? walkModules(ctx, root.dir, segs.slice(1), root.file, "path from crate root") : unresolved("crate root (lib.rs or main.rs) not found");
    }
    if (first === "self") return walkModules(ctx, moduleDir(imp.path), segs.slice(1), imp.path, "path from this module");
    if (first === "super") {
      let dir = moduleDir(imp.path);
      let i = 0;
      while (segs[i] === "super") { dir = dirOf(dir); i += 1; }
      const parentFile = [`${dir}.rs`, `${dir}/mod.rs`, `${dir}/lib.rs`, `${dir}/main.rs`].map((c) => joinPath("", c)).find((c) => ctx.known.has(c));
      return walkModules(ctx, dir, segs.slice(i), parentFile, "path from parent module");
    }
    const root = crateRoot(ctx, imp.path);
    const local = root && modFile(ctx, root.dir, first);
    if (local) return walkModules(ctx, root.dir, segs, null, "module name found at crate root (2018 path guessed)");
    return external(first, "crate outside this repo or standard library");
  }

  function resolve(imp, ctx) {
    if (imp.kind === "mod") {
      const f = modFile(ctx, moduleDir(imp.path), imp.spec);
      return f ? resolved([f], "confirmed", "mod declaration") : unresolved("module file not found");
    }
    const base = resolvePath(imp.spec, imp, ctx);
    const subs = imp.names.map((nm) => resolvePath(`${imp.spec}::${nm}`, imp, ctx)).filter((s) => s.status === "resolved");
    if (!subs.length) return base;
    const all = base.status === "resolved" ? [base, ...subs] : subs;
    return resolved(all.flatMap((s) => s.targets), all.every((s) => s.confidence === "confirmed") ? "confirmed" : "inferred", all[0].reason);
  }

  registerLang({
    id: "rust", exts: ["rs"], grammar: () => "rust", imports, resolve,
    symbols: (root, src) => walkSymbols(root, src, {
      containers: CONTAINERS, functions: FUNCTIONS, needsBody: new Set(["mod_item"]), scopes: { impl_item: implType },
    }),
  });
})();
