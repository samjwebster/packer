// Side panel for the test bench: drives the globals in sketch.js and mirrors its key bindings.
(() => {
  const $ = id => document.getElementById(id);
  const ABOUT = {
    1: "Shrinking-radius circle packing in reject mode: a circle is only stored if it touches nothing.",
    2: "Circles in clip mode: each is cut around the ones before it, giving rings and crescents. minKeep 0.2.",
    3: "Rotated rects of random size and aspect, half rejected on overlap, half clipped.",
    4: "Flow-field polylines clipped along their centerline, so every surviving piece keeps its width. Toggle bodies to see the thickened outlines.",
    5: "Concave polygons, an ellipse, a ring made by clipping, hatching via el.clipLines(), then straight lines and small fillers.",
    6: "Place shapes yourself. The preview shows what add() would store: green fits, orange gets clipped, red is rejected (with the reason).",
    7: "Three tiers of per-shape padding: big halos on the heroes, medium on the circles, tight lines. Compare padding modes here.",
    8: "The assertion suite (test/tests.js), run in the browser. The same tests run in Node with npm test.",
  };

  $("scene").innerHTML = Object.entries(SCENES).map(([k, s]) => `<option value="${k}">${k} · ${s.name}</option>`).join("");
  $("scene").onchange = () => { scene = +$("scene").value; start(); };
  $("regen").onclick = () => start();
  $("save").onclick = () => saveCanvas(`packer-${scene}`, "png");
  $("mode").onchange = () => { paddingMode = $("mode").value; start(); };

  const toggles = { debug: "showDebug", clipped: "highlightClipped", bodies: "showBodies", halos: "showHalos" };
  for (const [id, v] of Object.entries(toggles)) $(id).onchange = () => { window.eval(`${v} = ${$(id).checked}`); };

  $("ix-kind").innerHTML = KINDS.map(k => `<option>${k}</option>`).join("");
  $("ix-kind").onchange = () => (interactive.kind = $("ix-kind").value);
  $("ix-clip").onchange = () => (interactive.clip = $("ix-clip").checked);
  $("ix-size").oninput = () => (interactive.size = +$("ix-size").value);
  $("ix-angle").oninput = () => (interactive.angle = (+$("ix-angle").value * Math.PI) / 180);

  window.syncUI = () => {
    $("scene").value = scene;
    $("about").textContent = ABOUT[scene] || "";
    $("mode").value = paddingMode;
    for (const [id, v] of Object.entries(toggles)) $(id).checked = window.eval(v);
    $("ix").hidden = scene !== 6;
    $("ix-kind").value = interactive.kind;
    $("ix-clip").checked = interactive.clip;
    $("ix-size").value = interactive.size;
    $("ix-angle").value = Math.round(((interactive.angle * 180) / Math.PI % 360 + 360) % 360);
    $("tests").hidden = scene !== 8;
    if (scene === 8 && testResults) {
      const pass = testResults.filter(r => r.pass).length;
      $("tests").innerHTML = `<p class="${pass === testResults.length ? "ok" : "bad"}">${pass}/${testResults.length} passed</p>` +
        testResults.map(r => `<div class="${r.pass ? "ok" : "bad"}">${r.pass ? "PASS" : "FAIL"} ${r.name}${r.detail ? ` <span class="dim">— ${r.detail}</span>` : ""}</div>`).join("");
    }
    updateStats();
  };

  window.updateStats = () => {
    if (!packer || !stats) return;
    const reasons = Object.entries(stats.reasons).map(([k, v]) => `${k} ${v}`).join(" · ") || "–";
    $("stats").innerHTML =
      `<tr><td>elements</td><td>${packer.elements.length}</td></tr>` +
      `<tr><td>attempts</td><td>${stats.attempts}</td></tr>` +
      `<tr><td>clipped</td><td>${stats.clipped}</td></tr>` +
      `<tr><td>rejected</td><td>${reasons}</td></tr>` +
      `<tr><td>ms / attempt</td><td>${stats.attempts ? (stats.ms / stats.attempts).toFixed(3) : "–"}${gen ? " (running…)" : ""}</td></tr>`;
  };
})();
