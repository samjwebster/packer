// Assertion tests for packer.js. No p5 dependency — runs in the browser
// (packtest sketch, press "t") and in node (`node packtest/run-tests.js`).

function runPackerTests() {
  const results = [];
  const test = (name, fn) => {
    try {
      const detail = fn();
      results.push({ name, pass: true, detail: detail || "" });
    } catch (e) {
      results.push({ name, pass: false, detail: e.message });
    }
  };
  const assert = (cond, msg) => { if (!cond) throw new Error(msg); };
  const near = (a, b, tol, msg) => assert(Math.abs(a - b) <= tol, `${msg}: got ${a.toFixed(3)}, expected ${b.toFixed(3)} ±${tol}`);

  const W = 1000, H = 1000;

  test("force stores overlapping shapes untouched; clipped lines see all of them", () => {
    const pk = new Packer(W, H);
    const a = pk.add(Packer.circle(300, 300, 50), { force: true });
    const b = pk.add(Packer.circle(340, 300, 50), { force: true });
    assert(a && b && !b.clipped, "both overlapping circles should be stored as-is");
    near(b.area, a.area, 1e-6, "forced circle keeps its full area (not clipped by the first)");
    assert(pk.add(Packer.polygon([[0, 0], [0, 0], [0, 0]]), { force: true }) === null, "degenerate shape still rejected");
    // a horizontal line through both: only the parts outside their union survive
    const el = pk.preview(Packer.line(100, 300, 600, 300, 1), { clip: true, minKeep: 0 });
    assert(el && el.lines.length === 2, `expected 2 pieces, got ${el && el.lines.length}`);
    const xs = el.lines.map(pl => pl.map(p => p[0])).sort((p, q) => p[0] - q[0]);
    near(Math.max(...xs[0]), 249.5, 0.6, "left piece stops at the first circle");
    near(Math.min(...xs[1]), 390.5, 0.6, "right piece starts after the second circle");
  });

  test("ignore: listed elements neither block nor clip", () => {
    const pk = new Packer(W, H);
    const a = pk.add(Packer.circle(300, 300, 50));
    const b = pk.add(Packer.circle(600, 300, 50));
    const skipA = { ignore: el => el === a };
    assert(pk.canPlace(Packer.circle(320, 300, 20), skipA), "overlap with an ignored element is allowed");
    assert(!pk.canPlace(Packer.circle(580, 300, 20), skipA), "other elements still block");
    const el = pk.preview(Packer.line(100, 300, 800, 300, 1), Object.assign({ clip: true, minKeep: 0 }, skipA));
    assert(el && el.lines.length === 2, `line should only be cut by b, got ${el && el.lines.length} pieces`);
    const area = pk.preview(Packer.rect(450, 300, 400, 40), Object.assign({ clip: true, minKeep: 0 }, skipA));
    assert(area.contains(300, 300) && !area.contains(600, 300), "area clip skips a, cuts b");
  });

  test("overlapping circle rejected (no clip)", () => {
    const pk = new Packer(W, H);
    assert(pk.add(Packer.circle(300, 300, 50)), "first circle should be added");
    assert(pk.add(Packer.circle(340, 300, 30)) === null, "overlapping circle should be rejected");
    assert(pk.lastRejection === "overlap", `rejection reason was ${pk.lastRejection}`);
  });

  test("nearly-touching circles both accepted (padding 0)", () => {
    const pk = new Packer(W, H);
    pk.add(Packer.circle(300, 300, 50));
    assert(pk.add(Packer.circle(381, 300, 30)), "circle 1 unit away should fit");
  });

  test("padding respected (no clip)", () => {
    const pk = new Packer(W, H, { padding: 10 });
    pk.add(Packer.circle(300, 300, 50));
    assert(pk.add(Packer.circle(385, 300, 30)) === null, "gap of 5 < padding 10 should reject");
    assert(pk.add(Packer.circle(392, 300, 30)), "gap of 12 > padding 10 should accept");
  });

  test("small circle fully inside big circle is fully clipped", () => {
    const pk = new Packer(W, H, { padding: 5 });
    pk.add(Packer.circle(500, 500, 200));
    assert(pk.add(Packer.circle(520, 480, 40), true) === null, "should be rejected");
    assert(pk.lastRejection === "fully-clipped", `reason was ${pk.lastRejection}`);
  });

  test("big circle around small circle becomes a ring (hole)", () => {
    const pad = 5, r = 40, R = 200;
    const pk = new Packer(W, H, { padding: pad });
    pk.add(Packer.circle(500, 500, r));
    const el = pk.add(Packer.circle(500, 500, R), true);
    assert(el, "ring should be added");
    assert(el.clipped, "should be marked clipped");
    assert(el.polygons.length === 1 && el.polygons[0].length === 2, `expected 1 polygon with 1 hole, got ${JSON.stringify(el.polygons.map(p => p.length))}`);
    const expected = Math.PI * (R * R - (r + pad) * (r + pad));
    near(el.area, expected, expected * 0.01, "ring area");
    assert(!el.contains(500, 500), "center (hole) should not be inside");
    assert(el.contains(500, 500 + 120), "ring body should be inside");
    return `area ${el.area.toFixed(0)} vs ${expected.toFixed(0)}`;
  });

  test("partial overlap gets clipped, minKeep rejects heavy clips", () => {
    const pk = new Packer(W, H, { minKeep: 0.3 });
    pk.add(Packer.circle(300, 300, 100));
    const el = pk.add(Packer.circle(400, 300, 60), true);
    assert(el && el.clipped, "half-overlapping circle should be clipped");
    assert(el.area < el.origArea && el.area > 0.3 * el.origArea, `kept fraction ${(el.area / el.origArea).toFixed(2)}`);
    assert(pk.add(Packer.circle(380, 300, 40), true) === null, "mostly covered circle should be rejected");
    assert(pk.lastRejection === "too-clipped" || pk.lastRejection === "fully-clipped", `reason was ${pk.lastRejection}`);
    return `kept ${(100 * el.area / el.origArea).toFixed(0)}%`;
  });

  test("line crossing a circle is split into two segments with correct gap", () => {
    const pad = 4, r = 50, w = 6;
    const pk = new Packer(W, H, { padding: pad });
    pk.add(Packer.circle(500, 500, r));
    const el = pk.add(Packer.line(200, 500, 800, 500, w), true);
    assert(el && el.lines.length === 2, `expected 2 pieces, got ${el && el.lines.length}`);
    const xs = el.lines.flat().map(p => p[0]).sort((a, b) => a - b);
    // inner endpoints are xs[1] and xs[2]
    const gap = xs[2] - xs[1];
    near(gap, 2 * (r + pad + w / 2), 1.5, "gap between pieces");
    near(el.length, 600 - gap, 0.5, "remaining length");
    return `gap ${gap.toFixed(2)}`;
  });

  test("line crossing a circle is rejected without clip", () => {
    const pk = new Packer(W, H);
    pk.add(Packer.circle(500, 500, 50));
    assert(pk.add(Packer.line(200, 500, 800, 500, 2)) === null, "should be rejected");
  });

  test("thin lines: parallel lines closer than weight collide", () => {
    const pk = new Packer(W, H);
    pk.add(Packer.line(100, 100, 900, 100, 10));
    assert(pk.add(Packer.line(100, 108, 900, 108, 10)) === null, "8 apart with weight 10 should collide");
    assert(pk.add(Packer.line(100, 111, 900, 111, 10)), "11 apart with weight 10 should fit");
  });

  test("rotated rects use real geometry, not bounding boxes", () => {
    const pk = new Packer(W, H);
    // diamond (square rotated 45°), half-diagonal ~70.7
    pk.add(Packer.rect(500, 500, 100, 100, Math.PI / 4));
    // a small square tucked into the diamond's bbox corner, outside the diamond itself
    const el = pk.add(Packer.rect(560, 440, 20, 20, 0));
    assert(el, "should fit in the diamond's bbox corner");
    assert(pk.add(Packer.rect(530, 470, 20, 20, 0)) === null, "square over the diamond's edge should collide");
  });

  test("confine: out-of-bounds rejected, or clipped to bounds", () => {
    const pk = new Packer(W, H, { margin: 10 });
    assert(pk.add(Packer.circle(20, 500, 50)) === null && pk.lastRejection === "out-of-bounds", "should reject out of bounds");
    const el = pk.add(Packer.circle(20, 500, 50), true);
    assert(el && el.clipped, "should be clipped to bounds");
    assert(el.bbox.minX >= 10 - 1e-6, `bbox.minX ${el.bbox.minX} should respect margin`);
    const ln = pk.add(Packer.line(-100, 800, 1100, 800, 6), true);
    assert(ln && ln.bbox.minX >= 10 - 1e-3 && ln.bbox.maxX <= 990 + 1e-3, `line bbox ${JSON.stringify(ln && ln.bbox)} should stay inside margin`);
  });

  test("pieces: 'largest' keeps a single fragment", () => {
    const pk = new Packer(W, H, { pieces: "largest" });
    pk.add(Packer.rect(500, 500, 40, 800));
    const el = pk.add(Packer.rect(450, 500, 300, 100), true);
    assert(el && el.polygons.length === 1, `expected 1 polygon, got ${el && el.polygons.length}`);
    near(el.bbox.minX, 300, 0.01, "kept the left (bigger) piece");
  });

  test("remove() frees space", () => {
    const pk = new Packer(W, H);
    const a = pk.add(Packer.circle(500, 500, 100));
    assert(!pk.canPlace(Packer.circle(500, 500, 50)), "should be blocked");
    pk.remove(a);
    assert(pk.canPlace(Packer.circle(500, 500, 50)), "should be free after removal");
  });

  test("clipLines keeps hatching inside the element", () => {
    const pk = new Packer(W, H);
    pk.add(Packer.circle(500, 500, 60));
    const ring = pk.add(Packer.circle(500, 500, 200), true);
    const hatch = [];
    for (let y = 300; y <= 700; y += 10) hatch.push([[250, y], [750, y]]);
    const segs = ring.clipLines(hatch);
    assert(segs.length > hatch.length, "hatch through the hole should be split");
    for (const s of segs) for (const [x, y] of s) {
      const d = Math.hypot(x - 500, y - 500);
      const t = pk.opts.arcTolerance + 0.01;
      assert(d <= 200 + t && d >= 60 - t, `hatch point at distance ${d.toFixed(2)} is outside the ring`);
    }
    return `${segs.length} segments`;
  });

  test("contours: concentric insets of a circle", () => {
    const pk = new Packer(W, H);
    const el = pk.add(Packer.circle(500, 500, 100));
    const levels = el.contours(20, 10);
    assert(levels.length === 5, `expected 5 levels (r=90,70,50,30,10), got ${levels.length}`);
    const ring = levels[0][0];
    assert(ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1], "rings should be closed");
    near(Math.hypot(ring[3][0] - 500, ring[3][1] - 500), 90, 1, "first inset radius");
  });

  test("elementsAt / isFree", () => {
    const pk = new Packer(W, H);
    const a = pk.add(Packer.circle(300, 300, 50));
    assert(pk.elementsAt(310, 310)[0] === a, "should find the circle");
    assert(pk.elementsAt(600, 600).length === 0, "nothing there");
    assert(!pk.isFree(300, 300), "inside circle isn't free");
    assert(pk.isFree(370, 300, 10) && !pk.isFree(370, 300, 30), "clearance check");
  });

  test("per-shape padding: larger halo wins (paddingMode 'max')", () => {
    const pk = new Packer(W, H, { padding: 2 });
    const big = pk.add(Packer.circle(300, 300, 100), { padding: 20 });
    assert(big.padding === 20, `stored padding ${big.padding}`);
    assert(pk.add(Packer.circle(300 + 100 + 10 + 30, 300, 30)) === null, "gap 10 < big's halo 20: reject");
    const ok = pk.add(Packer.circle(300 + 100 + 22 + 30, 300, 30));
    assert(ok && ok.padding === 2, "gap 22 > 20: accept, keeps default padding 2");
    // two small-padding shapes can sit closer to each other
    assert(pk.add(Packer.circle(452 + 30 + 4 + 10, 300, 10)), "gap 4 between two padding-2 shapes: accept");
  });

  test("per-shape padding: thin line clipped around a big halo", () => {
    const pk = new Packer(W, H);
    pk.add(Packer.circle(500, 500, 50), { padding: 25 });
    const el = pk.add(Packer.line(200, 500, 800, 500, 2), { clip: true, padding: 1 });
    const xs = el.lines.flat().map(p => p[0]).sort((a, b) => a - b);
    near(xs[2] - xs[1], 2 * (50 + 25 + 1), 1.5, "gap uses the circle's halo");
  });

  test("per-shape padding: shape.padding, call override, 'new' and 'sum' modes", () => {
    const s = Packer.circle(300, 300, 50); s.padding = 15;
    let pk = new Packer(W, H);
    assert(pk.add(s).padding === 15, "shape.padding is used");
    const s2 = Packer.circle(700, 300, 50); s2.padding = 15;
    assert(pk.add(s2, { padding: 3 }).padding === 3, "call option beats shape.padding");

    pk = new Packer(W, H, { paddingMode: "new" });
    pk.add(Packer.circle(300, 300, 100), { padding: 20 });
    assert(pk.add(Packer.circle(440, 300, 30), { padding: 5 }), "'new': only incoming padding (5) matters at gap 10");

    pk = new Packer(W, H, { paddingMode: "sum" });
    pk.add(Packer.circle(300, 300, 100), { padding: 10 });
    assert(pk.add(Packer.circle(445, 300, 30), { padding: 10 }) === null, "'sum': gap 15 < 10+10");
    assert(pk.add(Packer.circle(452, 300, 30), { padding: 10 }), "'sum': gap 22 > 20");
  });

  test("stress: 1500 random mixed shapes & mixed paddings never get too close; tree is consistent", () => {
    let seed = 12345;
    const rnd = (a = 1, b) => { seed = (seed * 16807) % 2147483647; const t = (seed - 1) / 2147483646; return b === undefined ? t * a : a + t * (b - a); };
    const pad = 3;
    const pk = new Packer(W, H, { padding: pad, margin: 5 });
    let added = 0;
    const t0 = Date.now();
    for (let i = 0; i < 1500; i++) {
      const x = rnd(W), y = rnd(H), k = rnd(), clip = rnd() < 0.6;
      let s;
      if (k < 0.3) s = Packer.circle(x, y, rnd(5, 80));
      else if (k < 0.55) s = Packer.rect(x, y, rnd(10, 150), rnd(10, 150), rnd(Math.PI));
      else if (k < 0.65) s = Packer.ellipse(x, y, rnd(10, 80), rnd(5, 40), rnd(Math.PI));
      else if (k < 0.75) {
        const n = 3 + Math.floor(rnd(6)), r = rnd(10, 70), v = [];
        for (let j = 0; j < n; j++) { const a = (j / n) * Math.PI * 2, rr = r * rnd(0.4, 1); v.push([x + Math.cos(a) * rr, y + Math.sin(a) * rr]); }
        s = Packer.polygon(v);
      } else {
        const a = rnd(Math.PI * 2), L = rnd(20, 400);
        s = Packer.line(x, y, x + Math.cos(a) * L, y + Math.sin(a) * L, rnd(1, 6), null, ["butt", "round", "square"][Math.floor(rnd(3))]);
      }
      if (pk.add(s, { clip, padding: rnd() < 0.2 ? 12 : pad })) added++;
    }
    const ms = Date.now() - t0;

    // pairwise check: grow every element by (pad - tolerance) and test against all others
    const tol = 2 * pk.opts.arcTolerance + 0.01;
    const S = pk.scale;
    let pairs = 0;
    const els = pk.elements;
    for (let i = 0; i < els.length; i++) {
      const grownA = {};
      for (let j = i + 1; j < els.length; j++) {
        const gap = Math.max(els[i].padding, els[j].padding);
        if (!els[i].bbox.expand(gap).intersects(els[j].bbox)) continue;
        pairs++;
        grownA[gap] = grownA[gap] || pk._offset(els[i]._paths, (gap - tol) * S);
        const inter = PackerGeom.boolean(ClipperLib.ClipType.ctIntersection, grownA[gap], els[j]._paths);
        const a = PackerGeom.area(inter) / (S * S);
        assert(a < 1e-3, `elements ${els[i].id} (${els[i].kind}) and ${els[j].id} (${els[j].kind}) are closer than their padding ${gap} (overlap area ${a.toFixed(4)})`);
      }
      const b = els[i].bbox;
      assert(b.minX >= 5 - 1e-3 && b.minY >= 5 - 1e-3 && b.maxX <= W - 5 + 1e-3 && b.maxY <= H - 5 + 1e-3, `element ${els[i].id} leaves the margin`);
    }

    // tree query vs brute force
    for (let q = 0; q < 200; q++) {
      const x = rnd(W), y = rnd(H), w = rnd(5, 300), h = rnd(5, 300);
      const box = new PackerBox(x, y, x + w, y + h);
      const viaTree = new Set(pk.tree.query(box));
      const brute = els.filter(e => box.intersects(e.bbox));
      assert(viaTree.size === brute.length && brute.every(e => viaTree.has(e)), `tree query mismatch: ${viaTree.size} vs ${brute.length}`);
    }
    return `${added} added in ${ms}ms, ${pairs} close pairs verified`;
  });

  return results;
}

if (typeof module !== "undefined" && module.exports) module.exports = { runPackerTests };
