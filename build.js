// Builds dist/ from src/ and lib/.   npm run build
//   dist/packer.min.js         packer only (load ClipperLib yourself)
//   dist/packer.bundle.js      clipper + packer, one file
//   dist/packer.bundle.min.js  same, minified
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const read = f => fs.readFileSync(path.join(__dirname, f), "utf8");
const write = (f, s) => { fs.writeFileSync(path.join(__dirname, f), s); console.log(`${f.padEnd(26)} ${(s.length / 1024).toFixed(1)} KB`); };
const version = require("./package.json").version;
const banner = `/* packer v${version} | polygon packing with clip/reject | uses Clipper 6.4.2 (Boost Software License) */\n`;

const packer = read("src/packer.js");
const clipper = read("lib/clipper.js");

// In node, clipper.js puts itself on module.exports instead of a global, so pick it up
// from there before packer's own module.exports replaces it.
const shim = `
;var ClipperLib = (typeof module !== "undefined" && module.exports && module.exports.Clipper) ? module.exports : globalThis.ClipperLib;
`;
const exportsWithClipper = `
;if (typeof module !== "undefined" && module.exports) module.exports.ClipperLib = ClipperLib;
`;
const bundle = clipper + shim + packer + exportsWithClipper;

// No `format`: top-level names (Packer, PackerGeom, ...) stay global for <script> use.
const min = src => esbuild.transformSync(src, { minify: true, target: "es2020", legalComments: "none" }).code;

fs.mkdirSync(path.join(__dirname, "dist"), { recursive: true });
write("dist/packer.min.js", banner + min(packer));
write("dist/packer.bundle.js", banner + bundle);
write("dist/packer.bundle.min.js", banner + min(bundle));
