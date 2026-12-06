// =============================================================================
// PACKER
// A spatial structure for packing shapes into 2D space without overlap.
//
// Every shape is generalised to polygons (circles/ellipses are approximated,
// rects can be rotated, lines are thick polylines). When adding a shape, the
// packer looks at what is already there:
//   - clip = false: the shape is only added if it doesn't overlap anything
//                   (including `padding` of breathing room).
//   - clip = true:  the shape is cut away wherever it would overlap (again
//                   respecting `padding`). If too little survives (see
//                   `minKeep`) the shape is rejected instead.
//   - force = true:  the shape is stored as-is, overlaps and all (no checks). Use
//                   it for occluders stacked in depth order: add near shapes first,
//                   clip each farther outline against them with preview(), then
//                   force-add that shape's silhouette (see forest/sketch.js).
//
// Lines are special-cased: their *centerline* is clipped (keeping the stroke
// width intact) so you get clean plottable segments back in `el.lines`.
//
// Requires ClipperLib (libraries/clipper.js) for polygon booleans/offsets.
//
// Quick start:
//   const packer = new Packer(width, height, { padding: 4 });
//   const el = packer.add(Packer.circle(x, y, r, { col: "red" }), true);
//   if (el) el.draw();
// =============================================================================

class Packer {
  /**
   * @param {number} width
   * @param {number} height
   * @param {object} [opts]
   * @param {number}  [opts.padding=0]      default gap kept around each element (override per shape / per add)
   * @param {string}  [opts.paddingMode="max"] how two elements' paddings combine into the gap between them:
   *                                        "max" (the larger halo wins), "sum" (halos add), "new" (only the incoming shape's)
   * @param {number}  [opts.margin=0]       min gap between elements and the packer bounds
   * @param {boolean} [opts.confine=true]   keep elements inside the bounds (clip mode: clip to them; otherwise: reject)
   * @param {number}  [opts.minKeep=0.15]   clip mode: reject if less than this fraction of the area (lines: length) survives
   * @param {number}  [opts.minArea]        clip mode: drop fragments smaller than this area (default: ~(0.002*min(w,h))^2)
   * @param {number}  [opts.minLength]      clip mode: drop line fragments shorter than this (default: the line weight)
   * @param {string}  [opts.pieces="all"]   clip mode: "all" keeps every surviving fragment, "largest" keeps only the biggest
   * @param {number}  [opts.capacity=8]     quadtree node capacity before subdividing
   * @param {number}  [opts.precision=1000] clipper integer scale; coords are multiplied by this (keep |coord|*precision < ~4.7e7 for speed)
   * @param {number}  [opts.arcTolerance]   max deviation of approximated curves (default 0.1% of min(w,h))
   */
  constructor(width, height, opts = {}) {
    if (typeof opts === "number") opts = { padding: opts }; // back-compat with (w, h, clip_padding)
    this.width = width;
    this.height = height;

    const minDim = Math.min(width, height);
    this.opts = Object.assign({
      padding: 0,
      paddingMode: "max",
      margin: 0,
      confine: true,
      minKeep: 0.15,
      minArea: Math.pow(0.002 * minDim, 2),
      minLength: null,
      pieces: "all",
      capacity: 8,
      precision: 1000,
      arcTolerance: 0.001 * minDim,
    }, opts);

    this.scale = this.opts.precision;
    this.elements = [];
    this.lastRejection = null; // why the most recent add() returned null
    this._nextId = 0;
    this._maxPadding = 0; // largest padding of any stored element (widens neighbour queries)

    this.tree = new PackerTree(
      new PackerBox(-width * 0.5, -height * 0.5, width * 1.5, height * 1.5), // a little slack for unconfined shapes
      this.opts.capacity
    );
  }

  // ---------------------------------------------------------------------------
  // SHAPE CONSTRUCTORS (static) — these describe shapes; nothing is added yet.
  // `data` is any payload you want carried through to the PackedElement.
  // ---------------------------------------------------------------------------

  static polygon(vertices, data = null) {
    return { kind: "polygon", vertices: vertices.map(v => [v[0], v[1]]), data };
  }

  static circle(x, y, r, data = null, segments = null) {
    return { kind: "circle", x, y, r, segments, data };
  }

  static ellipse(x, y, rx, ry, angle = 0, data = null, segments = null) {
    return { kind: "ellipse", x, y, rx, ry, angle, segments, data };
  }

  // centered rect, rotated by `angle` radians about its center
  static rect(cx, cy, w, h, angle = 0, data = null) {
    return { kind: "rect", x: cx, y: cy, w, h, angle, data };
  }

  // straight line with stroke width `weight`
  static line(x1, y1, x2, y2, weight = 1, data = null, cap = "butt") {
    return Packer.polyline([[x1, y1], [x2, y2]], weight, data, cap);
  }

  // open polyline with stroke width `weight`; cap is "butt" | "round" | "square"
  static polyline(points, weight = 1, data = null, cap = "butt") {
    const kind = points.length === 2 ? "line" : "polyline";
    return { kind, points: points.map(p => [p[0], p[1]]), weight, cap, data };
  }

  // ---------------------------------------------------------------------------
  // CORE API
  // ---------------------------------------------------------------------------

  /**
   * Try to add a shape.
   * @param shape  a shape from one of the static constructors
   * @param clip   boolean, or an options object overriding packer opts for this call:
   *               { clip, padding, paddingMode, minKeep, minArea, minLength, pieces, confine, margin, force }
   *               force: store the shape untouched, skipping every overlap/bounds check.
   *               ignore: el => bool, existing elements to disregard (e.g. a shape's own neighbours).
   *               Padding priority: this call's `padding` > `shape.padding` > the packer default.
   *               The element remembers its padding, so later shapes keep their distance from it too.
   * @returns {PackedElement|null}  the stored element, or null (see this.lastRejection)
   */
  add(shape, clip = false) {
    const res = this._resolve(shape, clip);
    if (!res) return null;
    const el = new PackedElement(this, shape, res);
    el.id = this._nextId++;
    this._maxPadding = Math.max(this._maxPadding, el.padding);
    this.elements.push(el);
    this.tree.insert(el);
    return el;
  }

  // Would `shape` be accepted? (Same rules as add(), nothing is stored.)
  canPlace(shape, clip = false) {
    return this._resolve(shape, clip) !== null;
  }

  // What add() would produce, without storing it. Returns a PackedElement or null.
  preview(shape, clip = false) {
    const res = this._resolve(shape, clip);
    return res ? new PackedElement(this, shape, res) : null;
  }

  remove(el) {
    const i = this.elements.indexOf(el);
    if (i < 0) return false;
    this.elements.splice(i, 1);
    this.tree.remove(el);
    return true;
  }

  clear() {
    this.elements = [];
    this.tree = new PackerTree(this.tree.box, this.opts.capacity);
  }

  // Elements whose bounding boxes intersect the given axis-aligned box.
  query(minX, minY, maxX, maxY) {
    return this.tree.query(new PackerBox(minX, minY, maxX, maxY));
  }

  // Elements that contain the point (x, y).
  elementsAt(x, y) {
    return this.query(x, y, x, y).filter(el => el.contains(x, y));
  }

  // Is the point (x, y) at least `clearance` away from every element (and inside bounds)?
  isFree(x, y, clearance = 0) {
    if (this.opts.confine && !this._bounds(clearance + this.opts.margin).containsPoint(x, y)) return false;
    return this.canPlace(Packer.circle(x, y, Math.max(clearance, 1e-6)), { padding: 0, paddingMode: "new", confine: false });
  }

  // ---------------------------------------------------------------------------
  // INTERNALS
  // ---------------------------------------------------------------------------

  _resolve(shape, clip) {
    const o = Object.assign({}, this.opts,
      shape.padding != null ? { padding: shape.padding } : null,
      typeof clip === "object" && clip !== null ? clip : { clip: !!clip });
    o.clip = !!o.clip;
    this.lastRejection = null;

    // gap required between the incoming shape and an existing element
    const mode = o.paddingMode;
    o.gap = mode === "sum" ? el => o.padding + el.padding
          : mode === "new" ? () => o.padding
          : el => Math.max(o.padding, el.padding);
    // how far to look for neighbours (the largest gap any element could demand)
    o.reach = mode === "sum" ? o.padding + this._maxPadding
            : mode === "new" ? o.padding
            : Math.max(o.padding, this._maxPadding);

    const isLine = shape.kind === "line" || shape.kind === "polyline";
    const geom = o.force ? this._resolveForced(shape, isLine)
               : isLine ? this._resolveLine(shape, o) : this._resolveArea(shape, o);
    if (!geom) return null;
    geom.padding = o.padding;
    return geom;
  }

  // force mode: the shape exactly as described, no neighbours consulted
  _resolveForced(shape, isLine) {
    const S = this.scale;
    if (isLine) {
      const center = [shape.points.map(p => ({ X: Math.round(p[0] * S), Y: Math.round(p[1] * S) }))];
      const len = PackerGeom.length(center) / S;
      if (!(len > 0)) return this._reject("degenerate");
      const body = this._thicken(center, shape);
      return { paths: body, area: PackerGeom.area(body) / (S * S), origArea: null, clipped: false, lines: center, length: len, origLength: len };
    }
    const paths = this._shapePaths(shape);
    const area = PackerGeom.area(paths) / (S * S);
    if (!(area > 0)) return this._reject("degenerate");
    return { paths, area, origArea: area, clipped: false, lines: null };
  }

  _reject(reason) {
    this.lastRejection = reason;
    return null;
  }

  // ---- closed shapes (polygon / circle / ellipse / rect) --------------------
  // Obstacles are handled one at a time (each grown by padding, cached on the
  // element). Clipper's cost grows badly when many polygons go into a single
  // operation, so this is much faster and lets us bail out early.

  _resolveArea(shape, o) {
    const S = this.scale, s2 = S * S;
    let subject = this._shapePaths(shape);
    const origArea = PackerGeom.area(subject) / s2;
    if (!(origArea > 0)) return this._reject("degenerate");

    let box = PackerGeom.bbox(subject, S);
    const candidates = this.tree.query(box.expand(o.reach));

    if (!o.clip) {
      if (o.confine && !this._bounds(o.margin).containsBox(box)) return this._reject("out-of-bounds");
      for (const el of candidates) {
        if (o.ignore && o.ignore(el)) continue;
        const gap = o.gap(el);
        if (!el.bbox.expand(gap).intersects(box)) continue;
        if (PackerGeom.overlaps(subject, el._grown(gap), S)) return this._reject("overlap");
      }
      return { paths: subject, area: origArea, origArea, clipped: false, lines: null };
    }

    // clip mode: intersect with (inset) bounds, then subtract each obstacle
    if (o.confine && !this._bounds(o.margin).containsBox(box)) {
      subject = PackerGeom.boolean(ClipperLib.ClipType.ctIntersection, subject, [this._bounds(o.margin).toClipperPath(S)]);
    }
    let area = PackerGeom.area(subject) / s2;
    for (const el of candidates) {
      if (!subject.length) break;
      if (o.ignore && o.ignore(el)) continue;
      const gap = o.gap(el);
      if (!el.bbox.expand(gap).intersects(box)) continue; // subject may have shrunk
      const next = PackerGeom.boolean(ClipperLib.ClipType.ctDifference, subject, el._grown(gap));
      const nextArea = PackerGeom.area(next) / s2;
      if (nextArea === area) continue; // untouched (e.g. bboxes overlapped but shapes didn't)
      subject = next; area = nextArea;
      if (area / origArea < o.minKeep) return this._reject(area <= 0 ? "fully-clipped" : "too-clipped");
      box = PackerGeom.bbox(subject, S);
    }

    let pieces = PackerGeom.groupRings(subject).map(p => ({ p, a: PackerGeom.area(p) / s2 })).filter(x => x.a >= o.minArea);
    if (o.pieces === "largest" && pieces.length > 1) {
      pieces.sort((a, b) => b.a - a.a);
      pieces = [pieces[0]];
    }
    area = pieces.reduce((sum, x) => sum + x.a, 0);
    if (area <= 0) return this._reject("fully-clipped");
    if (area / origArea < o.minKeep) return this._reject("too-clipped");

    const paths = [].concat(...pieces.map(x => x.p));
    const clipped = Math.abs(area - origArea) > 1e-6 * origArea + 1e-9;
    return { paths, area, origArea, clipped, lines: null };
  }

  // ---- lines / polylines ----------------------------------------------------
  // The body of a line is its centerline thickened by weight/2. For clipping we
  // clip the *centerline* against obstacles grown by (padding + weight/2) and
  // re-thicken, so surviving pieces keep their full width.

  _resolveLine(shape, o) {
    const S = this.scale;
    const half = shape.weight / 2;
    const center = [shape.points.map(p => ({ X: Math.round(p[0] * S), Y: Math.round(p[1] * S) }))];
    const origLen = PackerGeom.length(center) / S;
    if (!(origLen > 0)) return this._reject("degenerate");

    const capHalf = half * (shape.cap === "square" ? Math.SQRT2 : 1);

    if (!o.clip) {
      const body = this._thicken(center, shape);
      const bodyBox = PackerGeom.bbox(body, S);
      if (o.confine && !this._bounds(o.margin).containsBox(bodyBox)) return this._reject("out-of-bounds");
      for (const el of this.tree.query(bodyBox.expand(o.reach))) {
        if (o.ignore && o.ignore(el)) continue;
        const gap = o.gap(el);
        if (!el.bbox.expand(gap).intersects(bodyBox)) continue;
        if (PackerGeom.overlaps(body, el._grown(gap), S)) return this._reject("overlap");
      }
      return { paths: body, area: PackerGeom.area(body) / (S * S), origArea: null, clipped: false, lines: center, length: origLen, origLength: origLen };
    }

    let pieces = center;
    let box = PackerGeom.bbox(pieces, S);
    if (o.confine) {
      // the centerline must stay far enough from the edge for the stroke (and its caps) to fit
      const inner = this._bounds(o.margin + capHalf);
      if (!inner.containsBox(box)) {
        pieces = PackerGeom.clipOpen(ClipperLib.ClipType.ctIntersection, pieces, [inner.toClipperPath(S)]);
        box = PackerGeom.bbox(pieces, S);
      }
    }
    let len = PackerGeom.length(pieces) / S;
    for (const el of this.tree.query(box.expand(o.reach + capHalf))) {
      if (!pieces.length) break;
      if (o.ignore && o.ignore(el)) continue;
      const reach = o.gap(el) + capHalf;
      const near = el.bbox.expand(reach);
      if (!near.intersects(box) || !PackerGeom.openPathsTouchBox(pieces, near, S)) continue;
      pieces = PackerGeom.clipOpen(ClipperLib.ClipType.ctDifference, pieces, el._grown(reach));
      len = PackerGeom.length(pieces) / S;
      if (len / origLen < o.minKeep) return this._reject(len <= 0 ? "fully-clipped" : "too-clipped");
      box = PackerGeom.bbox(pieces, S);
    }

    const minLen = (o.minLength != null ? o.minLength : shape.weight) * S;
    let kept = pieces.filter(p => PackerGeom.length([p]) >= minLen);
    if (o.pieces === "largest" && kept.length > 1) {
      kept.sort((a, b) => PackerGeom.length([b]) - PackerGeom.length([a]));
      kept = [kept[0]];
    }
    len = PackerGeom.length(kept) / S;
    if (len <= 0) return this._reject("fully-clipped");
    if (len / origLen < o.minKeep) return this._reject("too-clipped");

    const body = this._thicken(kept, shape);
    const clipped = Math.abs(len - origLen) > 1e-6 * origLen + 1e-9;
    return { paths: body, area: PackerGeom.area(body) / (S * S), origArea: null, clipped, lines: kept, length: len, origLength: origLen };
  }

  _thicken(openPaths, shape) {
    const ends = { butt: ClipperLib.EndType.etOpenButt, round: ClipperLib.EndType.etOpenRound, square: ClipperLib.EndType.etOpenSquare };
    const co = new ClipperLib.ClipperOffset(2, this.opts.arcTolerance * this.scale);
    co.AddPaths(openPaths, ClipperLib.JoinType.jtRound, ends[shape.cap] ?? ends.butt);
    const out = new ClipperLib.Paths();
    co.Execute(out, (shape.weight / 2) * this.scale);
    return out;
  }

  _offset(paths, delta) {
    const co = new ClipperLib.ClipperOffset(2, this.opts.arcTolerance * this.scale);
    co.AddPaths(paths, ClipperLib.JoinType.jtRound, ClipperLib.EndType.etClosedPolygon);
    const out = new ClipperLib.Paths();
    co.Execute(out, delta);
    return out;
  }

  _bounds(inset = 0) {
    return new PackerBox(inset, inset, this.width - inset, this.height - inset);
  }

  // Shape description -> clipper paths (integer coords, normalised orientation).
  _shapePaths(shape) {
    let verts;
    switch (shape.kind) {
      case "polygon":
        verts = shape.vertices;
        break;
      case "circle":
        verts = PackerGeom.ellipseVerts(shape.x, shape.y, shape.r, shape.r, 0, shape.segments || this._segmentsFor(shape.r));
        break;
      case "ellipse":
        verts = PackerGeom.ellipseVerts(shape.x, shape.y, shape.rx, shape.ry, shape.angle, shape.segments || this._segmentsFor(Math.max(shape.rx, shape.ry)));
        break;
      case "rect": {
        const c = Math.cos(shape.angle), s = Math.sin(shape.angle);
        const hw = shape.w / 2, hh = shape.h / 2;
        verts = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]].map(([x, y]) => [shape.x + x * c - y * s, shape.y + x * s + y * c]);
        break;
      }
      default:
        throw new Error(`Packer: unknown shape kind "${shape.kind}"`);
    }
    const path = verts.map(v => ({ X: Math.round(v[0] * this.scale), Y: Math.round(v[1] * this.scale) }));
    // resolves self-intersections and normalises winding
    return ClipperLib.Clipper.SimplifyPolygon(path, ClipperLib.PolyFillType.pftNonZero);
  }

  // enough segments that the polygon deviates from the true curve by < arcTolerance
  _segmentsFor(r) {
    const tol = Math.min(this.opts.arcTolerance, r * 0.5);
    const n = Math.ceil(Math.PI / Math.acos(1 - tol / r));
    return Math.max(12, Math.min(512, n));
  }

  // Draw the quadtree (p5). `g` may be a p5.Graphics.
  debug(g = null, c = null) {
    this.tree.debug(g || PackerGeom.p5target(), c);
  }
}

// =============================================================================
// PACKED ELEMENT — what add() returns.
//   el.data       your payload
//   el.shape      the original shape description (kind, x, y, r, ...)
//   el.clipped    true if any part was cut away
//   el.polygons   [[outer, hole, hole...], ...] rings of [x, y] (world coords)
//   el.lines      lines only: surviving centerline pieces, [[[x,y], ...], ...]
//   el.area / el.origArea, el.length / el.origLength (lines)
//   el.padding    the halo kept around this element (see paddingMode)
//   el.bbox       PackerBox
// =============================================================================

class PackedElement {
  constructor(packer, shape, res) {
    this.id = null; // assigned when added
    this.packer = packer;
    this.shape = shape;
    this.kind = shape.kind;
    this.data = shape.data;
    this.clipped = res.clipped;
    this.padding = res.padding; // the halo this element keeps around itself
    this.area = res.area;
    this.origArea = res.origArea;
    this.length = res.length ?? null;
    this.origLength = res.origLength ?? null;

    this._paths = res.paths;
    const S = packer.scale;
    const toWorld = path => path.map(p => [p.X / S, p.Y / S]);
    this.polygons = PackerGeom.groupRings(res.paths).map(poly => poly.map(toWorld));
    this.lines = res.lines ? res.lines.map(toWorld) : null;
    this.bbox = PackerGeom.bbox(res.paths, S);
  }

  get isLine() { return this.lines !== null; }

  // This element's outline grown by `delta` (world units), cached per delta.
  _grown(delta) {
    if (!(delta > 0)) return this._paths;
    if (!this._grownCache) this._grownCache = new Map();
    let g = this._grownCache.get(delta);
    if (!g) {
      if (this._grownCache.size > 8) this._grownCache.clear(); // e.g. lines of many different weights
      g = this.packer._offset(this._paths, delta * this.packer.scale);
      this._grownCache.set(delta, g);
    }
    return g;
  }

  contains(x, y) {
    const S = this.packer.scale;
    const pt = { X: Math.round(x * S), Y: Math.round(y * S) };
    let inside = false;
    for (const poly of PackerGeom.groupRings(this._paths)) {
      if (ClipperLib.Clipper.PointInPolygon(pt, poly[0]) === 0) continue;
      if (poly.slice(1).some(h => ClipperLib.Clipper.PointInPolygon(pt, h) === 1)) continue;
      inside = true;
    }
    return inside;
  }

  // Clip arbitrary polylines (e.g. hatching) to this element's shape.
  // Returns [[[x,y], ...], ...]. `inset` shrinks the shape first.
  clipLines(polylines, inset = 0) {
    const S = this.packer.scale;
    let region = this._paths;
    if (inset) region = this.packer._offset(region, -inset * S);
    const open = polylines.map(pl => pl.map(p => ({ X: Math.round(p[0] * S), Y: Math.round(p[1] * S) })));
    return PackerGeom.clipOpen(ClipperLib.ClipType.ctIntersection, open, region).map(pl => pl.map(p => [p.X / S, p.Y / S]));
  }

  // Every ring (outers and holes) as a closed polyline [[x,y], ..., first] — for plotting outlines.
  outlines() {
    return this.polygons.flat().map(ring => [...ring, ring[0]]);
  }

  // Concentric contour fill: the shape repeatedly inset by `step` (first inset = `start`)
  // until nothing is left. Returns levels, outermost first; each level is a list of closed
  // polylines [[x,y], ..., first] (a level can have several rings once the shape pinches apart).
  contours(step, start = step / 2, maxLevels = 500) {
    const S = this.packer.scale, levels = [];
    if (!(step > 0)) return levels;
    for (let i = 0, d = start; i < maxLevels; i++, d += step) {
      const rings = d > 0 ? this.packer._offset(this._paths, -d * S) : this._paths;
      if (!rings.length) break;
      levels.push(rings.map(r => {
        const pl = r.map(p => [p.X / S, p.Y / S]);
        pl.push(pl[0]);
        return pl;
      }));
    }
    return levels;
  }

  // Draw the filled region (holes respected). Uses current fill/stroke.
  // Unclipped circles/ellipses are drawn natively for perfect curves.
  draw(g = null) {
    g = g || PackerGeom.p5target();
    const s = this.shape;
    if (!this.clipped && s.kind === "circle") return g.circle(s.x, s.y, s.r * 2);
    if (!this.clipped && s.kind === "ellipse") {
      g.push(); g.translate(s.x, s.y); g.rotate(s.angle); g.ellipse(0, 0, s.rx * 2, s.ry * 2); g.pop();
      return;
    }
    for (const poly of this.polygons) {
      g.beginShape();
      for (const [x, y] of poly[0]) g.vertex(x, y);
      for (const hole of poly.slice(1)) {
        g.beginContour();
        for (const [x, y] of hole) g.vertex(x, y);
        g.endContour();
      }
      g.endShape(g.CLOSE ?? "close");
    }
  }

  // Lines: draw the centerline pieces as strokes (nice for plotters).
  drawLines(g = null) {
    g = g || PackerGeom.p5target();
    if (!this.lines) return this.draw(g);
    g.push();
    g.noFill();
    for (const pl of this.lines) {
      g.beginShape();
      for (const [x, y] of pl) g.vertex(x, y);
      g.endShape();
    }
    g.pop();
  }
}

// =============================================================================
// QUADTREE for regions. Each element lives in the deepest node whose box fully
// contains its bounding box, so big elements sit near the root and queries
// only visit nodes overlapping the query box.
// =============================================================================

class PackerTree {
  constructor(box, capacity = 8, depth = 0, maxDepth = 10) {
    this.box = box;
    this.capacity = capacity;
    this.depth = depth;
    this.maxDepth = maxDepth;
    this.items = [];
    this.children = null;
  }

  subdivide() {
    const { minX, minY, maxX, maxY } = this.box;
    const mx = (minX + maxX) / 2, my = (minY + maxY) / 2;
    const d = this.depth + 1;
    this.children = [
      new PackerTree(new PackerBox(minX, minY, mx, my), this.capacity, d, this.maxDepth),
      new PackerTree(new PackerBox(mx, minY, maxX, my), this.capacity, d, this.maxDepth),
      new PackerTree(new PackerBox(minX, my, mx, maxY), this.capacity, d, this.maxDepth),
      new PackerTree(new PackerBox(mx, my, maxX, maxY), this.capacity, d, this.maxDepth),
    ];
    const keep = [];
    for (const el of this.items) {
      const child = this._childFor(el.bbox);
      if (child) child.insert(el); else keep.push(el);
    }
    this.items = keep;
  }

  _childFor(bbox) {
    if (!this.children) return null;
    for (const c of this.children) if (c.box.containsBox(bbox)) return c;
    return null;
  }

  insert(el) {
    const child = this._childFor(el.bbox);
    if (child) return child.insert(el);
    this.items.push(el);
    if (!this.children && this.items.length > this.capacity && this.depth < this.maxDepth) this.subdivide();
    return true;
  }

  remove(el) {
    const i = this.items.indexOf(el);
    if (i >= 0) { this.items.splice(i, 1); return true; }
    const child = this._childFor(el.bbox);
    return child ? child.remove(el) : false;
  }

  query(range, found = []) {
    if (!range.intersects(this.box) && this.depth > 0) return found; // root also holds out-of-bounds items
    for (const el of this.items) if (range.intersects(el.bbox)) found.push(el);
    if (this.children) for (const c of this.children) c.query(range, found);
    return found;
  }

  debug(g, c = null) {
    g.push();
    g.noFill();
    g.stroke(c ?? g.color(255, 0, 0, 120));
    g.strokeWeight(1);
    const b = this.box;
    g.rect(b.minX, b.minY, b.maxX - b.minX, b.maxY - b.minY);
    g.pop();
    if (this.children) for (const ch of this.children) ch.debug(g, c);
  }
}

// Axis-aligned box stored as min/max corners.
class PackerBox {
  constructor(minX, minY, maxX, maxY) {
    this.minX = minX; this.minY = minY; this.maxX = maxX; this.maxY = maxY;
  }
  expand(d) { return new PackerBox(this.minX - d, this.minY - d, this.maxX + d, this.maxY + d); }
  inset(d) { return this.expand(-d); }
  intersects(b) { return !(b.minX > this.maxX || b.maxX < this.minX || b.minY > this.maxY || b.maxY < this.minY); }
  containsBox(b) { return b.minX >= this.minX && b.maxX <= this.maxX && b.minY >= this.minY && b.maxY <= this.maxY; }
  containsPoint(x, y) { return x >= this.minX && x <= this.maxX && y >= this.minY && y <= this.maxY; }
  toClipperPath(S) {
    const r = Math.round;
    return [{ X: r(this.minX * S), Y: r(this.minY * S) }, { X: r(this.maxX * S), Y: r(this.minY * S) },
            { X: r(this.maxX * S), Y: r(this.maxY * S) }, { X: r(this.minX * S), Y: r(this.maxY * S) }];
  }
}

// =============================================================================
// GEOMETRY HELPERS (thin wrappers around ClipperLib)
// =============================================================================

const PackerGeom = {
  p5target() {
    // global-mode p5 exposes drawing functions on window
    return typeof window !== "undefined" ? window : globalThis;
  },

  ellipseVerts(cx, cy, rx, ry, angle, n) {
    const c = Math.cos(angle), s = Math.sin(angle), out = [];
    for (let i = 0; i < n; i++) {
      const t = (i / n) * Math.PI * 2;
      const x = Math.cos(t) * rx, y = Math.sin(t) * ry;
      out.push([cx + x * c - y * s, cy + x * s + y * c]);
    }
    return out;
  },

  // signed areas sum: holes have opposite orientation so they subtract
  area(paths) {
    let a = 0;
    for (const p of paths) a += ClipperLib.Clipper.Area(p);
    return Math.abs(a);
  },

  length(openPaths) {
    let L = 0;
    for (const p of openPaths) for (let i = 1; i < p.length; i++) L += Math.hypot(p[i].X - p[i - 1].X, p[i].Y - p[i - 1].Y);
    return L;
  },

  bbox(paths, S) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of paths) for (const q of p) {
      if (q.X < minX) minX = q.X; if (q.X > maxX) maxX = q.X;
      if (q.Y < minY) minY = q.Y; if (q.Y > maxY) maxY = q.Y;
    }
    return new PackerBox(minX / S, minY / S, maxX / S, maxY / S);
  },

  boolean(type, subj, clip) {
    const c = new ClipperLib.Clipper();
    c.AddPaths(subj, ClipperLib.PolyType.ptSubject, true);
    c.AddPaths(clip, ClipperLib.PolyType.ptClip, true);
    const out = new ClipperLib.Paths();
    c.Execute(type, out, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    return out;
  },

  // Clip open polylines by closed polygons. Returns open paths.
  clipOpen(type, open, closed) {
    if (!open.length) return [];
    const c = new ClipperLib.Clipper();
    c.AddPaths(open, ClipperLib.PolyType.ptSubject, false);
    c.AddPaths(closed, ClipperLib.PolyType.ptClip, true);
    const tree = new ClipperLib.PolyTree();
    c.Execute(type, tree, ClipperLib.PolyFillType.pftNonZero, ClipperLib.PolyFillType.pftNonZero);
    return ClipperLib.Clipper.OpenPathsFromPolyTree(tree);
  },

  // Does any segment of these open clipper paths pass through the (world) box? (Liang–Barsky)
  openPathsTouchBox(open, box, S) {
    const x0 = box.minX * S, y0 = box.minY * S, x1 = box.maxX * S, y1 = box.maxY * S;
    for (const p of open) for (let i = 1; i < p.length; i++) {
      const ax = p[i - 1].X, ay = p[i - 1].Y, dx = p[i].X - ax, dy = p[i].Y - ay;
      let t0 = 0, t1 = 1, ok = true;
      for (const [pp, q] of [[-dx, ax - x0], [dx, x1 - ax], [-dy, ay - y0], [dy, y1 - ay]]) {
        if (pp === 0) { if (q < 0) { ok = false; break; } continue; }
        const r = q / pp;
        if (pp < 0) { if (r > t1) { ok = false; break; } if (r > t0) t0 = r; }
        else { if (r < t0) { ok = false; break; } if (r < t1) t1 = r; }
      }
      if (ok) return true;
    }
    return false;
  },

  // true if the intersection has more than negligible area
  overlaps(a, b, S) {
    const inter = PackerGeom.boolean(ClipperLib.ClipType.ctIntersection, a, b);
    return PackerGeom.area(inter) / (S * S) > 1e-6;
  },

  // Flat list of rings -> grouped polygons, using orientation + containment.
  groupRings(paths) {
    const outers = [], holes = [];
    for (const p of paths) (ClipperLib.Clipper.Orientation(p) ? outers : holes).push(p);
    const polys = outers.map(o => [o]);
    for (const h of holes) {
      // assign to the smallest outer containing the hole's first vertex
      let best = null, bestA = Infinity;
      for (const poly of polys) {
        if (ClipperLib.Clipper.PointInPolygon(h[0], poly[0]) === 0) continue;
        const a = Math.abs(ClipperLib.Clipper.Area(poly[0]));
        if (a < bestA) { bestA = a; best = poly; }
      }
      if (best) best.push(h);
    }
    return polys;
  },
};

if (typeof module !== "undefined" && module.exports) {
  module.exports = { Packer, PackedElement, PackerTree, PackerBox, PackerGeom };
}
