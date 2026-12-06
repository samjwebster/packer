// =============================================================================
// SEAMS — straight lines that stop short of each other
//
// Straight lines only, added one at a time in CLIP mode with pieces: "largest":
// a new line is cut wherever it would come within its padding of a line already
// there, and only its longest piece is kept. Within a layer nothing ever crosses.
// What's drawn is each line's clipped body (el.polygons), so the butt ends show
// exactly where the packer cut.
//
// Each line takes its character (angle, spacing, weight, ink) from the TERRITORY
// it starts in: regions packed on a second Packer in clip mode, so they tile the
// sheet without overlapping. Some territories are tinted so you can see them;
// the rest show only as the ragged seams where two fields of lines meet.
//
// TERRITORY LAYOUTS (one per seed): slabs · bands · grid · nested · radial
// Extras: spines (heavy lines laid first that everything stops at), voids (solid
// shapes the lines flow around, some stippled with packed dots), traced edges,
// graded spacing (a tonal ramp made of spacing alone) and cross-hatching on a
// third packer, clipped to the territory with el.clipLines().
//
// Keys: s save · r new seed
// =============================================================================

const SEAMS_PALETTES = [
    { bg: "#ece6d8", inks: ["#1b1a20"], accent: ["#d1372b"] },
    { bg: "#efe9dc", inks: ["#1b1a20", "#1b1a20", "#d1372b"], accent: ["#2a55b0"] },
    { bg: "#eee6d6", inks: ["#4a3324", "#4a3324", "#2a55b0"], accent: ["#e0882b"] },
    { bg: "#e9e5dc", inks: ["#1f2550", "#1f2550", "#e2502e"], accent: ["#e9b23a"] },
    { bg: "#f0ebe0", inks: ["#1b1a20", "#2a55b0", "#d1372b"], accent: ["#2b7a58"] },
    { bg: "#ebe7dc", inks: ["#1b1a20", "#2b7a58"], accent: ["#e0a22b"] },
    { bg: "#1c1d24", inks: ["#ece6d8", "#ece6d8", "#e9b23a"], accent: ["#e2502e"] },
    { bg: "#f2ede3", inks: ["#5b2a63", "#d2507a", "#2b6f8f"], accent: ["#f0a15e"] },
];

function* piece() {
    const mm = U, W = width, H = height, PI2 = HALF_PI;
    const INKS = random(SEAMS_PALETTES);
    background(INKS.bg);

    // ---- knobs ----------------------------------------------------------------------
    const K = {
        layout: wpick({ slabs: 3, bands: 1.5, grid: 1.5, nested: 1.5, radial: 1.2 }),
        margin: random(8, 16) * mm,
        angles: wpick({ ortho: 2, diag: 2, three: 1.5, free: 1 }),
        voidChance: random(0.05, 0.3),
        spines: int(wpick({ 0: 2, 1: 2, 2: 2, 4: 1 })),
        rails: chance(0.3),
        graded: random(0, 0.7),
        styles: { solid: 6, bar: random(0, 2), dotted: random(0, 1.2), double: random(0, 1.5) },
        cross: random(0, 0.35),
        staccato: random(0, 0.5),
        edges: chance(0.25),
        tint: random(0.35, 0.8),          // share of territories shown as a pale field
        tries: rint(14000, 20000),
    };
    const rot = randomGaussian(0, 0.12);
    const dirs = { ortho: [0, PI2], diag: [0, QUARTER_PI, PI2, -QUARTER_PI], three: [0, TAU / 6, -TAU / 6] }[K.angles];
    const anglePick = () => (dirs ? random(dirs) + randomGaussian(0, 0.015) : random(TAU)) + rot;
    const pk = new Packer(W, H, { margin: K.margin, minLength: 1.2 * mm, pieces: "largest" });
    const terr = new Packer(W, H, { margin: K.margin, minKeep: 0 }); // clipped to the sheet's margin
    const tintOf = c => lerpColor(color(c), color(INKS.bg), 0.84);

    // ---- territories --------------------------------------------------------------------
    const T = [];
    const makeT = (el, o = {}) => {
        const dense = wpick({ fine: 2, mid: 3, open: 1.5 });
        const pitch = { fine: random(0.9, 1.3), mid: random(1.5, 2.5), open: random(3, 6) }[dense] * mm;
        const t = Object.assign({
            el, pitch, angle: anglePick(),
            nib: dense === "fine" ? 0.3 : dense === "mid" ? random([0.4, 0.55]) : random([0.6, 0.9, 1.2]),
            len: (chance(K.staccato) ? random(3, 10) : random(15, 80)) * mm,
            color: random(INKS.inks), style: wpick(K.styles), isVoid: false,
            grade: chance(K.graded) ? { a: random(TAU), lo: random(0.25, 0.55) } : null,
            cross: chance(K.cross) ? random([PI2, PI / 3, -PI / 3]) : 0,
            tint: chance(K.tint),
        }, o);
        if (t.grade && el) {
            const b = el.bbox, ca = cos(t.grade.a), sa = sin(t.grade.a);
            const ps = [[b.minX, b.minY], [b.maxX, b.minY], [b.minX, b.maxY], [b.maxX, b.maxY]].map(([x, y]) => x * ca + y * sa);
            t.grade.p0 = min(ps); t.grade.p1 = max(ps);
        }
        return t;
    };
    const pitchAt = (t, x, y) => {
        if (!t.grade || t.grade.p0 === undefined) return t.pitch;
        const u = constrain(((x * cos(t.grade.a) + y * sin(t.grade.a)) - t.grade.p0) / max(1, t.grade.p1 - t.grade.p0), 0, 1);
        return t.pitch * (t.grade.lo + (1 - t.grade.lo) * 2.2 * u);
    };
    const addT = (sh, o) => { const el = terr.add(sh, true); if (el) T.push(makeT(el, o)); return el; };
    const poly = pts => Packer.polygon(pts);

    if (K.layout === "slabs") {
        for (let t = 0, n = rint(8, 18); t < 300 && T.length < n; t++) {
            const s = random(50, 180) * mm, x = random(W), y = random(H), a = rot + (chance(0.6) ? 0 : random(TAU));
            const kind = wpick({ slab: 3, disc: 1.5, wedge: 1.5, bar: 1 });
            if (kind === "slab") addT(Packer.rect(x, y, s, s * random(0.3, 0.9), a));
            else if (kind === "disc") addT(Packer.circle(x, y, s * 0.4));
            else if (kind === "wedge") addT(poly([0, 1, 2].map(i => [x + s * 0.6 * cos(a + i * TAU / 3 + randomGaussian(0, 0.2)), y + s * 0.6 * sin(a + i * TAU / 3 + randomGaussian(0, 0.2))])));
            else addT(Packer.line(x - s * cos(a), y - s * sin(a), x + s * cos(a), y + s * sin(a), s * random(0.15, 0.3)));
        }
    } else if (K.layout === "bands") {
        const vert = chance(0.3), across = vert ? W : H, tilt = randomGaussian(0, 0.06);
        let u = 0, i = 0;
        const a0 = anglePick();
        while (u < across) {
            const h = random(6, 45) * mm * (chance(0.15) ? 2 : 1), c = u + h / 2;
            addT(vert ? Packer.rect(c, H / 2, h, H * 1.4, tilt) : Packer.rect(W / 2, c, W * 1.4, h, tilt), { angle: i % 2 ? a0 : anglePick() });
            u += h; i++;
        }
    } else if (K.layout === "grid") {
        const c = rint(2, 6), r = rint(2, 7), cw = W / c, ch = H / r, J = random(0, 0.15);
        const G = [];
        for (let j = 0; j <= r; j++) { G.push([]); for (let i = 0; i <= c; i++) G[j].push([i * cw + (i % c ? randomGaussian(0, J) * cw : 0), j * ch + (j % r ? randomGaussian(0, J) * ch : 0)]); }
        const a0 = anglePick(), a1 = a0 + (dirs ? random(dirs.filter(d => abs(d) > 0.01)) || PI2 : PI2);
        for (let j = 0; j < r; j++) for (let i = 0; i < c; i++) addT(poly([G[j][i], G[j][i + 1], G[j + 1][i + 1], G[j + 1][i]]), { angle: chance(0.75) ? ((i + j) % 2 ? a1 : a0) : anglePick() });
    } else if (K.layout === "nested") {
        // innermost first: each larger ring is clipped by what's inside it, so territories are annuli
        for (let n = 0, N = rint(1, 3); n < N; n++) {
            const cx = random(0.15, 0.85) * W, cy = random(0.15, 0.85) * H, R = random(60, 200) * mm, kind = random(["circle", "rect", "diamond"]);
            const step = random(10, 28) * mm, a0 = anglePick();
            for (let r = step, k = 0; r < R; r += step * random(0.7, 1.4), k++) {
                const sh = kind === "circle" ? Packer.circle(cx, cy, r) : kind === "rect" ? Packer.rect(cx, cy, r * 2, r * 1.6, rot) : Packer.rect(cx, cy, r * 1.6, r * 1.6, rot + QUARTER_PI);
                addT(sh, { angle: k % 2 ? a0 + PI2 : a0 + (chance(0.3) ? random(-0.5, 0.5) : 0) });
            }
        }
    } else { // radial wedges
        const cx = random(-0.3, 1.3) * W, cy = chance(0.5) ? random(-0.4, -0.05) * H : random(1.05, 1.4) * H, R = Math.hypot(W, H) * 1.8;
        const n = rint(6, 22), span = random(0.6, 1) * TAU, a0 = atan2(H / 2 - cy, W / 2 - cx) - span / 2;
        const cuts = Array.from({ length: n + 1 }, (_, i) => a0 + span * (i / n + (i % n ? randomGaussian(0, 0.2) / n : 0)));
        for (let i = 0; i < n; i++) {
            const m = (cuts[i] + cuts[i + 1]) / 2, radial = chance(0.55);
            addT(poly([[cx, cy], [cx + R * cos(cuts[i]), cy + R * sin(cuts[i])], [cx + R * cos(m), cy + R * sin(m)], [cx + R * cos(cuts[i + 1]), cy + R * sin(cuts[i + 1])]]),
                { angle: radial ? m : m + PI2 });
        }
    }
    const BG = makeT(null);
    const terrAt = (x, y) => {
        for (let i = T.length - 1; i >= 0; i--) {
            const b = T[i].el.bbox;
            if (x >= b.minX && x <= b.maxX && y >= b.minY && y <= b.maxY && T[i].el.contains(x, y)) return T[i];
        }
        return BG;
    };
    for (let i = 0, n = rint(1, 2); i < n && T.length; i++) random(T).color = random(INKS.accent);

    // tinted territories: the second packer's clipped regions, shown as pale fields
    for (const t of T) if (t.tint) fillEl(t.el, tintOf(t.color));
    yield;

    // ---- voids: solid shapes inset from some territories; the lines flow around them -----
    const voids = [];
    for (const t of T) {
        if (!chance(K.voidChance)) continue;
        const lv = t.el.contours(random(4, 14) * mm, random(5, 16) * mm, 1)[0];
        if (!lv || !lv.length) continue;
        const el = pk.add(Packer.polygon(lv[0].slice(0, -1)), { padding: random(1.2, 3) * mm });
        if (!el) continue;
        t.isVoid = true;
        const stipple = chance(0.4);
        voids.push({ el, stipple, col: t.color });
        if (!stipple) fillEl(el, t.color);
    }
    yield;

    // ---- spines and rails -------------------------------------------------------------------
    for (let t = 0, n = 0; t < 60 && n < K.spines; t++) {
        const a = rot + (dirs ? random(dirs) : random(TAU)), x = random(W * 0.2, W * 0.8), y = random(H * 0.2, H * 0.8), L = random(0.6, 1.6) * max(W, H);
        const nx = -sin(a), ny = cos(a), sep = random(2.5, 6) * mm, w = random(1.4, 2.4) * mm;
        const col = chance(0.3) ? random(INKS.accent) : INKS.inks[0];
        for (const o of K.rails ? [-sep / 2, sep / 2] : [0]) {
            const el = pk.add(Packer.line(x - L / 2 * cos(a) + nx * o, y - L / 2 * sin(a) + ny * o, x + L / 2 * cos(a) + nx * o, y + L / 2 * sin(a) + ny * o, w),
                { clip: true, padding: (K.rails ? 0.8 : random(1.5, 3)) * mm, pieces: "all" });
            if (el) fillEl(el, col);
        }
        n++;
        yield;
    }

    // ---- traced edges: territory outlines as packed polylines, so the lines stop at them ---
    if (K.edges) for (const tr of shuffled(T).slice(0, rint(1, 4))) {
        for (const ring of tr.el.outlines()) {
            const el = pk.add(Packer.polyline(ring, 1.2 * mm), { clip: true, padding: random(0.8, 2) * mm, pieces: "all", minKeep: 0.01 });
            if (el) fillEl(el, tr.color);
        }
        yield;
    }

    // ---- the lines: long ones first, then shorter ------------------------------------------
    const drawLine = (el, t, w) => {
        if (t.style === "dotted") {
            for (const pl of el.lines) {
                const L = plLength(pl), step = max(1.1 * mm, w * 2.6);
                for (let d = 0; d <= L; d += step) { const p = along(pl, d); disc(p[0], p[1], w * 0.75, t.color); }
            }
        } else if (t.style === "double") {
            for (const pl of el.lines) { polyline(offsetPl(pl, w * 0.33), t.color, w * 0.24, SQUARE); polyline(offsetPl(pl, -w * 0.33), t.color, w * 0.24, SQUARE); }
        } else fillEl(el, t.color);   // solid / bar: the clipped body itself
    };
    for (let t = 0; t < K.tries; t++) {
        const x = random(W), y = random(H), tr = terrAt(x, y);
        const L = tr.len * lerp(1.6, 0.25, pow(t / K.tries, 0.6)) * random(0.6, 1.3);
        const a = tr.angle + randomGaussian(0, 0.006);
        const w = (tr.style === "double" ? tr.nib * 3 : tr.style === "bar" ? tr.nib * 3.2 : tr.nib) * mm;
        const dx = cos(a) * L / 2, dy = sin(a) * L / 2, sh = random(-0.4, 0.4);
        const el = pk.add(Packer.line(x - dx * (1 + sh), y - dy * (1 + sh), x + dx * (1 - sh), y + dy * (1 - sh), w),
            { clip: true, padding: max(0.3 * mm, pitchAt(tr, x, y) - w) });
        if (!el) continue;
        drawLine(el, tr, w);
        if (t % 12 === 0) yield;
    }

    // ---- cross-hatching: a crossing field on its own packer, clipped to the territory -------
    for (const tr of T) {
        if (!tr.cross || tr.isVoid) continue;
        const cp = new Packer(W, H, { margin: K.margin, minLength: 1.2 * mm, pieces: "all" });
        for (const v of voids) cp.add(v.el.shape, { padding: 1.5 * mm });
        const a = tr.angle + tr.cross, w = tr.nib * mm * 0.8, b = tr.el.bbox;
        const n = ceil((b.maxX - b.minX) * (b.maxY - b.minY) / (tr.pitch * tr.len) * 3);
        for (let t = 0; t < min(5000, n); t++) {
            const x = random(b.minX, b.maxX), y = random(b.minY, b.maxY), L = tr.len * random(0.4, 1.4);
            if (!tr.el.contains(x, y)) continue;
            const el = cp.add(Packer.line(x - cos(a) * L / 2, y - sin(a) * L / 2, x + cos(a) * L / 2, y + sin(a) * L / 2, w), { clip: true, padding: pitchAt(tr, x, y) * random(1, 1.6) });
            if (!el) continue;
            for (const pl of tr.el.clipLines(el.lines, 0.6 * mm)) if (plLength(pl) > 1.5 * mm) polyline(pl, tr.color, w, SQUARE);
            if (t % 20 === 0) yield;
        }
    }

    // ---- stippled voids: dots packed inside the void (inside() confines a packer to it) -----
    for (const v of voids) {
        if (!v.stipple) continue;
        const sp = inside(v.el, {}, 0.3 * mm), r = random(0.35, 0.8) * mm, gap = random(0.4, 1.4) * mm, b = v.el.bbox;
        for (let t = 0; t < 4000; t++) {
            const x = random(b.minX, b.maxX), y = random(b.minY, b.maxY);
            if (!sp.add(Packer.circle(x, y, r), { padding: gap })) continue;
            disc(x, y, r, v.col);
        }
        yield;
    }
}

function along(pl, d) {
    for (let i = 1; i < pl.length; i++) {
        const a = pl[i - 1], b = pl[i], L = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (d <= L) return [lerp(a[0], b[0], d / L), lerp(a[1], b[1], d / L)];
        d -= L;
    }
    return pl[pl.length - 1];
}
