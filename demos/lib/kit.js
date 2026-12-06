// =============================================================================
// Shared bits for the packer demos.
//
// RUNNER   the canvas fills the window (the demo frame), the seed comes from ?seed=,
//          and the sketch's `function* piece()` is advanced a slice per frame so the
//          picture builds up as it packs. Resizing the window re-runs the same seed.
// DRAWING  everything is drawn from what a PackedElement carries:
//            el.polygons   the stored region (clipped, with holes)  -> fillEl()
//            el.contours() inset rings                               -> bands()
//            el.lines      surviving centerlines of a line/polyline
//            el.outlines() every ring as a closed polyline           -> outlineEl()
//          plus inside(el): a fresh Packer whose free space is exactly el's interior,
//          so shapes can be packed (and clipped) inside an element.
// =============================================================================

const URL_PARAMS = new URLSearchParams(location.search);
let seed, M, U;            // M = min(width, height), U = M / 200 (a "millimetre")
let __gen = null;

function setup() {
    createCanvas(windowWidth, windowHeight);
    seed = URL_PARAMS.has("seed") ? int(URL_PARAMS.get("seed")) : floor(random(1e9));
    if (!URL_PARAMS.has("seed")) history.replaceState(null, "", `?seed=${seed}`); // a resize keeps the seed
    randomSeed(seed);
    noiseSeed(seed);
    for (let i = 0; i < 8; i++) random(); // p5's LCG gives a tiny first value for small seeds
    M = min(width, height);
    U = M / 200;
    __gen = piece();
}

function draw() {
    const t0 = performance.now();
    while (performance.now() - t0 < 30) {
        if (__gen.next().done) { noLoop(); window.__done = true; return; }
    }
}

function keyPressed() {
    if (key === "s") saveCanvas(`${document.body.dataset.demo || "demo"}_${seed}`, "png");
    if (key === "r") location.search = `?seed=${floor(Math.random() * 1e9)}`;
}

let __resize = null;
function windowResized() {
    clearTimeout(__resize);
    __resize = setTimeout(() => location.reload(), 400);
}

// ---- randomness ---------------------------------------------------------------

function wpick(obj) {
    const entries = Object.entries(obj).filter(([, w]) => w > 0);
    let r = random(entries.reduce((s, [, w]) => s + w, 0));
    for (const [k, w] of entries) if ((r -= w) <= 0) return k;
    return entries[entries.length - 1][0];
}
const chance = p => random() < p;
const rint = (a, b) => floor(random(a, b + 1));
function shuffled(arr) {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = floor(random(i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
}

// ---- drawing from packed elements -----------------------------------------------

// Fill a set of rings with the even-odd rule (outer + holes, or a whole contour level).
function fillRings(rings, col) {
    if (!rings.length) return;
    const ctx = drawingContext;
    ctx.save();
    ctx.fillStyle = color(col).toString();
    ctx.beginPath();
    for (const r of rings) {
        ctx.moveTo(r[0][0], r[0][1]);
        for (let i = 1; i < r.length; i++) ctx.lineTo(r[i][0], r[i][1]);
        ctx.closePath();
    }
    ctx.fill("evenodd");
    ctx.restore();
}

// The element's stored region: clipped pieces, holes and all. For a line this is its body.
function fillEl(el, col) {
    fillRings(el.polygons.flat(), col);
}

function outlineEl(el, col, w) {
    push(); noFill(); stroke(col); strokeWeight(w); strokeJoin(ROUND);
    for (const r of el.outlines()) { beginShape(); for (const [x, y] of r) vertex(x, y); endShape(); }
    pop();
}

// Concentric bands: the element inset again and again, each level filled over the last.
function bands(el, step, cols, start = step, maxLevels = 200) {
    const levels = el.contours(step, start, maxLevels);
    levels.forEach((lv, i) => fillRings(lv, cols[i % cols.length]));
    return levels.length;
}

function polyline(pts, col, w, cap = ROUND) {
    if (pts.length < 2) return;
    push(); noFill(); stroke(col); strokeWeight(w); strokeCap(cap); strokeJoin(ROUND);
    beginShape(); for (const [x, y] of pts) vertex(x, y); endShape();
    pop();
}

function disc(x, y, r, col) { push(); noStroke(); fill(col); circle(x, y, 2 * r); pop(); }

// A new Packer whose only free space is the inside of `el` (kept `edge` away from its
// boundary). The outside is cut into hole-free pieces and stored with force:true, so
// anything added afterwards packs against the element's walls as well as each other.
function inside(el, opts = {}, edge = 0) {
    const S = el.packer.scale, b = el.bbox, pad = M * 0.05;
    const cuts = [b.minY - pad];
    // a horizontal cut through each piece guarantees no piece of the outside wraps a hole
    for (const poly of el.polygons) {
        let y0 = Infinity, y1 = -Infinity;
        for (const [, y] of poly[0]) { y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
        cuts.push((y0 + y1) / 2);
    }
    cuts.push(b.maxY + pad);
    cuts.sort((a, c) => a - c);
    const pk = new Packer(width, height, Object.assign({ confine: false }, opts));
    const toC = ([x, y]) => ({ X: Math.round(x * S), Y: Math.round(y * S) });
    for (let i = 0; i < cuts.length - 1; i++) {
        if (cuts[i + 1] - cuts[i] < 1e-6) continue;
        const band = [[b.minX - pad, cuts[i]], [b.maxX + pad, cuts[i]], [b.maxX + pad, cuts[i + 1]], [b.minX - pad, cuts[i + 1]]].map(toC);
        const out = PackerGeom.boolean(ClipperLib.ClipType.ctDifference, [band], el._paths);
        for (const poly of PackerGeom.groupRings(out)) {
            const ring = poly[0].map(q => [q.X / S, q.Y / S]);
            if (ring.length >= 3) pk.add(Packer.polygon(ring), { force: true, padding: edge });
        }
    }
    // and a frame around the padded box, so nothing can land beyond it either
    const X0 = b.minX - pad, X1 = b.maxX + pad, Y0 = b.minY - pad, Y1 = b.maxY + pad, F = M * 4;
    for (const [x0, y0, x1, y1] of [[X0 - F, Y0 - F, X1 + F, Y0], [X0 - F, Y1, X1 + F, Y1 + F], [X0 - F, Y0, X0, Y1], [X1, Y0, X1 + F, Y1]])
        pk.add(Packer.polygon([[x0, y0], [x1, y0], [x1, y1], [x0, y1]]), { force: true, padding: edge });
    pk.host = el;
    return pk;
}

// ---- geometry -----------------------------------------------------------------------

const centerOf = el => [(el.bbox.minX + el.bbox.maxX) / 2, (el.bbox.minY + el.bbox.maxY) / 2];

function arcPts(cx, cy, r, a0, a1, n = null) {
    n = n || max(6, ceil(abs(a1 - a0) * r / (M * 0.004)));
    const out = [];
    for (let i = 0; i <= n; i++) { const a = lerp(a0, a1, i / n); out.push([cx + cos(a) * r, cy + sin(a) * r]); }
    return out;
}

function offsetPl(pts, d) {
    return pts.map((p, i) => {
        const a = pts[max(0, i - 1)], b = pts[min(pts.length - 1, i + 1)];
        const dx = b[0] - a[0], dy = b[1] - a[1], L = Math.hypot(dx, dy) || 1;
        return [p[0] - dy / L * d, p[1] + dx / L * d];
    });
}

function plLength(pts) {
    let L = 0;
    for (let i = 1; i < pts.length; i++) L += Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    return L;
}

// ---- colour -------------------------------------------------------------------------
// Hand-picked palettes: a ground, a dark, and a few inks.

const PALETTES = [
    { name: "riso",      bg: "#f1ece1", dark: "#1d1b1a", inks: ["#e4452b", "#2b59c3", "#f3b52f", "#1d1b1a"] },
    { name: "harbour",   bg: "#eae6dc", dark: "#14263d", inks: ["#14263d", "#2f6f8f", "#e06b3a", "#e9c46a", "#8fb8c9"] },
    { name: "orchard",   bg: "#f3efe4", dark: "#22301f", inks: ["#3f6b3a", "#c9452b", "#e8a33c", "#7f9c4d", "#22301f"] },
    { name: "plum",      bg: "#efe7e4", dark: "#2a1830", inks: ["#5b2a63", "#d2507a", "#f0a15e", "#2a1830", "#9b7fb8"] },
    { name: "terrazzo",  bg: "#ece4d6", dark: "#262421", inks: ["#c8553d", "#588b8b", "#f28f3b", "#ffd5c2", "#262421"] },
    { name: "signal",    bg: "#f4f1ea", dark: "#111111", inks: ["#111111", "#ff4f1f", "#0a8f6a", "#ffd23f"] },
    { name: "dusk",      bg: "#1f1d2b", dark: "#f1e9da", inks: ["#f1e9da", "#ef8354", "#7b9acc", "#f6c453", "#c05c7e"] },
    { name: "ink+gold",  bg: "#16181d", dark: "#e9e2d0", inks: ["#e9e2d0", "#d4a84b", "#c4473a", "#5d8aa8"] },
];
