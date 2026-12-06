// =============================================================================
// CIRCUIT — an imaginary circuit board that routes itself
//
//   1. mounting holes and chips, packed first (reject mode, with a halo)
//   2. traces: polylines on a 45° grid, added in CLIP mode. Each one is cut where
//      it would come too close to something already placed, so a trace simply stops
//      at the first obstacle. What's drawn is the packer's own clipped body
//      (el.polygons); a via marks every cut end (el.lines gives the centerlines).
//      Buses are 2-6 parallel traces.
//   3. SMD parts and test points in the gaps (reject mode)
//   4. copper pours: big rects in clip mode, so they wrap around everything
//   5. a dust of vias in whatever is left
//
// Keys: s save · r new seed
// =============================================================================

// Every colour is rolled per seed: a board (usually dark, sometimes pale), a slightly
// shifted pour, a copper that stands out from the board, silkscreen, chips and parts.
function boardColors() {
    colorMode(HSB, 360, 100, 100);
    const h = random(360), pale = chance(0.18);
    const C = {};
    C.board = pale ? color(h, random(4, 22), random(84, 94)) : color(h, random(30, 85), random(14, 42));
    C.pour = color(h + random(-12, 12) + 360, constrain(saturation(C.board) + random(-8, 8), 0, 100), brightness(C.board) + (pale ? -random(5, 10) : random(6, 14)));
    const ch = random() < 0.6 ? (h + random(120, 240)) % 360 : random(360);
    C.copper = pale ? color(ch, random(55, 90), random(35, 62)) : color(ch, random(30, 80), random(78, 97));
    C.silk = pale ? color(random(360), random(10, 45), random(8, 24)) : color(random(360), random(0, 18), random(90, 99));
    C.chip = color(random(360), random(0, 35), pale ? random(10, 25) : random(4, 12));
    C.hole = pale ? color(h, random(0, 10), 97) : color(h, random(0, 30), random(2, 6));
    C.bodies = [C.chip, ...Array.from({ length: 3 }, () => color(random(360), random(15, 70), random(40, 90)))];
    colorMode(RGB, 255);
    return C;
}

function* piece() {
    const C = boardColors();
    const mm = U, W = width, H = height;
    background(C.board);

    const KN = {
        chips: [3, 8], traceTries: 340, busChance: 0.35, smdTries: 1600, pourTries: 90, viaTries: 5000,
        tracePad: 0.7, traceW: random([0.45, 0.6, 0.75]),
    };
    const pk = new Packer(W, H, { padding: KN.tracePad * mm, margin: 6 * mm, minKeep: 0.04 });
    const DIRS = Array.from({ length: 8 }, (_, i) => [cos(i * TAU / 8), sin(i * TAU / 8)]);
    const P = 1.27 * mm, snap = v => round(v / P) * P;
    const rectFill = (x0, y0, x1, y1, col) => { push(); noStroke(); fill(col); rectMode(CORNERS); rect(x0, y0, x1, y1); pop(); };

    function via(x, y, r, col = C.copper) {
        disc(x, y, r, col);
        disc(x, y, r * 0.45, C.board);
    }
    // silkscreen "text": a few short strokes per glyph on a 3x5 grid
    function glyphs(x, y, n, h, col = C.silk) {
        const cw = h * 0.62;
        for (let i = 0; i < n; i++) {
            const gx = x + i * cw;
            for (let s = 0, k = rint(1, 3); s < k; s++) {
                const a = [gx + rint(0, 2) * cw * 0.3, y + rint(0, 4) * h / 4], b = [gx + rint(0, 2) * cw * 0.3, y + rint(0, 4) * h / 4];
                if (a[0] === b[0] && a[1] === b[1]) b[1] += h / 4;
                polyline([a, b], col, 0.22 * mm, SQUARE);
            }
        }
    }

    // ---- 1. mounting holes ----------------------------------------------------------
    for (const [fx, fy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
        const x = 11 * mm + fx * (W - 22 * mm), y = 11 * mm + fy * (H - 22 * mm);
        if (pk.add(Packer.circle(x, y, 4.5 * mm), { padding: 2 * mm, confine: false })) {
            disc(x, y, 4.5 * mm, C.copper);
            disc(x, y, 2.6 * mm, C.hole);
            yield;
        }
    }

    // ---- 2. chips ---------------------------------------------------------------------
    const starts = [];
    const nChips = rint(...KN.chips);
    for (let t = 0, placed = 0; t < 400 && placed < nChips; t++) {
        const cw = snap(random(10, 42) * mm), ch = snap(random(10, 32) * mm), pinL = 2.4 * mm;
        const four = chance(0.45), x = snap(random(W * 0.12, W * 0.88)), y = snap(random(H * 0.15, H * 0.85));
        const el = pk.add(Packer.rect(x, y, cw + 2 * pinL, ch + (four ? 2 * pinL : 0)), { padding: 1.6 * mm });
        if (!el) continue;
        placed++;
        const x0 = x - cw / 2, x1 = x + cw / 2, y0 = y - ch / 2, y1 = y + ch / 2;
        // pins first, the body over them
        const pitch = 2.54 * mm, pw = 1.1 * mm;
        const sides = four ? [[0, -1], [0, 1], [-1, 0], [1, 0]] : [[-1, 0], [1, 0]];
        for (const [sx, sy] of sides) {
            const along = sx ? ch : cw, n = max(1, floor((along - 2 * mm) / pitch));
            for (let i = 0; i < n; i++) {
                const o = (i - (n - 1) / 2) * pitch;
                const bx = sx ? (sx < 0 ? x0 : x1) : x + o, by = sy ? (sy < 0 ? y0 : y1) : y + o;
                const tip = [bx + sx * pinL, by + sy * pinL];
                if (sx) rectFill(min(bx, tip[0]), by - pw / 2, max(bx, tip[0]), by + pw / 2, C.copper);
                else rectFill(bx - pw / 2, min(by, tip[1]), bx + pw / 2, max(by, tip[1]), C.copper);
                starts.push({ p: tip, dir: sx > 0 ? 0 : sx < 0 ? 4 : sy > 0 ? 2 : 6 });
            }
        }
        push(); noStroke(); fill(C.chip); rectMode(CORNERS); rect(x0, y0, x1, y1, 0.8 * mm); pop();
        disc(x0, y, 1.3 * mm, C.board);                              // notch
        disc(x0 + 2 * mm, y0 + 2 * mm, 0.6 * mm, C.silk);            // pin 1
        const rows = max(1, floor((ch - 4 * mm) / (2.6 * mm)));
        for (let r = 0; r < min(rows, 3); r++) glyphs(x0 + 3.5 * mm, y - min(rows, 3) * 1.3 * mm + r * 2.6 * mm, floor((cw - 7 * mm) / (1.05 * mm)) - rint(0, 4), 1.6 * mm);
        yield;
    }

    // ---- 3. traces (and buses) ----------------------------------------------------------
    function route(p, d, segs) {
        const pts = [p];
        let cur = p;
        for (let s = 0; s < segs; s++) {
            const len = snap(random(3, 30) * mm) || P;
            cur = [cur[0] + DIRS[d][0] * len, cur[1] + DIRS[d][1] * len];
            pts.push(cur);
            d = (d + random([-1, 0, 0, 1]) + 8) % 8;
        }
        return pts;
    }
    function layTrace(pts, w, col = C.copper) {
        const el = pk.add(Packer.polyline(pts, w * mm, null, "round"), { clip: true, minKeep: 0.05 });
        if (!el) return;
        fillEl(el, col);                     // the clipped body, exactly as stored
        const end = pts[pts.length - 1];
        for (const pl of el.lines) {
            if (plLength(pl) < 1.5 * mm) continue;
            const last = pl[pl.length - 1];
            if (dist(...last, ...end) > 0.5 * mm || chance(0.5)) via(last[0], last[1], max(0.8, w * 1.3) * mm);
        }
    }
    const shuffledStarts = shuffled(starts);
    for (let t = 0; t < KN.traceTries; t++) {
        const fromPin = t < shuffledStarts.length && chance(0.85);
        const s = fromPin ? shuffledStarts[t] : { p: [snap(random(W)), snap(random(H))], dir: rint(0, 7) };
        // a short lead steps out of the chip's halo before the packer sees the trace
        const lead = [s.p[0] + DIRS[s.dir][0] * 2.2 * mm, s.p[1] + DIRS[s.dir][1] * 2.2 * mm];
        if (fromPin) polyline([s.p, lead], C.copper, KN.traceW * mm);
        const base = route(lead, s.dir, rint(2, 7));
        if (!fromPin && chance(KN.busChance)) {
            const k = rint(2, 6), pitch = (KN.traceW + KN.tracePad + 0.25) * mm;
            for (let i = 0; i < k; i++) layTrace(offsetPl(base, (i - (k - 1) / 2) * pitch), KN.traceW);
        } else if (!fromPin && chance(0.15)) layTrace(base, KN.traceW * 2.6);   // power
        else layTrace(base, KN.traceW);
        yield;
    }

    // ---- 4. SMD parts and test points ---------------------------------------------------
    for (let t = 0; t < KN.smdTries; t++) {
        const x = random(W), y = random(H), L = random(2.6, 6.5) * mm, hgt = L * random(0.4, 0.6);
        const vert = chance(0.5), ww = vert ? hgt : L, hh = vert ? L : hgt;
        if (chance(0.12)) { // test point
            if (!pk.add(Packer.circle(x, y, 1.4 * mm))) continue;
            disc(x, y, 1.2 * mm, C.copper);
            disc(x, y, 0.5 * mm, C.silk);
            yield; continue;
        }
        if (!pk.add(Packer.rect(x, y, ww, hh))) continue;
        const pad = (vert ? hh : ww) * 0.3;
        const x0 = x - ww / 2, y0 = y - hh / 2, x1 = x + ww / 2, y1 = y + hh / 2;
        if (vert) { rectFill(x0, y0, x1, y0 + pad, C.copper); rectFill(x0, y1 - pad, x1, y1, C.copper); }
        else { rectFill(x0, y0, x0 + pad, y1, C.copper); rectFill(x1 - pad, y0, x1, y1, C.copper); }
        const bc = random(C.bodies);
        if (vert) rectFill(x0 + ww * 0.1, y0 + pad, x1 - ww * 0.1, y1 - pad, bc);
        else rectFill(x0 + pad, y0 + hh * 0.1, x1 - pad, y1 - hh * 0.1, bc);
        if (chance(0.25)) glyphs(x1 + 0.8 * mm, y0, rint(1, 3), 1.3 * mm);
        if (t % 3 === 0) yield;
    }

    // ---- 5. copper pours: clipped around everything already on the board -----------------
    for (let t = 0; t < KN.pourTries; t++) {
        const w = snap(random(12, 60) * mm), h = snap(random(8, 40) * mm);
        const el = pk.add(Packer.rect(snap(random(W)), snap(random(H)), w, h), { clip: true, padding: 1 * mm, minKeep: 0.35 });
        if (!el) continue;
        const style = wpick({ mask: 3, copper: 1, hatch: 1.5 });
        if (style === "mask") fillEl(el, C.pour);
        else if (style === "copper") fillEl(el, C.copper);
        else {
            fillEl(el, C.pour);
            const b = el.bbox, pitch = random([1.1, 1.5]) * mm, lines = [];
            for (let k = b.minX - (b.maxY - b.minY); k < b.maxX; k += pitch) lines.push([[k, b.maxY], [k + (b.maxY - b.minY), b.minY]]);
            for (const l of el.clipLines(lines, 0.4 * mm)) polyline(l, C.copper, 0.35 * mm, SQUARE);
        }
        yield;
    }

    // ---- 6. via dust ---------------------------------------------------------------------
    for (let t = 0; t < KN.viaTries; t++) {
        const x = random(W), y = random(H), r = random(0.7, 1.2) * mm;
        if (!pk.add(Packer.circle(x, y, r), { padding: 0.6 * mm })) continue;
        via(x, y, r * 0.8);
        if (t % 6 === 0) yield;
    }
}
