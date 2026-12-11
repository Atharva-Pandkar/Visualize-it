# Visualize-it

A field guide to any codebase. Paste a public GitHub repository and see how it is built: its folders, the classes and objects in each file, and how files connect in layers.

Live: https://visualize-it-ebon.vercel.app

## What we are building

Reading a new codebase is slow because the structure is invisible. Visualize-it makes it visible, in three views:

1. **Folder tree.** An interactive map of every file, colored by language.
2. **Layers, classes and flow.** Each code file becomes a card that lists its classes (with methods), interfaces, functions and objects. Cards sit in dependency layers: entry points at the top, shared foundations at the bottom. Click a card to trace its flow: what it uses (downstream) and what uses it (upstream).
3. **Lossless syntax tree.** Click one file to see its full syntax tree. Every token, space and comment is kept, and the tree prints back to the identical source.

## The code model

The layered view is built from one data model, analyzed at a fixed commit:

- **Symbols:** stable id (`sym:<path>#Class.method`), kind, name, file path, source range (offsets, lines, columns), and parent id (the class, or `file:<path>`).
- **Imports:** every import statement, also the ones that do not resolve, with a status: `resolved`, `external` or `unresolved`, and a reason.
- **Relations:** `imports` and `extends` edges. Each edge is `confirmed` (exact path or same-file match) or `inferred` (a guess, such as a path alias or a name match), and says why. Inferred edges are drawn dashed.
- **Commit:** the branch resolves to one commit SHA. All files are read at that SHA. Give `owner/repo@<sha>` or a `/tree/<ref>` URL to choose one.

File inspection does not wait for the whole repository: one file's symbols and imports show as soon as you open it.

## MCP server for AI agents

`mcp/` holds a Model Context Protocol server. It gives an agent the same data as the web app: the lossless syntax tree, the symbols, the imports and the layers of any public GitHub repository, pinned to one commit. Read the page at [mcp.html](https://visualize-it-ebon.vercel.app/mcp.html).

```
cd mcp
npm install
claude mcp add visualize-it -- node /full/path/to/mcp/server.js
```

Tools: `load_repo`, `list_files`, `get_lst`, `get_file_symbols`, `get_symbol`, `find_symbol`, `get_dependencies`, `get_layers`. All are read-only. Optional environment variables: `GITHUB_TOKEN` (higher GitHub limit), `SUPABASE_URL` and `SUPABASE_ANON_KEY` (read the cache first). Run the tests with `npm test` in `mcp/`.

The web app and the server share `core/`, so both give the same trees, ids and layers.

## Stack

- Plain HTML, CSS and JavaScript. No build step.
- [D3 v7](https://d3js.org) for the views.
- [web-tree-sitter](https://github.com/tree-sitter/tree-sitter) with grammars from `tree-sitter-wasms` for parsing in the browser.
- [Supabase](https://supabase.com) caches each analyzed repository (file tree, commit and code model). Run `supabase.sql` once in the SQL editor, and put the project URL and anon key in `config.js`.
- Deployed on Vercel as a static site.

## Run locally

```
python -m http.server 5173
```

Then open http://localhost:5173.

## Files

| File | Purpose |
|---|---|
| `core/lst-core.js` | Lossless syntax tree build and round-trip check (browser and Node) |
| `core/model-core.js` | Symbols, imports, resolver and relations (browser and Node) |
| `core/layers-core.js` | Dependency layers and cycles (browser and Node) |
| `mcp/` | MCP server for AI agents, with tests |
| `mcp.html` | Page that describes the MCP server |
| `app.js` | Load a repo at a commit, folder tree view, Supabase cache, view switch |
| `extract.js` | Parse files and build the code model (symbols, imports, relations) |
| `layers.js` | Layered architecture view and flow tracing |
| `lst.js` | Lossless syntax tree view for one file |
| `supabase.sql` | Table and policies for the cache |
