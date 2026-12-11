import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { parse } from "../src/parser.js";
import { createRepoStore } from "../src/repo-store.js";
import { createMcpServer } from "../src/tools.js";
import { COMMIT, TREE, fakeGithub, noCache, rowCache } from "./fixture.js";

const REPO = "demo/app";

async function connect(cache = noCache, github = fakeGithub()) {
  const server = createMcpServer(createRepoStore({ github, cache, parse }));
  const client = new Client({ name: "test", version: "1.0.0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
  const call = async (name, args) => {
    const res = await client.callTool({ name, arguments: args });
    const text = res.content[0].text;
    return res.isError ? { error: text } : JSON.parse(text);
  };
  return { client, server, github, call };
}

let ctx;
before(async () => { ctx = await connect(); });
after(async () => { await ctx.client.close(); await ctx.server.close(); });

test("lists the eight tools, all read-only", async () => {
  const { tools } = await ctx.client.listTools();
  assert.deepEqual(tools.map((t) => t.name).sort(), [
    "find_symbol", "get_dependencies", "get_file_symbols", "get_layers", "get_lst", "get_symbol", "list_files", "load_repo",
  ]);
  assert.ok(tools.every((t) => t.annotations.readOnlyHint === true));
});

test("load_repo pins a commit and loads the tree one time", async () => {
  const r = await ctx.call("load_repo", { repo: REPO });
  assert.equal(r.commit, COMMIT);
  assert.equal(r.loadedFrom, "github");
  assert.equal(r.files, TREE.length);
  assert.equal(r.codeFiles, 9);
  await ctx.call("list_files", { repo: REPO });
  assert.equal(ctx.github.calls.tree, 1);
});

test("list_files filters by prefix and code_only", async () => {
  const r = await ctx.call("list_files", { repo: REPO, prefix: "lib/", code_only: true });
  assert.deepEqual(r.files.map((f) => f.path), ["lib/a.py", "lib/b.py"]);
  assert.ok(r.files.every((f) => f.lst && f.model));
});

test("get_lst returns a round-trip proof and a bounded top of tree", async () => {
  const r = await ctx.call("get_lst", { repo: REPO, path: "src/index.js", depth: 1 });
  assert.equal(r.roundTrip.identical, true);
  assert.equal(r.grammar, "javascript");
  assert.equal(r.node.type, "program");
  assert.equal(r.truncated, true);
  assert.ok(r.stats.trivia > 0);
});

test("get_lst focuses on a line and column", async () => {
  const r = await ctx.call("get_lst", { repo: REPO, path: "src/server.js", line: 5, column: 5, depth: 2 });
  assert.equal(r.at.token.text, "return");
  assert.equal(r.node.type, "return_statement");
  assert.ok(r.ancestors.some((a) => a.type === "class_declaration"));
});

test("get_lst keeps comments as trivia", async () => {
  const r = await ctx.call("get_lst", { repo: REPO, path: "src/index.js", line: 6, column: 1 });
  assert.equal(r.at.token.kind, "trivia");
  assert.equal(r.at.token.text, "// start it");
});

test("get_file_symbols gives ids, parents and import statuses", async () => {
  const r = await ctx.call("get_file_symbols", { repo: REPO, path: "src/server.js" });
  const start = r.symbols.find((s) => s.name === "Server.start");
  assert.equal(start.id, "sym:src/server.js#Server.start");
  assert.equal(start.parentId, "sym:src/server.js#Server");
  assert.equal(start.lines, "4-6");
  const idx = await ctx.call("get_file_symbols", { repo: REPO, path: "src/index.js" });
  assert.deepEqual(idx.imports.map((i) => i.status), ["resolved", "external", "unresolved"]);
});

test("get_symbol returns the exact source and the child methods", async () => {
  const r = await ctx.call("get_symbol", { repo: REPO, id: "sym:src/server.js#Server" });
  assert.ok(r.source.startsWith("class Server extends Base"));
  assert.deepEqual(r.children.map((c) => c.name), ["Server.start", "Server.stop"]);
});

test("get_symbol works for a JS private method, whose id has a second #", async () => {
  const r = await ctx.call("get_symbol", { repo: REPO, id: "sym:src/priv.js#P.#hide" });
  assert.equal(r.symbol.name, "P.#hide");
  assert.ok(r.source.startsWith("#hide()"));
});

test("find_symbol ranks the exact name first", async () => {
  const r = await ctx.call("find_symbol", { repo: REPO, query: "base" });
  assert.equal(r.matches[0].id, "sym:src/base.js#Base");
  const py = await ctx.call("find_symbol", { repo: REPO, query: "run", kind: "method" });
  assert.equal(py.matches[0].id, "sym:lib/a.py#A.run");
});

test("get_dependencies shows both directions", async () => {
  const r = await ctx.call("get_dependencies", { repo: REPO, path: "src/server.js" });
  assert.deepEqual(r.dependsOn, [{ path: "src/base.js", confidence: "confirmed" }]);
  assert.deepEqual(r.usedBy, ["src/index.js"]);
  assert.deepEqual(r.reach, { downstream: 1, upstream: 1 });
  const idx = await ctx.call("get_dependencies", { repo: REPO, path: "src/index.js" });
  assert.deepEqual(idx.externals, ["fs"]);
});

test("get_layers orders entry points first and lists cycles", async () => {
  const r = await ctx.call("get_layers", { repo: REPO });
  assert.ok(r.layers[0].files.includes("src/index.js"));
  assert.deepEqual(r.cycles.map((c) => [...c].sort()), [["src/cyc1.js", "src/cyc2.js"]]);
});

test("errors come back as tool errors with a clear message", async () => {
  assert.match((await ctx.call("get_lst", { repo: REPO, path: "nope.js" })).error, /not in demo\/app/);
  assert.match((await ctx.call("get_lst", { repo: REPO, path: "big.js" })).error, /limit is 150 KB/);
  assert.match((await ctx.call("get_lst", { repo: REPO, path: "README.md" })).error, /No grammar/);
  assert.match((await ctx.call("get_file_symbols", { repo: REPO, path: "README.md" })).error, /not a JavaScript/);
  assert.match((await ctx.call("get_lst", { repo: REPO, path: "src/base.js", line: 99 })).error, /outside the file/);
  assert.match((await ctx.call("load_repo", { repo: "demo/nope" })).error, /404/);
  assert.match((await ctx.call("load_repo", { repo: "bad input" })).error, /not valid/);
});

test("a failed load is not cached, so a retry fetches again", async () => {
  await ctx.call("load_repo", { repo: "demo/nope" });
  const before = ctx.github.calls.tree;
  await ctx.call("load_repo", { repo: "demo/nope" });
  assert.equal(ctx.github.calls.tree, before + 1);
});

test("a graph with no readable file is an error and is not kept", async () => {
  const github = fakeGithub({ failFiles: true });
  const c = await connect(noCache, github);
  assert.match((await c.call("find_symbol", { repo: REPO, query: "x" })).error, /No code file could be read/);
  const before = github.calls.file.length;
  await c.call("find_symbol", { repo: REPO, query: "x" });
  assert.ok(github.calls.file.length > before, "the second call tries the files again");
  await c.client.close();
  await c.server.close();
});

test("the Supabase cache is used first when it has a pinned row", async () => {
  const graph = { schema: 1, commit: COMMIT, repo: REPO, total: 0, failed: [], files: [], symbols: [], imports: [], relations: [] };
  const row = { full_name: REPO, url: "u", description: null, stars: 0, commit_sha: COMMIT, tree: TREE, graph };
  const c = await connect(rowCache(row));
  const r = await c.call("load_repo", { repo: REPO });
  assert.equal(r.loadedFrom, "supabase");
  assert.equal(r.codeModelCached, true);
  assert.equal(c.github.calls.tree, 0);
  const other = await c.call("load_repo", { repo: `${REPO}@${"b".repeat(40)}` });
  assert.equal(other.loadedFrom, "github", "a different commit skips the cached row");
  await c.client.close();
  await c.server.close();
});
