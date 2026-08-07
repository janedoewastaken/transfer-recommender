/**
 * Calculation battery for Transfer Planner.
 * Loads logic from index.html (no browser) and asserts multi-scenario invariants.
 *
 * Run: node tests/calculations.mjs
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
  console: { ...console, warn() {} },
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
  document: {
    getElementById: () => stubEl(),
    querySelector: () => stubEl(),
    createElement: () => stubEl(),
    addEventListener() {},
  },
  fetch: async () => { throw new Error("offline-tests-use-fallback"); },
};
vm.createContext(ctx);
vm.runInContext(script, ctx);

let passed = 0;
let failed = 0;
const failures = [];

function assert(cond, msg) {
  if (cond) {
    passed++;
    return;
  }
  failed++;
  failures.push(msg);
  console.error("FAIL:", msg);
}

function iso(d) {
  return d.toISOString().slice(0, 10);
}

async function setup(refDate = "2026-08-17") {
  await vm.runInContext("loadGenData()", ctx);
  vm.runInContext(`ACTIVE_BASE = parseDate(${JSON.stringify(refDate)})`, ctx);
}

function plansFor(inputs) {
  return vm.runInContext(`collectRoutePlans(${JSON.stringify(inputs)})`, ctx);
}

function pick(plans, cap) {
  ctx.__testPlans = plans;
  return vm.runInContext("pickUnderBudget(__testPlans, " + cap + ")", ctx);
}

await setup();

console.log("Running calculation battery…");

function assertUnlockOrder(packs, label) {
  const seen = new Set();
  for (const p of packs) {
    if (p.tier === 5) {
      for (let t = 1; t <= 4; t++) {
        assert(seen.has(t), `${label}: Tier 5 requires Tier ${t} in the same month`);
      }
      continue;
    }
    if (p.tier > 1) {
      assert(seen.has(p.tier - 1), `${label}: Tier ${p.tier} requires Tier ${p.tier - 1}`);
    }
    seen.add(p.tier);
  }
}

function assertPurchaseUnlock(purchase, label) {
  for (const mo of purchase.months || []) {
    assertUnlockOrder(mo.packs || [], `${label} month ${mo.monthIndex}`);
  }
  // Flat pack list may repeat tiers across months; check per month only above.
}

// ── Shop unlock rule: T1 before T2 before T3 before T4 before T5 ────────────
{
  const cheap = vm.runInContext("monthShopOptions(false)", ctx);
  assert(cheap.length === 5, `cheap prefixes are {},T1,T1+2,T1+2+3,T1+2+3+4 (got ${cheap.length})`);
  assert(
    cheap.map((o) => o.tickets).join(",") === "0,1,3,6,10",
    `cheap ticket counts 0,1,3,6,10 got ${cheap.map((o) => o.tickets)}`
  );
  for (const o of cheap) assertUnlockOrder(o.packs, "cheap option");

  const all = vm.runInContext("monthShopOptions(true)", ctx);
  for (const o of all) assertUnlockOrder(o.packs, "shop option");
  assert(
    all.every((o) => o.packs.every((p) => p.tier !== 5) || o.tickets >= 10 + 5),
    "Tier 5 only appears on top of full T1–T4 (15+ passes)"
  );
  // No illegal baskets like T2-only or T3 without T1
  assert(
    !all.some((o) => o.packs.some((p) => p.tier === 2) && !o.packs.some((p) => p.tier === 1)),
    "no option has T2 without T1"
  );
}

// ── Purchase optimizer unit checks ──────────────────────────────────────────
{
  const buy = (n, m) => vm.runInContext(`purchaseAcrossMonths(${n}, ${m}, true)`, ctx);
  const a = buy(3, 1);
  assert(a.ticketsBought >= 3 && Math.abs(a.cost - 14.98) < 0.02, `buy 3/1mo → $14.98 got $${a.cost}`);
  assertPurchaseUnlock(a, "buy3");
  const b = buy(23, 6);
  assert(b.ticketsBought >= 23 && Math.abs(b.cost - 129.86) < 0.05, `buy 23/6mo → ~$129.86 got $${b.cost}`);
  assertPurchaseUnlock(b, "buy23");
  const c = buy(10, 1);
  assert(c.ticketsBought >= 10 && Math.abs(c.cost - 84.96) < 0.02, `buy 10/1mo → $84.96 got $${c.cost}`);
  assertPurchaseUnlock(c, "buy10");
  const d = buy(1, 1);
  assert(Math.abs(d.cost - 4.99) < 0.02 && d.packs.every((p) => p.tier === 1), "buy 1 → only T1");
}

// ── Default scenario 1268 → 1654 ────────────────────────────────────────────
{
  const inputs = {
    originState: 1268,
    targetState: 1654,
    ownedTickets: 37,
    ticketsRequired: 40,
    refDate: "2026-08-17",
    weeklyFree: 1,
  };
  const plans = plansFor(inputs);
  assert(plans.length > 0, "default scenario has plans");
  assert(plans.some((p) => p.totalCost === 0), "default scenario has a free path");

  // Same arrival: later leave must not cost more than earlier leave
  const byArr = new Map();
  for (const p of plans) {
    if (!byArr.has(p.arrivalWindow)) byArr.set(p.arrivalWindow, []);
    byArr.get(p.arrivalWindow).push(p);
  }
  for (const [aw, list] of byArr) {
    const costsByLeave = new Map();
    for (const p of list) {
      const prev = costsByLeave.get(p.leaveWindow);
      if (prev == null || p.totalCost < prev) costsByLeave.set(p.leaveWindow, p.totalCost);
    }
    const leaves = [...costsByLeave.keys()].sort((a, b) => a - b);
    for (let i = 0; i < leaves.length; i++) {
      for (let j = i + 1; j < leaves.length; j++) {
        const earlyCost = costsByLeave.get(leaves[i]);
        const lateCost = costsByLeave.get(leaves[j]);
        assert(
          lateCost <= earlyCost + 0.05,
          `arrW=${aw}: leave ${leaves[j]} ($${lateCost}) ≤ leave ${leaves[i]} ($${earlyCost})`
        );
      }
    }
  }

  // January 2027 (w5): same price regardless of leave timing
  const jan = plans.filter((p) => p.arrivalWindow === 5);
  assert(jan.length > 0, "has Jan 2027 (w5) arrivals");
  const janCosts = [...new Set(jan.map((p) => +p.totalCost.toFixed(2)))];
  assert(janCosts.length === 1, `Jan arrival single price (got ${janCosts.join(",")})`);
  assert(Math.abs(janCosts[0] - 129.86) < 0.05, `Jan arrival ~$129.86 got $${janCosts[0]}`);
  const leaves = [...new Set(jan.map((p) => p.leaveWindow))].sort((a, b) => a - b);
  assert(leaves.length >= 1, "Jan arrival has leave options");
  if (leaves.length >= 2) {
    const byLeave = new Map();
    for (const p of jan) {
      const prev = byLeave.get(p.leaveWindow);
      if (prev == null || p.totalCost < prev) byLeave.set(p.leaveWindow, p.totalCost);
    }
    assert(
      byLeave.get(leaves[leaves.length - 1]) <= byLeave.get(leaves[0]) + 0.05,
      "later leave for Jan not more expensive than earlier"
    );
  }
  // Every paid plan respects unlock order in each shop month
  for (const p of plans) {
    for (const step of p.steps) {
      assertPurchaseUnlock(step.purchase, `plan L${p.leaveWindow}→A${p.arrivalWindow} step ${step.step}`);
    }
  }

  // Ticket conservation
  for (const p of plans) {
    const need = p.jumpCount * inputs.ticketsRequired;
    const freeGain = p.steps.reduce((s, st) => s + (st.freePassesGained || 0), 0);
    assert(
      inputs.ownedTickets + freeGain + p.totalBought >= need,
      `passes cover need arrW=${p.arrivalWindow} leaveW=${p.leaveWindow}`
    );
  }

  // Budget slider: higher spend ⇒ arrival no later
  ctx.__plans = plans;
  const spendOptions = vm.runInContext("buildSpendOptions(__plans)", ctx);
  assert(spendOptions.length >= 2, "spend options has multiple stops");
  let prevArr = Infinity;
  for (const cap of spendOptions) {
    const p = pick(plans, cap);
    assert(p.ok, `pickUnderBudget($${cap}) ok`);
    assert(
      p.arrivalWindow <= prevArr,
      `higher budget never later arrival: $${cap} arr ${p.arrivalWindow} vs ${prevArr}`
    );
    prevArr = p.arrivalWindow;
  }

  // Equal cost same arrival → ranking prefers later leave
  jan.sort((a, b) => {
    ctx.__a = a;
    ctx.__b = b;
    return vm.runInContext("comparePlans(__a, __b)", ctx);
  });
  const best = jan[0];
  const sameCost = jan.filter((p) => Math.abs(p.totalCost - best.totalCost) < 0.05);
  const maxLeave = Math.max(...sameCost.map((p) => p.leaveWindow));
  assert(
    best.leaveWindow === maxLeave,
    `prefer latest leave among equal-cost Jan plans (got ${best.leaveWindow}, max ${maxLeave})`
  );
}

// ── More owned tickets never increases min cost for same arrival ────────────
{
  const base = {
    originState: 1268,
    targetState: 1654,
    ticketsRequired: 40,
    refDate: "2026-08-17",
    weeklyFree: 1,
  };
  const poor = plansFor({ ...base, ownedTickets: 20 });
  const rich = plansFor({ ...base, ownedTickets: 60 });
  const poorByArr = new Map();
  for (const p of poor) {
    const c = poorByArr.get(p.arrivalWindow);
    if (c == null || p.totalCost < c) poorByArr.set(p.arrivalWindow, p.totalCost);
  }
  for (const p of rich) {
    const poorCost = poorByArr.get(p.arrivalWindow);
    if (poorCost == null) continue;
    assert(
      p.totalCost <= poorCost + 0.05,
      `more owned: arrW=${p.arrivalWindow} rich $${p.totalCost} ≤ poor $${poorCost}`
    );
  }
}

// ── Direct same-gen when possible ───────────────────────────────────────────
{
  const gen = vm.runInContext("getGenOnDate(1268, '2026-08-17')", ctx);
  const far = vm.runInContext("farthestAllowableState(1268, 0)", ctx);
  assert(far > 1268, "farthest allowable > origin");
  const plans = plansFor({
    originState: 1268,
    targetState: far,
    ownedTickets: 40,
    ticketsRequired: 40,
    refDate: "2026-08-17",
    weeklyFree: 1,
  });
  assert(plans.some((p) => p.jumpCount === 1), `same-gen 1268→${far} has a direct jump`);
}

// ── Multi-pair smoke ────────────────────────────────────────────────────────
{
  const scenarios = [
    { originState: 1268, targetState: 1654, ownedTickets: 37, ticketsRequired: 40 },
    { originState: 1268, targetState: 1552, ownedTickets: 37, ticketsRequired: 40 },
    { originState: 1500, targetState: 1680, ownedTickets: 20, ticketsRequired: 40 },
    { originState: 1100, targetState: 1427, ownedTickets: 40, ticketsRequired: 40 },
  ];
  for (const s of scenarios) {
    const inputs = { ...s, refDate: "2026-08-17", weeklyFree: 1 };
    const plans = plansFor(inputs);
    assert(plans.length > 0, `scenario ${s.originState}→${s.targetState} has plans`);
    if (!plans.length) continue;
    for (const p of plans) {
      assert(p.steps[p.steps.length - 1].to === s.targetState, "final hop reaches target");
      assert(p.arrivalWindow >= p.leaveWindow, "arrive ≥ leave");
      const freeGain = p.steps.reduce((a, st) => a + (st.freePassesGained || 0), 0);
      assert(
        s.ownedTickets + freeGain + p.totalBought >= p.jumpCount * s.ticketsRequired,
        `pass cover ${s.originState}→${s.targetState} arrW=${p.arrivalWindow}`
      );
    }
    const fastest = [...plans].sort((a, b) => a.arrivalWindow - b.arrivalWindow || a.totalCost - b.totalCost)[0];
    const cheapest = [...plans].sort((a, b) => a.totalCost - b.totalCost || a.arrivalWindow - b.arrivalWindow)[0];
    assert(
      fastest.arrivalWindow <= cheapest.arrivalWindow,
      `fast arrives ≤ cheap for ${s.originState}→${s.targetState}`
    );
  }
}

// ── Long jump (multi-gen gap) always has a path ─────────────────────────────
{
  const inputs = {
    originState: 1268,
    targetState: 2108,
    ownedTickets: 37,
    ticketsRequired: 40,
    refDate: "2026-08-17",
    weeklyFree: 1,
  };
  const plans = plansFor(inputs);
  assert(plans.length > 0, "1268→2108 has at least one path");
  assert(plans.every((p) => p.jumpCount >= 3), "2108 needs 3+ hops (two gen gap)");
  assert(
    plans.some((p) => p.steps[p.steps.length - 1].to === 2108),
    "2108 path ends at target"
  );
  const fast = [...plans].sort((a, b) => a.arrivalWindow - b.arrivalWindow || a.totalCost - b.totalCost)[0];
  assert(fast.jumpCount === 3, `fast 2108 route is 3 hops (got ${fast.jumpCount})`);
  assert(
    fast.steps.map((s) => `${s.from}→${s.to}`).join(", ") === "1268→1552, 1552→1822, 1822→2108",
    `expected 1268→1552→1822→2108 got ${fast.steps.map((s) => `${s.from}→${s.to}`).join(", ")}`
  );
}

// ── Enough passes already: no purchase needed for long jump ─────────────────
{
  const plans = plansFor({
    originState: 1268,
    targetState: 2108,
    ownedTickets: 200,
    ticketsRequired: 40,
    refDate: "2026-08-17",
    weeklyFree: 1,
  });
  assert(plans.length > 0, "rich 2108 has plans");
  const fast = [...plans].sort((a, b) => a.arrivalWindow - b.arrivalWindow || a.totalCost - b.totalCost)[0];
  assert(fast.totalCost === 0, `enough passes → $0 fast path (got $${fast.totalCost})`);
  assert(fast.totalBought === 0, "enough passes → buy 0");
}

// ── Same-gen with enough passes: direct $0 ──────────────────────────────────
{
  const far = vm.runInContext("farthestAllowableState(1268, 0)", ctx);
  const plans = plansFor({
    originState: 1268,
    targetState: far,
    ownedTickets: 40,
    ticketsRequired: 40,
    refDate: "2026-08-17",
    weeklyFree: 1,
  });
  const direct = plans.filter((p) => p.jumpCount === 1);
  assert(direct.length > 0, "direct same-gen plans exist");
  assert(direct.some((p) => p.totalCost === 0), "40/40 owned → free direct jump");
}

// ── Downward long jump 3000→2100: slider always valid ───────────────────────
{
  const inputs = {
    originState: 3000,
    targetState: 2100,
    ownedTickets: 37,
    ticketsRequired: 40,
    refDate: "2026-08-17",
    weeklyFree: 1,
  };
  const plans = plansFor(inputs);
  assert(plans.length > 0, "3000→2100 has plans");
  assert(plans.every((p) => p.steps[p.steps.length - 1].to === 2100), "ends at 2100");
  assert(plans.every((p) => p.leaveWindow <= p.arrivalWindow), "leave ≤ arrive");

  ctx.__plans = plans;
  const opts = vm.runInContext("buildSpendOptions(__plans)", ctx);
  assert(opts.length >= 1, "3000→2100 has spend options");
  assert(!opts.includes(0) || plans.some((p) => p.totalCost === 0), "no fake $0 option without free path");

  for (const cap of opts) {
    const p = pick(plans, cap);
    assert(p.ok, `spend option $${cap} must yield a valid plan`);
  }

  const zero = pick(plans, 0);
  const save = zero.ok ? zero : plans.reduce((a, p) => (p.totalCost < a.totalCost ? p : a));
  const fast = [...plans].sort((a, b) => {
    ctx.__a = a; ctx.__b = b;
    return vm.runInContext("comparePlans(__a, __b)", ctx);
  })[0];
  assert(save.totalCost > 0 || zero.ok, "save plan defined");
  assert(fast.arrivalWindow <= save.arrivalWindow, "soonest arrives ≤ cheapest");
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed) {
  console.error("\nFailed assertions:");
  failures.forEach((f) => console.error(" -", f));
  process.exit(1);
}
console.log("All calculation tests passed.");
