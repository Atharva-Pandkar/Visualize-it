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
- **Relations:** `imports`, `extends` and `method_of` edges. Each edge is `confirmed` (exact path or same-file match) or `inferred` (a guess, such as a path alias or a name match), and says why. Inferred edges are drawn dashed.
- **Commit:** the branch resolves to one commit SHA. All files are read at that SHA. Give `owner/repo@<sha>` or a `/tree/<ref>` URL to choose one.

File inspection does not wait for the whole repository: one file's symbols and imports show as soon as you open it.

## Languages

The layered view supports JavaScript, TypeScript, Python, Java, Go and Rust.

- **Java:** imports resolve through each file's `package` declaration (confirmed) or through the folder path (inferred). Classes in the same package can use each other without an import, so those links do not show.
- **Go:** an import names a package folder, so it links to every non-test file in that folder. Paths that start with the module path in `go.mod` are confirmed. Methods attach to their receiver type, also from another file of the same package (`method_of`, confirmed).
- **Rust:** `mod` and `use crate::`, `self::`, `super::` paths resolve through the module tree (confirmed). Methods in `impl` blocks attach to their type. An `impl` in another file links by name (`method_of`, inferred).

## Stack

- Plain HTML, CSS and JavaScript. No build step.
- [D3 v7](https://d3js.org) for the views.
- [web-tree-sitter](https://github.com/tree-sitter/tree-sitter) with grammars from `tree-sitter-wasms` for parsing in the browser.
- [Supabase](https://supabase.com) stores repository file trees and commit references; parsed code models are kept in browser memory. Run `supabase.sql` once in the SQL editor, and put the project URL and publishable key in `config.js`.
- Deployed on Vercel as a static site.

## Run locally

```
python -m http.server 5173
```

Then open http://localhost:5173.

## Files

| File | Purpose |
|---|---|
| `app.js` | Load a repo at a commit, folder tree view, Supabase cache, view switch |
| `extract.js` | Language registry and code model core (symbols, imports, relations) |
| `langs/*.js` | One file per language: symbols, imports and import resolution |
| `layers.js` | Layered architecture view and flow tracing |
| `lst.js` | Lossless syntax tree view for one file |
| `supabase.sql` | Table and policies for the cache |

## Repository activity preview

The repository activity feature is off by default (`FEATURE_FLAGS.repositoryActivity`). Its Edge Function source is in `supabase/functions/repo-activity/`. Deploy that function and create its cache tables before enabling it. Only public repository metadata is stored in the shared browser-accessible cache; anonymous updates and deletes are blocked.
