import { test } from "node:test";
import assert from "node:assert/strict";
import lstCore from "../../core/lst-core.js";
import modelCore from "../../core/model-core.js";
import layersCore from "../../core/layers-core.js";
import { parse } from "../src/parser.js";
import { parseRepoRef } from "../src/github.js";
import { lineStarts, lineColOf, offsetOf, pathTo, prune } from "../src/lst-query.js";
import { FILES } from "./fixture.js";

test("parseRepoRef accepts owner/repo, @ref and GitHub URLs", () => {
  assert.deepEqual(parseRepoRef("a/b"), { owner: "a", repo: "b", ref: null });
  assert.deepEqual(parseRepoRef("a/b@main"), { owner: "a", repo: "b", ref: "main" });
  assert.deepEqual(parseRepoRef("https://github.com/a/b.git"), { owner: "a", repo: "b", ref: null });
  assert.deepEqual(parseRepoRef("https://github.com/a/b/tree/feat/x"), { owner: "a", repo: "b", ref: "feat/x" });
});

test("parseRepoRef rejects text that is not a repo", () => {
  assert.throws(() => parseRepoRef("not a repo"), /not valid/);
  assert.throws(() => parseRepoRef("https://github.com/a%2F/b"), /not permitted/);
  assert.throws(() => parseRepoRef("../user"), /not permitted/);
  assert.throws(() => parseRepoRef("a/b@x/../y"), /not permitted/);
});

test("line and offset helpers agree", () => {
  const src = "ab\ncd\n\nef";
  const starts = lineStarts(src);
  assert.deepEqual(starts, [0, 3, 6, 7]);
  assert.deepEqual(lineColOf(starts, 4), { line: 2, col: 2 });
  assert.equal(offsetOf(starts, src.length, 2, 2), 4);
  assert.equal(offsetOf(starts, src.length, 1, 99), 2, "a column past the end stops at the line end");
  assert.throws(() => offsetOf(starts, src.length, 9), /outside the file/);
});

test("LST from the real parser prints back to the identical source", async () => {
  for (const [path, grammar] of [["src/server.js", "javascript"], ["lib/a.py", "python"]]) {
    const tree = await parse(FILES[path], grammar);
    const { tree: lst, stats } = lstCore.buildLst(tree.rootNode, FILES[path]);
    tree.delete();
    assert.equal(lstCore.printLst(lst), FILES[path]);
    assert.equal(stats.errors, 0);
    assert.ok(stats.trivia > 0, "whitespace is kept as trivia");
  }
});

test("pathTo finds the token at a position and prune cuts the subtree", async () => {
  const src = FILES["src/server.js"];
  const tree = await parse(src, "javascript");
  const { tree: lst } = lstCore.buildLst(tree.rootNode, src);
  tree.delete();
  const starts = lineStarts(src);
  const chain = pathTo(lst, offsetOf(starts, src.length, 5, 5));
  const leaf = chain[chain.length - 1];
  assert.equal(leaf.text, "return");
  assert.ok(chain.some((n) => n.type === "class_declaration"));

  const { tree: small, truncated } = prune(lst, starts, { depth: 1, maxNodes: 50, includeTrivia: false });
  assert.equal(truncated, true);
  assert.ok(small.children.every((c) => c.kind !== "trivia"));
  assert.ok(small.children.some((c) => c.truncated && c.childCount > 0));

  const { tree: tiny } = prune(lst, starts, { depth: 12, maxNodes: 5, includeTrivia: true });
  const count = (n) => 1 + (n.children || []).reduce((s, c) => s + count(c), 0);
  assert.ok(count(tiny) <= 5);
});

test("code model gives stable ids, parents, imports and extends edges", async () => {
  const paths = Object.keys(FILES).filter((p) => modelCore.isCodeFile({ path: p }));
  const resolve = modelCore.makeResolver(paths);
  const models = [];
  for (const path of ["src/index.js", "src/server.js", "src/base.js"]) {
    const tree = await parse(FILES[path], "javascript");
    models.push(modelCore.extractFileModel(path, FILES[path], tree.rootNode, resolve));
    tree.delete();
  }
  const graph = modelCore.assembleGraph({ repo: "a/b", commit: "c", total: 3, failed: [], models });
  const ids = graph.symbols.map((s) => s.id);
  assert.ok(ids.includes("sym:src/server.js#Server.start"));
  assert.equal(graph.symbols.find((s) => s.id === "sym:src/server.js#Server.start").parentId, "sym:src/server.js#Server");
  const statuses = models[0].imports.map((i) => i.status);
  assert.deepEqual(statuses, ["resolved", "external", "unresolved"]);
  const ext = graph.relations.find((r) => r.type === "extends");
  assert.equal(ext.to, "sym:src/base.js#Base");
  assert.equal(ext.confidence, "inferred");
});

test("computeLayers puts a cycle in one layer and reports its component", () => {
  const files = [{ path: "a", deps: ["b"] }, { path: "b", deps: ["c"] }, { path: "c", deps: ["b"] }, { path: "d", deps: [] }];
  const r = layersCore.computeLayers(files);
  assert.deepEqual(r.layerOf, [0, 1, 1, 2]);
  assert.equal(r.comp[1], r.comp[2]);
  assert.equal(layersCore.layerName(2, r.maxDepth, r.hasIsolated), "Standalone · no internal imports");
});
