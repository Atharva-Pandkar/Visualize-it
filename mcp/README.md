# Visualize-it MCP server

A Model Context Protocol server that gives an AI agent the lossless syntax tree, the symbols, the imports and the architecture layers of any public GitHub repository, pinned to one commit. Full description: [mcp.html](https://visualize-it-ebon.vercel.app/mcp.html).

## Install

Node.js 18 or later.

```
cd mcp
npm install
claude mcp add visualize-it -- node /full/path/to/mcp/server.js
```

For other clients, add this to the MCP configuration:

```json
{
  "mcpServers": {
    "visualize-it": { "command": "node", "args": ["/full/path/to/mcp/server.js"] }
  }
}
```

## Tools

| Tool | Returns |
|---|---|
| `load_repo` | Pinned commit, file count, languages, cache status |
| `list_files` | Paths and sizes, with LST and model support flags |
| `get_lst` | The syntax node at a line and column, its ancestors, the token, and the round-trip check |
| `get_file_symbols` | Symbols with stable ids, parents and lines. Imports with status and confidence |
| `get_symbol` | One symbol, its child methods, and its exact source |
| `find_symbol` | Matching symbols across the repo |
| `get_dependencies` | What a file uses, what uses it, its layer and its reach |
| `get_layers` | All code files in layers, and the import cycles |

All tools are read-only. Answers are cut to a depth and a node budget, so no answer contains a whole tree.

## Settings

| Variable | Effect |
|---|---|
| `GITHUB_TOKEN` | Raises the GitHub API limit from 60 to 5,000 requests an hour |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | Read the Visualize-it cache before GitHub |

## Layout

- `server.js`: stdio entry point. Logs go to stderr.
- `src/tools.js`: the tool definitions.
- `src/repo-store.js`: repos, files, trees and models in memory.
- `src/github.js`, `src/cache.js`: GitHub and Supabase reads.
- `src/parser.js`: web-tree-sitter 0.20.8 with the `tree-sitter-wasms` 0.1.12 grammars, the same versions as the web app.
- `src/lst-query.js`: line and offset math, node lookup and tree cuts.
- `../core/`: the LST, model and layer code that the web app also uses.

## Test

```
npm test
```

The tests use a fake GitHub and the real parser. They need no network.
