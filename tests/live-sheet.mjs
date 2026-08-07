/**
 * Live Google Sheet smoke test — no local fallback data.
 *
 * Fetches the public sheet CSV, parses it, and runs one planner scenario.
 * Fails if the remote load does not succeed (fallback is wiped so it cannot hide failures).
 *
 * Run: node tests/live-sheet.mjs
 * Requires network access to docs.google.com
 */
import fs from "fs";
import path from "path";
import vm from "vm";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
  .replace(/document\.getElementById\("calcForm"\)[\s\S]*$/, "");

function stubEl() {
  return {
    value: "",
    textContent: "",
    innerHTML: "",
    hidden: false,
    className: "",
    dataset: {},
    disabled: false,
    classList: { add() {}, remove() {}, toggle() {} },
    style: {},
    addEventListener() {},
    appendChild() {},
    querySelector() { return stubEl(); },
    querySelectorAll() { return []; },
  };
}

const ctx = {
  console,
  Date,
  Math,
  Infinity,
  parseInt,
  parseFloat,
  String,
  Number,
  Object,
  Array,
  JSON,
  Error,
  Map,
  Set,
  isFinite,
  isNaN,
  undefined,
  fetch,
  document: {
    getElementById: () => stubEl(),
    querySelector: () => stubEl(),
    createElement: () => stubEl(),
    addEventListener() {},
  },
};
vm.createContext(ctx);
vm.runInContext(script, ctx);

// Wipe embedded fallback so a silent fallback cannot pass this test.
vm.runInContext(`
  FALLBACK_GEN_DATA.w.length = 0;
  FALLBACK_GEN_DATA.b.length = 0;
  GEN_DATA = { w: [], b: [] };
  GEN_DATA_SOURCE = "cleared";
`, ctx);

console.log("Fetching Google Sheet (no local CSV)…");
console.log("URL:", vm.runInContext("sheetCsvUrl()", ctx).replace(/_=\d+/, "_=…"));

await vm.runInContext("loadGenData()", ctx);

const source = vm.runInContext("GEN_DATA_SOURCE", ctx);
const windows = vm.runInContext("GEN_DATA.w.length", ctx);
const bands = vm.runInContext("GEN_DATA.b.length", ctx);

if (source !== "live") {
  console.error(`FAIL: expected GEN_DATA_SOURCE=live, got "${source}" (fallback was used or load failed)`);
  process.exit(1);
}
if (windows < 10 || bands < 10) {
  console.error(`FAIL: live sheet too small (windows=${windows}, bands=${bands})`);
  process.exit(1);
}

vm.runInContext('ACTIVE_BASE = parseDate("2026-08-17")', ctx);
const plans = vm.runInContext(`collectRoutePlans(${JSON.stringify({
  originState: 1268,
  targetState: 1654,
  ownedTickets: 37,
  ticketsRequired: 40,
  refDate: "2026-08-17",
  weeklyFree: 1,
})})`, ctx);

if (!plans.length) {
  console.error("FAIL: live sheet loaded but 1268→1654 produced no plans");
  process.exit(1);
}

const sample = plans[0];
console.log(`OK: live sheet — ${windows} windows, ${bands} bands`);
console.log(`OK: 1268→1654 → ${plans.length} plan(s); sample leave w${sample.leaveWindow} arrive w${sample.arrivalWindow} cost $${sample.totalCost}`);
console.log("All live-sheet checks passed (fallback unused).");
