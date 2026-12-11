/* Lossless Syntax Tree core. No DOM and no network: the browser (lst.js) and the MCP server
   (mcp/) share it. Every gap between tokens becomes a trivia leaf, so the tree keeps every
   character and prints back to the identical source. */
(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.lstCore = api;
})(typeof self !== "undefined" ? self : this, () => {
  const MAX_BYTES = 150000;
  const GRAMMARS = {
    js: "javascript", jsx: "javascript", mjs: "javascript", cjs: "javascript", ts: "typescript", tsx: "tsx",
    py: "python", go: "go", rs: "rust", java: "java", c: "c", h: "c", cpp: "cpp", cc: "cpp", hpp: "cpp",
    rb: "ruby", css: "css", html: "html", json: "json", sh: "bash", php: "php", cs: "c_sharp",
  };

  function extOf(name) {
    const i = name.lastIndexOf(".");
    return i > 0 ? name.slice(i + 1).toLowerCase() : "";
  }

  const grammarFor = (path) => GRAMMARS[extOf(path)] || null;

  /** Build a lossless tree from a tree-sitter root node. Returns the tree and counts. */
  function buildLst(rootNode, source) {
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
    const [tree] = walk(rootNode);
    const tail = gapLeaf(source.length);
    const full = tail ? { ...tree, children: [...(tree.children || []), tail] } : tree;
    return { tree: full, stats };
  }

  function printLst(n) { return n.children ? n.children.map(printLst).join("") : n.text; }

  /** First offset where two strings differ, or -1 when they are identical. */
  function firstDiff(a, b) {
    const len = Math.max(a.length, b.length);
    for (let i = 0; i < len; i += 1) if (a[i] !== b[i]) return i;
    return -1;
  }

  return { MAX_BYTES, GRAMMARS, extOf, grammarFor, buildLst, printLst, firstDiff };
});
