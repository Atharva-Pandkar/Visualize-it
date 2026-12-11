/* Search the loaded snapshot. File search is immediate; symbol indexing is opt-in. */
(() => {
  const dialog = document.getElementById("code-search");
  const input = document.getElementById("code-search-input");
  const results = document.getElementById("search-results");
  const note = document.getElementById("search-note");
  const include = document.getElementById("index-functions");
  const open = document.getElementById("open-search");
  let repo = null;
  let revision = 0;
  let indexing = false;
  const LIMIT = 60;
  function draw() {
    if (!repo) return;
    const query = input.value.trim().toLowerCase();
    const graph = repo.graph;
    const files = repo.files.filter(f => !query || f.path.toLowerCase().includes(query))
      .map(f => ({ label: f.path, path: f.path, kind: "file" }));
    const symbols = (graph?.symbols || []).filter(s => ["function", "method"].includes(s.kind)
      && (!query || `${s.qualifiedName || s.name} ${s.path}`.toLowerCase().includes(query)))
      .map(s => ({ label: s.qualifiedName || s.name, path: s.path, kind: s.kind, range: s.range }));
    const matches = [...files, ...symbols];
    results.replaceChildren(...matches.slice(0, LIMIT).map(match => {
      const li = document.createElement("li");
      const button = document.createElement("button");
      button.type = "button";
      const label = document.createElement("strong"); label.textContent = match.label;
      const detail = document.createElement("small");
      detail.textContent = match.kind === "file" ? "File" : `${match.kind} · ${match.path} · line ${match.range.startLine}`;
      button.append(label, detail);
      button.onclick = () => { dialog.close(); window.openLst(repo, match.path, match.range); };
      li.append(button); return li;
    }));
    if (!indexing) {
      const coverage = graph ? ` Functions indexed in ${graph.files.length} files${graph.total > graph.files.length ? ` of ${graph.total} eligible files` : ""}; ${graph.failed.length} load failures.` : " Files only. Select Include functions to search code symbols.";
      note.textContent = `${matches.length ? `${matches.length} results${matches.length > LIMIT ? ` · showing first ${LIMIT}; narrow your search` : ""}.` : "No matches."}${coverage}`;
    }
  }
  window.addEventListener("repository-loaded", event => {
    revision++; repo = event.detail; indexing = false;
    open.disabled = false; include.disabled = false; include.textContent = "Include functions";
    input.value = ""; draw();
  });
  open.onclick = () => { draw(); dialog.showModal(); input.focus(); };
  document.getElementById("close-search").onclick = () => dialog.close();
  input.oninput = draw;
  document.getElementById("code-search-form").onsubmit = event => { event.preventDefault(); draw(); };
  dialog.addEventListener("close", () => open.focus());
  include.onclick = async () => {
    if (!repo || indexing) return;
    const snapshot = repo; const token = revision;
    indexing = true; include.disabled = true;
    try {
      if (!snapshot.graph) snapshot.graph = await window.buildCodeGraph(snapshot, (done, total) => {
        if (token === revision) note.textContent = `Indexing functions: ${done}/${total} files. File search remains available.`;
      });
      if (token !== revision) return;
      include.textContent = "Functions included";
    } catch (err) {
      if (token !== revision) return;
      note.textContent = `Could not index functions: ${err.message}. File search is still available.`;
      include.disabled = false; indexing = false; return;
    }
    if (token === revision) { indexing = false; draw(); }
  };
})();

