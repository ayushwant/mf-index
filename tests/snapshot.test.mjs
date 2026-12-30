import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const finance = require(path.join(REPO_ROOT, "app/js/finance.js"));

import { buildSnapshot } from "../scripts/build_web_snapshot.mjs";
import { decodeFundsIndex, getVerifiedTwin } from "../app/js/domain/decode.mjs";
import { inDefaultCohort, isPerformanceEligible } from "../app/js/domain/eligibility.mjs";
import { simulateStrict } from "../app/js/domain/simulate.mjs";
import { parseQuery, evaluateAst } from "../app/js/domain/query.mjs";
import { selectField } from "../app/js/domain/metrics.mjs";

const APP_ROOT = path.join(REPO_ROOT, "app");
const ptr = JSON.parse(fs.readFileSync(path.join(APP_ROOT, "current.json"), "utf8"));
const REL_DIR = path.join(APP_ROOT, "releases", ptr.releaseId);

function readRel(relPath) {
  return JSON.parse(fs.readFileSync(path.join(REL_DIR, relPath), "utf8"));
}

test("snapshot: manifest integrity, digests, and real baseline counts", () => {
  const manifest = readRel("manifest.json");
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.releaseId, ptr.releaseId);
  assert.equal(manifest.counts.indexedTotal, 8737);
  assert.equal(manifest.counts.defaultCohort, 1897);
  assert.deepEqual(
    manifest.counts.defaultHorizons,
    { "1y": 1640, "3y": 1210, "5y": 862, "7y": 712, "10y": 564, "15y": 5, "20y": 2 }
  );

  // Verify every listed file matches manifest byte length & SHA-256
  for (const [rel, meta] of Object.entries(manifest.files)) {
    const buf = fs.readFileSync(path.join(REL_DIR, rel));
    assert.equal(buf.length, meta.bytes, `Byte mismatch for ${rel}`);
    const digest = crypto.createHash("sha256").update(buf).digest("hex");
    assert.equal(digest, meta.sha256, `SHA-256 mismatch for ${rel}`);
  }
});

test("snapshot: real test vectors from 08-acceptance.md", () => {
  const idx = readRel("funds_index.json");
  const meta = readRel("nav_monthly_meta.json");
  const decoded = decodeFundsIndex(idx);
  const byCode = decoded.byCode;

  // 122639 Parag Parikh Flexi Cap Direct Growth
  const p = byCode["122639"];
  assert.equal(p.isin, "INF879O01027");
  assert.equal(p.nav, 96.3245);
  assert.equal(p.lastDt, "2026-12-23");
  assert.equal(p.ter, 0.68);
  assert.equal(p.aum, null);
  assert.equal(p.ret.y5, 12.46);
  const twin = getVerifiedTwin(p, byCode);
  assert.equal(twin.twin?.code, "122640");

  // 118989 HDFC Mid Cap
  const h = byCode["118989"];
  assert.equal(h.aum, 109851.42);
  assert.equal(h.s50, 41);

  // 154808 no completed monthly series; 105463 anomaly; 102172 seg; 103491 IDCW; 100318 unknown plan
  assert.equal(isPerformanceEligible(byCode["105463"]).ok, false);
  assert.equal(isPerformanceEligible(byCode["102172"]).ok, false);
  assert.equal(isPerformanceEligible(byCode["103491"]).ok, false);
  assert.equal(isPerformanceEligible(byCode["100318"]).ok, false);

  // Flexi Cap Direct Growth cohort & medians
  const cats = readRel("derived/categories.json");
  const flexi = cats.cohorts.find((c) => c.plan === "Direct" && c.grp === "Equity" && c.cat === "Flexi Cap");
  assert.equal(flexi.count, 46);
  assert.equal(flexi.horizons["1y"].eligible, 42);
  assert.equal(flexi.horizons["3y"].eligible, 37);
  assert.equal(flexi.horizons["5y"].eligible, 27);
  assert.equal(flexi.horizons["10y"].eligible, 19);
  assert.ok(Math.abs(flexi.horizons["1y"].median - 6.84) <= 0.02);
  assert.ok(Math.abs(flexi.horizons["3y"].median - 13.65) <= 0.02);
  assert.ok(Math.abs(flexi.horizons["5y"].median - 12.66) <= 0.02);
  assert.ok(Math.abs(flexi.horizons["10y"].median - 14.89) <= 0.02);

  // DSL check: category:flexi,large ter<=1 -> 41 matches
  const q = parseQuery("category:flexi,large ter<=1");
  assert.equal(q.ok, true);
  const hits = evaluateAst(decoded.funds, q.ast, { meta }, selectField);
  assert.equal(hits.length, 41);

  // Load shards for exact backtest engine vectors
  const loadSeries = (code) => {
    const sk = String(Number(code) % meta.num_shards).padStart(2, "0");
    return readRel(`nav_shards/shard_${sk}.json`)[code];
  };
  const seriesMap = {
    "122639": loadSeries("122639"),
    "120716": loadSeries("120716"),
    "100822": loadSeries("100822"),
    "120700": loadSeries("120700")
  };
  const E = meta.months.length - 1;

  // 120700 has internal gap at offset 86 (2013-06)
  const g120700 = simulateStrict({
    holdings: [{ code: "120700", weightBps: 10000 }],
    seriesMap,
    meta,
    byCode,
    startIdx: 84,
    endIdx: 120,
    financeEngine: finance
  });
  assert.equal(g120700.ok, false);
  assert.equal(g120700.reason, "missing_month");
  assert.equal(g120700.missingMonth, "2013-06");

  const cases = [
    { h: [{ code: "122639", weightBps: 10000 }], start: E - 60, mode: "lumpsum", end: 183890.16, rate: 12.9491, vol: 11.2610, dd: -14.0121 },
    { h: [{ code: "122639", weightBps: 10000 }], start: E - 60, mode: "sip", end: 848668.64, rate: 13.8230, vol: 11.2610, dd: -14.0121 },
    { h: [{ code: "122639", weightBps: 10000 }], start: E - 36, mode: "sip", end: 411288.98, rate: 8.8293, vol: 10.7467, dd: -9.9747 },
    { h: [{ code: "122639", weightBps: 6000 }, { code: "120716", weightBps: 4000 }], start: E - 60, mode: "lumpsum", end: 175535.16, rate: 11.9041, vol: 12.1940, dd: -11.7906 },
    { h: [{ code: "122639", weightBps: 6000 }, { code: "120716", weightBps: 4000 }], start: E - 60, mode: "sip", end: 816579.78, rate: 12.2656, vol: 12.1940, dd: -11.7906 },
    { h: [{ code: "100822", weightBps: 10000 }], start: E - 240, mode: "lumpsum", end: 720494.52, rate: 10.3703, vol: 20.4339, dd: -55.2490 }
  ];

  for (const tc of cases) {
    const res = simulateStrict({
      holdings: tc.h,
      seriesMap,
      meta,
      byCode,
      startIdx: tc.start,
      endIdx: E,
      mode: tc.mode,
      lumpRupees: 100000,
      monthlyRupees: 10000,
      rebalance: "annual",
      financeEngine: finance
    });
    assert.equal(res.ok, true, `Simulation failed: ${JSON.stringify(tc)}`);
    assert.ok(Math.abs(res.endValue - tc.end) <= 0.05, `End value ${res.endValue} !== ${tc.end}`);
    const actualRate = tc.mode === "lumpsum" ? res.cagr : res.xirr;
    assert.ok(Math.abs(actualRate - tc.rate) <= 0.01, `Rate ${actualRate} !== ${tc.rate}`);
    assert.ok(Math.abs(res.vol - tc.vol) <= 0.01, `Vol ${res.vol} !== ${tc.vol}`);
    assert.ok(Math.abs(res.maxDrawdown - tc.dd) <= 0.01, `DD ${res.maxDrawdown} !== ${tc.dd}`);
  }

  // Parity between precomputed SIP family and interactive simulator for 122639
  const sipFam = readRel("derived/metrics/sip.json");
  const idx122 = sipFam.index["122639"];
  const s5Col = sipFam.cols.indexOf("sip5y");
  const s5UnitCol = sipFam.cols.indexOf("sipUnitEnd5y");
  assert.ok(Math.abs(sipFam.rows[idx122][s5Col] - 13.8230) <= 0.01);
  assert.ok(Math.abs(sipFam.rows[idx122][s5UnitCol] * 10000 - 848668.64) <= 0.15);

  // Full-history ddm on gapped 120700 must be null
  const riskFam = readRel("derived/metrics/risk.json");
  const rIdx120700 = riskFam.index["120700"];
  if (rIdx120700 !== undefined) {
    assert.equal(riskFam.rows[rIdx120700][riskFam.cols.indexOf("ddm")], null);
  }
});

test("release rehearsal: atomic publish, failed switch leaves pointer intact, rollback works", () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "mfindex-rehearsal-"));
  try {
    const outRoot = path.join(tmpRoot, "app");
    const r1 = buildSnapshot({ source: path.join(REPO_ROOT, "app/data"), outRoot, publishLocal: true, quiet: true });
    const ptr1 = JSON.parse(fs.readFileSync(path.join(outRoot, "current.json"), "utf8"));
    assert.equal(ptr1.releaseId, r1.releaseId);

    // Build a modified synthetic source (corrected NAV on 122639) with fail-before-switch
    const src2 = path.join(tmpRoot, "src2");
    fs.cpSync(path.join(REPO_ROOT, "app/data"), src2, { recursive: true });
    const s15Path = path.join(src2, "nav_shards/shard_15.json");
    const s15 = JSON.parse(fs.readFileSync(s15Path, "utf8"));
    s15["122639"].v[s15["122639"].v.length - 1] += 0.5;
    fs.writeFileSync(s15Path, JSON.stringify(s15));

    assert.throws(() => {
      buildSnapshot({ source: src2, outRoot, publishLocal: true, simulateFailBeforeSwitch: true, quiet: true });
    });
    const ptrAfterFail = JSON.parse(fs.readFileSync(path.join(outRoot, "current.json"), "utf8"));
    assert.equal(ptrAfterFail.releaseId, r1.releaseId, "Pointer must stay unchanged after failed switch");

    // Publish corrected release cleanly -> new releaseId even with same data_as_of!
    const r2 = buildSnapshot({ source: src2, outRoot, publishLocal: true, quiet: true });
    assert.notEqual(r2.releaseId, r1.releaseId, "Corrected NAV must yield a distinct release ID");
    const ptr2 = JSON.parse(fs.readFileSync(path.join(outRoot, "current.json"), "utf8"));
    assert.equal(ptr2.releaseId, r2.releaseId);

    // Rollback atomically to r1
    fs.writeFileSync(path.join(outRoot, "current.json.tmp"), JSON.stringify({ schemaVersion: 1, releaseId: r1.releaseId }));
    fs.renameSync(path.join(outRoot, "current.json.tmp"), path.join(outRoot, "current.json"));
    const ptrRolled = JSON.parse(fs.readFileSync(path.join(outRoot, "current.json"), "utf8"));
    assert.equal(ptrRolled.releaseId, r1.releaseId);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test("20Y across Home, Screener, category calendars, SIP and rolling metrics", () => {
  const home = readRel("derived/home.json");
  const { funds } = decodeFundsIndex(readRel("funds_index.json"));
  const families = Object.fromEntries(["rolling", "returns_monthly", "sip", "calendar"]
    .map(name => [name, readRel(`derived/metrics/${name}.json`)]));
  const ctx = { families };
  const query = text => {
    const parsed = parseQuery(text);
    assert.ok(parsed.ok, JSON.stringify(parsed.errors));
    return evaluateAst(funds, parsed.ast, ctx, selectField);
  };
  const regular = query("plan:regular has:monthly20y");
  assert.equal(regular.length, 223);
  assert.equal(regular.length, home.coverage20y.Regular);
  assert.equal(query("plan:direct has:monthly20y").length, home.coverage20y.Direct);
  assert.equal(query("plan:regular has:monthly20y windows20y>=1").length, regular.length);
  assert.equal(query("plan:regular has:monthly20y has:sip20y").length, regular.length);
  const sample = regular[0];
  for (const key of ["monthly15y", "monthly20y", "median15y", "median20y", "sip20y"]) {
    assert.ok(Number.isFinite(selectField(sample, key, ctx)), key);
  }
  const bucket = home.regular.chartByRange["20y"];
  assert.equal(bucket.months.length, 241);
  for (const series of bucket.series) {
    assert.equal(series.values.length, 241);
    assert.equal(series.values[0], 100000);
  }
  const cats = readRel("derived/categories.json");
  assert.equal(home.calendarColumns.length, 20);
  assert.equal(cats.calendarColumns.length, home.calendarColumns.length);
  assert.equal(families.calendar.cols.length, home.calendarColumns.length);
  assert.ok(families.calendar.cols.includes("year2007"));
});
