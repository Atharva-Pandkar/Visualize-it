/* Mounts the Viz-it Live viewer in the Live tab of the workspace.
   app.js calls window.liveViewer.start() when the tab opens and stop() when it closes. */
import { mountLiveViewer } from "./live-viewer.js";

const KEY = "vizLiveRelay";
const DEFAULT_RELAY = "http://127.0.0.1:4545";
const RELAY_RE = /^https?:\/\/[\w.\-:[\]]+$/;

function savedRelay() {
  try {
    const value = (localStorage.getItem(KEY) || "").replace(/\/$/, "");
    return RELAY_RE.test(value) ? value : DEFAULT_RELAY;
  } catch {
    return DEFAULT_RELAY;
  }
}

const root = document.getElementById("live-view");
const viewer = mountLiveViewer(root, { relay: savedRelay() });

const form = document.getElementById("lv-relay-form");
const input = document.getElementById("lv-relay-url");
const error = document.getElementById("lv-relay-error");
input.value = savedRelay();

form.addEventListener("submit", (ev) => {
  ev.preventDefault();
  const value = input.value.trim().replace(/\/$/, "");
  if (!RELAY_RE.test(value)) {
    error.textContent = "Type a URL such as http://127.0.0.1:4545.";
    input.setAttribute("aria-invalid", "true");
    return;
  }
  error.textContent = "";
  input.removeAttribute("aria-invalid");
  try { localStorage.setItem(KEY, value); } catch { /* private mode: keep it for this visit */ }
  viewer.setRelay(value);
});

root.querySelectorAll("[data-copy]").forEach((btn) => btn.addEventListener("click", async () => {
  await navigator.clipboard.writeText(btn.dataset.copy);
  btn.textContent = "Copied";
  setTimeout(() => { btn.textContent = "Copy"; }, 1500);
}));

/* ---------- Demo: plays a recorded session with no relay ---------- */
let active = false;
let recording = null;
const demoButtons = [...root.querySelectorAll("[data-demo-toggle]")];
const toolbarDemo = root.querySelector(".lv-demo-btn");

const setToolbarLabel = (text) => { toolbarDemo.textContent = text; };
const inDemo = () => root.classList.contains("demo-mode");

async function playDemo() {
  try {
    recording = recording || await (await fetch("live/demo-recording.json")).json();
  } catch {
    setToolbarLabel("Demo unavailable");
    return;
  }
  viewer.playDemo(recording, { onEnd: () => setToolbarLabel("Replay demo") });
  setToolbarLabel("Exit demo");
}

function exitDemo() {
  viewer.stop();
  setToolbarLabel("Watch demo");
  if (active) viewer.start();
}

demoButtons.forEach((btn) => btn.addEventListener("click", () => {
  const isToolbarExit = btn === toolbarDemo && inDemo() && toolbarDemo.textContent === "Exit demo";
  if (isToolbarExit) exitDemo();
  else playDemo();
}));

window.liveViewer = {
  start() { active = true; if (!inDemo()) viewer.start(); },
  stop() { active = false; viewer.stop(); setToolbarLabel("Watch demo"); },
};
window.dispatchEvent(new Event("live-viewer-ready"));
