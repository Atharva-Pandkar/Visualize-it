/* Visualize-it: GitHub repo -> file tree -> interactive D3 map, cached in Supabase. */
const statusEl = document.getElementById("status");
const recentEl = document.getElementById("recent");
const legendEl = document.getElementById("legend");
const infoEl = document.getElementById("info");
const vizEl = document.getElementById("viz");

const MAX_RECENT = 15;
const LANG = {
  js: "#f7df1e", jsx: "#f7df1e", mjs: "#f7df1e", cjs: "#f7df1e", ts: "#3178c6", tsx: "#3178c6",
  py: "#3572a5", go: "#00add8", rs: "#dea584", java: "#b07219", kt: "#a97bff", rb: "#cc342d",
  php: "#777bb4", c: "#555555", h: "#555555", cpp: "#f34b7d", cs: "#178600", swift: "#f05138",
  html: "#e34c26", css: "#563d7c", scss: "#c6538c", md: "#9aa0a6", json: "#cbcb41",
  yml: "#cb171e", yaml: "#cb171e", sql: "#3ecf8e", sh: "#89e051", vue: "#41b883", svelte: "#ff3e00",
};
const DIR_COLOR = "#3ecf8e";
const OTHER_COLOR = "#6b7280";

const db = window.SUPABASE_URL && window.SUPABASE_ANON_KEY
  ? window.supabase.createClient(window.SUPABASE_URL, window.SUPABASE_ANON_KEY)
  : null;

function setStatus(msg) { statusEl.textContent = msg; }
function extOf(name) { const i = name.lastIndexOf("."); return i > 0 ? name.slice(i + 1).toLowerCase() : ""; }
function colorOf(name) { return LANG[extOf(name)] || OTHER_COLOR; }
function mutedItem(text) { const li = document.createElement("li"); li.className = "muted"; li.textContent = text; return li; }

function parseRepo(input) {
  const m = input.trim().match(/github\.com\/([^/\s]+)\/([^/\s#?]+)/i) || input.trim().match(/^([\w.-]+)\/([\w.-]+)$/);
  if (!m) throw new Error("Use a URL like https://github.com/owner/repo");
  return { owner: m[1], repo: m[2].replace(/\.git$/, "") };
}

async function gh(path) {
  const res = await fetch(`https://api.github.com${path}`, { headers: { Accept: "application/vnd.github+json" } });
  if (res.status === 403) throw new Error("GitHub rate limit hit. Try a repo from the Recent list.");
  if (!res.ok) throw new Error(`GitHub error ${res.status}: repo not found or private`);
  return res.json();
}

async function fetchTree(owner, repo) {
  const meta = await gh(`/repos/${owner}/${repo}`);
  const tree = await gh(`/repos/${owner}/${repo}/git/trees/${encodeURIComponent(meta.default_branch)}?recursive=1`);
  const files = tree.tree.filter((t) => t.type === "blob").map((t) => ({ path: t.path, size: t.size || 0 }));
  return { full_name: meta.full_name, url: meta.html_url, description: meta.description, stars: meta.stargazers_count, files, truncated: tree.truncated };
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
}

function render(data) {
  vizEl.replaceChildren();
  renderLegend(data.files);
  const root = d3.hierarchy(buildHierarchy(data.full_name, data.files));
  root.eachAfter((d) => { d.data.fileCount = d.children ? d3.sum(d.children, (c) => c.data.fileCount) : 1; });
  root.descendants().forEach((d) => { if (d.depth >= 1 && d.children) { d._children = d.children; d.children = null; } });

  const width = vizEl.clientWidth;
  const height = vizEl.clientHeight;
  const svg = d3.select(vizEl).append("svg").attr("viewBox", [0, 0, width, height]);
  const g = svg.append("g");
  const zoom = d3.zoom().scaleExtent([0.1, 4]).on("zoom", (e) => g.attr("transform", e.transform));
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
        else if (data.url) { window.open(`${data.url}/blob/HEAD/${d.data.path}`, "_blank", "noopener"); }
        update(d);
      });
    enter.append("circle");
    enter.append("text").attr("dy", "0.32em");
    node.exit().remove();
    const merged = enter.merge(node);
    merged.transition(t).attr("transform", (d) => `translate(${d.y},${d.x})`);
    merged.select("circle").attr("r", radius)
      .attr("fill", (d) => (d._children ? DIR_COLOR : d.children ? "#1d2129" : colorOf(d.data.name)))
      .attr("stroke", (d) => (d.children || d._children ? DIR_COLOR : "#0f1115"));
    merged.select("text")
      .attr("x", (d) => (d.children ? -radius(d) - 4 : radius(d) + 4))
      .attr("text-anchor", (d) => (d.children ? "end" : "start"))
      .text((d) => (d._children ? `${d.data.name} (${d.data.fileCount})` : d.data.name));
    nodes.forEach((d) => { d.x0 = d.x; d.y0 = d.y; });
  }
  update(root);
}

async function loadRecent() {
  if (!db) { recentEl.replaceChildren(mutedItem("Supabase not configured")); return; }
  const { data, error } = await db.from("repos").select("full_name, file_count, created_at")
    .order("created_at", { ascending: false }).limit(MAX_RECENT);
  if (error) { recentEl.replaceChildren(mutedItem("Could not load history")); return; }
  if (!data.length) { recentEl.replaceChildren(mutedItem("Nothing yet")); return; }
  recentEl.replaceChildren(...data.map((r) => {
    const li = document.createElement("li");
    const small = document.createElement("small");
    small.textContent = ` ${r.file_count} files`;
    li.append(r.full_name, small);
    li.onclick = () => { document.getElementById("url").value = r.full_name; analyze(r.full_name); };
    return li;
  }));
}

async function loadCached(fullName) {
  if (!db) return null;
  const { data: rows } = await db.from("repos").select("*").ilike("full_name", fullName).limit(1);
  return rows && rows.length ? { ...rows[0], files: rows[0].tree } : null;
}

async function saveRepo(data) {
  if (!db) return;
  const { error } = await db.from("repos").upsert({
    full_name: data.full_name, url: data.url, description: data.description, stars: data.stars,
    file_count: data.files.length, tree: data.files,
  }, { onConflict: "full_name" });
  if (error) setStatus(`Not saved: ${error.message}`);
  loadRecent();
}

async function analyze(input) {
  try {
    const { owner, repo } = parseRepo(input);
    const fullName = `${owner}/${repo}`;
    setStatus(`Loading ${fullName}…`);
    let data = await loadCached(fullName);
    if (!data) {
      data = await fetchTree(owner, repo);
      await saveRepo(data);
    }
    render(data);
    setStatus(`${data.full_name}: ${data.files.length} files${data.truncated ? " (GitHub truncated the tree)" : ""}. Click folders to expand, files to open. Scroll to zoom.`);
  } catch (err) {
    setStatus(err.message);
  }
}

document.getElementById("form").addEventListener("submit", (e) => {
  e.preventDefault();
  analyze(document.getElementById("url").value);
});
loadRecent();
