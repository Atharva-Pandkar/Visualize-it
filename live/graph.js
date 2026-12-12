/* Copied from github.com/Atharva-Pandkar/viz-it-live plugin/viewer/graph.js. Change it there first, then copy it here. */
/* Graph model for the live view. It turns file outlines into nodes and links,
   finds what changed, and runs a small force layout. Node positions change every frame
   (physics), but the file outlines are replaced, never edited. */

const SPRING = { member: 46, import: 170 };
const REPULSION = 3200;
const GRAVITY = 0.0016;
const DAMPING = 0.82;
const MAX_SPEED = 18;

const stripExt = (p) => p.replace(/\.[^./]+$/, "");
const baseName = (p) => p.slice(p.lastIndexOf("/") + 1);
const fileId = (path) => `file:${path}`;
const compId = (path, name) => `comp:${path}#${name}`;
const pkgId = (name) => `pkg:${name}`;

/** Files push each other apart hard, components only a little, so components stay by their file. */
function repulsionWeight(a, b) {
  if (a.type === "component" && b.type === "component") return 0.25;
  if (a.type === "component" || b.type === "component") return 0.45;
  return 1.8;
}

export function createGraph() {
  let files = new Map();            // path -> latest outline event
  const nodes = new Map();          // id -> node (position is mutable)
  let links = [];                   // { key, from, to, type, born }
  const linkBirth = new Map();      // key -> time it first resolved

  const now = () => performance.now();

  function spawn(id, props, near) {
    if (nodes.has(id)) return nodes.get(id);
    const anchor = near && nodes.get(near);
    const spread = anchor ? 60 : 260;
    const node = {
      id, ...props,
      x: (anchor ? anchor.x : 0) + (Math.random() - 0.5) * spread,
      y: (anchor ? anchor.y : 0) + (Math.random() - 0.5) * spread,
      vx: 0, vy: 0, born: now(), pulse: 0, dying: 0,
    };
    nodes.set(id, node);
    return node;
  }

  /** Finds the file node an import points to: exact path, same path without extension, or an index file. */
  function resolveTarget(target) {
    if (files.has(target)) return fileId(target);
    const want = stripExt(target);
    for (const path of files.keys()) {
      if (stripExt(path) === want || stripExt(path) === `${target}/index`) return fileId(path);
    }
    return null;
  }

  function rebuildLinks(showPackages) {
    const next = [];
    for (const f of files.values()) {
      f.components.forEach((c) => next.push({ key: `m:${f.path}#${c.name}`, from: fileId(f.path), to: compId(f.path, c.name), type: "member" }));
      f.imports.forEach((imp) => {
        const to = imp.external ? (showPackages ? pkgId(imp.target) : null) : resolveTarget(imp.target);
        if (to && to !== fileId(f.path)) next.push({ key: `i:${f.path}>${to}`, from: fileId(f.path), to, type: "import", external: imp.external });
      });
    }
    links = next.map((l) => {
      if (!linkBirth.has(l.key)) linkBirth.set(l.key, now());
      return { ...l, born: linkBirth.get(l.key) };
    });
    const wanted = new Set(next.filter((l) => l.to.startsWith("pkg:")).map((l) => l.to));
    for (const [id, n] of nodes) if (n.type === "package" && !wanted.has(id) && !n.dying) n.dying = now();
    for (const id of wanted) {
      const n = nodes.get(id);
      if (n) n.dying = 0;
    }
  }

  /** Applies one file outline. Returns activity lines that say what is new. */
  function applyFile(event, { showPackages }) {
    const prev = files.get(event.path);
    const activity = [];
    if (event.op === "delete") {
      if (!prev) return activity;
      files = new Map([...files].filter(([p]) => p !== event.path));
      [fileId(event.path), ...prev.components.map((c) => compId(event.path, c.name))]
        .forEach((id) => { const n = nodes.get(id); if (n) n.dying = now(); });
      activity.push({ verb: "removed", kind: "file", name: baseName(event.path), path: event.path });
      rebuildLinks(showPackages);
      return activity;
    }
    files = new Map(files).set(event.path, event);
    const fid = fileId(event.path);
    if (!prev) activity.push({ verb: "created", kind: "file", name: baseName(event.path), path: event.path });
    const fileNode = spawn(fid, { type: "file", label: baseName(event.path), path: event.path, lang: event.lang, agent: event.agent });
    fileNode.dying = 0;
    fileNode.pulse = now();

    const before = new Set((prev?.components || []).map((c) => c.name));
    const after = new Set(event.components.map((c) => c.name));
    event.components.forEach((c) => {
      const node = spawn(compId(event.path, c.name), { type: "component", label: c.name, kind: c.kind, path: event.path }, fid);
      node.kind = c.kind;
      node.dying = 0;
      if (!before.has(c.name)) activity.push({ verb: "added", kind: c.kind, name: c.name, path: event.path });
    });
    (prev?.components || []).filter((c) => !after.has(c.name)).forEach((c) => {
      const n = nodes.get(compId(event.path, c.name));
      if (n) n.dying = now();
      activity.push({ verb: "removed", kind: c.kind, name: c.name, path: event.path });
    });

    const oldTargets = new Set((prev?.imports || []).map((i) => i.target));
    event.imports.filter((i) => !oldTargets.has(i.target)).forEach((i) => {
      activity.push({ verb: "linked", kind: i.external ? "package" : "import", name: i.external ? i.target : baseName(i.target), path: event.path });
    });
    if (showPackages) event.imports.filter((i) => i.external).forEach((i) => spawn(pkgId(i.target), { type: "package", label: i.target }, fid));
    rebuildLinks(showPackages);
    return activity;
  }

  function reset() {
    files = new Map();
    nodes.clear();
    linkBirth.clear();
    links = [];
  }

  function setShowPackages(show) {
    if (show) for (const f of files.values()) f.imports.filter((i) => i.external).forEach((i) => spawn(pkgId(i.target), { type: "package", label: i.target }, fileId(f.path)));
    rebuildLinks(show);
  }

  /** One physics step. Removes nodes that finished fading out. */
  function step(fadeMs) {
    const t = now();
    for (const [id, n] of nodes) if (n.dying && t - n.dying > fadeMs) nodes.delete(id);
    const list = [...nodes.values()];
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      for (let j = i + 1; j < list.length; j += 1) {
        const b = list[j];
        const dx = a.x - b.x || 0.01;
        const dy = a.y - b.y || 0.01;
        const d2 = Math.max(dx * dx + dy * dy, 80);
        const weight = repulsionWeight(a, b);
        const f = (REPULSION * weight) / d2;
        const d = Math.sqrt(d2);
        a.vx += (dx / d) * f; a.vy += (dy / d) * f;
        b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
      }
    }
    links.forEach((l) => {
      const a = nodes.get(l.from);
      const b = nodes.get(l.to);
      if (!a || !b) return;
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      const d = Math.sqrt(dx * dx + dy * dy) || 1;
      const k = l.type === "member" ? 0.14 : 0.01;
      const f = (d - SPRING[l.type]) * k;
      a.vx += (dx / d) * f; a.vy += (dy / d) * f;
      b.vx -= (dx / d) * f; b.vy -= (dy / d) * f;
    });
    list.forEach((n) => {
      n.vx = (n.vx - n.x * GRAVITY) * DAMPING;
      n.vy = (n.vy - n.y * GRAVITY) * DAMPING;
      const speed = Math.hypot(n.vx, n.vy);
      if (speed > MAX_SPEED) { n.vx *= MAX_SPEED / speed; n.vy *= MAX_SPEED / speed; }
      n.x += n.vx; n.y += n.vy;
    });
  }

  const stats = () => ({
    files: files.size,
    components: [...files.values()].reduce((s, f) => s + f.components.length, 0),
    links: links.filter((l) => l.type === "import").length,
  });

  return { applyFile, reset, step, stats, setShowPackages, nodes, getLinks: () => links };
}
