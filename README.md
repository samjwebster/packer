# packer

Pack circles, ellipses, rects, polygons and thick lines into a 2D area without overlap.
When a new shape collides with an existing one, either **reject** it or **clip** it to the space that is left.

Demos and API: [GitHub Pages](https://samjwebster.github.io/packer)

Created by Sam Webster · [samjwebster.com](https://samjwebster.com) · [github.com/samjwebster](https://github.com/samjwebster) · [instagram.com/tntwntythr](https://instagram.com/tntwntythr)

## Use

```html
<script src="p5.min.js"></script>
<script src="dist/packer.bundle.min.js"></script>   <!-- Clipper included -->
```

```js
let packer;

function setup() {
  createCanvas(800, 600);
  packer = new Packer(width, height, { padding: 4 });
  noStroke();
  fill(30, 60, 95);
  for (let i = 0; i < 3000; i++) {
    const r = map(i, 0, 3000, 60, 3);
    const el = packer.add(Packer.circle(random(width), random(height), r));   // add(shape, true) to clip instead
    if (el) el.draw();
  }
}
```

p5 is only used by the `draw()` / `drawLines()` helpers. Everything else returns plain `[x, y]` arrays,
so it also works with Canvas 2D, SVG or headless in Node:

```js
const { Packer } = require("./dist/packer.bundle.min.js");
```

## Files

| | |
|---|---|
| `dist/packer.bundle.min.js` | Clipper + packer, minified (111 KB) |
| `dist/packer.bundle.js` | same, unminified |
| `dist/packer.min.js` | packer only (14 KB); load `ClipperLib` yourself |
| `src/packer.js` | source |
| `lib/clipper.js` | [Clipper](https://www.angusj.com/clipper2/Docs/Overview.htm) 6.4.2 by Angus Johnson, Boost Software License |
| `examples/testbench/` | Test Bench: scenes, padding halos, quadtree view, unit tests |
| `demos/` | algorithmic artworks built on packer using p5js |

## Build and test

```
npm install
npm run build    # src/ + lib/ -> dist/
npm test         # 22 tests against src/, then against the minified bundle
```
