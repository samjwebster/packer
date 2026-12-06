// =============================================================================
// SHUTTER — rotated rects, packed, in a few inks
//
// Ported from packtest scene 3 ("Rotated rects · 50% clip"): rects of random
// size / aspect / angle, each one either rejected on overlap or clipped around
// its neighbours (coin flip). Each rect gets an ink from the seed's palette and one
// of a handful of STYLES (see STYLES below), all drawn from the packed element:
//
//   solid      the clipped polygon, filled (el.polygons)
//   outline    its outline only (el.outlines())
//   shutter    horizontal hatch clipped to the shape (el.clipLines())
//   blinds     solid, cut by horizontal paper-coloured slits that widen downward
//   contour    concentric bands (el.contours())
//
// COMPOSITION (each part optional, rolled per seed, see the knobs below):
//   anchors    a few big rects placed first, with a wide halo, as focal points
//   snap       rect angles snapped to steps of N degrees (0 = free)
//   influence  a "field" (p5 noise or a modfield) steers style (tone), angle and
//              hatch pitch and ink. `mix` blends field vs. pure chance per decision.
//
// URL params:  ?seed=123  ?snap=15  ?influence=none|noise|modfield  ?mix=0.7  ?anchors=2
// Keys:        s = save png   r = new seed   (runner: lib/kit.js)
// =============================================================================

let one_mm;          // M / 150; M, U and seed come from lib/kit.js
let INK, PAPER, COLORS;

// -----------------------------------------------------------------------------
// KNOBS — everything you'd want to tweak lives here
// -----------------------------------------------------------------------------

// Palettes: paper, the dark ink, and the colours. INK_SHARE of rects stay in the dark ink.
const SHUTTER_PALETTES = [
    { paper: "#eeeae1", ink: "#161514", colors: ["#e4452b", "#2b59c3", "#f3b52f"] },
    { paper: "#efe9df", ink: "#1b1d2b", colors: ["#1f6f78", "#f08a4b", "#e8c547"] },
    { paper: "#f1ece4", ink: "#20161f", colors: ["#c33c54", "#254e70", "#8ee3ef", "#f5b700"] },
    { paper: "#ebe7dd", ink: "#1c1c1c", colors: ["#ff5a1f", "#0f7b6c"] },
    { paper: "#f2efe6", ink: "#2b2118", colors: ["#d1495b", "#edae49", "#00798c", "#30638e"] },
    { paper: "#1b1b1f", ink: "#efe9dc", colors: ["#ff6b35", "#f7c548", "#4ecdc4"] },
];
const INK_SHARE = [0.25, 0.6];   // per seed

const PACK = {
    attempts: 3000,
    clipChance: 0.5,             // per rect: clip around neighbours vs reject on overlap
    sizeMin: 0.01, sizeMax: 0.15, sizeBias: 2.5, // long side, fraction of M; pow bias toward small
    aspectMin: 0.15,             // short side = long side * random(aspectMin, 1)
    padding: 0.004,              // fraction of M
    margin: 0.02,                // fraction of M
};

// Relative weights; set any to 0 to remove that style.
const STYLE_WEIGHTS = {
    solid: 4,
    outline: 3,
    shutter: 3,
    blinds: 1.5,
    contour: 1,
};
// Dark -> light. Used when a field steers style: low field values pick from the
// start of this list, high values from the end, so the field paints tone.
const TONE_ORDER = ["solid", "blinds", "shutter", "contour", "outline"];

// Rects smaller than this (long side, fraction of M) are always solid:
// outlines and hatches turn to mush at that scale. Set to 0 to disable.
const SMALL_IS_SOLID = 0.02;

const STROKE_MM = 0.35;          // pen width for outlines / hatches
const SHUTTER = {
    pitchesMm: [0.9, 1.3, 2.0],  // hatch spacing, picked per rect (dense -> open)
    globalPhase: true,           // all shutters share one horizontal grid, so lines align across rects
    outlineChance: 0.5,          // also stroke the rect's outline
};
const BLINDS = { pitchMm: 2.4, slitMinMm: 0.15, slitMaxMm: 1.6 }; // slit width grows top -> bottom
const CONTOUR = { stepMm: 1.4, maxRings: 4 };

// --- composition -------------------------------------------------------------

// Angle snap in degrees, picked per seed by weight. 0 = free rotation.
const SNAP = {
    weights: { 0: 3, 15: 2, 30: 1, 45: 1.5, 90: 1 },
    offsetChance: 0.3,           // sometimes rotate the whole snap grid off the page axes
};

const ANCHORS = {
    chance: 0.75,                // chance the seed has anchors at all
    count: [1, 3],               // inclusive range
    sizeMin: 0.28, sizeMax: 0.5, // long side, fraction of M
    aspectMin: 0.3,
    halo: 0.03,                  // padding around anchors (fraction of M): the breathing room
    tries: 200,
    styleWeights: { shutter: 3, blinds: 2, contour: 1.5, solid: 1, outline: 0.5 },
};

const INFLUENCE = {
    weights: { none: 1, noise: 2, modfield: 2 }, // which field steers the piece, per seed
    mix: [0.45, 0.9],            // per seed: 0 = pure chance, 1 = pure field (see decide())
    channels: { tone: true, angle: true, pitch: true, ink: true }, // what the field steers; switch any off
    noiseScale: [0.6, 2.5],      // noise: features per canvas (lower = broader)
    noiseOctaves: 2,
    modfieldKinds: ["medium", "broad", "broad"],
};

function* piece() {
    one_mm = M / 150;
    const pal = random(SHUTTER_PALETTES);
    INK = color(pal.ink);
    PAPER = color(pal.paper);
    COLORS = pal.colors.map(c => color(c));
    const sh = new Shutter();
    console.log(`seed ${seed}`, JSON.stringify(sh.describe()));
    yield* sh.run();
}

// =============================================================================
// COMPOSITION
// =============================================================================

class Shutter {
    constructor() {
        this.packer = new Packer(width, height, {
            padding: PACK.padding * M,
            margin: PACK.margin * M,
        });

        // angle snap
        const snapDeg = URL_PARAMS.has("snap") ? float(URL_PARAMS.get("snap")) : float(weightedPick(SNAP.weights));
        this.snap = radians(snapDeg);
        this.snapOffset = snapDeg > 0 && random() < SNAP.offsetChance ? random(this.snap) : 0;

        // anchors
        this.inkShare = random(...INK_SHARE);
        this.anchorCount = URL_PARAMS.has("anchors") ? int(URL_PARAMS.get("anchors"))
            : random() < ANCHORS.chance ? floor(random(ANCHORS.count[0], ANCHORS.count[1] + 1)) : 0;

        // influence field(s)
        this.influence = URL_PARAMS.get("influence") ?? weightedPick(INFLUENCE.weights);
        this.mix = URL_PARAMS.has("mix") ? float(URL_PARAMS.get("mix")) : random(...INFLUENCE.mix);
        this.fields = {};
        if (this.influence !== "none") {
            for (const ch of Object.keys(INFLUENCE.channels)) {
                if (INFLUENCE.channels[ch]) this.fields[ch] = makeField(this.influence);
            }
        }
    }

    get elements() { return this.packer.elements; }

    describe() {
        return {
            snap: `${round(degrees(this.snap))}°${this.snapOffset ? ` (+${degrees(this.snapOffset).toFixed(1)}°)` : ""}`,
            anchors: this.anchorCount,
            influence: this.influence === "none" ? "none"
                : `${this.influence} mix ${this.mix.toFixed(2)} [${Object.entries(this.fields).map(([k, f]) => `${k}:${f.info}`).join(", ")}]`,
        };
    }

    // Field value (0..1, uniform) blended with chance: with probability `mix`
    // the decision follows the field at (x, y), otherwise it's a fresh random().
    // Switching rather than averaging keeps the overall distribution intact, so
    // style weights still hold; the field only decides *where* things go.
    decide(channel, x, y) {
        const f = this.fields[channel];
        if (!f || random() >= this.mix) return random();
        return f.pct(x, y);
    }

    snapAngle(a) {
        if (!(this.snap > 0)) return a;
        return round((a - this.snapOffset) / this.snap) * this.snap + this.snapOffset;
    }

    *run() {
        background(PAPER);
        yield* this.placeAnchors();
        yield* this.scatter();
    }

    *placeAnchors() {
        let placed = 0;
        for (let i = 0; i < ANCHORS.tries && placed < this.anchorCount; i++) {
            const s = random(ANCHORS.sizeMin, ANCHORS.sizeMax) * M;
            const x = random(0.15, 0.85) * width, y = random(0.15, 0.85) * height;
            const a = this.snapAngle(this.decide("angle", x, y) * PI);
            const shape = Packer.rect(x, y, s, s * random(ANCHORS.aspectMin, 1), a, { size: s, anchor: true });
            const el = this.packer.add(shape, { clip: false, padding: ANCHORS.halo * M });
            if (el) {
                placed++;
                this.styleElement(el, weightedPick(ANCHORS.styleWeights));
            }
            yield;
        }
    }

    *scatter() {
        for (let i = 0; i < PACK.attempts; i++) {
            const s = lerp(PACK.sizeMin, PACK.sizeMax, pow(random(), PACK.sizeBias)) * M;
            const x = random(width), y = random(height);
            const a = this.snapAngle(this.decide("angle", x, y) * PI); // rects repeat every 180°
            const shape = Packer.rect(x, y, s, s * random(PACK.aspectMin, 1), a, { size: s });
            const el = this.packer.add(shape, random() < PACK.clipChance);
            if (el) {
                const style = s < SMALL_IS_SOLID * M ? "solid"
                    : pickByTone(this.decide("tone", x, y), STYLE_WEIGHTS);
                this.styleElement(el, style);
            }
            yield;
        }
    }

    // Decide every per-element parameter now, then draw.
    styleElement(el, style) {
        const [cx, cy] = [(el.bbox.minX + el.bbox.maxX) / 2, (el.bbox.minY + el.bbox.maxY) / 2];
        const d = el.data;
        d.style = style;
        const P = SHUTTER.pitchesMm;
        d.pitch = P[min(P.length - 1, floor(this.decide("pitch", cx, cy) * P.length))] * one_mm;
        d.outlined = random() < SHUTTER.outlineChance;
        const u = this.decide("ink", cx, cy);
        d.col = !d.anchor && random() < this.inkShare ? INK : COLORS[min(COLORS.length - 1, floor(u * COLORS.length))];
        this.drawElement(el);
    }

    drawElement(el) {
        STYLES[el.data.style].draw(el);
    }
}

// =============================================================================
// FIELDS — anything with pct(x, y) -> 0..1 (uniform over the canvas).
// Both kinds are percentile-normalised, so thresholds mean the same thing.
// =============================================================================

function makeField(kind) {
    if (kind === "noise") {
        const sc = random(...INFLUENCE.noiseScale) / M, ox = random(1e4), oy = random(1e4);
        const oct = INFLUENCE.noiseOctaves;
        const f = percentileField((x, y) => {
            let v = 0, amp = 1, tot = 0;
            for (let o = 0; o < oct; o++) {
                const k = sc * pow(2, o);
                v += noise(x * k + ox, y * k + oy) * amp; tot += amp; amp *= 0.5;
            }
            return v / tot;
        });
        f.info = `noise ${(sc * M).toFixed(2)}`;
        return f;
    }
    if (kind === "modfield") return makeModfield(random(INFLUENCE.modfieldKinds));
    throw new Error(`unknown field kind ${kind}`);
}

// Wrap a raw value function with a percentile lookup from a warm-up sample.
function percentileField(fn, n = 3000) {
    const sample = [];
    for (let i = 0; i < n; i++) {
        const v = fn(random(width), random(height));
        sample.push(Number.isFinite(v) ? v : 0);
    }
    sample.sort((a, b) => a - b);
    return {
        raw: fn,
        pct(x, y) {
            const v = fn(x, y);
            if (!Number.isFinite(v)) return 0.5;
            let lo = 0, hi = sample.length;
            while (lo < hi) { const mid = (lo + hi) >> 1; if (sample[mid] < v) lo = mid + 1; else hi = mid; }
            return constrain(lo / sample.length, 0, 0.9999);
        },
    };
}

// Modfield construction as in Cadence: Math.random is pointed at p5's seeded
// random while building, so the field is reproducible from the seed.
function withSeededMath(fn) {
    const orig = Math.random;
    Math.random = () => random();
    try { return fn(); } finally { Math.random = orig; }
}

function makeModfield(kind = "medium") {
    const group = withSeededMath(() => {
        const bounds = { width, height };
        const modRange = { fine: [0.015, 0.06], medium: [0.03, 0.2], broad: [0.1, 0.7] }[kind];
        const types = Object.keys(modfield.DEFAULT_FIELD_WEIGHTS);
        const fieldWeights = Object.fromEntries(types.map(t => [t, random() < 0.7 ? random(0.2, 1.5) : 0]));
        if (!Object.values(fieldWeights).some(w => w > 0)) fieldWeights.circle = 1;
        const fieldOptions = { bounds, fieldTypes: types, fieldWeights, outsideChance: random(0, 0.4), radialSpacingRange: [0.01, 0.06] };
        const modulatorOptions = { modRange, gapRange: [0, M * random(0, 0.05)], invertChance: 0.5 };
        const fields = modfield.generateRandomFields(floor(random(2, 6)), fieldOptions, modulatorOptions);
        const agg = weightedPick({
            aggregateWeightedAvg: 3, aggregateWeightedMedian: 1, aggregateSpread: 1, aggregateAlternating: 1,
            aggregateWeightedStdDev: 1, aggregateMin: 0.6, aggregateMax: 0.6,
        });
        const g = new modfield.FieldGroup(fields, modfield[agg]);
        g.info = `${kind}/${agg.replace("aggregate", "")}/${fields.map(f => f.type).join("+")}`;
        return g;
    });
    const f = percentileField((x, y) => group.mod([x, y]));
    f.info = group.info;
    return f;
}

// u in 0..1 -> style, walking the weights in TONE_ORDER (dark -> light).
// A uniform u reproduces the plain weights; a field u makes tonal regions.
function pickByTone(u, weights) {
    const order = TONE_ORDER.filter(k => weights[k] > 0);
    for (const k of Object.keys(weights)) if (weights[k] > 0 && !order.includes(k)) order.push(k);
    const tot = order.reduce((s, k) => s + weights[k], 0);
    let r = u * tot;
    for (const k of order) if ((r -= weights[k]) < 0) return k;
    return order[order.length - 1];
}

// =============================================================================
// STYLES — draw(el) renders one packed element; its ink is el.data.col.
// Per-element parameters (pitch, outlined, ...) are already on el.data.
// Add one here + give it a weight in STYLE_WEIGHTS (and a spot in TONE_ORDER).
// =============================================================================

const STYLES = {
    solid: {
        draw(el) { fillEl(el, el.data.col); },
    },

    outline: {
        draw(el) { inkStroke(el.data.col); drawPolylines(el.outlines()); },
    },

    shutter: {
        draw(el) {
            // inset by half a stroke so hatch ends don't poke past the outline
            inkStroke(el.data.col); strokeCap(SQUARE);
            drawPolylines(el.clipLines(horizontalLines(el.bbox, el.data.pitch, SHUTTER.globalPhase), halfPen()));
            if (el.data.outlined) drawPolylines(el.outlines());
        },
    },

    blinds: {
        draw(el) {
            fillEl(el, el.data.col);
            stroke(PAPER); strokeCap(SQUARE);
            for (const { y, w } of blindSlits(el)) {
                strokeWeight(w);
                drawPolylines(el.clipLines([[[el.bbox.minX - 1, y], [el.bbox.maxX + 1, y]]]));
            }
        },
    },

    contour: {
        draw(el) {
            fillEl(el, el.data.col);
            bands(el, CONTOUR.stepMm * one_mm, [PAPER, el.data.col], CONTOUR.stepMm * one_mm, CONTOUR.maxRings * 2);
        },
    },
};

// Slits for "blinds": one per BLINDS.pitch row, thin at the top, wide at the bottom.
function blindSlits(el) {
    const { minY, maxY } = el.bbox;
    return horizontalLines(el.bbox, BLINDS.pitchMm * one_mm).map(([[, y]]) => {
        const t = constrain((y - minY) / max(1e-6, maxY - minY), 0, 1);
        return { y, w: lerp(BLINDS.slitMinMm, BLINDS.slitMaxMm, t) * one_mm };
    });
}

// =============================================================================
// HELPERS
// =============================================================================

function halfPen() { return STROKE_MM * one_mm / 2; }

function inkStroke(col = INK) {
    noFill(); stroke(col); strokeWeight(STROKE_MM * one_mm); strokeJoin(MITER);
}

// Horizontal lines spanning a bbox. With `global`, the lines sit on one canvas-
// wide grid (y = k * pitch) so neighbouring rects' hatches line up.
function horizontalLines(bbox, pitch, global = true) {
    const out = [], x0 = bbox.minX - 1, x1 = bbox.maxX + 1;
    let y = global ? Math.ceil(bbox.minY / pitch) * pitch : bbox.minY + pitch / 2;
    for (; y <= bbox.maxY; y += pitch) out.push([[x0, y], [x1, y]]);
    return out;
}

function drawPolylines(pls) {
    noFill();
    for (const pl of pls) {
        beginShape();
        for (const [x, y] of pl) vertex(x, y);
        endShape();
    }
}

const weightedPick = wpick; // lib/kit.js
