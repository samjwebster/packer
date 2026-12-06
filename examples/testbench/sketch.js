// Packer test bench. The side panel (ui.js) mirrors every key below.
//   1–8  switch scene        r  regenerate         d  toggle quadtree
//   h    highlight clipped    b  show line bodies   p  show padding halos   s  save
//   m    cycle padding mode (max / new / sum) and regenerate — compare in scene 7
// Interactive scene (6):
//   c  cycle shape   k  toggle clip   q/e  rotate   scroll  resize   drag  draw a line

const PAL = ["#264653", "#2a9d8f", "#e9c46a", "#f4a261", "#e76f51", "#6d597a", "#355070"];
const BG = "#f7f6f2";

let packer, gen, stats, D;
let scene = 1;
let showDebug = false, highlightClipped = true, showBodies = false, showHalos = false;
let paddingMode = "max"; // "max" | "new" | "sum" — press m to cycle (and regenerate)
const PADDING_MODES = ["max", "new", "sum"];
let testResults = null;

const SCENES = {
  1: { name: "Circles · reject on overlap", run: sceneCirclesReject },
  2: { name: "Circles · clip (rings, crescents)", run: sceneCirclesClip },
  3: { name: "Rotated rects · 50% clip", run: sceneRects },
  4: { name: "Flow lines · centerline clip", run: sceneLines },
  5: { name: "Mixed · concave polys, hatching, lines", run: sceneMixed },
  6: { name: "Interactive", run: null },
  7: { name: "Per-shape padding · big halos, tight lines", run: scenePadding },
  8: { name: "Unit tests", run: null },
};

function setup() {
  const st = document.getElementById("stage"); // the canvas fills the stage beside the panel
  createCanvas(floor(max(320, st.clientWidth - 2)), floor(max(320, st.clientHeight - 2))).parent("stage");
  D = min(width, height);
  textFont("monospace");
  const h = int(location.hash.slice(1)); // e.g. index.html#4 opens scene 4
  if (h >= 1 && h <= 8) scene = h;
  start();
}

function start() {
  randomSeed(Date.now());
  noiseSeed(Date.now());
  packer = new Packer(width, height, { padding: 0.004 * D, margin: 0.02 * D, paddingMode });
  stats = { attempts: 0, added: 0, clipped: 0, reasons: {}, ms: 0 };
  gen = SCENES[scene].run ? SCENES[scene].run() : null;
  if (scene === 8) testResults = runPackerTests();
  if (typeof syncUI === "function") syncUI();
}

function draw() {
  // run the scene generator for a fixed time budget per frame
  if (gen) {
    const t0 = performance.now();
    while (performance.now() - t0 < 14) {
      if (gen.next().done) { gen = null; break; }
    }
    stats.ms += performance.now() - t0;
  }

  background(BG);
  if (showHalos) for (const el of packer.elements) drawHalo(el);
  for (const el of packer.elements) drawElement(el);
  if (scene === 6) drawInteractive();
  if (showDebug) packer.debug(null, color(220, 40, 40, 70));
  if (typeof updateStats === "function" && frameCount % 6 === 0) updateStats();
}

// -----------------------------------------------------------------------------
// Drawing
// -----------------------------------------------------------------------------

function drawElement(el, alpha = 255) {
  const c = color(el.data?.col ?? "#333");
  c.setAlpha(alpha);

  if (el.isLine) {
    noFill();
    stroke(c);
    strokeWeight(el.shape.weight);
    strokeCap({ butt: SQUARE, round: ROUND, square: PROJECT }[el.shape.cap]);
    strokeJoin(ROUND);
    el.drawLines();
    if (showBodies) {
      stroke(220, 40, 40, 160); strokeWeight(0.75); noFill();
      el.draw();
    }
  } else if (el.data?.hatch) {
    stroke(c); strokeWeight(el.data.hatchWeight); strokeCap(ROUND); noFill();
    for (const seg of el.data.hatch) line(seg[0][0], seg[0][1], seg[seg.length - 1][0], seg[seg.length - 1][1]);
    strokeWeight(1.25);
    el.draw();
  } else {
    noStroke();
    fill(c);
    el.draw();
  }

  if (highlightClipped && el.clipped && !el.isLine) {
    noFill(); stroke(220, 40, 40); strokeWeight(1.25);
    el.draw();
  }
}

// Stroking the outline with weight 2*padding (round joins) paints exactly the
// region within `padding` of the shape: its halo.
function drawHalo(el) {
  if (!(el.padding > 0)) return;
  const c = color(el.data?.col ?? "#333");
  c.setAlpha(45);
  noFill(); stroke(c); strokeJoin(ROUND); strokeCap(ROUND);
  if (el.isLine) {
    strokeWeight(el.shape.weight + 2 * el.padding);
    el.drawLines();
  } else {
    strokeWeight(2 * el.padding);
    el.draw();
  }
}

// -----------------------------------------------------------------------------
// Helpers
// -----------------------------------------------------------------------------

function attempt(shape, clip) {
  stats.attempts++;
  const el = packer.add(shape, clip);
  if (el) {
    stats.added++;
    if (el.clipped) stats.clipped++;
  } else {
    stats.reasons[packer.lastRejection] = (stats.reasons[packer.lastRejection] || 0) + 1;
  }
  return el;
}

const col = () => ({ col: random(PAL) });

function starVerts(x, y, r1, r2, n, rot = 0) {
  const v = [];
  for (let i = 0; i < n * 2; i++) {
    const a = rot + (i / (n * 2)) * TWO_PI, r = i % 2 ? r2 : r1;
    v.push([x + cos(a) * r, y + sin(a) * r]);
  }
  return v;
}

function hatchLines(angle, spacing) {
  // parallel lines covering the whole canvas; clipLines() trims them to a shape
  const out = [], c = cos(angle), s = sin(angle), R = D * 1.5;
  for (let t = -R; t <= R; t += spacing) {
    const cx = width / 2 - s * t, cy = height / 2 + c * t;
    out.push([[cx - c * R, cy - s * R], [cx + c * R, cy + s * R]]);
  }
  return out;
}

// -----------------------------------------------------------------------------
// Scenes (generators: yield after each attempt so the packing animates)
// -----------------------------------------------------------------------------

function* sceneCirclesReject() {
  // classic shrinking-radius rejection packing (like sketch.js, but via Packer)
  let t = 0;
  while (t < 1) {
    const r = lerp(0.08, 0.004, pow(t, 0.6)) * D;
    if (!attempt(Packer.circle(random(width), random(height), r, col()))) t += 0.0004;
    yield;
  }
}

function* sceneCirclesClip() {
  packer.opts.minKeep = 0.2;
  for (let i = 0; i < 2500; i++) {
    const r = lerp(0.01, 0.16, pow(random(), 3)) * D;
    attempt(Packer.circle(random(width), random(height), r, col()), true);
    yield;
  }
}

function* sceneRects() {
  for (let i = 0; i < 3000; i++) {
    const s = lerp(0.01, 0.15, pow(random(), 2.5)) * D;
    attempt(Packer.rect(random(width), random(height), s, s * random(0.15, 1), random(TWO_PI), col()), random() < 0.5);
    yield;
  }
}

function* sceneLines() {
  packer.opts.padding = 0.006 * D;
  packer.opts.minKeep = 0.05;
  const ns = 2.2 / D;
  for (let i = 0; i < 2500; i++) {
    // trace a polyline through a noise flow field
    let x = random(width), y = random(height);
    const pts = [[x, y]], steps = floor(random(10, 80)), step = 0.008 * D;
    for (let k = 0; k < steps; k++) {
      const a = noise(x * ns, y * ns) * TWO_PI * 2;
      x += cos(a) * step; y += sin(a) * step;
      pts.push([x, y]);
    }
    const w = random() < 0.15 ? 0.008 * D : 0.0025 * D;
    attempt(Packer.polyline(pts, w, col(), random() < 0.5 ? "round" : "butt"), true);
    yield;
  }
}

function* sceneMixed() {
  packer.opts.padding = 0.006 * D;
  const big = [
    Packer.polygon(starVerts(width * 0.32, height * 0.35, 0.22 * D, 0.09 * D, 5, random(TWO_PI))),
    Packer.ellipse(width * 0.68, height * 0.62, 0.22 * D, 0.11 * D, random(TWO_PI)),
    Packer.rect(width * 0.7, height * 0.25, 0.3 * D, 0.12 * D, random(-0.6, 0.6)),
    Packer.circle(width * 0.3, height * 0.75, 0.04 * D), // the ring's hole...
    Packer.circle(width * 0.3, height * 0.75, 0.17 * D), // ...this clips around it
    Packer.polygon(starVerts(width * 0.5, height * 0.5, 0.12 * D, 0.05 * D, 7)), // overlaps several -> clipped
  ];
  for (const s of big) {
    s.data = { col: random(PAL), hatchWeight: 1.2 };
    const el = attempt(s, true);
    if (el) el.data.hatch = el.clipLines(hatchLines(random(TWO_PI), 0.009 * D), 0.004 * D);
    yield;
  }
  // straight lines of a few weights, then small fillers
  for (let i = 0; i < 1200; i++) {
    const a = random() < 0.5 ? -PI / 5 : PI / 3, L = random(0.05, 0.5) * D, x = random(width), y = random(height);
    attempt(Packer.line(x, y, x + cos(a) * L, y + sin(a) * L, random([1.5, 3, 6]), col(), "round"), true);
    yield;
  }
  for (let i = 0; i < 3000; i++) {
    attempt(Packer.circle(random(width), random(height), random(0.003, 0.012) * D, col()), false);
    yield;
  }
}

function* scenePadding() {
  // Three tiers of padding. With paddingMode "max" (default) the larger halo
  // always wins, so the tight lines pack against each other but keep well clear
  // of the heroes and circles.
  showHalos = true;
  const heroPad = 0.035 * D, midPad = 0.01 * D, linePad = 0.0018 * D;

  for (let i = 0; i < 40 && packer.elements.length < 5; i++) {
    const x = random(width), y = random(height), s = random(0.08, 0.14) * D, k = random();
    const shape = k < 0.4 ? Packer.circle(x, y, s, col())
                : k < 0.7 ? Packer.rect(x, y, s * 2, s * random(0.6, 1.2), random(TWO_PI), col())
                : Packer.polygon(starVerts(x, y, s * 1.3, s * 0.6, 5, random(TWO_PI)), col());
    attempt(shape, { clip: false, padding: heroPad });
    yield;
  }
  for (let i = 0; i < 400; i++) {
    attempt(Packer.circle(random(width), random(height), random(0.012, 0.03) * D, col()), { clip: false, padding: midPad });
    yield;
  }
  const ns = 1.8 / D;
  for (let i = 0; i < 3000; i++) {
    let x = random(width), y = random(height);
    const pts = [[x, y]];
    for (let k = 0; k < 60; k++) {
      const a = noise(x * ns, y * ns) * TWO_PI * 2;
      x += cos(a) * 0.006 * D; y += sin(a) * 0.006 * D;
      pts.push([x, y]);
    }
    attempt(Packer.polyline(pts, 0.002 * D, { col: "#2b2b33" }, "round"), { clip: true, padding: linePad, minKeep: 0.05 });
    yield;
  }
}

// -----------------------------------------------------------------------------
// Interactive scene
// -----------------------------------------------------------------------------

const interactive = { kind: "circle", clip: true, size: 0.06, angle: 0, dragFrom: null };
const KINDS = ["circle", "rect", "star", "ellipse", "line"];

function interactiveShape() {
  const s = interactive.size * D, a = interactive.angle, x = mouseX, y = mouseY;
  switch (interactive.kind) {
    case "circle": return Packer.circle(x, y, s, col());
    case "rect": return Packer.rect(x, y, s * 2, s * 0.8, a, col());
    case "star": return Packer.polygon(starVerts(x, y, s * 1.4, s * 0.55, 6, a), col());
    case "ellipse": return Packer.ellipse(x, y, s * 1.5, s * 0.6, a, col());
    case "line": {
      const f = interactive.dragFrom;
      if (f) return Packer.line(f[0], f[1], x, y, max(1.5, s * 0.15), col(), "round");
      return Packer.line(x - cos(a) * s * 2, y - sin(a) * s * 2, x + cos(a) * s * 2, y + sin(a) * s * 2, max(1.5, s * 0.15), col(), "round");
    }
  }
}

function drawInteractive() {
  if (mouseX < 0 || mouseY < 0 || mouseX > width || mouseY > height) return;
  const shape = interactiveShape();
  const pv = packer.preview(shape, interactive.clip);
  if (pv) {
    drawElement(pv, 150);
    noFill(); stroke(pv.clipped ? color(230, 130, 0) : color(30, 160, 60)); strokeWeight(1.5);
    pv.draw();
  } else {
    // show the rejected original as a dashed red outline, with the reason
    const reason = packer.lastRejection;
    noFill(); stroke(220, 40, 40); strokeWeight(1.5);
    drawingContext.setLineDash([4, 4]);
    shapeOutline(shape);
    drawingContext.setLineDash([]);
    noStroke(); fill(220, 40, 40); textSize(12); textAlign(LEFT, BOTTOM);
    text(reason || "", mouseX + 12, mouseY - 6);
  }
}

// outline of a shape regardless of packer state (uses a throwaway packer)
function shapeOutline(shape) {
  const tmp = new Packer(width, height, { confine: false });
  const el = tmp.preview(shape, false);
  if (el) el.draw();
}

function mousePressed() {
  if (scene !== 6 || mouseX < 0 || mouseY < 0 || mouseX > width || mouseY > height) return;
  if (interactive.kind === "line") { interactive.dragFrom = [mouseX, mouseY]; return; }
  attempt(interactiveShape(), interactive.clip);
}

function mouseReleased() {
  if (scene !== 6 || interactive.kind !== "line" || !interactive.dragFrom) return;
  const [fx, fy] = interactive.dragFrom;
  if (dist(fx, fy, mouseX, mouseY) > 3) attempt(interactiveShape(), interactive.clip);
  interactive.dragFrom = null;
}

function mouseWheel(e) {
  if (scene !== 6 || mouseX < 0 || mouseY < 0 || mouseX > width || mouseY > height) return;
  interactive.size = constrain(interactive.size * (e.delta > 0 ? 0.92 : 1.08), 0.005, 0.3);
  if (typeof syncUI === "function") syncUI();
  return false;
}

// -----------------------------------------------------------------------------
// Keys
// -----------------------------------------------------------------------------

function keyPressed() {
  const tag = document.activeElement && document.activeElement.tagName;
  if (tag === "INPUT" || tag === "SELECT") return;
  if (key >= "1" && key <= "8") { scene = int(key); start(); if (scene === 8) console.table(testResults); return; }
  if (key === "r") start();
  if (key === "d") showDebug = !showDebug;
  if (key === "h") highlightClipped = !highlightClipped;
  if (key === "b") showBodies = !showBodies;
  if (key === "p") showHalos = !showHalos;
  if (key === "m") { paddingMode = PADDING_MODES[(PADDING_MODES.indexOf(paddingMode) + 1) % PADDING_MODES.length]; start(); }
  if (key === "s") saveCanvas(`packer-${scene}`, "png");
  if (scene === 6) {
    if (key === "c") interactive.kind = KINDS[(KINDS.indexOf(interactive.kind) + 1) % KINDS.length];
    if (key === "k") interactive.clip = !interactive.clip;
    if (key === "q") interactive.angle -= PI / 24;
    if (key === "e") interactive.angle += PI / 24;
  }
  if (typeof syncUI === "function") syncUI();
}

// refit the canvas to the stage and rerun the scene
function windowResized() {
  const st = document.getElementById("stage");
  resizeCanvas(floor(max(320, st.clientWidth - 2)), floor(max(320, st.clientHeight - 2)));
  D = min(width, height);
  start();
}
