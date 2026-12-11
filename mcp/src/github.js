/* GitHub access: resolve a ref to one commit, list its files, and read one file at that commit. */
const API = "https://api.github.com";
const RAW = "https://raw.githubusercontent.com";
const NAME = /^[\w.-]+$/;
const REF = /^[\w./-]+$/;
const DOTS_ONLY = /^\.+$/;
const FETCH_TIMEOUT_MS = 20000;

/**
 * Accepts owner/repo, owner/repo@ref, or a github.com URL with /tree/<ref> or /commit/<sha>.
 * @param {string} input
 * @returns {{ owner: string, repo: string, ref: string | null }}
 */
export function parseRepoRef(input) {
  const text = String(input || "").trim();
  const m = text.match(/github\.com\/([^/\s]+)\/([^/\s#?@]+)(?:\/(?:tree|commit)\/([^\s#?]+))?/i)
    || text.match(/^([\w.-]+)\/([\w.-]+?)(?:@([\w./-]+))?$/);
  if (!m) throw new Error(`Repo "${text}" is not valid. Use owner/repo, owner/repo@ref, or https://github.com/owner/repo.`);
  const owner = m[1];
  const repo = m[2].replace(/\.git$/, "");
  const ref = m[3] || null;
  const isBadName = (n) => !NAME.test(n) || DOTS_ONLY.test(n);
  const isBadRef = ref && (!REF.test(ref) || ref.split("/").some((part) => DOTS_ONLY.test(part)));
  if (isBadName(owner) || isBadName(repo) || isBadRef) throw new Error(`Repo "${text}" has characters that are not permitted.`);
  return { owner, repo, ref };
}

/**
 * @param {{ token?: string, fetchImpl?: typeof fetch }} [options]
 */
export function createGithub({ token, fetchImpl = fetch } = {}) {
  const headers = { Accept: "application/vnd.github+json", "User-Agent": "visualize-it-mcp" };
  if (token) headers.Authorization = `Bearer ${token}`;

  async function gh(path) {
    const res = await fetchImpl(`${API}${path}`, { headers, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (res.status === 403 || res.status === 429) throw new Error("GitHub rate limit hit. Set GITHUB_TOKEN to raise the limit.");
    if (!res.ok) throw new Error(`GitHub error ${res.status}: the repo does not exist or is private.`);
    return res.json();
  }

  /** File list at one fixed commit. A branch, tag or short sha resolves to a full sha first. */
  async function fetchTree(owner, repo, ref) {
    const meta = await gh(`/repos/${owner}/${repo}`);
    const commit = await gh(`/repos/${owner}/${repo}/commits/${encodeURIComponent(ref || meta.default_branch)}`);
    const tree = await gh(`/repos/${owner}/${repo}/git/trees/${commit.commit.tree.sha}?recursive=1`);
    return {
      full_name: meta.full_name, url: meta.html_url, description: meta.description, stars: meta.stargazers_count,
      commit: commit.sha, truncated: Boolean(tree.truncated),
      files: tree.tree.filter((t) => t.type === "blob").map((t) => ({ path: t.path, size: t.size || 0 })),
    };
  }

  async function fetchFile(fullName, commit, path) {
    const url = `${RAW}/${fullName}/${commit}/${path.split("/").map(encodeURIComponent).join("/")}`;
    const res = await fetchImpl(url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) throw new Error(`Could not read ${path} (${res.status}).`);
    return res.text();
  }

  return { fetchTree, fetchFile };
}
