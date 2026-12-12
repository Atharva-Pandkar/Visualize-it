/* Copied from github.com/Atharva-Pandkar/viz-it-live plugin/viewer/live-viewer.js. Change it there first, then copy it here. */
/* Live viewer that mounts inside any element. It reads the relay stream and draws files,
   components and connections as they appear. The host page gives the markup: elements with
   data-live="canvas|project|stats|status|packages|follow|empty|tooltip|activity".
   Colors come from CSS variables on the root element, so a host page can theme it. */
import { createGraph } from "./graph.js";

const FADE_MS = 700;
const GROW_MS = 520;
const LINK_DRAW_MS = 750;
const PULSE_MS = 1100;
const SNAPSHOT_STAGGER_MS = 70;
const MAX_FEED = 80;
const PROJECTS_POLL_MS = 3000;
const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)").matches;
const VERB_TEXT = { created: "Created", added: "Added", removed: "Removed", linked: "Connected to", loaded: "Loaded" };
const FONT = "ui-sans-serif, system-ui, sans-serif";

const DEFAULT_PALETTE = {
  file: "#3b82f6", component: "#3ecf8e", class: "#f59e0b", function: "#a78bfa", interface: "#f472b6",
  package: "#64748b", muted: "#8b98a8", text: "#e6edf3", subtext: "#aab6c4", nodeFill: "#151b23",
  nodeHover: "#1d2633", link: "rgba(96,165,250,.75)", linkExternal: "rgba(100,116,139,.55)",
  member: "rgba(139,152,168,.28)", pulse: "62,207,142", packageText: "#0d1117",
};

function readPalette(root) {
  const css = getComputedStyle(root);
  const pick = (name, fallback) => css.getPropertyValue(`--live-${name}`).trim() || fallback;
  const p = Object.fromEntries(Object.entries(DEFAULT_PALETTE).map(([k, v]) => [k, pick(k.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`), v)]));
  return { ...p, type: p.interface, import: p.file };
}

const ease = (t) => 1 - (1 - t) ** 3;
const easeBack = (t) => 1 + 2.2 * (t - 1) ** 3 + 1.2 * (t - 1) ** 2;
const progress = (born, ms) => (REDUCED_MOTION ? 1 : Math.min(1, (performance.now() - born) / ms));
const alphaOf = (n) => (n.dying ? Math.max(0, 1 - (performance.now() - n.dying) / FADE_MS) : 1);

export function mountLiveViewer(root, { relay = "" } = {}) {
  let RELAY = relay.replace(/\/$/, "");
  const el = (name) => root.querySelector(`[data-live="${name}"]`);
  const canvas = el("canvas");
  const ctx = canvas.getContext("2d");
  const graph = createGraph();
  const camera = { x: 0, y: 0, zoom: 1, follow: true };
  const state = { project: "", source: null, showPackages: el("packages")?.checked ?? true, hover: null, running: false };
  let palette = readPalette(root);
  let pollTimer = null;
  let rafId = 0;
  let demoTimers = [];

  /* ---------- Stream ---------- */

  function setOnline(on) {
    el("status")?.classList.toggle("on", on);
  }

  function connect(project) {
    state.source?.close();
    state.source = null;
    graph.reset();
    el("activity").replaceChildren();
    state.project = project;
    if (!project || !state.running) return;
    const source = new EventSource(`${RELAY}/stream?project=${encodeURIComponent(project)}`);
    source.addEventListener("snapshot", (e) => replaySnapshot(JSON.parse(e.data).files));
    source.addEventListener("change", (e) => applyChange(JSON.parse(e.data)));
    source.addEventListener("reset", () => connect(project));
    source.onopen = () => setOnline(true);
    source.onerror = () => setOnline(false);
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
      root.classList.remove("relay-down");
      const select = el("project");
      const current = state.project || projects[0]?.project || "";
      const options = projects.map((p) => new Option(`${p.project} (${p.files})`, p.project));
      if (!options.length) options.push(new Option("Waiting for an agent…", ""));
      select.replaceChildren(...options);
      select.value = current;
      if (current !== state.project) connect(current);
    } catch {
      setOnline(false);
      root.classList.add("relay-down");
    }
  }

  /* ---------- Activity feed ---------- */

  function addFeed(item, ts) {
    const li = document.createElement("li");
    const dot = document.createElement("i");
    dot.style.background = item.verb === "removed" ? "#ef4444" : palette[item.kind] || palette.muted;
    const what = document.createElement("span");
    what.className = "what";
    const kindWord = item.kind === "import" || item.verb === "loaded" ? "" : `${item.kind} `;
    const strong = document.createElement("b");
    strong.textContent = item.name;
    what.append(`${VERB_TEXT[item.verb] || item.verb} ${kindWord}`, strong);
    const time = document.createElement("time");
    time.textContent = new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    const where = document.createElement("span");
    where.className = "where";
    where.textContent = item.agent ? `${item.path} · ${item.agent}` : item.path;
    li.append(dot, what, time, where);
    const list = el("activity");
    list.prepend(li);
    while (list.children.length > MAX_FEED) list.lastChild.remove();
  }

  /* ---------- Drawing ---------- */

  function drawArrow(a, b) {
    const ang = Math.atan2(b.y - a.y, b.x - a.x);
    const tx = b.x - Math.cos(ang) * 22;
    const ty = b.y - Math.sin(ang) * 14;
    ctx.fillStyle = palette.link;
    ctx.beginPath();
    ctx.moveTo(tx, ty);
    ctx.lineTo(tx - Math.cos(ang - 0.45) * 8, ty - Math.sin(ang - 0.45) * 8);
    ctx.lineTo(tx - Math.cos(ang + 0.45) * 8, ty - Math.sin(ang + 0.45) * 8);
    ctx.fill();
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
      ctx.strokeStyle = palette.member;
      ctx.lineWidth = 1;
      ctx.stroke();
      return;
    }
    ctx.strokeStyle = l.external ? palette.linkExternal : palette.link;
    ctx.lineWidth = l.external ? 1 : 1.6;
    ctx.stroke();
    if (p < 1) {
      ctx.fillStyle = palette.component;
      ctx.beginPath();
      ctx.arc(ex, ey, 3.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (!l.external) {
      drawArrow(a, b);
    }
  }

  function drawPulse(n) {
    const t = REDUCED_MOTION ? 1 : (performance.now() - n.pulse) / PULSE_MS;
    if (!n.pulse || t >= 1) return;
    ctx.strokeStyle = `rgba(${palette.pulse},${0.7 * (1 - t)})`;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(n.x, n.y, 18 + 40 * ease(t), 0, Math.PI * 2);
    ctx.stroke();
  }

  function drawFile(n) {
    ctx.font = `600 12px ${FONT}`;
    const w = ctx.measureText(n.label).width + 26;
    const hovered = state.hover === n;
    ctx.beginPath();
    ctx.roundRect(n.x - w / 2, n.y - 13, w, 26, 7);
    ctx.fillStyle = hovered ? palette.nodeHover : palette.nodeFill;
    ctx.fill();
    ctx.strokeStyle = palette.file;
    ctx.lineWidth = hovered ? 2 : 1.2;
    ctx.stroke();
    ctx.fillStyle = palette.file;
    ctx.fillRect(n.x - w / 2 + 7, n.y - 4, 4, 8);
    ctx.fillStyle = palette.text;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(n.label, n.x - w / 2 + 16, n.y + 0.5);
  }

  function drawPackage(n) {
    ctx.font = `500 11px ${FONT}`;
    const w = ctx.measureText(n.label).width + 16;
    ctx.beginPath();
    ctx.roundRect(n.x - w / 2, n.y - 10, w, 20, 10);
    ctx.fillStyle = palette.package;
    ctx.fill();
    ctx.fillStyle = palette.packageText;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(n.label, n.x, n.y + 0.5);
  }

  function drawComponent(n) {
    const isComponent = n.kind === "component";
    const r = isComponent ? 7.5 : 5.5;
    ctx.fillStyle = palette[n.kind] || palette.muted;
    ctx.beginPath();
    ctx.arc(n.x, n.y, state.hover === n ? r + 2 : r, 0, Math.PI * 2);
    ctx.fill();
    ctx.font = `${isComponent ? "600 " : ""}11px ${FONT}`;
    ctx.fillStyle = isComponent ? palette.text : palette.subtext;
    ctx.textAlign = "left";
    ctx.textBaseline = "middle";
    ctx.fillText(n.label, n.x + r + 5, n.y + 0.5);
  }

  function drawNode(n) {
    const s = easeBack(progress(n.born, GROW_MS));
    ctx.globalAlpha = alphaOf(n);
    ctx.save();
    ctx.translate(n.x, n.y);
    ctx.scale(s, s);
    ctx.translate(-n.x, -n.y);
    if (n.type === "file") drawFile(n);
    else if (n.type === "package") drawPackage(n);
    else drawComponent(n);
    ctx.restore();
    ctx.globalAlpha = 1;
    if (n.type === "file") drawPulse(n);
  }

  function followCamera(w, h) {
    if (!camera.follow || !graph.nodes.size) return;
    const list = [...graph.nodes.values()];
    const xs = list.map((n) => n.x);
    const ys = list.map((n) => n.y);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const zoom = Math.min(1.4, Math.min(w / (maxX - minX + 240), h / (maxY - minY + 200)));
    camera.x += ((minX + maxX) / 2 - camera.x) * 0.06;
    camera.y += ((minY + maxY) / 2 - camera.y) * 0.06;
    camera.zoom += (zoom - camera.zoom) * 0.06;
  }

  function renderStats() {
    const stats = el("stats");
    if (!stats) return;
    const s = graph.stats();
    const parts = [[s.files, "files"], [s.components, "components"], [s.links, "connections"]];
    stats.replaceChildren(...parts.flatMap(([n, label], i) => {
      const b = document.createElement("b");
      b.textContent = String(n);
      return [i ? " · " : "", b, ` ${label}`];
    }));
  }

  function frame() {
    if (!state.running) return;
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
    renderStats();
    el("empty").hidden = graph.nodes.size > 0;
    rafId = requestAnimationFrame(frame);
  }

  /* ---------- Interaction ---------- */

  const toWorld = (ev) => {
    const r = canvas.getBoundingClientRect();
    return { x: (ev.clientX - r.left - r.width / 2) / camera.zoom + camera.x, y: (ev.clientY - r.top - r.height / 2) / camera.zoom + camera.y };
  };

  function setFollow(on) {
    camera.follow = on;
    el("follow")?.classList.toggle("active", on);
    el("follow")?.setAttribute("aria-pressed", String(on));
  }

  function showTooltip(n, ev) {
    const tip = el("tooltip");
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

  let drag = null;
  canvas.addEventListener("pointerdown", (ev) => { drag = { x: ev.clientX, y: ev.clientY }; setFollow(false); });
  addEventListener("pointerup", () => { drag = null; });
  canvas.addEventListener("pointerleave", () => { state.hover = null; el("tooltip").hidden = true; });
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
  el("follow")?.addEventListener("click", () => setFollow(true));
  el("project").addEventListener("change", (e) => connect(e.target.value));
  el("packages")?.addEventListener("change", (e) => { state.showPackages = e.target.checked; graph.setShowPackages(state.showPackages); });

  /** Starts polling, streaming and drawing. Safe to call more than once. */
  function start() {
    if (state.running) return;
    state.running = true;
    palette = readPalette(root);
    setFollow(true);
    pollProjects();
    pollTimer = setInterval(pollProjects, PROJECTS_POLL_MS);
    rafId = requestAnimationFrame(frame);
  }

  /** Stops network use, demo playback and drawing while the viewer is hidden. */
  function stop() {
    state.running = false;
    demoTimers.forEach(clearTimeout);
    demoTimers = [];
    root.classList.remove("demo-mode");
    clearInterval(pollTimer);
    cancelAnimationFrame(rafId);
    state.source?.close();
    state.source = null;
    state.project = "";
    setOnline(false);
  }

  /** Points the viewer at another relay. Restarts it when it is running. */
  function setRelay(url) {
    const wasRunning = state.running;
    stop();
    connect("");
    RELAY = url.replace(/\/$/, "");
    if (wasRunning) start();
  }

  /** Plays a recorded session ({ project, events: [{ at, event }] }) with no relay.
      onEnd runs after the last event. */
  function playDemo(recording, { onEnd } = {}) {
    stop();
    connect("");
    state.running = true;
    palette = readPalette(root);
    root.classList.remove("relay-down");
    root.classList.add("demo-mode");
    setFollow(true);
    el("project").replaceChildren(new Option(`${recording.project} (demo)`, ""));
    setOnline(true);
    const events = Array.isArray(recording.events) ? recording.events : [];
    demoTimers = events.map(({ at, event }) => setTimeout(() => applyChange({ ...event, ts: Date.now() }), Number(at) || 0));
    const lastAt = Math.max(0, ...events.map((e) => Number(e.at) || 0));
    if (onEnd) demoTimers.push(setTimeout(onEnd, lastAt + 1200));
    rafId = requestAnimationFrame(frame);
  }

  return { start, stop, setRelay, playDemo };
}
