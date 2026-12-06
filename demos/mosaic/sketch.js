// =============================================================================
// MOSAIC — land parcels, packed
//
// Aerial-plot logic: a rigid skeleton of parcels, interrupted by a few monuments
// that the grid has to make room for. Everything drawn is a Packer region.
//
//   1. skeleton   the canvas is cut into cells by one of four systems:
//                   quilt  — guillotine splits snapped to a unit grid
//                   shards — recursive cuts along a small set of angles
//                   strata — bands, each chopped into (possibly skewed) blocks
//                   radial — rings split into sectors around a focus
//                 optionally rotated, optionally mirror-symmetric.
//   2. monuments  big discs / arches / diamonds packed first, with wide halos.
//   3. orbits & canal   thick rings and a right-angled road (polylines), packed
//                 early in clip mode, so they break where they meet a monument.
//   4. cells      inset by the gutter (optionally rounded), then added in clip
//                 mode, so monuments, orbits and the canal bite into them.
//   5. motifs     each cell is filled from its own packed geometry: solid,
//                 concentric bands (el.contours), or shapes packed INSIDE the cell
//                 on a second Packer (lib/kit.js inside()): tiles, bitten discs,
//                 clipped stripes, basket weave, rays, ripples.
//   6. infill     small squares / bars / discs, biggest first, in the leftovers.
//   7. mortar     a dot lattice wherever isFree() still says yes.
//
// A smooth density field runs under all of it: dense zones subdivide finer and
// pack tighter, so big calm parcels sit next to busy ones.
//
// Keys: s save · r new seed
// =============================================================================

function* piece() {
    yield* new Mosaic().run();
}

// =============================================================================
// REGION — thin wrapper over clipper paths (same integer scale idea as Packer)
// so cells can be split, inset, intersected and filled before/after packing.
// =============================================================================

const CS = 1000;
const toC = ring => ring.map(([x, y]) => ({ X: Math.round(x * CS), Y: Math.round(y * CS) }));
const fromC = path => path.map(q => [q.X / CS, q.Y / CS]);

class Region {
    constructor(paths = []) { this.paths = paths; }

    static ring(pts) {
        return new Region(ClipperLib.Clipper.SimplifyPolygon(toC(pts), ClipperLib.PolyFillType.pftNonZero));
    }
    static rect(x0, y0, x1, y1) { return Region.ring([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]); }
    static of(el) { return new Region(el._paths); }

    get area() { return PackerGeom.area(this.paths) / (CS * CS); }
    get empty() { return !this.paths.length || this.area < 1e-6 * M * M; }
    get bbox() { return PackerGeom.bbox(this.paths, CS); }
    get perimeter() {
        let L = 0;
        for(let r of this.paths) for(let i = 0; i < r.length; i++) {
            let a = r[i], b = r[(i + 1) % r.length];
            L += Math.hypot(b.X - a.X, b.Y - a.Y);
        }
        return L / CS;
    }
    // ~ the short side of a rectangle-ish shape
    get thickness() { return 4 * this.area / max(1e-9, this.perimeter); }

    centroid() {
        let A = 0, cx = 0, cy = 0;
        for(let r of this.paths) for(let i = 0; i < r.length; i++) {
            let a = r[i], b = r[(i + 1) % r.length];
            let cr = a.X * b.Y - b.X * a.Y;
            A += cr; cx += (a.X + b.X) * cr; cy += (a.Y + b.Y) * cr;
        }
        if(abs(A) < 1e-9) { let b = this.bbox; return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2]; }
        return [cx / (3 * A) / CS, cy / (3 * A) / CS];
    }

    // principal axis angle (PCA over boundary vertices)
    axis() {
        let pts = this.paths.flat(), [mx, my] = [0, 0];
        for(let q of pts) { mx += q.X; my += q.Y; }
        mx /= pts.length; my /= pts.length;
        let sxx = 0, syy = 0, sxy = 0;
        for(let q of pts) { let dx = q.X - mx, dy = q.Y - my; sxx += dx * dx; syy += dy * dy; sxy += dx * dy; }
        return 0.5 * Math.atan2(2 * sxy, sxx - syy);
    }

    and(o) { return new Region(PackerGeom.boolean(ClipperLib.ClipType.ctIntersection, this.paths, o.paths)); }
    minus(o) { return new Region(PackerGeom.boolean(ClipperLib.ClipType.ctDifference, this.paths, o.paths)); }

    // apply a point transform (re-simplified, so mirroring can't flip outers into holes)
    map(fn) {
        let mapped = this.paths.map(path => toC(fromC(path).map(fn)));
        return new Region(ClipperLib.Clipper.SimplifyPolygons(mapped, ClipperLib.PolyFillType.pftNonZero));
    }

    offset(d, round = false) {
        if(!d || !this.paths.length) return this;
        let co = new ClipperLib.ClipperOffset(2, 0.0008 * M * CS);
        co.AddPaths(this.paths, round ? ClipperLib.JoinType.jtRound : ClipperLib.JoinType.jtMiter, ClipperLib.EndType.etClosedPolygon);
        let out = new ClipperLib.Paths();
        co.Execute(out, d * CS);
        return new Region(out);
    }
    // shrink-then-grow: rounds every convex corner by r
    rounded(r) { return r > 0 ? this.offset(-r).offset(r, true) : this; }

    pieces() { return PackerGeom.groupRings(this.paths).map(poly => new Region(poly)); }
    outer() { // largest outer ring, world coords, open
        let best = null, bestA = -1;
        for(let r of this.paths) {
            if(!ClipperLib.Clipper.Orientation(r)) continue;
            let a = abs(ClipperLib.Clipper.Area(r));
            if(a > bestA) { bestA = a; best = r; }
        }
        return best ? fromC(best) : [];
    }
    rings() { return this.paths.map(r => { let pl = fromC(r); pl.push(pl[0]); return pl; }); }

    clipLines(lines, inset = 0) {
        let reg = inset ? this.offset(-inset) : this;
        if(!reg.paths.length || !lines.length) return [];
        return PackerGeom.clipOpen(ClipperLib.ClipType.ctIntersection, lines.map(toC), reg.paths).map(fromC);
    }

    contours(step, start = step / 2, maxLevels = 300) {
        let levels = [];
        for(let i = 0, d = start; i < maxLevels; i++, d += step) {
            let r = this.offset(-d);
            if(!r.paths.length) break;
            levels.push(r.rings());
        }
        return levels;
    }

    contains(x, y) {
        let pt = { X: Math.round(x * CS), Y: Math.round(y * CS) }, inside = false;
        for(let poly of PackerGeom.groupRings(this.paths)) {
            if(ClipperLib.Clipper.PointInPolygon(pt, poly[0]) === 0) continue;
            if(poly.slice(1).some(h => ClipperLib.Clipper.PointInPolygon(pt, h) === 1)) continue;
            inside = true;
        }
        return inside;
    }

    // distance from (x, y) to the nearest boundary edge
    edgeDist(x, y) {
        let X = x * CS, Y = y * CS, best = Infinity;
        for(let r of this.paths) for(let i = 0; i < r.length; i++) {
            let a = r[i], b = r[(i + 1) % r.length];
            let dx = b.X - a.X, dy = b.Y - a.Y, l2 = dx * dx + dy * dy;
            let t = l2 ? constrain(((X - a.X) * dx + (Y - a.Y) * dy) / l2, 0, 1) : 0;
            best = min(best, Math.hypot(X - a.X - t * dx, Y - a.Y - t * dy));
        }
        return best / CS;
    }

    // cut along the line through (px, py) at `ang` → [left, right]
    split(px, py, ang) {
        let R = 4 * M, c = cos(ang), s = sin(ang);
        let a = [px - c * R, py - s * R], b = [px + c * R, py + s * R], nx = -s * R, ny = c * R;
        let L = Region.ring([a, b, [b[0] + nx, b[1] + ny], [a[0] + nx, a[1] + ny]]);
        let Rr = Region.ring([a, b, [b[0] - nx, b[1] - ny], [a[0] - nx, a[1] - ny]]);
        return [this.and(L), this.and(Rr)];
    }
}

// =============================================================================
// COMPOSITION
// =============================================================================

function weightedPick(obj) {
    let entries = Object.entries(obj).filter(([, w]) => w > 0);
    let tot = entries.reduce((s, [, w]) => s + w, 0), r = random(tot);
    for(let [k, w] of entries) { if((r -= w) <= 0) return k; }
    return entries[entries.length - 1][0];
}

const MOTIF_BANK = { solid: 1.5, bands: 2.5, tiles: 2.5, stripes: 2.5, bites: 1.5, weave: 1.5, rays: 1, ripples: 1.5, split: 1.2 };

class Mosaic {
    constructor() {
        this.margin = M * random([0.04, 0.05, 0.06]);
        this.gutter = M * random([0.004, 0.006, 0.008, 0.011, 0.015]);
        this.corner = random() < 0.45 ? M * random(0.006, 0.03) : 0;
        this.hatch = M * random(0.008, 0.012);
        this.jitter = [0.04, 0.07];

        this.skeleton = weightedPick({ quilt: 3, shards: 2, strata: 2, radial: 2 });
        let rot = random();
        this.theta = rot < 0.6 ? 0 : rot < 0.75 ? QUARTER_PI : random([-1, 1]) * radians(random(4, 18));
        if(this.skeleton == "shards") this.theta = random() < 0.5 ? 0 : random(TAU);
        // mirror across the canvas' vertical centre line; only lattices that map onto themselves
        this.sym = this.skeleton != "radial" && (this.theta == 0 || this.theta == QUARTER_PI) && random() < 0.35;
        // URL overrides for iterating (applied after the draws so the RNG stream is unchanged)
        if(URL_PARAMS.has("skeleton")) this.skeleton = URL_PARAMS.get("skeleton");
        if(URL_PARAMS.has("theta")) this.theta = radians(float(URL_PARAMS.get("theta")));
        if(URL_PARAMS.has("sym")) this.sym = URL_PARAMS.get("sym") !== "0" && this.skeleton != "radial";

        this.packer = new Packer(width, height, { padding: 0, margin: this.margin, paddingMode: "max" });
        this.inner = Region.rect(this.margin, this.margin, width - this.margin, height - this.margin);
        this.iw = width - 2 * this.margin;
        this.ih = height - 2 * this.margin;
        this.unit = min(this.iw, this.ih) / random([5, 6, 8, 10, 12]);

        // --- colour: a hand-picked palette (lib/kit.js) ---
        const pal = random(PALETTES);
        this.bg = color(pal.bg);
        this.dark = this.lum(this.bg) < 0.4;
        this.inks = pal.inks.map(c => color(c));
        this.inks.sort((a, b) => this.lum(a) - this.lum(b));
        this.accent = this.inks.reduce((best, c) => this.chroma(c) > this.chroma(best) ? c : best, this.inks[0]);
        this.colorRule = weightedPick({ field: 3, axis: 2, depth: 1.5, scatter: 1.5 });
        this.bShift = random([1, 1, 2, floor(this.inks.length / 2)]) || 1;
        this.axisDir = random(TAU);
        this.tone = { f: random(1, 2.5) * TAU / M, a: random(TAU), ph: random(TAU) };

        // --- motif vocabulary: a handful of motifs, each with its own pull ---
        let names = Object.keys(MOTIF_BANK), vocab = {};
        let n = floor(random(3, 7));
        while(Object.keys(vocab).length < n) {
            let k = weightedPick(Object.fromEntries(names.filter(m => !vocab[m]).map(m => [m, MOTIF_BANK[m]])));
            vocab[k] = random(0.4, 2.2);
        }
        this.vocab = vocab;
        this.voidRate = random() < 0.25 ? random(0.03, 0.1) : 0; // a little breathing room

        // --- density field: where the composition gets busy ---
        this.densMode = weightedPick({ focus: 2, gradient: 1.5, patches: 2, rings: 1 });
        this.densInvert = random() < 0.3;
        this.densRange = [random(0.05, 0.35), random(0.8, 1)];
        this.densDir = random(TAU);
        this.densF = random(1.5, 3.5) * TAU / M;
        this.densPh = [random(TAU), random(TAU)];

        this.angleRule = this.skeleton == "radial" ? weightedPick({ radial: 4, lattice: 1, mixed: 1 })
                       : this.skeleton == "shards" ? weightedPick({ long: 3, lattice: 2, mixed: 1 })
                       : weightedPick({ lattice: 3, weave: 2, long: 1.5, diag: 1, mixed: 1 });

        this.monuments = [];
        this.cells = [];
        this.focus = null;
        this.stats = {};
    }

    lum(c) { return (0.299 * red(c) + 0.587 * green(c) + 0.114 * blue(c)) / 255; }
    chroma(c) { return max(red(c), green(c), blue(c)) - min(red(c), green(c), blue(c)); }

    // 0..1 — how busy the composition is at (x, y). Mirror-symmetric when sym is on.
    dens(x, y) {
        if(this.sym) x = width / 2 + abs(x - width / 2);
        let [fx, fy] = this.focus || [width / 2, height / 2], t;
        if(this.densMode == "focus") t = 1 - constrain(dist(x, y, fx, fy) / (M * 0.8), 0, 1);
        else if(this.densMode == "gradient") {
            let a = this.sym ? (this.densDir > PI ? -HALF_PI : HALF_PI) : this.densDir;
            t = constrain(((x - width / 2) * cos(a) + (y - height / 2) * sin(a)) / (M * 0.9) + 0.5, 0, 1);
        } else if(this.densMode == "rings") t = 0.5 + 0.5 * sin(dist(x, y, fx, fy) * this.densF * 0.6 + this.densPh[0]);
        else t = constrain(0.5 + 0.32 * sin(x * this.densF + this.densPh[0]) * sin(y * this.densF * 0.8 + this.densPh[1]) + 0.18 * sin((x + y) * this.densF * 0.5), 0, 1);
        if(this.densInvert) t = 1 - t;
        t = t * t * (3 - 2 * t);
        return lerp(...this.densRange, t);
    }

    // lattice frame: local (u, v) about the canvas centre, rotated by theta
    toWorld([u, v]) {
        let c = cos(this.theta), s = sin(this.theta);
        return [width / 2 + u * c - v * s, height / 2 + u * s + v * c];
    }
    // mirror across the symmetry axis (the canvas' vertical centre line)
    mirrorPt([x, y]) { return [width - x, y]; }
    mirrorAngle(a) { return PI - a; }

    // local rect that covers the inner area once rotated
    localExtent() {
        let c = abs(cos(this.theta)), s = abs(sin(this.theta));
        return [c * this.iw / 2 + s * this.ih / 2, s * this.iw / 2 + c * this.ih / 2];
    }

    *run() {
        background(this.bg);
        yield;

        this.chooseFocus();
        // regenerate at a finer unit if the skeleton came out too coarse
        let raw = this.rawCells(this[this.skeleton]());
        for(let k = 0; k < 5 && raw.length < 16; k++) {
            this.unit *= 0.8;
            raw = this.rawCells(this[this.skeleton]());
        }
        yield* this.placeMonuments();
        yield* this.placeOrbits();
        yield* this.placeCanal();
        this.buildCells(raw);
        yield* this.paintCells();
        yield* this.infill();
        yield* this.mortar();

        console.log("mosaic", seed, this.skeleton, JSON.stringify({
            theta: +degrees(this.theta).toFixed(1), sym: this.sym, dark: this.dark,
            colorRule: this.colorRule, angleRule: this.angleRule, dens: this.densMode + (this.densInvert ? "-inv" : ""),
            vocab: Object.keys(this.vocab).join(","), ...this.stats,
        }));
    }

    chooseFocus() {
        let [ex, ey] = this.localExtent();
        let opts = [[0, 0], [-1 / 6, -1 / 6], [1 / 6, -1 / 6], [-1 / 6, 1 / 6], [1 / 6, 1 / 6], [0, -1 / 6], [0, 1 / 6]];
        let [fu, fv] = random(opts);
        this.focus = this.toWorld([fu * ex * 2, fv * ey * 2]);
        if(this.sym) this.focus = [width / 2, height / 2 + fv * this.ih];
        if(this.skeleton == "radial" && random() < 0.35) {
            // off-canvas focus: sweeping arcs instead of a bullseye
            let a = random(TAU);
            this.focus = [width / 2 + cos(a) * M * random(0.55, 0.9), height / 2 + sin(a) * M * random(0.55, 0.9)];
        }
        // world-aligned spacing for focus-anchored rays/ripples, so they line up across cells
        this.rippleSp = this.hatch * random([1.1, 1.4, 1.8]);
        this.rayDa = this.hatch * random([1.1, 1.4]) / (0.25 * M);
    }

    // ---- 1. skeletons -------------------------------------------------------
    // each returns { rings: [{pts, depth}], local: bool }

    quilt() {
        let [ex, ey] = this.localExtent(), out = [];
        let unit = this.unit;
        let ratios = [1 / 2, 1 / 2, 1 / 3, 2 / 3, 0.382, 0.618, 1 / 4, 3 / 4];
        let maxDepth = floor(random(4, 7)), pStop = random(0.1, 0.35);
        let rec = (x0, y0, x1, y1, d) => {
            let w = x1 - x0, h = y1 - y0;
            // dense zones subdivide on a finer (half / quarter) unit and keep going longer
            let dz = this.dens(...this.toWorld([(x0 + x1) / 2, (y0 + y1) / 2]));
            let un = unit * (dz > 0.72 ? 0.25 : dz > 0.45 ? 0.5 : 1);
            let nu = round(w / un), nv = round(h / un);
            if((nu < 2 && nv < 2) || d >= maxDepth + round(dz * 4) || (d >= 2 && random() < pStop * lerp(2.5, 0.15, dz))) {
                out.push({ pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], depth: d });
                return;
            }
            let vert = nu >= 2 && (nv < 2 || (w > h ? random() < 0.75 : random() < 0.25));
            let n = vert ? nu : nv, len = vert ? w : h;
            let cuts;
            if(n >= 3 && random() < 0.15) {
                // a run of equal strips — rhythm
                let k = min(n, floor(random(3, 6)));
                cuts = [...Array(k - 1).keys()].map(i => round((i + 1) * n / k));
            } else {
                cuts = [constrain(round(n * random(ratios)), 1, n - 1)];
            }
            let edges = [0, ...new Set(cuts), n].map(k => k * len / n);
            for(let i = 0; i < edges.length - 1; i++) {
                if(vert) rec(x0 + edges[i], y0, x0 + edges[i + 1], y1, d + 1);
                else rec(x0, y0 + edges[i], x1, y0 + edges[i + 1], d + 1);
            }
        };
        rec(-ex, -ey, ex, ey, 0);
        return { rings: out, local: true };
    }

    shards() {
        let [ex, ey] = this.localExtent(), out = [];
        let dirs = random([[0, 90], [0, 60, 120], [0, 45, 90, 135], [30, 90, 150], [0, 30, 90]]).map(radians);
        let minA = this.iw * this.ih * random(0.006, 0.02), maxDepth = floor(random(5, 9));
        let rec = (reg, d) => {
            let a = reg.area, [cx, cy] = reg.centroid();
            let dz = this.dens(...this.toWorld([cx, cy])), mA = minA * lerp(3, 0.12, dz);
            if(d >= maxDepth + round(dz * 5) || a < mA * 2 || (d >= 3 && random() < 0.2 * lerp(2, 0.2, dz))) { out.push({ pts: reg.outer(), depth: d }); return; }
            for(let tries = 0; tries < 6; tries++) {
                let j = sqrt(a) * 0.25;
                let [l, r] = reg.split(cx + random(-j, j), cy + random(-j, j), random(dirs));
                if(l.area < mA * 0.6 || r.area < mA * 0.6) continue;
                rec(l, d + 1); rec(r, d + 1);
                return;
            }
            out.push({ pts: reg.outer(), depth: d });
        };
        rec(Region.rect(-ex, -ey, ex, ey), 0);
        return { rings: out, local: true };
    }

    strata() {
        let [ex, ey] = this.localExtent(), out = [], unit = this.unit;
        let horizontal = random() < 0.5;
        let skewMode = weightedPick({ none: 2, alternate: 1.5, random: 1 });
        let skewAmt = radians(random([20, 30, 45]));
        let [U, V] = horizontal ? [ex, ey] : [ey, ex]; // u runs along the band
        let v = -V, band = 0;
        while(v < V - 1e-6) {
            let bw = unit * random([0.5, 1, 1, 1.5, 2, 3]);
            if(V - (v + bw) < unit * 0.5) bw = V - v;
            let v1 = v + bw;
            let sk = skewMode == "none" ? 0 : skewMode == "alternate" ? (band % 2 ? skewAmt : -skewAmt) : random([-1, 0, 1]) * skewAmt;
            let s = tan(sk), vm = (v + v1) / 2, pad = abs(s) * bw;
            let u = -U - pad;
            let whole = random() < 0.12;
            while(u < U + pad - 1e-6) {
                let lp = [u + unit * 0.5, vm], dz = this.dens(...this.toWorld(horizontal ? lp : [lp[1], lp[0]]));
                let len = whole ? 2 * (U + pad) : unit * random([1, 1, 2, 2, 3, 4, 6]) * lerp(1.5, 0.25, dz);
                len = max(len, unit * 0.25);
                let u1 = min(u + len, U + pad);
                // busy zones: the block is split again across the band
                let m = dz > 0.75 && bw > unit * 0.45 ? random([2, 3]) : dz > 0.5 && bw > unit * 0.9 ? 2 : 1;
                for(let q = 0; q < m; q++) {
                    let va = lerp(v, v1, q / m), vb = lerp(v, v1, (q + 1) / m);
                    let quad = [[u + s * (va - vm), va], [u1 + s * (va - vm), va], [u1 + s * (vb - vm), vb], [u + s * (vb - vm), vb]];
                    out.push({ pts: horizontal ? quad : quad.map(([a, b]) => [b, a]), depth: band + q });
                }
                u = u1;
            }
            v = v1; band++;
        }
        return { rings: out, local: true };
    }

    radial() {
        let [fx, fy] = this.focus, out = [];
        let far = max(...[[0, 0], [width, 0], [0, height], [width, height]].map(([x, y]) => dist(fx, fy, x, y)));
        let onCanvas = fx > 0 && fx < width && fy > 0 && fy < height;
        let r = onCanvas ? M * random(0.07, 0.15) : M * random(0.1, 0.3);
        this.radialCore = onCanvas ? r : 0;
        let base = random([3, 4, 5, 6, 8]), grow = random(0, 0.25), merge = random(0, 0.3);
        let aligned = random() < 0.5, ring = 0;
        let w0 = this.unit * random(0.6, 1.2);
        while(r < far) {
            let w = w0 * random([1, 1, 1, 2, 0.5]) * (1 + ring * grow);
            let r2 = r + w, mid = (r + r2) / 2;
            let k = max(2, base * max(1, round(TAU * mid / (w * random(1.3, 3)) / base)));
            let off = this.theta + (aligned ? 0 : random([0, 0.5, 0.25]) * TAU / k);
            let cuts = [...Array(k).keys()].filter(() => random() > merge);
            if(cuts.length < 2) cuts = [0, floor(k / 2)];
            for(let i = 0; i < cuts.length; i++) {
                let a0 = off + cuts[i] * TAU / k;
                let a1 = off + (i + 1 < cuts.length ? cuts[i + 1] : cuts[0] + k) * TAU / k;
                let am = (a0 + a1) / 2, rm = (r + r2) / 2;
                let dz = this.dens(fx + cos(am) * rm, fy + sin(am) * rm);
                let ma = 1 + floor(dz * dz * 3.5), mr = dz > 0.65 && w > this.unit * 0.5 ? 2 : 1;
                for(let ia = 0; ia < ma; ia++) for(let ir = 0; ir < mr; ir++) {
                    let b0 = lerp(a0, a1, ia / ma), b1 = lerp(a0, a1, (ia + 1) / ma);
                    let q0 = lerp(r, r2, ir / mr), q1 = lerp(r, r2, (ir + 1) / mr);
                    out.push({ pts: [...arcPts(fx, fy, q1, b0, b1), ...arcPts(fx, fy, q0, b0, b1).reverse()], depth: ring + ir });
                }
            }
            r = r2; ring++;
        }
        if(onCanvas) out.push({ pts: arcPts(fx, fy, this.radialCore, 0, TAU), depth: 0, core: true });
        return { rings: out, local: false };
    }

    // ---- 2. monuments --------------------------------------------------------

    anchorPoint() {
        // snap to the unit lattice so monuments sit on gutter crossings
        let [ex, ey] = this.localExtent(), u0 = this.unit;
        let u = round(random(-ex, ex) * 0.75 / u0) * u0, v = round(random(-ey, ey) * 0.75 / u0) * u0;
        if(this.sym) return [width / 2, height / 2 + round(random(-0.35, 0.35) * this.ih / u0) * u0];
        return this.toWorld([u, v]);
    }

    *placeMonuments() {
        let target = weightedPick({ 0: 1.2, 1: 3, 2: 2, 3: 1 }) * 1;
        if(this.skeleton == "radial" && this.radialCore) {
            // the bullseye: a disc in the core
            this.addMonument("disc", ...this.focus, this.radialCore - this.gutter / 2, this.gutter);
            target = min(target, 1);
        }
        let first = true;
        for(let tries = 0; tries < 200 && this.monuments.length < target + (this.radialCore ? 1 : 0); tries++) {
            let [x, y] = first && random() < 0.6 && this.skeleton != "radial" ? this.focus : this.anchorPoint();
            let r = M * (first ? random(0.1, 0.22) : random(0.05, 0.12));
            let kind = weightedPick({ disc: 4, arch: 1.2, diamond: 1 });
            if(this.addMonument(kind, x, y, r, M * random(0.008, 0.026))) first = false;
        }
        for(let m of this.monuments) yield* this.paintMonument(m);
        this.stats.monuments = this.monuments.length;
    }

    addMonument(kind, x, y, r, halo) {
        let shape;
        if(kind == "disc") shape = Packer.circle(x, y, r);
        else if(kind == "diamond") {
            let a = this.theta + QUARTER_PI;
            shape = Packer.polygon([0, 1, 2, 3].map(i => [x + cos(a + i * HALF_PI) * r * 1.2, y + sin(a + i * HALF_PI) * r * 1.2]));
        } else {
            // arch: semicircle on a block, standing on the lattice
            let h = r * random(0.6, 1.4), pts = [];
            for(let i = 0; i <= 24; i++) { let t = PI + i / 24 * PI; pts.push([cos(t) * r, sin(t) * r]); }
            pts.push([r, h], [-r, h]);
            let c = cos(this.theta), s = sin(this.theta), cy = y - h / 2 + r / 2;
            shape = Packer.polygon(pts.map(([u, v]) => [x + u * c - v * s, cy + u * s + v * c]));
        }
        shape.padding = halo;
        let el = this.packer.add(shape);
        if(!el) return null;
        let m = { el, kind, x, y, r, region: Region.of(el) };
        this.monuments.push(m);
        return m;
    }

    // ---- 3. orbits & canal ---------------------------------------------------

    *placeOrbits() {
        this.stats.orbits = 0;
        for(let m of this.monuments) {
            if(m.kind != "disc" || random() > 0.45) continue;
            let n = floor(random(1, 5)), sp = M * random(0.025, 0.06);
            let w = this.hatch * random(1.1, 2), col = this.inkAt(m.x, m.y, 0.33);
            for(let k = 0; k < n; k++) {
                let rr = m.r + m.el.padding + sp * (k + 0.5);
                let pts = arcPts(m.x, m.y, rr, 0, TAU);
                let el = this.packer.add(Packer.polyline(pts, w, null, "round"), {
                    clip: true, minKeep: 0.05, minLength: w * 3, padding: max(this.gutter, w),
                });
                if(!el) continue;
                this.stats.orbits++;
                fillEl(el, col);
                yield;
            }
        }
    }

    *placeCanal() {
        if(random() > (this.sym ? 0.2 : 0.35)) return;
        let [ex, ey] = this.localExtent();
        let w = M * random(0.02, 0.05), turn = this.skeleton == "shards" ? QUARTER_PI : HALF_PI;
        let pts, local;
        if(this.sym) pts = [[width / 2, 0], [width / 2, height]];
        else {
            // right-angled walk starting from an edge
            let side = floor(random(4));
            let [u, v] = [[random(-ex, ex), -ey * 1.1], [ex * 1.1, random(-ey, ey)], [random(-ex, ex), ey * 1.1], [-ex * 1.1, random(-ey, ey)]][side];
            u = round(u / this.unit) * this.unit; v = round(v / this.unit) * this.unit;
            let a = [HALF_PI, PI, -HALF_PI, 0][side];
            local = [[u, v]];
            for(let i = 0; i < 12 && abs(u) <= ex * 1.15 && abs(v) <= ey * 1.15; i++) {
                let len = this.unit * floor(random(1, 5));
                u += cos(a) * len; v += sin(a) * len;
                local.push([u, v]);
                a += random([-1, 1]) * turn * (random() < 0.8 ? 1 : 0);
            }
        }
        if(!pts) pts = local.map(q => this.toWorld(q));
        pts = densify(pts, 0.01 * M);
        let el = this.packer.add(Packer.polyline(pts, w, null, "butt"), { clip: true, minKeep: 0.05, minLength: w * 2, padding: this.gutter });
        if(!el) return;
        this.stats.canal = true;
        let col = this.inkAt(width / 2, height / 2, 0.66);
        fillEl(el, col); // the canal's body, cut wherever monuments and orbits got there first
        yield;
    }

    // ---- 4. cells --------------------------------------------------------------

    // skeleton rings → world regions inside the frame (mirrored twins when symmetric)
    rawCells({ rings, local }) {
        let raw = [];
        let half = this.sym ? Region.rect(width / 2, -M, width + M, height + M) : null;
        for(let ring of rings) {
            if(ring.pts.length < 3) continue;
            let reg = Region.ring(ring.pts);
            if(local) {
                let w = reg.map(q => this.toWorld(q)).and(this.inner);
                if(half) w = w.and(half);
                if(w.empty) continue;
                let entry = { region: w, depth: ring.depth };
                raw.push(entry);
                if(half) raw.push({ region: w.map(q => this.mirrorPt(q)), depth: ring.depth, twin: entry });
            } else {
                raw.push({ region: reg.and(this.inner), depth: ring.depth, core: ring.core });
            }
        }
        return raw.filter(c => !c.region.empty);
    }

    buildCells(raw) {
        for(let c of raw) {
            if(c.core && this.monuments.length && this.skeleton == "radial") continue; // the bullseye monument sits here
            if(c.region.empty) continue;
            // gutters (and corner rounding) tighten in busy zones so small cells don't float apart
            let dz = this.dens(...c.region.centroid());
            let g = this.gutter / 2 * lerp(1.25, 0.45, dz), rc = this.corner * lerp(1, 0.4, dz);
            let shaped = rc > 0 ? c.region.offset(-g - rc).offset(rc, true) : c.region.offset(-g);
            let first = true;
            for(let piece of shaped.pieces()) {
                let ring = piece.outer();
                if(ring.length < 3) continue;
                let el = this.packer.add(Packer.polygon(ring), { clip: true, minKeep: 0.04 });
                if(!el) continue;
                let cell = { el, region: Region.of(el), depth: c.depth, twin: first ? c.twin : null };
                if(first) c.cell = cell;
                first = false;
                this.cells.push(cell);
            }
        }
        // twins point at the original's cell object
        for(let cell of this.cells) if(cell.twin) cell.twin = cell.twin.cell || null;
        this.stats.cells = this.cells.length;
    }


    angleFor(cell) {
        let rule = this.angleRule == "mixed" ? random(["lattice", "long", "diag", "radial"]) : this.angleRule;
        let [cx, cy] = cell.c, t = this.theta;
        if(rule == "lattice") return t + random([0, HALF_PI]);
        if(rule == "diag") return t + random([QUARTER_PI, -QUARTER_PI]);
        if(rule == "long") return cell.region.axis() + (random() < 0.25 ? HALF_PI : 0);
        if(rule == "radial") return atan2(cy - this.focus[1], cx - this.focus[0]) + (random() < 0.6 ? HALF_PI : 0);
        // weave: checker on the lattice
        let c = cos(t), s = sin(t), dx = cx - width / 2, dy = cy - height / 2;
        let i = floor((dx * c + dy * s) / this.unit), j = floor((-dx * s + dy * c) / this.unit);
        return t + ((i + j) % 2 ? HALF_PI : 0);
    }

    // tone field: slow 0..1 scalar so neighbours share a colour
    tone01(x, y) {
        let t = this.tone, u = x * cos(t.a) + y * sin(t.a), v = -x * sin(t.a) + y * cos(t.a);
        return constrain(0.5 + 0.35 * sin(u * t.f + t.ph) + 0.15 * sin(v * t.f * 1.7), 0, 0.999);
    }

    inkAt(x, y, shift = 0) {
        let t = (this.tone01(x, y) + shift) % 1;
        return this.inks[floor(t * this.inks.length)];
    }

    inksFor(cell) {
        let n = this.inks.length, [cx, cy] = cell.c, i;
        if(this.colorRule == "field") i = floor(this.tone01(cx, cy) * n);
        else if(this.colorRule == "axis") {
            let t = ((cx - width / 2) * cos(this.axisDir) + (cy - height / 2) * sin(this.axisDir)) / (M * 0.8) + 0.5;
            i = constrain(floor(t * n + random(-0.6, 0.6)), 0, n - 1);
        } else if(this.colorRule == "depth") i = (cell.depth + floor(random(2))) % n;
        else i = floor(pow(random(), 1.6) * n);
        let A = this.inks[i], B = this.inks[(i + this.bShift) % n];
        if(random() < 0.07) [A, B] = [this.accent, A];
        if(A == B) B = lerpColor(A, this.bg, 0.45);
        return [A, B];
    }

    // ---- 5. painting ---------------------------------------------------------------
    // Every motif draws from Packer data: the cell's own clipped polygon (fillEl), its
    // inset contours (bands), or shapes packed *inside* the cell on a second Packer
    // (inside(el)), which clips and rejects against the cell walls and each other.

    *paintMonument(m) {
        let A = random() < 0.6 ? this.accent : this.inkAt(m.x, m.y);
        let B = this.inkAt(m.x, m.y, 0.5);
        if(B == A) B = this.inks[(this.inks.indexOf(A) + 1) % this.inks.length];
        let motif = weightedPick(m.kind == "disc" ? { bands: 3, bites: 1.5, rays: 1.5, split: 1.5, ripples: 1.5 }
                                                  : { bands: 2, stripes: 2, split: 1.5, tiles: 1.5 });
        yield* this.paint(m.el, {
            motif, A, B, step: this.hatch * random(1.3, 2), anchor: [m.x, m.y], band: random([1, 2]),
            angle: this.theta + random([0, HALF_PI, QUARTER_PI]), variant: random(),
        });
    }

    *paintCells() {
        let [fx, fy] = this.focus;
        for(let c of this.cells) c.c = c.region.centroid();
        this.cells.sort((a, b) => dist(fx, fy, ...a.c) - dist(fx, fy, ...b.c));
        // originals get specs first, then mirrored twins copy them
        for(let c of this.cells) if(!c.twin) c.spec = this.makeSpec(c);
        for(let c of this.cells) if(c.twin) c.spec = c.twin.spec ? this.mirrorSpec(c.twin.spec) : this.makeSpec(c);
        let counts = {};
        for(let c of this.cells) {
            counts[c.spec.motif] = (counts[c.spec.motif] || 0) + 1;
            yield* this.paint(c.el, c.spec);
        }
        this.stats.motifs = counts;
    }

    makeSpec(cell) {
        let thick = cell.region.thickness, [cx, cy] = cell.c, dz = this.dens(cx, cy);
        let step = min(this.hatch * lerp(1.7, 1, dz) * random([0.9, 1, 1.15]), max(thick / 5, this.hatch * 0.6));
        let pool = { ...this.vocab };
        if(thick < this.hatch * 4) pool = { solid: 3, bands: 1 };
        else if(thick < this.hatch * 9) for(let k of ["tiles", "bites", "rays", "ripples", "weave"]) delete pool[k];
        if(!Object.keys(pool).length) pool = { solid: 1, bands: 1, stripes: 1 };
        let motif = random() < this.voidRate ? "void" : weightedPick(pool);
        let [A, B] = this.inksFor(cell);
        let anchor = this.focus;
        if(thick > this.hatch * 10 && random() < 0.4) { let o = cell.region.outer(); anchor = o[floor(random(o.length))]; }
        return { motif, A, B, step, anchor, angle: this.angleFor(cell), band: random([1, 2, 3]), variant: random() };
    }

    mirrorSpec(s) {
        return { ...s, angle: this.mirrorAngle(s.angle), anchor: this.mirrorPt(s.anchor) };
    }

    *paint(el, s) {
        const fn = this["m_" + s.motif] || this.m_solid;
        yield* fn.call(this, el, s);
    }

    tint(c, t) { return lerpColor(color(c), this.bg, t); }

    *m_solid(el, s) { fillEl(el, s.A); yield; }

    *m_void(el, s) { outlineEl(el, this.tint(s.A, 0.5), max(1, this.gutter * 0.3)); yield; }

    // concentric bands: the cell inset again and again (el.contours)
    *m_bands(el, s) {
        fillEl(el, s.A);
        bands(el, s.step, s.band > 1 ? [s.B, s.A, this.tint(s.B, 0.5), s.A] : [s.B, s.A], s.step * random([1, 1.6]));
        yield;
    }

    // halved along a line through the anchor
    *m_split(el, s) {
        fillEl(el, s.A);
        let [cx, cy] = s.anchor && el.contains(...s.anchor) ? s.anchor : centerOf(el);
        let halves = Region.of(el).split(cx, cy, s.angle);
        fillRings(halves[1].paths.map(fromC), s.B);
        yield;
    }

    // tiles packed inside the cell, biggest first; the cell shows through as grout
    *m_tiles(el, s) {
        fillEl(el, this.tint(s.B, 0.6));
        const gap = max(1, this.gutter * 0.5), pk = inside(el, {}, gap), b = el.bbox;
        const big = constrain(sqrt(el.area) * random(0.2, 0.35), this.hatch * 1.5, this.unit * 0.7);
        const small = max(this.hatch * 0.6, big * 0.22);
        const tries = min(3500, ceil(el.area / (small * small) * 2));
        const discs = s.variant > 0.7, mixed = s.variant > 0.45 && !discs;
        let n = 0;
        for(let t = 0; t < tries; t++) {
            const sz = lerp(big, small, pow(t / tries, 0.45)), x = random(b.minX, b.maxX), y = random(b.minY, b.maxY);
            if(!el.contains(x, y)) continue;
            const shape = discs || (mixed && random() < 0.35) ? Packer.circle(x, y, sz / 2)
                        : Packer.rect(x, y, sz, sz * random([1, 1, 0.55]), s.angle);
            const e = pk.add(shape, { padding: gap });
            if(!e) continue;
            fillEl(e, random() < 0.7 ? s.A : random() < 0.6 ? s.B : this.accent);
            if(++n % 25 == 0) yield;
        }
    }

    // discs in CLIP mode: each one is cut around the ones before, leaving crescents and rings
    *m_bites(el, s) {
        fillEl(el, s.A);
        const pk = inside(el, { minKeep: 0.08 }, this.gutter * 0.4), b = el.bbox, R = sqrt(el.area) * random(0.18, 0.32);
        const cols = [s.B, this.tint(s.B, 0.45), this.bg];
        let n = 0;
        for(let t = 0; t < 240; t++) {
            const r = R * pow(random(), 0.8) + this.hatch * 0.8;
            const e = pk.add(Packer.circle(random(b.minX, b.maxX), random(b.minY, b.maxY), r), { clip: true, padding: this.gutter * 0.4 });
            if(!e) continue;
            fillEl(e, cols[n++ % cols.length]);
            if(n % 6 == 0) yield;
        }
    }

    // thick parallel lines added in clip mode, cut by the cell walls (and, sometimes, by a few knots)
    *m_stripes(el, s) {
        fillEl(el, this.tint(s.A, 0.75));
        const pk = inside(el, { minLength: s.step * 0.8 }, 0);
        if(s.variant > 0.6) {   // knots the stripes have to part around
            const b = el.bbox;
            for(let k = 0, n = floor(random(1, 4)); k < 40 && n > 0; k++) {
                const r = sqrt(el.area) * random(0.06, 0.16);
                const e = pk.add(Packer.circle(random(b.minX, b.maxX), random(b.minY, b.maxY), r), { padding: s.step * 0.5 });
                if(e) { fillEl(e, s.B); n--; }
            }
        }
        const staccato = s.variant < 0.25, w = s.step;
        for(let [ln, k] of this.parallel(el.bbox, s.angle, s.step * 1.9)) {
            const col = k % (s.band + 1) == 0 ? s.B : s.A;
            if(!staccato) {
                const e = pk.add(Packer.line(...ln[0], ...ln[1], w), { clip: true, padding: s.step * 0.45 });
                if(e) fillEl(e, col);
                continue;
            }
            // broken rows: short dashes, each clipped to what's left of its row
            const L = dist(...ln[0], ...ln[1]);
            for(let u = random(-0.05, 0) * L; u < L;) {
                const len = random(1.5, 6) * s.step, a = u / L, c = min(1, (u + len) / L);
                const p0 = [lerp(ln[0][0], ln[1][0], a), lerp(ln[0][1], ln[1][1], a)], p1 = [lerp(ln[0][0], ln[1][0], c), lerp(ln[0][1], ln[1][1], c)];
                const e = pk.add(Packer.line(...p0, ...p1, w), { clip: true, padding: s.step * 0.45 });
                if(e) fillEl(e, random() < 0.8 ? col : this.accent);
                u += len + s.step * random(0.8, 2);
            }
        }
        yield;
    }

    // basket weave: short bars on a lattice, alternating direction, clipped by the cell walls
    *m_weave(el, s) {
        fillEl(el, this.tint(s.B, 0.7));
        const pk = inside(el, { minKeep: 0.3 }, this.gutter * 0.3), sp = s.step * 3.2, d = [cos(s.angle), sin(s.angle)], nrm = [-d[1], d[0]];
        let n = 0;
        for(let [ln, j] of this.parallel(el.bbox, s.angle, sp)) {
            const L = dist(...ln[0], ...ln[1]);
            for(let i = 0; i * sp < L; i++) {
                const x = ln[0][0] + d[0] * (i + 0.5) * sp, y = ln[0][1] + d[1] * (i + 0.5) * sp;
                const across = (i + j) % 2 == 1;
                const e = pk.add(Packer.rect(x, y, sp * 0.86, sp * 0.4, s.angle + (across ? HALF_PI : 0)), { clip: true, padding: sp * 0.04 });
                if(e) { fillEl(e, across ? s.A : s.B); n++; }
            }
            if(n > 40) { n = 0; yield; }
        }
    }

    // rays from the anchor, in clip mode: near the hub they crowd, so later rays are cut back
    *m_rays(el, s) {
        fillEl(el, this.tint(s.A, 0.7));
        const pk = inside(el, { minLength: s.step }, 0), [ax, ay] = s.anchor, b = el.bbox;
        const far = max(...[[b.minX, b.minY], [b.maxX, b.minY], [b.minX, b.maxY], [b.maxX, b.maxY]].map(([x, y]) => dist(ax, ay, x, y)));
        const n = constrain(floor(TAU * far / (s.step * 3)), 12, 260), order = shuffled([...Array(n).keys()]);
        for(let k = 0; k < n; k++) {
            const a = order[k] / n * TAU + s.angle;
            const e = pk.add(Packer.line(ax, ay, ax + cos(a) * far, ay + sin(a) * far, s.step * random(0.8, 1.4)), { clip: true, padding: s.step * 0.35, pieces: "largest" });
            if(e) fillEl(e, order[k] % (s.band + 1) ? s.A : s.B);
            if(k % 30 == 0) yield;
        }
    }

    // rings around the anchor, as round polylines clipped to the cell
    *m_ripples(el, s) {
        fillEl(el, this.tint(s.B, 0.7));
        const pk = inside(el, { minLength: s.step }, 0), [ax, ay] = s.anchor, b = el.bbox;
        const far = max(...[[b.minX, b.minY], [b.maxX, b.minY], [b.minX, b.maxY], [b.maxX, b.maxY]].map(([x, y]) => dist(ax, ay, x, y)));
        let k = 0;
        for(let r = s.step; r < far; r += s.step * 2, k++) {
            const e = pk.add(Packer.polyline(arcPts(ax, ay, r, 0, TAU), s.step, null, "butt"), { clip: true, padding: s.step * 0.5 });
            if(e) fillEl(e, k % (s.band + 1) ? s.A : s.B);
        }
        yield;
    }

    // world-aligned parallel lines covering a box -> [[line, k], ...]
    parallel(box, angle, spacing) {
        const cx = (box.minX + box.maxX) / 2, cy = (box.minY + box.maxY) / 2;
        const R = dist(box.minX, box.minY, box.maxX, box.maxY) / 2 + spacing;
        const d = [cos(angle), sin(angle)], nrm = [-d[1], d[0]], out = [];
        const oc = (cx - width / 2) * nrm[0] + (cy - height / 2) * nrm[1];
        for(let k = floor((oc - R) / spacing); k * spacing <= oc + R; k++) {
            const o = k * spacing - oc, ox = cx + nrm[0] * o, oy = cy + nrm[1] * o;
            out.push([[[ox - d[0] * R, oy - d[1] * R], [ox + d[0] * R, oy + d[1] * R]], abs(k)]);
        }
        return out;
    }

    // ---- 6. infill: small shapes, biggest first, in whatever space the cells left -------

    *infill() {
        let sMax = this.gutter * 2.5 + this.hatch * 2, sMin = this.hatch * 0.6;
        if(sMax < this.hatch * 2.5) return;
        let pad = max(this.gutter, this.hatch * 0.5), t = 0, n = 0, misses = 0;
        let kinds = { square: random(1, 3), bar: random(0.5, 2), disc: random(0.5, 2.5), diamond: random(0, 1) };
        while(t < 1) {
            let x = random(width), y = random(height), dz = this.dens(x, y);
            let sz = lerp(sMax, sMin, pow(t, 0.6)) * lerp(1.3, 0.7, dz);
            if(!this.packer.isFree(x, y, sz * 0.35)) {
                t += 0.0012;
                if(++misses % 60 == 0) yield;
                continue;
            }
            let a = this.theta + random([0, HALF_PI]), kind = weightedPick(kinds), shape;
            if(kind == "square") shape = Packer.rect(x, y, sz * 2, sz * 2 * random([1, 1, 0.75]), a);
            else if(kind == "bar") shape = Packer.rect(x, y, sz * random(2.5, 4.5), sz * random(0.7, 1.1), a);
            else if(kind == "disc") shape = Packer.circle(x, y, sz);
            else shape = Packer.rect(x, y, sz * 1.6, sz * 1.6, this.theta + QUARTER_PI);
            let el = this.packer.add(shape, { clip: true, minKeep: 0.5, padding: pad, pieces: "largest" });
            if(!el) { t += 0.004; continue; }
            n++;
            let [A, B] = this.inksFor({ c: [x, y], depth: n });
            let thick = Region.of(el).thickness;
            let motif = thick > this.hatch * 3 && random() < 0.5 ? "bands" : "solid";
            yield* this.paint(el, { motif, A, B, step: max(this.hatch * 0.6, thick / 5), band: 1, angle: a });
        }
        this.stats.infill = n;
    }

    // ---- 7. mortar: a dot lattice in the space that is still free -----------------------

    *mortar() {
        if(random() < 0.35) return;
        let sp = this.hatch * random(1.6, 2.4), r = sp * 0.16;
        let col = this.tint(this.inkAt(width / 2, height / 2, 0.2), 0.3), n = 0;
        let d = [cos(this.theta), sin(this.theta)], nr = [-d[1], d[0]], R = dist(0, 0, width, height) / 2 + sp;
        for(let j = -ceil(R / sp); j * sp <= R; j++) for(let i = -ceil(R / sp); i * sp <= R; i++) {
            let x = width / 2 + d[0] * i * sp + nr[0] * j * sp, y = height / 2 + d[1] * i * sp + nr[1] * j * sp;
            if(x < 0 || y < 0 || x > width || y > height || !this.packer.isFree(x, y, r + sp * 0.2)) continue;
            disc(x, y, r, col);
            if(++n % 40 == 0) yield;
        }
        this.stats.mortar = n;
    }
}

// ---- geometry helpers ----------------------------------------------------------

// points every `step` along a polyline (keeps the corners)
function densify(pts, step) {
    let out = [pts[0]];
    for(let i = 1; i < pts.length; i++) {
        let [ax, ay] = pts[i - 1], [bx, by] = pts[i], n = max(1, ceil(dist(ax, ay, bx, by) / step));
        for(let k = 1; k <= n; k++) out.push([lerp(ax, bx, k / n), lerp(ay, by, k / n)]);
    }
    return out;
}
