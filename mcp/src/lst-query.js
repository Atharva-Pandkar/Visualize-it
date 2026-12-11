/* Slices of a lossless syntax tree. A full LST can have thousands of nodes, so every answer
   is one node, its ancestors, and its subtree cut to a depth and a node budget. */
const MAX_LEAF_TEXT = 200;

/** Offsets where each line starts. */
export function lineStarts(source) {
  const starts = [0];
  for (let i = 0; i < source.length; i += 1) if (source[i] === "\n") starts.push(i + 1);
  return starts;
}

/** 1-based line and column of an offset. */
export function lineColOf(starts, offset) {
  let lo = 0;
  let hi = starts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (starts[mid] <= offset) lo = mid; else hi = mid - 1;
  }
  return { line: lo + 1, col: offset - starts[lo] + 1 };
}

/** Offset of a 1-based line and column. Throws when the line is outside the file. */
export function offsetOf(starts, sourceLength, line, col = 1) {
  if (!Number.isInteger(line) || line < 1 || line > starts.length) throw new Error(`Line ${line} is outside the file (1-${starts.length}).`);
  const lineEnd = line < starts.length ? starts[line] - 1 : sourceLength;
  return Math.min(starts[line - 1] + Math.max(col, 1) - 1, lineEnd);
}

/** The node chain from the root to the deepest node that contains the offset. */
export function pathTo(tree, offset) {
  const chain = [tree];
  let node = tree;
  for (;;) {
    const kids = node.children || [];
    const next = kids.find((c) => c.start <= offset && offset < c.end);
    if (!next) return chain;
    chain.push(next);
    node = next;
  }
}

function rangeInfo(node, starts) {
  const a = lineColOf(starts, node.start);
  const b = lineColOf(starts, node.end);
  return { start: node.start, end: node.end, startLine: a.line, startCol: a.col, endLine: b.line, endCol: b.col };
}

/** Short description of a node, with no children. */
export function describe(node, starts) {
  const out = { type: node.type, kind: node.kind, range: rangeInfo(node, starts) };
  if (node.error) out.error = true;
  if (node.children) out.childCount = node.children.length;
  return out;
}

/**
 * Copy of a subtree, cut at `depth` levels and `maxNodes` nodes. Cut nodes keep their childCount.
 * @param {{ depth: number, maxNodes: number, includeTrivia: boolean }} limits
 */
export function prune(node, starts, { depth, maxNodes, includeTrivia }) {
  let budget = maxNodes;
  let cut = false;
  function copy(n, level) {
    budget -= 1;
    const out = describe(n, starts);
    if (!n.children) {
      out.text = n.text.length > MAX_LEAF_TEXT ? `${n.text.slice(0, MAX_LEAF_TEXT)}…` : n.text;
      return out;
    }
    const kids = includeTrivia ? n.children : n.children.filter((c) => c.kind !== "trivia");
    if (level >= depth || budget <= 0) {
      if (kids.length) { out.truncated = true; cut = true; }
      return out;
    }
    const children = [];
    for (const c of kids) {
      if (budget <= 0) { out.truncated = true; cut = true; break; }
      children.push(copy(c, level + 1));
    }
    out.children = children;
    return out;
  }
  const tree = copy(node, 0);
  return { tree, truncated: cut };
}
