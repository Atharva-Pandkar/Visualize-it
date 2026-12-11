#!/usr/bin/env node
/* Visualize-it MCP server over stdio. Optional environment variables:
   GITHUB_TOKEN       raises the GitHub rate limit from 60 to 5000 requests an hour
   SUPABASE_URL       with SUPABASE_ANON_KEY, reads the Visualize-it cache before GitHub
   SUPABASE_ANON_KEY
   stdout carries the protocol, so all logs go to stderr. */
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { createGithub } from "./src/github.js";
import { createCache } from "./src/cache.js";
import { parse } from "./src/parser.js";
import { createRepoStore } from "./src/repo-store.js";
import { createMcpServer } from "./src/tools.js";

const log = (msg) => process.stderr.write(`[visualize-it-mcp] ${msg}\n`);

async function main() {
  const cache = createCache({ url: process.env.SUPABASE_URL, key: process.env.SUPABASE_ANON_KEY, log });
  const github = createGithub({ token: process.env.GITHUB_TOKEN });
  const server = createMcpServer(createRepoStore({ github, cache, parse }));
  await server.connect(new StdioServerTransport());
  log(`ready. Supabase cache ${cache.enabled ? "on" : "off"}. GitHub token ${process.env.GITHUB_TOKEN ? "set" : "not set"}.`);
}

main().catch((err) => {
  log(`failed to start: ${err instanceof Error ? err.stack : err}`);
  process.exit(1);
});
