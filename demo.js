/* A scripted illustration, with no network requests or repository data. */
(() => {
  const demo = document.getElementById("graph-demo");
  const toggle = document.getElementById("demo-toggle");
  const steps = [...demo.querySelectorAll("[data-demo-step]")];
  const captions = ["Start with the whole repository.", "Expand folders to find your bearings.", "Open a folder. Discover its files.", "Look inside a file. Find its functions.", "Follow imports. Understand the connections."];
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  let paused = motion.matches;
  let visible = false;
  let timer;
  let step = paused ? 4 : 0;
  function paint() {
    demo.dataset.step = step;
    document.getElementById("demo-caption").textContent = captions[step];
    document.getElementById("demo-counter").textContent = `0${step + 1} / 05`;
    steps.forEach((button, i) => button.setAttribute("aria-pressed", String(i === step)));
    toggle.textContent = paused ? "Play" : "Pause";
    toggle.setAttribute("aria-label", `${paused ? "Play" : "Pause"} walkthrough`);
  }
  function schedule() {
    clearTimeout(timer);
    if (!paused && visible && !document.hidden) timer = setTimeout(() => {
      step = (step + 1) % captions.length; paint(); schedule();
    }, step === 4 ? 5000 : 3000);
  }
  toggle.onclick = () => { paused = !paused; paint(); schedule(); };
  document.getElementById("demo-replay").onclick = () => { step = 0; paused = motion.matches; paint(); schedule(); };
  steps.forEach((button, i) => { button.onclick = () => { step = i; paused = true; paint(); schedule(); }; });
  new IntersectionObserver(entries => { visible = entries[0].isIntersecting; schedule(); }, { threshold: .2 }).observe(demo);
  document.addEventListener("visibilitychange", schedule);
  motion.addEventListener("change", () => { if (motion.matches) { paused = true; step = 4; paint(); schedule(); } });
  paint();
})();
