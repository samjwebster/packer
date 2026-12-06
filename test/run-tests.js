// Headless test runner.
//   node test/run-tests.js          tests src/packer.js + lib/clipper.js
//   node test/run-tests.js --dist   tests dist/packer.bundle.min.js (via require)
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const root = path.join(__dirname, "..");
const dist = process.argv.includes("--dist");
const ctx = vm.createContext({ console });
ctx.self = ctx;
ctx.navigator = { userAgent: "node", appName: "node" };

if (dist) {
  // the bundle as a node module: proves require() works and exports everything
  const lib = require(path.join(root, "dist/packer.bundle.min.js"));
  for (const k of ["Packer", "PackedElement", "PackerTree", "PackerBox", "PackerGeom", "ClipperLib"]) {
    if (!lib[k]) { console.log(`FAIL  bundle exports ${k}`); process.exit(1); }
    ctx[k] = lib[k];
  }
  vm.runInContext(fs.readFileSync(path.join(root, "test/tests.js"), "utf8") + "\n;globalThis.__results = runPackerTests();", ctx);
} else {
  const src = ["lib/clipper.js", "src/packer.js", "test/tests.js"]
    .map(f => fs.readFileSync(path.join(root, f), "utf8").replace(/module\.exports\s*=/g, "void "))
    .join("\n;\n");
  vm.runInContext(src + "\n;globalThis.__results = runPackerTests();", ctx);
}

let failed = 0;
for (const r of ctx.__results) {
  if (!r.pass) failed++;
  if (!r.pass || !dist) console.log(`${r.pass ? "PASS" : "FAIL"}  ${r.name}${r.detail ? "  — " + r.detail : ""}`);
}
console.log(`${dist ? "[dist] " : ""}${ctx.__results.length - failed}/${ctx.__results.length} passed`);
process.exit(failed ? 1 : 0);
