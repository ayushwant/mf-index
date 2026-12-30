import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const finance = require(path.join(REPO_ROOT, "app/js/finance.js"));

import { daysBetweenUtc, buildCalendarYearPeriods, resolveRangeIndices } from "../app/js/domain/dates.mjs";
import {
  computeMonthlyReturns,
  computeRiskMetricsStrict,
  computeDrawdownEpisodes,
  computePearsonCorrelation,
  computeRollingCagr,
  evaluateEventWindow
} from "../app/js/domain/risk.mjs";
import {
  parseWeightBps,
  equalWeightsBps,
  scaleWeightsTo10000Bps,
  calcXirrStrict,
  simulateStrict,
  isRebalanceMonthStrict
} from "../app/js/domain/simulate.mjs";
import { computeAnnualQuartiles, quantile } from "../app/js/domain/cohorts.mjs";
import { findCommonContiguousSuffix, checkContinuousWindow } from "../app/js/domain/eligibility.mjs";

function makeMonths(startYr, startMo, count) {
  const months = [];
  const dates = [];
  let y = startYr, m = startMo;
  for (let i = 0; i < count; i++) {
    const ym = `${y}-${String(m).padStart(2, "0")}`;
    months.push(ym);
    const d = new Date(Date.UTC(y, m, 0)).getUTCDate();
    dates.push(`${ym}-${String(d).padStart(2, "0")}`);
    m++;
    if (m > 12) { m = 1; y++; }
  }
  return {
    months,
    month_end_dates: dates,
    rf_annual_pct: new Array(count).fill(6.0),
    num_shards: 32
  };
}

test("dates: ACT/365 across leap years and range resolution", () => {
  assert.equal(daysBetweenUtc("2024-02-28", "2024-03-01"), 2); // 2024 leap year
  assert.equal(daysBetweenUtc("2023-02-28", "2023-03-01"), 1);
  const meta = makeMonths(2020, 1, 25);
  const r = resolveRangeIndices(meta, "5y", 24);
  assert.equal(r.valid, false);
  assert.equal(r.reason, "short_history");
  const c = resolveRangeIndices(meta, "custom", 24, "2020-01", "2021-01");
  assert.equal(c.valid, true);
  assert.equal(c.startIdx, 0);
  assert.equal(c.endIdx, 12);
  const yr = buildCalendarYearPeriods(meta.months, 24);
  assert.ok(yr.some((p) => p.key === "2021" && !p.isPartial));
});

test("weights: exact bps parsing, equal split, largest-remainder scaling", () => {
  assert.deepEqual(parseWeightBps("33.33"), { ok: true, bps: 3333, error: null });
  assert.equal(parseWeightBps("33.333").ok, false);
  assert.equal(parseWeightBps("101").ok, false);
  assert.equal(parseWeightBps("").ok, false);
  assert.deepEqual(equalWeightsBps(3), [3334, 3333, 3333]);
  assert.deepEqual(scaleWeightsTo10000Bps([1000, 1000, 1000]), [3334, 3333, 3333]);
  assert.equal(scaleWeightsTo10000Bps([0, 0]), null);
});

test("rebalance anchors include monthly and finance.js parity", () => {
  assert.equal(isRebalanceMonthStrict("2025-02", "monthly"), true);
  assert.equal(finance.isRebalanceMonth("2025-02", "monthly"), true);
  assert.equal(isRebalanceMonthStrict("2025-03", "quarterly"), true);
  assert.equal(isRebalanceMonthStrict("2025-04", "quarterly"), false);
  assert.equal(isRebalanceMonthStrict("2025-06", "semiannual"), true);
  assert.equal(isRebalanceMonthStrict("2025-12", "annual"), true);
  assert.equal(isRebalanceMonthStrict("2025-12", "none"), false);
});

test("simulateStrict: flat 24-month step-up SIP & lump_sum+SIP give zero XIRR on flat NAV", () => {
  const meta = makeMonths(2022, 11, 25); // 24 intervals -> 24 instalments
  const seriesMap = { "999991": { s: 0, v: new Array(25).fill(10) } };
  const sipRes = simulateStrict({
    holdings: [{ code: "999991", weightBps: 10000 }],
    seriesMap,
    meta,
    startIdx: 0,
    endIdx: 24,
    mode: "stepup",
    monthlyRupees: 1000,
    stepPct: 10,
    rebalance: "annual",
    financeEngine: finance
  });
  assert.equal(sipRes.ok, true);
  // First 12 months: 12 * 1000 = 12000; next 12 months (first increase at j=12): 12 * 1100 = 13200
  assert.equal(Math.round(sipRes.totalInvested), 25200);
  assert.equal(Math.round(sipRes.endValue), 25200);
  assert.ok(Math.abs(sipRes.xirr) < 1e-4);

  const comboRes = simulateStrict({
    holdings: [{ code: "999991", weightBps: 10000 }],
    seriesMap,
    meta,
    startIdx: 0,
    endIdx: 24,
    mode: "lumpsum_sip",
    lumpRupees: 5000,
    monthlyRupees: 1000,
    stepPct: 10,
    rebalance: "annual",
    financeEngine: finance
  });
  assert.equal(comboRes.ok, true);
  assert.equal(Math.round(comboRes.totalInvested), 30200);
  assert.equal(Math.round(comboRes.endValue), 30200);
  assert.ok(Math.abs(comboRes.xirr) < 1e-4);
});

test("simulateStrict: rejects invalid weights, duplicate codes, gaps, and missing RF without silent fills", () => {
  const meta = makeMonths(2022, 11, 25);
  const gapped = new Array(25).fill(10);
  gapped[5] = null;
  const seriesMap = { "111": { s: 0, v: gapped }, "222": { s: 0, v: new Array(25).fill(10) } };

  // Bad total bps
  assert.equal(simulateStrict({ holdings: [{ code: "222", weightBps: 9000 }], seriesMap, meta, startIdx: 0, endIdx: 24, financeEngine: finance }).ok, false);
  // Duplicate code
  assert.equal(simulateStrict({ holdings: [{ code: "222", weightBps: 5000 }, { code: "222", weightBps: 5000 }], seriesMap, meta, startIdx: 0, endIdx: 24, financeEngine: finance }).ok, false);
  // Internal gap NOT bridged
  const gapRes = simulateStrict({ holdings: [{ code: "111", weightBps: 10000 }], seriesMap, meta, startIdx: 0, endIdx: 24, financeEngine: finance });
  assert.equal(gapRes.ok, false);
  assert.equal(gapRes.reason, "missing_month");
  assert.equal(gapRes.missingMonth, meta.months[5]);

  // Missing RF suppresses Sharpe/Sortino but preserves volatility
  const metaNoRf = makeMonths(2022, 11, 25);
  metaNoRf.rf_annual_pct[4] = null;
  const noRfRes = simulateStrict({
    holdings: [{ code: "222", weightBps: 10000 }],
    seriesMap: { "222": { s: 0, v: Array.from({ length: 25 }, (_, i) => 10 + i * 0.2 + (i % 2 ? 0.3 : -0.1)) } },
    meta: metaNoRf,
    startIdx: 0,
    endIdx: 24,
    financeEngine: finance
  });
  assert.equal(noRfRes.ok, true);
  assert.ok(noRfRes.vol > 0);
  assert.equal(noRfRes.sharpe, null);
  assert.equal(noRfRes.sortino, null);
  assert.equal(noRfRes.rfComplete, false);

  // Sub-year XIRR rejected
  assert.equal(calcXirrStrict([{ date: "2026-01-01", amount: -1000 }, { date: "2026-06-01", amount: 1100 }], finance).value, null);
});

test("risk: drawdown episodes distinguish monotone, completed, repeated peak, and ongoing", () => {
  const m = ["2024-01", "2024-02", "2024-03", "2024-04", "2024-05", "2024-06"];
  const d = m.map((x) => `${x}-28`);
  // Monotone rising -> 0 underwater months
  const mono = computeDrawdownEpisodes([10, 11, 12, 12, 13, 14], m, d);
  assert.equal(mono.maxDrawdown, 0);
  assert.equal(mono.longestCompletedMonths, 0);
  assert.equal(mono.ongoingRecoveryMonths, 0);
  assert.equal(mono.episodes.length, 0);

  // Drop then recover, then ongoing drop
  const ep = computeDrawdownEpisodes([100, 80, 100, 90, 85, 88], m, d);
  assert.ok(Math.abs(ep.maxDrawdown - (-20)) < 1e-9);
  assert.equal(ep.longestCompletedMonths, 2); // idx 0 -> 2
  assert.equal(ep.ongoingRecoveryMonths, 3); // idx 2 -> 5
  assert.equal(ep.isRecovered, false);
  assert.equal(ep.episodes.length, 2);
});

test("risk: correlation, rolling single window, quartiles, and event windows", () => {
  const rPos = Array.from({ length: 12 }, (_, i) => (i % 2 === 0 ? 0.02 : -0.01));
  const rNeg = rPos.map((x) => -x);
  const rFlat = new Array(12).fill(0.01);
  assert.ok(Math.abs(computePearsonCorrelation(rPos, rPos).value - 1) < 1e-9);
  assert.ok(Math.abs(computePearsonCorrelation(rPos, rNeg).value + 1) < 1e-9);
  assert.equal(computePearsonCorrelation(rPos, rFlat).reason, "undefined_metric");
  assert.equal(computePearsonCorrelation(rPos.slice(0, 6), rNeg.slice(0, 6)).reason, "short_history");

  // Rolling 5Y with exactly 61 observations => 1 window
  const meta = makeMonths(2020, 1, 61);
  const vals = Array.from({ length: 61 }, (_, i) => 100 * Math.pow(1.01, i));
  const roll = computeRollingCagr(vals, meta.months, meta.month_end_dates, 60);
  assert.equal(roll.count, 1);
  assert.equal(roll.singleWindow, true);

  // Quartiles with tie
  const q = computeAnnualQuartiles([
    { code: "A", value: 20 },
    { code: "B", value: 15 },
    { code: "C", value: 15 },
    { code: "D", value: 5 }
  ]);
  assert.equal(q.get("A").quartile, "Q1");
  assert.equal(q.get("B").rank, 2.5);
  assert.equal(q.get("C").rank, 2.5);
  assert.equal(q.get("D").quartile, "Q4");

  // Percentile linear interpolation
  assert.equal(quantile([10, 20, 30, 40], 0.25), 17.5);
  assert.equal(quantile([10, 20, 30, 40], 0.5), 25);

  // Common contiguous suffix stops at gap
  const suf = findCommonContiguousSuffix(
    ["A", "B"],
    {
      A: { s: 0, v: [10, 11, null, 13, 14, 15] },
      B: { s: 0, v: [20, 21, 22, 23, 24, 25] }
    },
    ["m0", "m1", "m2", "m3", "m4", "m5"],
    5
  );
  assert.equal(suf.ok, true);
  assert.equal(suf.startIdx, 3);
  assert.equal(suf.endIdx, 5);

  // Event window: unrecovered vs recovered vs at_or_above_start
  const evMeta = makeMonths(2019, 12, 48);
  const evVals = new Array(48).fill(100);
  evVals[1] = 90; evVals[2] = 80; evVals[3] = 75; // 2019-12..2020-03 drop
  evVals[4] = 85; evVals[5] = 95; evVals[6] = 101; // recovers at idx 6 (3 mo after event end)
  for (let i = 7; i < 48; i++) evVals[i] = 110;
  const ev = evaluateEventWindow(
    { id: "covid", label: "COVID", startMonth: "2019-12", endMonth: "2020-03" },
    (s, e) => ({ ok: true, values: evVals.slice(s, e + 1) }),
    evMeta.months,
    evMeta.month_end_dates,
    47
  );
  assert.equal(ev.status, "recovered");
  assert.equal(ev.recoveryMonthsFromEnd, 3);
  assert.ok(Math.abs(ev.eventReturnPct - (-25)) < 1e-9);
});
