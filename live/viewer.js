/* Copied from github.com/Atharva-Pandkar/viz-it-live viewer/viewer.js. Change it there first, then copy it here. */
/* Live viewer: reads the relay stream and draws files, components and connections as they appear. */
import { createGraph } from "./graph.js";

const FADE_MS = 700;
const GROW_MS = 520;
const LINK_DRAW_MS = 750;
const PULSE_MS = 1100;
const SNAPSHOT_STAGGER_MS = 70;
const MAX_FEED = 80;
const PROJECTS_POLL_MS = 3000;
const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)").matches;

const css = getComputedStyle(document.documentElement);
const color = (name) => css.getPropertyValue(`--${name}`).trim();
const KIND_COLOR = {
  component: color("component"), class: color("class"), function: color("function"),
  interface: color("interface"), type: color("interface"), file: color("file"), package: color("package"),
  import: color("file"),
};

/* An embedding page can point the viewer at a relay on another origin with <html data-relay="...">. */
const RELAY = (document.documentElement.dataset.relay || "").replace(/\/$/, "");

const $ = (id) => document.getElementById(id);
const canvas = $("canvas");
const ctx = canvas.getContext("2d");
const graph = createGraph();
const camera = { x: 0, y: 0, zoom: 1, follow: true };
const state = { project: "", source: null, showPackages: $("show-packages").checked, hover: null };

/* ---------- Stream ---------- */

function connect(project) {
  state.source?.close();
  graph.reset();
  $("activity").replaceChildren();
  state.project = project;
  if (!project) return;
  const source = new EventSource(`${RELAY}/stream?project=${encodeURIComponent(project)}`);
  source.addEventListener("snapshot", (e) => replaySnapshot(JSON.parse(e.data).files));
  source.addEventListener("change", (e) => applyChange(JSON.parse(e.data)));
  source.addEventListener("reset", () => connect(project));
  source.onopen = () => $("status-dot").classList.add("on");
  source.onerror = () => $("status-dot").classList.remove("on");
  state.source = source;
}

function replaySnapshot(files) {
  const ordered = [...files].sort((a, b) => a.seq - b.seq);
  ordered.forEach((f, i) => setTimeout(() => graph.applyFile(f, state), REDUCED_MOTION ? 0 : i * SNAPSHOT_STAGGER_MS));
  if (ordered.length) addFeed({ verb: "loaded", kind: "file", name: `${ordered.length} files`, path: state.project }, Date.now());
}

function applyChange(event) {
  graph.applyFile(event, state).forEach((a) => addFeed({ ...a, agent: event.agent }, event.ts));
}

async function pollProjects() {
  try {
    const { projects } = await (await fetch(`${RELAY}/projects`)).json();
    document.body.classList.remove("relay-down");
    const select = $("project");
    const current = state.project || projects[0]?.project || "";
    const options = projects.map((p) => new Option(`${p.project} (${p.files})`, p.project));
    if (!options.length) options.push(new Option("Waiting for an agent…", ""));
    select.replaceChildren(...options);
    select.value = current;
    if (current !== state.project) connect(current);
  } catch {
    $("status-dot").classList.remove("on");
    document.body.classList.add("relay-down");
  }
}

/* ---------- Activity feed ---------- */

const VERB_TEXT = { created: "Created", added: "Added", removed: "Removed", linked: "Connected to", loaded: "Loaded" };

function addFeed(item, ts) {
  const li = document.createElement("li");
  const dot = document.createElement("i");
  dot.style.background = item.verb === "removed" ? "#ef4444" : KIND_COLOR[item.kind] || color("muted");
  const what = document.createElement("span");
  what.className = "what";
  const kindWord = item.kind === "import" || item.verb === "loaded" ? "" : `${item.kind} `;
  what.append(`${VERB_TEXT[item.verb] || item.verb} ${kindWord}`);
  const strong = document.createElement("b");
  strong.textContent = item.name;
  what.append(strong);
  const time = document.createElement("time");
  time.textContent = new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const where = document.createElement("span");
  where.className = "where";
  where.textContent = item.agent ? `${item.path} · ${item.agent}` : item.path;
  li.append(dot, what, time, where);
  const list = $("activity");
  list.prepend(li);
  while (list.children.length > MAX_FEED) list.lastChild.remove();
}

/* ---------- Drawing ---------- */

const ease = (t) => 1 - (1 - t) ** 3;
const easeBack = (t) => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;
const progress = (born, ms) => (REDUCED_MOTION ? 1 : Math.min(1, (performance.now() - born) / ms));

function alphaOf(n) {
  return n.dying ? Math.max(0, 1 - (performance.now() - n.dying) / FADE_MS) : 1;
}

function drawLink(l) {
  const a = graph.nodes.get(l.from);
  const b = graph.nodes.get(l.to);
  if (!a || !b) return;
  const p = ease(progress(l.born, l.type === "member" ? GROW_MS : LINK_DRAW_MS));
  const ex = a.x + (b.x - a.x) * p;
  const ey = a.y + (b.y - a.y) * p;
  ctx.globalAlpha = Math.min(alphaOf(a), alphaOf(b));
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(ex, ey);
  if (l.type === "member") {
    ctx.strokeStyle = "rgba(139,152,168,.28)";
    ctx.lineWidth = 1;
    ctx.stroke();
    return;
  }
  ctx.strokeStyle = l.external ? "rgba(100,116,139,.55)" : "rgba(96,165,250,.75)";
  ctx.lineWidth = l.external ? 1 : 1.6;
  ctx.stroke();
  if (p < 1) {
    ctx.fillStyle = "#e6edf3";
    ctx.beginPath();
    ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
    ctx.fill();
  } else if (!l.external) {
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const tx = b.x - Math.cos(ang) * 22;
    const ty = b.y - Math.sin(ang) * 14;
    ctx.fillStyle = "rgba(96,165,250,.9)";
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - Math.cos(ang - 0.45) * 8, ty - Math.sin(ang - 0.45) * 8);
    ctx.lineTo(tx - Math.cos(ang + 0.45) * 8, ty - Math.sin(ang + 0.45) * 8);
    ctx.fill();
  }
}

function roundRect(x, y, w, h, r) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
}

function drawPulse(n) {
  const t = REDUCED_MOTION ? 1 : (performance.now() - n.pulse) / PULSE_MS;
  if (!n.pulse || t >= 1) return;
  ctx.strokeStyle = `rgba(62,207,142,${0.7 * (1 - t)})`;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(n.x, n.y, 18 + 40 * ease(t), 0, Math.PI * 2);
  ctx.stroke();
}

function drawNode(n) {
  const s = easeBack(progress(n.born, GROW_MS));
  ctx.globalAlpha = alphaOf(n);
  ctx.save();
  ctx.translate(n.x, n.y);
  ctx.scale(s, s);
  ctx.translate(-n.x, -n.y);
  if (n.type === "file") drawFile(n);
  else if (n.type === "package") drawPill(n, color("package"), "#0d1117");
  else drawComponent(n);
  ctx.restore();
  ctx.globalAlpha = 1;
  if (n.type === "file") drawPulse(n);
}

function drawFile(n) {
  ctx.font = "600 12px ui-sans-serif, system-ui, sans-serif";
  const w = ctx.measureText(n.label).width + 26;
  const hovered = state.hover === n;
  roundRect(n.x - w / 2, n.y - 13, w, 26, 7);
  ctx.fillStyle = hovered ? "#1d2633" : "#151b23";
  ctx.fill();
  ctx.strokeStyle = color("file");
  ctx.lineWidth = hovered ? 2 : 1.2;
  ctx.stroke();
  ctx.fillStyle = color("file");
  ctx.fillRect(n.x - w / 2 + 7, n.y - 4, 4, 8);
  ctx.fillStyle = "#e6edf3";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(n.label, n.x - w / 2 + 16, n.y + 0.5);
}

function drawPill(n, fill, text) {
  ctx.font = "500 11px ui-sans-serif, system-ui, sans-serif";
  const w = ctx.measureText(n.label).width + 16;
  roundRect(n.x - w / 2, n.y - 10, w, 20, 10);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.fillStyle = text;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(n.label, n.x, n.y + 0.5);
}

function drawComponent(n) {
  const r = n.kind === "component" ? 7.5 : 5.5;
  ctx.fillStyle = KIND_COLOR[n.kind] || color("muted");
  ctx.beginPath();
  ctx.arc(n.x, n.y, state.hover === n ? r + 2 : r, 0, Math.PI * 2);
  ctx.fill();
  ctx.font = `${n.kind === "component" ? "600 " : ""}11px ui-sans-serif, system-ui, sans-serif`;
  ctx.fillStyle = n.kind === "component" ? "#e6edf3" : "#aab6c4";
  ctx.textAlign = "left";
  ctx.textBaseline = "middle";
  ctx.fillText(n.label, n.x + r + 5, n.y + 0.5);
}

function followCamera(w, h) {
  if (!camera.follow || !graph.nodes.size) return;
  const xs = [...graph.nodes.values()].map((n) => n.x);
  const ys = [...graph.nodes.values()].map((n) => n.y);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const zoom = Math.min(1.4, Math.min(w / (maxX - minX + 240), h / (maxY - minY + 200)));
  camera.x += ((minX + maxX) / 2 - camera.x) * 0.06;
  camera.y += ((minY + maxY) / 2 - camera.y) * 0.06;
  camera.zoom += (zoom - camera.zoom) * 0.06;
}

function frame() {
  const dpr = devicePixelRatio || 1;
  const { clientWidth: w, clientHeight: h } = canvas;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) { canvas.width = w * dpr; canvas.height = h * dpr; }
  graph.step(FADE_MS);
  followCamera(w, h);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.scale(camera.zoom, camera.zoom);
  ctx.translate(-camera.x, -camera.y);
  graph.getLinks().forEach(drawLink);
  ctx.globalAlpha = 1;
  const nodes = [...graph.nodes.values()];
  ["package", "component", "file"].forEach((type) => nodes.filter((n) => n.type === type).forEach(drawNode));
  const s = graph.stats();
  $("stats").innerHTML = `<b>${s.files}</b> files · <b>${s.components}</b> components · <b>${s.links}</b> connections`;
  $("empty").hidden = graph.nodes.size > 0;
  requestAnimationFrame(frame);
}

/* ---------- Interaction ---------- */

const toWorld = (ev) => {
  const r = canvas.getBoundingClientRect();
  return { x: (ev.clientX - r.left - r.width / 2) / camera.zoom + camera.x, y: (ev.clientY - r.top - r.height / 2) / camera.zoom + camera.y };
};

function setFollow(on) {
  camera.follow = on;
  $("fit").classList.toggle("active", on);
}

let drag = null;
canvas.addEventListener("pointerdown", (ev) => { drag = { x: ev.clientX, y: ev.clientY }; setFollow(false); });
addEventListener("pointerup", () => { drag = null; });
canvas.addEventListener("pointermove", (ev) => {
  if (drag) {
    camera.x -= (ev.clientX - drag.x) / camera.zoom;
    camera.y -= (ev.clientY - drag.y) / camera.zoom;
    drag = { x: ev.clientX, y: ev.clientY };
  }
  const p = toWorld(ev);
  let best = null;
  let bestD = 26 / camera.zoom;
  graph.nodes.forEach((n) => { const d = Math.hypot(n.x - p.x, n.y - p.y); if (d < bestD) { best = n; bestD = d; } });
  state.hover = best;
  showTooltip(best, ev);
});
canvas.addEventListener("wheel", (ev) => {
  ev.preventDefault();
  setFollow(false);
  camera.zoom = Math.min(3, Math.max(0.15, camera.zoom * (ev.deltaY < 0 ? 1.1 : 0.9)));
}, { passive: false });

function showTooltip(n, ev) {
  const tip = $("tooltip");
  if (!n) { tip.hidden = true; return; }
  const kind = n.type === "component" ? n.kind : n.type;
  const lines = [[kind, n.label], ["file", n.path], ["agent", n.agent]].filter(([, v]) => v);
  tip.replaceChildren(...lines.map(([k, v]) => {
    const row = document.createElement("div");
    const key = document.createElement("span");
    key.className = "k";
    key.textContent = `${k} `;
    row.append(key, v);
    return row;
  }));
  const r = canvas.getBoundingClientRect();
  tip.style.left = `${ev.clientX - r.left + 14}px`;
  tip.style.top = `${ev.clientY - r.top + 14}px`;
  tip.hidden = false;
}

$("fit").addEventListener("click", () => setFollow(true));
$("project").addEventListener("change", (e) => connect(e.target.value));
$("show-packages").addEventListener("change", (e) => { state.showPackages = e.target.checked; graph.setShowPackages(state.showPackages); });

setFollow(true);
pollProjects();
setInterval(pollProjects, PROJECTS_POLL_MS);
requestAnimationFrame(frame);
