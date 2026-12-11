/* A small fake repo and fake GitHub and Supabase clients, so tests need no network. */
export const COMMIT = "a".repeat(40);

export const FILES = {
  "src/index.js": 'import { Server } from "./server.js";\nimport fs from "fs";\nimport gone from "./missing.js";\n\nconst app = new Server();\n// start it\napp.start();\n',
  "src/server.js": 'import { Base } from "./base.js";\n\nexport class Server extends Base {\n  start() {\n    return 1;\n  }\n  stop() {}\n}\n',
  "src/base.js": "export class Base {}\nexport function helper() { return 2; }\n",
  "src/cyc1.js": 'import "./cyc2.js";\nexport const one = () => 1;\n',
  "src/cyc2.js": 'import "./cyc1.js";\nexport const two = () => 2;\n',
  "lib/a.py": "from lib import b\n\nclass A(b.B):\n    def run(self):\n        pass\n",
  "lib/b.py": "class B:\n    pass\n",
  "src/priv.js": "export class P {\n  #hide() { return 1; }\n}\n",
  "README.md": "# Demo\n",
  "big.js": "x",
};

export const TREE = Object.entries(FILES).map(([path, text]) => ({ path, size: path === "big.js" ? 999999 : text.length }));

export function fakeGithub({ failFiles = false } = {}) {
  const calls = { tree: 0, file: [] };
  return {
    calls,
    async fetchTree(owner, repo, ref) {
      calls.tree += 1;
      if (repo === "nope") throw new Error("GitHub error 404: the repo does not exist or is private.");
      return { full_name: `${owner}/${repo}`, url: `https://github.com/${owner}/${repo}`, description: "demo", stars: 1,
        commit: ref && /^[0-9a-f]{40}$/.test(ref) ? ref : COMMIT, truncated: false, files: TREE };
    },
    async fetchFile(fullName, commit, path) {
      calls.file.push(path);
      if (failFiles || !(path in FILES)) throw new Error(`Could not read ${path} (404).`);
      return FILES[path];
    },
  };
}

export const noCache = { enabled: false, getRepo: async () => null };

export function rowCache(row) {
  return { enabled: true, getRepo: async () => row };
}
