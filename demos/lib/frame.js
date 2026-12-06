// Lets the demos page drive a sketch running in an iframe (works from file:// too):
//   parent -> { cmd: "save" } | { cmd: "seed", seed }
//   sketch -> { demo, seed, running } a few times a second
// Load after the sketch. Expects the sketch's global `seed`.
(function () {
  const name = document.body.dataset.demo || "demo";
  window.addEventListener("message", e => {
    const m = e.data || {};
    if (m.cmd === "save") saveCanvas(`${name}_${typeof seed !== "undefined" ? seed : "x"}`, "png");
    if (m.cmd === "seed") {
      const q = new URLSearchParams(location.search);
      q.set("seed", m.seed);
      location.search = q.toString();
    }
  });
  const report = () => {
    if (window.parent === window) return;
    const running = typeof isLooping === "function" ? isLooping() : true;
    window.parent.postMessage({ demo: name, seed: typeof seed !== "undefined" ? seed : null, running }, "*");
  };
  setInterval(report, 400);
})();
