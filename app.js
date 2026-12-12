/* Visualize-it: GitHub repo -> file tree -> interactive D3 map, cached in Supabase. */
const statusEl = document.getElementById("status");
const recentEl = document.getElementById("recent");
const legendEl = document.getElementById("legend");
const infoEl = document.getElementById("info");
const vizEl = document.getElementById("viz");
const activityPanel = document.getElementById("activity-panel");
const activitySummary = document.getElementById("activity-summary");
const activityCommits = document.getElementById("activity-commits");
const landingPage = document.getElementById("landing-page");
const workspacePage = document.getElementById("workspace");
const ACTIVITY_ENABLED = window.FEATURE_FLAGS?.repositoryActivity === true;
const ACTIVITY_COMMIT_LIMIT = 30;

function showWorkspace(updateHistory = true) {
  landingPage.hidden = true;
  workspacePage.hidden = false;
  if (updateHistory && window.location.hash !== "#workspace") window.history.pushState({ screen: "workspace" }, "", "#workspace");
  window.scrollTo({ top: 0, behavior: "auto" });
}

function showLanding(updateHistory = true) {
  workspacePage.hidden = true;
  landingPage.hidden = false;
  if (updateHistory && window.location.hash !== "#home") window.history.pushState({ screen: "home" }, "", "#home");
  window.scrollTo({ top: 0, behavior: "auto" });
}

function openSampleRepo(repo) {
  document.getElementById("url").value = repo;
  showWorkspace();
  analyze(repo);
}

const MAX_RECENT = 15;
const LANG = {
  js: "#f7df1e", jsx: "#f7df1e", mjs: "#f7df1e", cjs: "#f7df1e", ts: "#3178c6", tsx: "#3178c6",
  py: "#3572a5", go: "#00add8", rs: "#dea584", java: "#b07219", kt: "#a97bff", rb: "#cc342d",
  php: "#777bb4", c: "#555555", h: "#555555", cpp: "#f34b7d", cs: "#178600", swift: "#f05138",
  html: "#e34c26", css: "#563d7c", scss: "#c6538c", md: "#9aa0a6", json: "#cbcb41",
  yml: "#cb171e", yaml: "#cb171e", sql: "#3ecf8e", sh: "#89e051", vue: "#41b883", svelte: "#ff3e00",
};
const DIR_COLOR = "#725035";
const OTHER_COLOR = "#6b7280";
const ACTIVITY_COLOR = "#d36b36";

const publicKey = window.SUPABASE_PUBLISHABLE_KEY || window.SUPABASE_ANON_KEY;
const db = window.SUPABASE_URL && publicKey && window.supabase
  ? window.supabase.createClient(window.SUPABASE_URL, publicKey)
  : null;

function storageStatus(message, state = "pending") {
  const badge = document.getElementById("storage-status");
  badge.textContent = message;
  badge.dataset.state = state;
}

function setStatus(msg) { statusEl.textContent = msg; }
function extOf(name) { const i = name.lastIndexOf("."); return i > 0 ? name.slice(i + 1).toLowerCase() : ""; }
function colorOf(name) { return LANG[extOf(name)] || OTHER_COLOR; }
function mutedItem(text) { const li = document.createElement("li"); li.className = "muted"; li.textContent = text; return li; }

/** owner/repo plus an optional ref: .../tree/<branch>, .../commit/<sha>, or owner/repo@<ref>. */
function parseRepo(input) {
  const text = input.trim();
  const m = text.match(/github\.com\/([^/\s]+)\/([^/\s#?@]+)(?:\/(?:tree|commit)\/([^\s#?]+))?/i)
    || text.match(/^([\w.-]+)\/([\w.-]+?)(?:@([\w./-]+))?$/);
  if (!m) throw new Error("Use a URL like https://github.com/owner/repo or owner/repo@commit");
  return { owner: m[1], repo: m[2].replace(/\.git$/, ""), ref: m[3] || null };
}

async function gh(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers: { Accept: "application/vnd.github+json" } });
  if (res.status === 403) throw new Error("GitHub rate limit hit. Try a repo from the Recent list.");
  if (!res.ok) throw new Error(`GitHub error ${res.status}: repo not found or private`);
  return res.json();
}

/** File list at one fixed commit. The ref (branch, tag or sha) resolves to a full sha first. */
async function fetchTree(owner, repo, ref) {
  const meta = await gh(`/repos/${owner}/${repo}`);
  const commit = await gh(`/repos/${owner}/${repo}/commits/${encodeURIComponent(ref || meta.default_branch)}`);
  const tree = await gh(`/repos/${owner}/${repo}/git/trees/${commit.commit.tree.sha}?recursive=1`);
  const files = tree.tree.filter((t) => t.type === "blob").map((t) => ({ path: t.path, size: t.size || 0 }));
  return { full_name: meta.full_name, url: meta.html_url, description: meta.description, stars: meta.stargazers_count,
    commit: commit.sha, files, truncated: tree.truncated, graph: null };
}

async function fetchActivity(owner, repo) {
  if (db) {
    const { data, error } = await db.functions.invoke("repo-activity", { body: { owner, repo, mode: "activity" } });
    if (error) throw new Error(error.message || "Could not load repository activity");
    return data;
  }
  const key = `activity:${owner.toLowerCase()}/${repo.toLowerCase()}`;
  try {
    const cached = JSON.parse(sessionStorage.getItem(key) || "null");
    if (cached && Date.now() - cached.savedAt < 10 * 60 * 1000) return cached.data;
  } catch { /* Browser storage is only an optional cache. */ }

  const commits = await gh(`/repos/${owner}/${repo}/commits?per_page=${ACTIVITY_COMMIT_LIMIT}`);
  if (!commits.length) return { commits: [], files: [], truncated: false };
  const head = commits[0].sha;
  const base = commits[commits.length - 1].sha;
  const comparison = await gh(`/repos/${owner}/${repo}/compare/${base}...${head}`);
  const activity = {
    commits: commits.map((item) => ({
      sha: item.sha,
      message: item.commit.message.split("\n")[0],
      author: item.author?.login || item.commit.author?.name || "Unknown author",
      date: item.commit.author?.date || item.commit.committer?.date,
      url: item.html_url,
    })),
    files: (comparison.files || []).map((file) => ({
      path: file.filename,
      status: file.status,
      additions: file.additions,
      deletions: file.deletions,
      changes: file.changes,
      url: file.blob_url,
    })),
    truncated: comparison.files?.length === 300,
  };
  try { sessionStorage.setItem(key, JSON.stringify({ savedAt: Date.now(), data: activity })); } catch { /* Cache is optional. */ }
  return activity;
}

function buildHierarchy(fullName, files) {
  const root = { name: fullName, children: [] };
  for (const f of files) {
    const parts = f.path.split("/");
    let node = root;
    parts.forEach((part, i) => {
      if (i === parts.length - 1) { node.children.push({ name: part, path: f.path, size: f.size }); return; }
      let next = node.children.find((c) => c.name === part && c.children);
      if (!next) { next = { name: part, path: parts.slice(0, i + 1).join("/"), children: [] }; node.children.push(next); }
      node = next;
    });
  }
  return root;
}

function renderLegend(files) {
  const counts = d3.rollups(files, (v) => v.length, (f) => extOf(f.path) || "(none)")
    .sort((a, b) => b[1] - a[1]).slice(0, 10);
  legendEl.replaceChildren(...counts.map(([ext, n]) => {
    const li = document.createElement("li");
    const sw = document.createElement("span");
    sw.className = "swatch";
    sw.style.background = LANG[ext] || OTHER_COLOR;
    li.append(sw, `.${ext}  ${n}`);
    return li;
  }));
}

function showInfo(d) {
  const lines = [d.data.path || d.data.name];
  const kids = d.children || d._children;
  lines.push(kids ? `${d.data.fileCount} files, ${kids.length} direct children` : `${(d.data.size / 1024).toFixed(1)} KB`);
  infoEl.className = "";
  infoEl.replaceChildren(...lines.map((t) => { const p = document.createElement("div"); p.textContent = t; return p; }));
  const changes = currentActivity?.files.find((f) => f.path === d.data.path);
  if (ACTIVITY_ENABLED && !d.children && !d._children && d.data.path) {
    const detail = document.createElement("div");
    detail.textContent = changes
      ? `Recent window: +${changes.additions} / −${changes.deletions} lines (${changes.status})`
      : "No change to this file in the recent commit window.";
    infoEl.append(detail);
    if (currentRepo) loadFileHistory(currentRepo.owner, currentRepo.repo, d.data.path);
  }
}

let currentActivity = null;

function renderTree(data, activity = null) {
  vizEl.replaceChildren();
  currentActivity = activity;
  renderLegend(data.files);
  const root = d3.hierarchy(buildHierarchy(data.full_name, data.files));
  const changedPaths = new Set((activity?.files || []).map((f) => f.path));
  root.eachAfter((d) => {
    d.data.fileCount = d.children ? d3.sum(d.children, (c) => c.data.fileCount) : 1;
    d.data.changeCount = d.children ? d3.sum(d.children, (c) => c.data.changeCount || 0) : (changedPaths.has(d.data.path) ? 1 : 0);
  });
  root.descendants().forEach((d) => { if (d.depth >= 1 && d.children) { d._children = d.children; d.children = null; } });

  const width = vizEl.clientWidth;
  const height = vizEl.clientHeight;
  const svg = d3.select(vizEl).append("svg").attr("viewBox", [0, 0, width, height]);
  const g = svg.append("g");
  const zoom = d3.zoom().scaleExtent([0.1, 4]).on("zoom", (e) => g.attr("transform", e.transform));
  const controls = document.createElement("div");
  controls.className = "map-controls";
  const control = (label, title, action) => {
    const button = document.createElement("button");
    button.type = "button"; button.textContent = label; button.setAttribute("aria-label", title);
    button.onclick = action; controls.append(button);
  };
  control("+", "Zoom in", () => svg.call(zoom.scaleBy, 1.3));
  control("−", "Zoom out", () => svg.call(zoom.scaleBy, 1 / 1.3));
  control("Fit", "Fit repository map", () => {
    const box = g.node().getBBox();
    const scale = Math.max(.1, Math.min(1.4, (width - 60) / Math.max(1, box.width), (height - 60) / Math.max(1, box.height)));
    svg.call(zoom.transform, d3.zoomIdentity.translate(width / 2 - scale * (box.x + box.width / 2), height / 2 - scale * (box.y + box.height / 2)).scale(scale));
  });
  vizEl.append(controls);
  svg.call(zoom).call(zoom.transform, d3.zoomIdentity.translate(80, height / 2));
  const gLink = g.append("g");
  const gNode = g.append("g");
  const layout = d3.tree().nodeSize([18, 220]);
  const radius = (d) => Math.max(3, Math.min(14, Math.sqrt(d.data.fileCount) * 1.5));
  const key = (d) => d.data.path || "__root__";

  function update(source) {
    layout(root);
    const nodes = root.descendants();
    const t = svg.transition().duration(300);
    const start = { x: source.x0 ?? source.x, y: source.y0 ?? source.y };

    gLink.selectAll("path").data(root.links(), (d) => key(d.target)).join(
      (enter) => enter.append("path").attr("class", "link")
        .attr("d", d3.linkHorizontal()({ source: [start.y, start.x], target: [start.y, start.x] })),
    ).transition(t).attr("d", d3.linkHorizontal().x((d) => d.y).y((d) => d.x));

    const node = gNode.selectAll("g.node").data(nodes, key);
    const enter = node.enter().append("g").attr("class", "node")
      .attr("transform", `translate(${start.y},${start.x})`)
      .on("click", (e, d) => {
        showInfo(d);
        if (d.children) { d._children = d.children; d.children = null; }
        else if (d._children) { d.children = d._children; d._children = null; }
        else if (window.openLst) { window.openLst(data, d.data.path); }
        update(d);
      });
    enter.append("circle");
    enter.append("text").attr("dy", "0.32em");
    node.exit().remove();
    const merged = enter.merge(node);
    merged.transition(t).attr("transform", (d) => `translate(${d.y},${d.x})`);
    merged.select("circle").attr("r", radius)
      .attr("fill", (d) => (d._children ? DIR_COLOR : d.children ? "#fffcf5" : colorOf(d.data.name)))
      .attr("stroke", (d) => d.data.changeCount ? ACTIVITY_COLOR : (d.children || d._children ? DIR_COLOR : "#fffcf5"))
      .attr("stroke-width", (d) => d.data.changeCount ? Math.min(5, 1.5 + Math.log2(d.data.changeCount + 1)) : 1.5);
    merged.select("text")
      .attr("x", (d) => (d.children ? -radius(d) - 4 : radius(d) + 4))
      .attr("text-anchor", (d) => (d.children ? "end" : "start"))
      .text((d) => (d._children ? `${d.data.name} (${d.data.fileCount})` : d.data.name));
    nodes.forEach((d) => { d.x0 = d.x; d.y0 = d.y; });
  }
  update(root);
}

function renderActivity(activity) {
  if (!ACTIVITY_ENABLED) return;
  activityPanel.hidden = false;
  const fileCount = activity.files.length;
  activitySummary.textContent = `${activity.commits.length} latest commits · ${fileCount}${activity.truncated ? "+ files" : ""} changed`;
  const rows = activity.commits.slice(0, 8).map((commit) => {
    const li = document.createElement("li");
    const a = document.createElement("a");
    a.href = commit.url;
    a.target = "_blank";
    a.rel = "noopener";
    a.textContent = commit.message || "(no commit message)";
    const small = document.createElement("small");
    small.textContent = `${commit.author} · ${commit.date ? new Date(commit.date).toLocaleDateString() : "date unknown"}`;
    li.append(a, small);
    return li;
  });
  activityCommits.replaceChildren(...(rows.length ? rows : [mutedItem("No commits found.")]));
}

async function loadFileHistory(owner, repo, path) {
  const prior = infoEl.querySelector(".file-history");
  if (prior) prior.remove();
  const marker = document.createElement("div");
  marker.className = "file-history muted";
  marker.textContent = "Loading file history…";
  infoEl.append(marker);
  try {
    let commits;
    if (db) {
      const { data, error } = await db.functions.invoke("repo-activity", { body: { owner, repo, mode: "file-history", path } });
      if (error) throw new Error(error.message || "Could not load file history");
      commits = data;
    } else {
      commits = await gh(`/repos/${owner}/${repo}/commits?path=${encodeURIComponent(path)}&per_page=5`);
    }
    if (!infoEl.contains(marker)) return;
    const list = document.createElement("div");
    list.className = "file-history";
    const heading = document.createElement("div");
    heading.textContent = "Recent file commits";
    list.append(heading);
    for (const commit of commits) {
      const row = document.createElement("div");
      const link = document.createElement("a");
      link.href = commit.html_url;
      link.target = "_blank";
      link.rel = "noopener";
      link.textContent = commit.commit.message.split("\n")[0] || "(no commit message)";
      const meta = document.createElement("small");
      meta.textContent = `${commit.author?.login || commit.commit.author?.name || "Unknown author"} · ${new Date(commit.commit.author?.date || commit.commit.committer?.date).toLocaleDateString()}`;
      row.append(link, meta);
      list.append(row);
    }
    if (!commits.length) list.append(document.createTextNode("No file history found."));
    marker.replaceWith(list);
  } catch (err) {
    if (infoEl.contains(marker)) marker.textContent = `Could not load file history: ${err.message}`;
  }
}

async function loadRecent() {
  if (!db) { storageStatus("Storage not configured", "error"); recentEl.replaceChildren(mutedItem("Supabase not configured")); return; }
  const { data, error } = await db.from("repos").select("full_name, file_count, created_at, commit_sha")
    .order("created_at", { ascending: false }).limit(MAX_RECENT);
  if (error) { storageStatus("Storage unavailable", "error"); recentEl.replaceChildren(mutedItem("Could not load history")); return; }
  storageStatus("Supabase connected", "ready");
  if (!data.length) { recentEl.replaceChildren(mutedItem("Nothing yet")); return; }
  recentEl.replaceChildren(...data.map((r) => {
    const li = document.createElement("li");
    const small = document.createElement("small");
    small.textContent = ` ${r.file_count} files`;
    li.append(r.full_name, small);
    const target = r.commit_sha ? `${r.full_name}@${r.commit_sha}` : r.full_name;
    li.onclick = () => { document.getElementById("url").value = target; showWorkspace(); analyze(target); };
    return li;
  }));
}

/** Cached row, only if it is pinned to a commit that matches the request (any commit when no ref is given). */
async function loadCached(fullName, ref) {
  if (!db || !ref) return null;
  const { data: rows } = await db.from("repos").select("*").eq("full_name", fullName).limit(1);
  const row = rows?.[0];
  if (!row || !row.commit_sha || (ref && row.commit_sha !== ref) || !Array.isArray(row.tree) || !row.tree.every(f => typeof f.path === "string" && Number.isFinite(f.size))) return null;
  return { ...row, url: `https://github.com/${fullName}`, commit: row.commit_sha, graph: row.graph || null, files: row.tree };
}

async function saveRepo(data) {
  if (!db) return;
  storageStatus("Saving repository…");
  const { error } = await db.from("repos").insert({
    full_name: data.full_name, url: data.url, description: data.description, stars: data.stars,
    file_count: data.files.length, tree: data.files, commit_sha: data.commit, graph: null,
  });
  await loadRecent();
  if (error && error.code !== "23505") storageStatus("Map loaded · save failed", "error");
  else storageStatus("Repository saved", "ready");
}

async function analyze(input) {
  try {
    showWorkspace();
    const { owner, repo, ref } = parseRepo(input);
    const fullName = `${owner}/${repo}`;
    setStatus(`Loading ${fullName}${ref ? ` at ${ref}` : ""}…`);
    let data = await loadCached(fullName, ref);
    if (!data) {
      data = await fetchTree(owner, repo, ref);
      await saveRepo(data);
    }
    let activity = null;
    if (ACTIVITY_ENABLED) {
      activitySummary.textContent = "Loading recent changes…";
      try { activity = await fetchActivity(owner, repo); renderActivity(activity); }
      catch (err) { activityPanel.hidden = false; activitySummary.textContent = `Activity unavailable: ${err.message}`; activityCommits.replaceChildren(); }
    }
    currentActivity = activity;
    currentRepo = { ...data, owner, repo };
    window.dispatchEvent(new CustomEvent("repository-loaded", { detail: currentRepo }));
    viewsEl.hidden = false;
    await showView(currentView === "live" ? "tree" : currentView);
  } catch (err) {
    setStatus(err.message);
  }
}

/* ---------- View switch: folder tree or layered architecture ---------- */
const viewsEl = document.getElementById("views");
let currentRepo = null;
let currentView = "tree";
let renderToken = 0;

/** Shows or hides the Live tab panel. window.liveViewer comes from live/tab.js, a module that may load later. */
function setLiveVisible(isLive) {
  document.getElementById("viz").hidden = isLive;
  document.getElementById("live-view").hidden = !isLive;
  document.getElementById("workspace-main").classList.toggle("is-live", isLive);
  const run = () => (isLive ? window.liveViewer.start() : window.liveViewer.stop());
  if (window.liveViewer) run();
  else if (isLive) window.addEventListener("live-viewer-ready", run, { once: true });
}

async function showView(view) {
  currentView = view;
  viewsEl.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
  setLiveVisible(view === "live");
  if (view === "live") {
    setStatus("Live: files, components and connections appear here as your coding agent writes them. Code never leaves your machine.");
    return;
  }
  if (!currentRepo) return;
  const token = ++renderToken;
  const data = currentRepo;
  if (view === "tree") {
    renderTree(data, currentActivity);
    setStatus(`${data.full_name} @ ${data.commit.slice(0, 7)}: ${data.files.length} files${data.truncated ? " (GitHub truncated the tree)" : ""}. Click folders to expand. Click a file to see its lossless syntax tree. Scroll to zoom.`);
    return;
  }
  try {
    await window.renderLayers(data, () => token === renderToken);
  } catch (err) {
    if (token === renderToken) setStatus(`Layers view failed: ${err.message}`);
  }
}

viewsEl.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-view]");
  if (btn) showView(btn.dataset.view);
});

document.getElementById("form").addEventListener("submit", (e) => {
  e.preventDefault();
  analyze(document.getElementById("url").value);
});
document.getElementById("landing-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const value = document.getElementById("landing-url").value.trim();
  document.getElementById("url").value = value;
  showWorkspace();
  analyze(value);
});
document.getElementById("open-visualizer").addEventListener("click", showWorkspace);
document.getElementById("back-to-home").addEventListener("click", showLanding);
document.querySelectorAll("[data-open-workspace]").forEach((button) => button.addEventListener("click", showWorkspace));
document.querySelectorAll("[data-sample-repo]").forEach((button) => button.addEventListener("click", () => openSampleRepo(button.dataset.sampleRepo)));
window.addEventListener("popstate", () => {
  if (window.location.hash === "#workspace") showWorkspace(false);
  else showLanding(false);
});
if (window.location.hash === "#workspace") showWorkspace(false);
loadRecent();
