/* tree-sitter in Node. Same web-tree-sitter version and the same .wasm grammars as the browser,
   so the MCP server and the web app give identical trees. */
import { createRequire } from "node:module";
import Parser from "web-tree-sitter";

const require = createRequire(import.meta.url);
let parserReady = null;
const languages = new Map();

function getParser() {
  if (!parserReady) parserReady = Parser.init().then(() => new Parser());
  return parserReady;
}

function getLanguage(grammar) {
  if (!languages.has(grammar)) {
    const wasm = require.resolve(`tree-sitter-wasms/out/tree-sitter-${grammar}.wasm`);
    languages.set(grammar, Parser.Language.load(wasm));
  }
  return languages.get(grammar);
}

/**
 * Parse source with one grammar. The caller must call tree.delete() when done.
 * @param {string} source
 * @param {string} grammar tree-sitter grammar name, for example "javascript"
 */
export async function parse(source, grammar) {
  const parser = await getParser();
  const language = await getLanguage(grammar);
  // setLanguage and parse run with no await between them, so parallel calls cannot mix grammars.
  parser.setLanguage(language);
  return parser.parse(source);
}
