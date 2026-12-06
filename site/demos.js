// Demos for the packer site. Each demo is a p5 instance-mode sketch (several canvases on one page);
// the snippets on the page show the same calls in global mode.
(() => {
"use strict";

const PAL = ["#1f3a5f", "#3d7dd8", "#e4572e", "#f3a712", "#29a19c", "#8a5cc2"];
const BG = "#f7f6f2", INK = "#1d1d1f", MUTED = "#d9d6ce", RED = "#d62d20";
const $ = id => document.getElementById(id);
const restarts = {};

// seeded random, so "reject vs clip" can replay one sequence into two packers
function rng(seed) {
  let a = seed >>> 0 || 1;
  const f = () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  f.range = (lo, hi) => lo + (hi - lo) * f();
  f.pick = arr => arr[Math.floor(f() * arr.length)];
  return f;
}
const newSeed = () => (Math.random() * 2 ** 31) | 0;

// run a generator for up to `ms` per frame; returns null once it is finished
function step(gen, ms = 8) {
  if (!gen) return null;
  const t0 = performance.now();
  while (performance.now() - t0 < ms) if (gen.next().done) return null;
  return gen;
}

// p5 instance in a container; loops only while on screen
function sketch(id, w, h, fn) {
  return new p5(p => {
    fn(p);
    const setup = p.setup;
    p.setup = () => {
      p.createCanvas(w, h);
      setup && setup();
      new IntersectionObserver(([e]) => (e.isIntersecting ? p.loop() : p.noLoop())).observe(p.canvas);
    };
  }, $(id));
}

function drawEl(p, el, col = el.data.col) {
  if (el.isLine) {
    p.noFill(); p.stroke(col); p.strokeWeight(el.shape.weight);
    p.strokeCap({ butt: p.SQUARE, round: p.ROUND, square: p.PROJECT }[el.shape.cap]);
    p.strokeJoin(p.ROUND);
    el.drawLines(p);
  } else {
    p.noStroke(); p.fill(col);
    el.draw(p);
  }
}

function star(cx, cy, R, r, n, a) {
  const v = [];
  for (let i = 0; i < n * 2; i++) {
    const t = a + (i * Math.PI) / n, rr = i % 2 ? r : R;
    v.push([cx + Math.cos(t) * rr, cy + Math.sin(t) * rr]);
  }
  return v;
}

function wave(x, y, len, a, amp) {
  const pts = [], c = Math.cos(a), s = Math.sin(a);
  for (let i = 0; i <= 24; i++) {
    const u = (i / 24 - 0.5) * len, v = Math.sin((i / 24) * Math.PI * 3) * amp;
    pts.push([x + u * c - v * s, y + u * s + v * c]);
  }
  return pts;
}

const insideCanvas = p => p.mouseX >= 0 && p.mouseY >= 0 && p.mouseX <= p.width && p.mouseY <= p.height;
const pct = (a, b) => `${Math.round((100 * a) / b)}%`;

// ---------------------------------------------------------------------------
// Hero: every shape kind, clip mode, hover to inspect
// ---------------------------------------------------------------------------
sketch("hero", 1000, 380, p => {
  let packer, gen, stats, lastHover = null, hovering = false;

  function* run(r) {
    const N = 6000;
    for (let i = 0; i < N; i++) {
      const t = i / N, s = 70 * Math.pow(1 - t, 2.2) + 4;
      const x = r.range(0, p.width), y = r.range(0, p.height), a = r.range(0, Math.PI), k = r();
      const data = { col: r.pick(PAL) };
      const shape =
        k < 0.3 ? Packer.circle(x, y, s * r.range(0.5, 1), data) :
        k < 0.5 ? Packer.rect(x, y, s * r.range(0.8, 1.8), s * r.range(0.4, 1), a, data) :
        k < 0.65 ? Packer.ellipse(x, y, s, s * r.range(0.3, 0.7), a, data) :
        k < 0.8 ? Packer.polygon(star(x, y, s, s * 0.45, 5, a), data) :
        Packer.polyline(wave(x, y, s * 3, a, s * 0.25), Math.max(1.5, s * 0.12), data, "round");
      const t0 = performance.now();
      const el = packer.add(shape, true);
      stats.ms += performance.now() - t0;
      stats.tries++;
      if (el && el.clipped) stats.clipped++;
      yield;
    }
  }

  restarts.hero = () => {
    packer = new Packer(p.width, p.height, { padding: 3, margin: 8 });
    stats = { tries: 0, clipped: 0, ms: 0 };
    gen = run(rng(newSeed()));
  };

  p.setup = () => {
    restarts.hero();
    p.canvas.addEventListener("pointerenter", () => (hovering = true));
    p.canvas.addEventListener("pointerleave", () => (hovering = false));
  };

  p.draw = () => {
    gen = step(gen, 10);
    p.background(BG);
    for (const el of packer.elements) drawEl(p, el);

    const hit = hovering && insideCanvas(p) ? packer.elementsAt(p.mouseX, p.mouseY).pop() : null;
    if (hit) {
      p.noFill(); p.stroke(INK); p.strokeWeight(2); p.strokeJoin(p.ROUND);
      hit.draw(p);
    }
    if (hit !== lastHover) {
      lastHover = hit;
      $("hero-info").textContent = hit
        ? hit.isLine
          ? `el.kind "${hit.kind}"   clipped ${hit.clipped}   pieces ${hit.lines.length}   length ${hit.length.toFixed(0)} of ${hit.origLength.toFixed(0)} (${pct(hit.length, hit.origLength)})`
          : `el.kind "${hit.kind}"   clipped ${hit.clipped}   polygons ${hit.polygons.length}   holes ${hit.polygons.reduce((n, q) => n + q.length - 1, 0)}   area ${hit.area.toFixed(0)} of ${hit.origArea.toFixed(0)} (${pct(hit.area, hit.origArea)})`
        : " ";
    }
    $("hero-stats").textContent =
      `${packer.elements.length} elements · ${stats.tries} attempts · ${stats.clipped} clipped · ` +
      `${stats.tries ? (stats.ms / stats.tries).toFixed(2) : "–"} ms per add()${gen ? " · packing…" : ""}`;
  };
});

// ---------------------------------------------------------------------------
// Reject vs clip: one random sequence, two packers
// ---------------------------------------------------------------------------
const rc = { gen: null, A: null, B: null, dirty: 0 };

function* rcRun(r) {
  const N = 2500;
  for (let i = 0; i < N; i++) {
    const t = i / N;
    const shape = Packer.circle(r.range(0, 480), r.range(0, 480), (4 + 52 * Math.pow(1 - t, 1.6)) * r.range(0.6, 1), { col: r.pick(PAL) });
    rc.A.add(shape);
    rc.B.add(shape, true);
    yield;
  }
}

restarts.rc = () => {
  rc.A = new Packer(480, 480, { padding: 2, margin: 4 });
  rc.B = new Packer(480, 480, { padding: 2, margin: 4 });
  rc.gen = rcRun(rng(newSeed()));
};

function rcSketch(id, key, stepper) {
  sketch(id, 480, 480, p => {
    let drawn = -1;
    p.setup = () => { if (stepper) restarts.rc(); };
    p.draw = () => {
      if (stepper) {
        const had = !!rc.gen;
        rc.gen = step(rc.gen);
        if (had) rc.dirty++;
      }
      const packer = rc[key];
      if (!packer || drawn === rc.dirty) return;
      drawn = rc.dirty;
      p.background(BG);
      for (const el of packer.elements) drawEl(p, el);
      const clipped = packer.elements.filter(e => e.clipped).length;
      $(`${id}-stats`).textContent = `${packer.elements.length} kept${key === "B" ? `, ${clipped} clipped` : ""}`;
    };
  });
}
rcSketch("rc-reject", "A", true);
rcSketch("rc-clip", "B", false);

// ---------------------------------------------------------------------------
// Lines: flow lines clipped around obstacles and each other
// ---------------------------------------------------------------------------
sketch("lines", 480, 480, p => {
  let packer, gen, dirty = true;
  const pieces = $("lines-pieces");
  pieces.onchange = () => (dirty = true);

  function* run(r) {
    p.noiseSeed(r() * 1e6);
    for (let i = 0; i < 7; i++) {
      packer.add(Packer.circle(r.range(40, 440), r.range(40, 440), r.range(18, 50), { col: MUTED }));
      yield;
    }
    for (let i = 0; i < 1600; i++) {
      let x = r.range(0, p.width), y = r.range(0, p.height);
      const pts = [], n = Math.floor(r.range(30, 120));
      for (let k = 0; k < n; k++) {
        pts.push([x, y]);
        const a = p.noise(x * 0.005, y * 0.005) * p.TWO_PI * 2;
        x += Math.cos(a) * 3; y += Math.sin(a) * 3;
      }
      packer.add(Packer.polyline(pts, r.pick([1.5, 2.5, 4]), { col: INK }, "round"), { clip: true, minLength: 8 });
      dirty = true;
      yield;
    }
  }

  restarts.lines = () => {
    packer = new Packer(p.width, p.height, { padding: 3, margin: 6 });
    gen = run(rng(newSeed()));
  };
  p.setup = restarts.lines;

  p.draw = () => {
    gen = step(gen);
    if (!dirty) return;
    dirty = false;
    p.background(BG);
    p.strokeJoin(p.ROUND); p.strokeCap(p.ROUND);
    for (const el of packer.elements) {
      if (!el.isLine) { drawEl(p, el); continue; }
      if (!pieces.checked) { drawEl(p, el); continue; }
      p.noFill(); p.strokeWeight(el.shape.weight);
      el.lines.forEach((pl, k) => {
        p.stroke(PAL[(el.id * 5 + k) % PAL.length]);
        p.beginShape();
        for (const [x, y] of pl) p.vertex(x, y);
        p.endShape();
      });
    }
  };
});

// ---------------------------------------------------------------------------
// Padding: per-shape halos and paddingMode
// ---------------------------------------------------------------------------
sketch("pad", 480, 480, p => {
  let packer, gen, dirty = true;
  const mode = $("pad-mode");
  const notes = { max: "gap = the larger padding", sum: "gap = both paddings added", new: "gap = the incoming shape's padding" };
  mode.onchange = () => restarts.pad();

  function* run(r) {
    const N = 2500;
    for (let i = 0; i < N; i++) {
      const t = i / N, big = r() < 0.12;
      const shape = Packer.circle(r.range(0, p.width), r.range(0, p.height), (3 + 40 * Math.pow(1 - t, 2)) * r.range(0.6, 1),
        { col: big ? PAL[2] : PAL[0] });
      shape.padding = big ? 16 : 2;
      if (packer.add(shape)) dirty = true;
      yield;
    }
  }

  restarts.pad = () => {
    $("pad-mode-note").textContent = notes[mode.value];
    packer = new Packer(p.width, p.height, { padding: 2, margin: 4, paddingMode: mode.value });
    gen = run(rng(newSeed()));
    dirty = true;
  };
  p.setup = restarts.pad;

  p.draw = () => {
    gen = step(gen);
    if (!dirty) return;
    dirty = false;
    p.background(BG);
    p.noFill(); p.strokeJoin(p.ROUND);
    for (const el of packer.elements) {
      const c = p.color(el.data.col); c.setAlpha(40);
      p.stroke(c); p.strokeWeight(2 * el.padding);
      el.draw(p);
    }
    for (const el of packer.elements) drawEl(p, el);
  };
});

// ---------------------------------------------------------------------------
// Interactive: preview under the cursor, click to add
// ---------------------------------------------------------------------------
sketch("ix", 480, 480, p => {
  let packer, hovering = false, n = 0;
  const ui = { kind: $("ix-kind"), clip: $("ix-clip"), size: $("ix-size"), angle: $("ix-angle") };

  function shapeAt(x, y) {
    const s = +ui.size.value, a = (+ui.angle.value * Math.PI) / 180, data = { col: PAL[n % PAL.length] };
    switch (ui.kind.value) {
      case "rect": return Packer.rect(x, y, s * 1.6, s * 0.8, a, data);
      case "line": {
        const c = Math.cos(a) * s, d = Math.sin(a) * s;
        return Packer.line(x - c, y - d, x + c, y + d, Math.max(3, s * 0.12), data, "round");
      }
      case "star": return Packer.polygon(star(x, y, s * 0.7, s * 0.3, 5, a), data);
      default: return Packer.circle(x, y, s * 0.5, data);
    }
  }

  restarts.ix = () => {
    packer = new Packer(p.width, p.height, { padding: 3, margin: 4 });
    const r = rng(newSeed());
    for (let i = 0; i < 300 && packer.elements.length < 14; i++)
      packer.add(Packer.circle(r.range(0, 480), r.range(0, 480), r.range(14, 46), { col: r.pick(PAL) }));
    n = 0;
  };

  p.setup = () => {
    restarts.ix();
    p.canvas.addEventListener("pointerenter", () => (hovering = true));
    p.canvas.addEventListener("pointerleave", () => { hovering = false; $("ix-info").textContent = " "; });
  };

  p.mousePressed = () => {
    if (!insideCanvas(p)) return;
    if (packer.add(shapeAt(p.mouseX, p.mouseY), ui.clip.checked)) n++;
  };

  p.draw = () => {
    p.background(BG);
    for (const el of packer.elements) drawEl(p, el);
    if (!hovering || !insideCanvas(p)) return;

    const shape = shapeAt(p.mouseX, p.mouseY);
    const ghost = packer.preview(shape, ui.clip.checked);
    const raw = packer.preview(shape, { force: true }); // the unclipped outline, for reference
    const ctx = p.drawingContext;

    if (ghost) {
      const c = p.color(shape.data.col); c.setAlpha(150);
      drawEl(p, ghost, c);
    }
    ctx.setLineDash([4, 4]);
    p.noFill(); p.stroke(ghost ? INK : RED); p.strokeWeight(1.25); p.strokeJoin(p.ROUND);
    if (raw) raw.draw(p);
    ctx.setLineDash([]);

    $("ix-info").textContent = ghost
      ? `preview() → ${ghost.kind}, clipped ${ghost.clipped}, ` +
        (ghost.isLine ? `${ghost.lines.length} piece(s), length ${pct(ghost.length, ghost.origLength)}` : `area ${pct(ghost.area, ghost.origArea)}`)
      : `preview() → null   lastRejection "${packer.lastRejection}"`;
  };
});

// ---------------------------------------------------------------------------
// Filling: hatching via clipLines, contours via contours()
// ---------------------------------------------------------------------------
sketch("fill", 480, 480, p => {
  let packer, gen, dirty = true;

  function hatch(el, a, gap) {
    const b = el.bbox, d = Math.hypot(b.maxX - b.minX, b.maxY - b.minY);
    const cx = (b.minX + b.maxX) / 2, cy = (b.minY + b.maxY) / 2, c = Math.cos(a), s = Math.sin(a), lines = [];
    for (let t = -d / 2; t < d / 2; t += gap) {
      const x = cx - s * t, y = cy + c * t;
      lines.push([[x - c * d, y - s * d], [x + c * d, y + s * d]]);
    }
    return el.clipLines(lines, 2);
  }

  function* run(r) {
    const N = 500;
    for (let i = 0; i < N; i++) {
      const t = i / N, s = 20 + 90 * Math.pow(1 - t, 1.5), x = r.range(0, p.width), y = r.range(0, p.height), a = r.range(0, Math.PI), k = r();
      const data = { col: r.pick(PAL) };
      const shape =
        k < 0.35 ? Packer.circle(x, y, s * 0.6, data) :
        k < 0.6 ? Packer.rect(x, y, s * 1.3, s * 0.7, a, data) :
        k < 0.8 ? Packer.polygon(star(x, y, s * 0.75, s * 0.4, 6, a), data) :
        Packer.ellipse(x, y, s * 0.7, s * 0.4, a, data);
      const el = packer.add(shape, { clip: true, minKeep: 0.3 });
      if (el) {
        if (r() < 0.55) el.data.hatch = hatch(el, r.range(0, Math.PI), r.pick([4, 5, 7]));
        else el.data.rings = el.contours(r.pick([4, 5, 6])).flat();
        dirty = true;
      }
      yield;
    }
  }

  restarts.fill = () => {
    packer = new Packer(p.width, p.height, { padding: 5, margin: 8 });
    gen = run(rng(newSeed()));
  };
  p.setup = restarts.fill;

  p.draw = () => {
    gen = step(gen);
    if (!dirty) return;
    dirty = false;
    p.background(BG);
    p.noFill(); p.strokeJoin(p.ROUND); p.strokeCap(p.ROUND);
    for (const el of packer.elements) {
      p.stroke(el.data.col);
      p.strokeWeight(1.4);
      el.draw(p);
      p.strokeWeight(1);
      if (el.data.hatch) for (const [a, b] of el.data.hatch) p.line(a[0], a[1], b[0], b[1]);
      if (el.data.rings) for (const ring of el.data.rings) {
        p.beginShape();
        for (const [x, y] of ring) p.vertex(x, y);
        p.endShape();
      }
    }
  };
});

// ---------------------------------------------------------------------------
// restart buttons, code highlighting
// ---------------------------------------------------------------------------
for (const b of document.querySelectorAll("[data-restart]")) b.onclick = () => restarts[b.dataset.restart]();

const KW = /\b(const|let|new|return|for|of|in|if|else|function|true|false|null|class)\b/;
const TOKENS = new RegExp(String.raw`(\/\/.*$|<!--[\s\S]*?-->)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|\x60[^\x60]*\x60)|${KW.source}|\b(\d+(?:\.\d+)?)\b`, "gm");
const esc = s => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
for (const code of document.querySelectorAll("pre > code")) {
  const src = code.textContent;
  let out = "", last = 0, m;
  TOKENS.lastIndex = 0;
  while ((m = TOKENS.exec(src))) {
    const cls = m[1] ? "c" : m[2] ? "s" : m[3] ? "k" : "n";
    out += esc(src.slice(last, m.index)) + `<span class="${cls}">${esc(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  code.innerHTML = out + esc(src.slice(last));
}
})();
