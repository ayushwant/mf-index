#!/usr/bin/env node
// Unit tests for app/js/finance.js (run with: node scripts/verify_finance.mjs)
import { createRequire } from "module";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const assert = require("assert");
const F = require("../app/js/finance.js");

function approx(actual, expected, tol = 1e-4, label = "") {
  assert(actual !== null && Number.isFinite(actual), `${label}: expected finite number, got ${actual}`);
  assert(Math.abs(actual - expected) <= tol, `${label}: got ${actual}, expected ${expected} (±${tol})`);
}

// 1. Lump-sum CAGR == XIRR parity under ACT/365
const c1 = F.calcCagr(100, 200, "2016-11-30", "2026-11-30");
const x1 = F.calcXirr([
  { date: "2016-11-30", amount: -100 },
  { date: "2026-11-30", amount: 200 }
]);
approx(c1, x1, 1e-5, "CAGR == XIRR 10Y doubling");

// 2. XIRR edge cases: negative (-50%), near -99%, zero, >100%, non-convergent -> null
approx(F.calcXirr([{ date: "2025-01-01", amount: -100 }, { date: "2026-01-01", amount: 50 }]), -50.0, 1e-3, "XIRR -50%");
approx(F.calcXirr([{ date: "2025-01-01", amount: -100 }, { date: "2026-01-01", amount: 1 }]), -99.0, 0.1, "XIRR -99%");
approx(F.calcXirr([{ date: "2025-01-01", amount: -100 }, { date: "2026-01-01", amount: 100 }]), 0.0, 1e-4, "XIRR 0%");
approx(F.calcXirr([{ date: "2025-01-01", amount: -100 }, { date: "2026-01-01", amount: 300 }]), 200.0, 1e-3, "XIRR +200%");
assert.strictEqual(F.calcXirr([{ date: "2025-01-01", amount: -100 }, { date: "2026-01-01", amount: -50 }]), null, "All negative -> null");
assert.strictEqual(F.calcXirr([{ date: "2025-01-01", amount: -100 }]), null, "Single cashflow -> null");

// 3. Zero-variance Sharpe/Sortino -> null (not 0)
const flatRets = new Array(24).fill(0.005);
const flatRf = new Array(24).fill(0.005);
const flatRisk = F.computeRiskMetrics(flatRets, flatRf, null, true);
assert.strictEqual(flatRisk.sharpe, null, "Zero-variance Sharpe must be null");
assert.strictEqual(flatRisk.sortino, null, "Zero-downside Sortino must be null");

// 4. Ongoing drawdown tracking (never recovers)
const dd = F.computeDrawdowns([100, 120, 90, 96, 108]);
approx(dd.maxDrawdown, -25.0, 1e-6, "Max DD");
assert.strictEqual(dd.isRecovered, false, "Should detect ongoing underwater state");
assert.strictEqual(dd.ongoingRecoveryMonths, 3, "Ongoing recovery months");
assert.strictEqual(dd.maxRecoveryMonths, 3, "Max recovery includes ongoing");
approx(dd.currentDrawdown, -10.0, 1e-6, "Current DD");

// 5. Calendar-anchored rebalancing
assert.strictEqual(F.isRebalanceMonth("2025-12", "annual"), true);
assert.strictEqual(F.isRebalanceMonth("2025-06", "annual"), false);
assert.strictEqual(F.isRebalanceMonth("2025-06", "semiannual"), true);
assert.strictEqual(F.isRebalanceMonth("2025-03", "quarterly"), true);
assert.strictEqual(F.isRebalanceMonth("2025-04", "quarterly"), false);
assert.strictEqual(F.isRebalanceMonth("2025-12", "none"), false);

// 6. Mid-series null gap carry-forward + zero-weight / empty portfolio -> null
const months = [];
const dates = [];
const valsA = [];
for (let i = 0; i < 25; i++) {
  const y = 2024 + Math.floor(i / 12);
  const m = (i % 12) + 1;
  months.push(`${y}-${String(m).padStart(2, "0")}`);
  dates.push(`${y}-${String(m).padStart(2, "0")}-28`);
  valsA.push(i === 5 ? null : 100 * Math.pow(1.01, i));
}
const simGap = F.simulatePortfolio({
  holdings: [{ code: "100001", weight: 100 }],
  seriesMap: { "100001": { s: 0, v: valsA } },
  months, monthEndDates: dates, rfAnnualPct: new Array(25).fill(6),
  startIdx: 0, endIdx: 24, mode: "lumpsum", amount: 100000, rebalance: "none"
});
assert(simGap !== null, "Gap sim should succeed");
assert.strictEqual(simGap.gapCount, 1, "Should count 1 carried-forward gap");
assert(simGap.values[5] > 100000, "Gap month must carry forward, never drop to 0");

// Empty & zero-weight guards
assert.strictEqual(F.simulatePortfolio({
  holdings: [{ code: "100001", weight: 0 }],
  seriesMap: { "100001": { s: 0, v: valsA } },
  months, monthEndDates: dates, rfAnnualPct: new Array(25).fill(6),
  startIdx: 0, endIdx: 24, mode: "lumpsum", amount: 100000
}), null, "Zero-weight portfolio -> null");
assert.strictEqual(F.simulatePortfolio({
  holdings: [],
  seriesMap: {}, months, monthEndDates: dates, rfAnnualPct: new Array(25).fill(6),
  startIdx: 0, endIdx: 24, mode: "lumpsum", amount: 100000
}), null, "Empty portfolio -> null");

// 7. Step-Up SIP timing: 24 monthly installments (indices 0..23), step-up +10% at index 12
const simSip = F.simulatePortfolio({
  holdings: [{ code: "100001", weight: 100 }],
  seriesMap: { "100001": { s: 0, v: new Array(25).fill(100) } },
  months, monthEndDates: dates, rfAnnualPct: new Array(25).fill(6),
  startIdx: 0, endIdx: 24, mode: "sip", amount: 1000, stepUpPct: 10, rebalance: "none"
});
approx(simSip.totalInvested, 12 * 1000 + 12 * 1100, 1e-6, "Step-Up SIP total invested");
approx(simSip.endValue, 12 * 1000 + 12 * 1100, 1e-6, "Flat NAV Step-Up SIP endValue");
approx(simSip.xirr, 0.0, 1e-3, "Flat NAV Step-Up SIP XIRR == 0%");

// 8. Sub-year XIRR guard
const simShort = F.simulatePortfolio({
  holdings: [{ code: "100001", weight: 100 }],
  seriesMap: { "100001": { s: 0, v: valsA } },
  months, monthEndDates: dates, rfAnnualPct: new Array(25).fill(6),
  startIdx: 0, endIdx: 6, mode: "sip", amount: 1000, stepUpPct: 0, rebalance: "none"
});
assert.strictEqual(simShort.isSubYear, true, "Sub-year flag");
assert.strictEqual(simShort.xirr, null, "Sub-year XIRR suppressed");

// 9. Cross-check against real built models if present
const metaPath = path.resolve(__dirname, "../data/models/nav_monthly_meta.json");
if (fs.existsSync(metaPath)) {
  const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
  const idxObj = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../data/models/funds_index.json"), "utf8"));
  const colPos = {};
  idxObj.cols.forEach((c, i) => { colPos[c] = i; });
  const targetCode = meta.benchmark_standins && meta.benchmark_standins.nifty50_direct
    ? meta.benchmark_standins.nifty50_direct.code : null;
  if (targetCode) {
    const row = idxObj.rows.find(r => r[colPos.code] === targetCode);
    const numShards = meta.num_shards || 32;
    const shardId = String(parseInt(targetCode, 10) % numShards).padStart(2, "0");
    const shard = JSON.parse(fs.readFileSync(path.resolve(__dirname, `../data/models/nav_shards/shard_${shardId}.json`), "utf8"));
    const series = shard[targetCode];
    const sim = F.simulatePortfolio({
      holdings: [{ code: targetCode, weight: 100 }],
      seriesMap: { [targetCode]: series },
      months: meta.months,
      monthEndDates: meta.month_end_dates,
      rfAnnualPct: meta.rf_annual_pct,
      startIdx: meta.months.length - 37,
      endIdx: meta.months.length - 1,
      mode: "lumpsum", amount: 100000, rebalance: "none"
    });
    if (row && sim && row[colPos.v3] !== null) {
      approx(sim.stdDev, row[colPos.v3], 1e-2, `Python-JS 3Y StdDev parity (${targetCode})`);
      approx(sim.sharpe, row[colPos.sh3], 1e-2, `Python-JS 3Y Sharpe parity (${targetCode})`);
    }
  }
}

console.log("ALL finance.js unit tests PASSED!");
