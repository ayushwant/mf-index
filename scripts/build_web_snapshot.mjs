#!/usr/bin/env node
/* Offline MFIndex v1 web snapshot packer.
 * Reads one validated local model directory (default data/models, optional fallback app/data),
 * derives compact precomputed datasets using the EXACT shared domain modules, validates outputs,
 * writes immutable releases/<id>/, and atomically updates current.json when --publish-local is set.
 * Zero network access. Never modifies source inputs or existing releases.
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

import { decodeFundsIndex, getShardKey, isValidSchemeCode, getVerifiedTwin } from "../app/js/domain/decode.mjs";
import {
  validateMonthMeta,
  HORIZON_MONTHS,
  daysBetweenUtc,
  buildCalendarYearPeriods
} from "../app/js/domain/dates.mjs";
import {
  inDefaultCohort,
  isPerformanceEligible,
  inspectSeries,
  checkContinuousWindow
} from "../app/js/domain/eligibility.mjs";
import {
  HOME_SHORTCUTS,
  buildCohorts,
  quantile,
  median,
  distributionSummary,
  allowsDefaultEquityReference,
  getGroupSlug,
  getCategoryId
} from "../app/js/domain/cohorts.mjs";
import {
  computeMonthlyReturns,
  rfAnnualPctToMonthlyDecimal,
  computeRiskMetricsStrict,
  computeDrawdownEpisodes,
  computeRollingCagr,
  computeCalendarYearReturns
} from "../app/js/domain/risk.mjs";
import { calcXirrStrict } from "../app/js/domain/simulate.mjs";
import {
  mapFundType,
  normalizeRiskometer,
  normalizeBenchmarkName,
  extractTrackedIndex,
  matchBenchmarkProxy,
  deriveThemeTags,
  computeInformationRatio
} from "../app/js/domain/taxonomy.mjs";

const financeEngine = require(path.join(REPO_ROOT, "app/js/finance.js"));

export const SCHEMA_VERSION = 1;
export const CALC_VERSION = "1.2.0";

const APPROVED_TOP_FILES = [
  "funds_index.json",
  "nav_monthly_meta.json",
  "quality_report.json",
  "direct_regular_pairs.json",
  "benchmark_standins.json",
  "risk_free_rates.json",
  "stock_categorisation.json"
];

function parseArgs(argv) {
  const args = {
    source: path.join(REPO_ROOT, "data/models"),
    outRoot: path.join(REPO_ROOT, "app"),
    publishLocal: false,
    simulateFailBeforeSwitch: false,
    quiet: false
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--source" && argv[i + 1]) args.source = path.resolve(argv[++i]);
    else if (a === "--out-root" && argv[i + 1]) args.outRoot = path.resolve(argv[++i]);
    else if (a === "--publish-local") args.publishLocal = true;
    else if (a === "--simulate-fail-before-switch") args.simulateFailBeforeSwitch = true;
    else if (a === "--quiet") args.quiet = true;
  }
  return args;
}

function sha256Buffer(buf) {
  return crypto.createHash("sha256").update(buf).digest("hex");
}

function readJsonStrict(filePath) {
  const raw = fs.readFileSync(filePath);
  return { raw, data: JSON.parse(raw.toString("utf8")) };
}

function ensureNoSymlink(filePath) {
  const st = fs.lstatSync(filePath);
  if (st.isSymbolicLink()) {
    throw new Error(`Refusing symlink in source bundle: ${filePath}`);
  }
}

function roundOrNull(val, decimals = 4) {
  if (typeof val !== "number" || !Number.isFinite(val)) return null;
  const f = Math.pow(10, decimals);
  return Math.round(val * f) / f;
}

function assertJsonFinite(obj, label) {
  const str = JSON.stringify(obj);
  if (str.includes("NaN") || str.includes("Infinity")) {
    throw new Error(`Non-finite numeric literal leaked into ${label}`);
  }
  return Buffer.from(str, "utf8");
}

function listApprovedSourceFiles(sourceDir, numShards) {
  const files = [];
  for (const top of APPROVED_TOP_FILES) {
    const full = path.join(sourceDir, top);
    if (!fs.existsSync(full)) {
      if (["funds_index.json", "nav_monthly_meta.json", "quality_report.json"].includes(top)) {
        throw new Error(`Required source file missing: ${full}`);
      }
      continue;
    }
    ensureNoSymlink(full);
    files.push(top);
  }
  for (let i = 0; i < numShards; i++) {
    const sk = String(i).padStart(2, "0");
    for (const rel of [`nav_shards/shard_${sk}.json`, `funds_detail_shards/detail_${sk}.json`]) {
      const full = path.join(sourceDir, rel);
      if (!fs.existsSync(full)) {
        throw new Error(`Required shard file missing: ${full}`);
      }
      ensureNoSymlink(full);
      files.push(rel);
    }
  }
  return files.sort();
}

function computeReleaseId(dataAsOf, sourceDir, relPaths) {
  const h = crypto.createHash("sha256");
  h.update(`schema:${SCHEMA_VERSION}\0calc:${CALC_VERSION}\0`);
  for (const rel of relPaths) {
    h.update(rel).update("\0").update(fs.readFileSync(path.join(sourceDir, rel))).update("\0");
  }
  const digest = h.digest("hex").slice(0, 10);
  const datePart = String(dataAsOf || "0000-00-00").replace(/-/g, "");
  if (!/^\d{8}$/.test(datePart)) {
    throw new Error(`Invalid data_as_of date for release ID: ${dataAsOf}`);
  }
  return `${datePart}-${digest}`;
}

function alignSeries(ser, totalMonths) {
  const out = new Array(totalMonths).fill(null);
  if (!ser || !Array.isArray(ser.v)) return out;
  const s = ser.s || 0;
  for (let i = 0; i < ser.v.length; i++) {
    const v = ser.v[i];
    if (s + i >= 0 && s + i < totalMonths && typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[s + i] = v;
    }
  }
  return out;
}

function computeSipForWindow(aligned, dates, startIdx, endIdx) {
  const baseAmt = 10000;
  const span = endIdx - startIdx + 1;
  if (span < 13) return { xirr: null, endPerRupee: null };
  let units = 0;
  const cashflows = new Array(span);
  for (let p = 0; p < span - 1; p++) {
    const g = startIdx + p;
    const nav = aligned[g];
    if (nav === null) return { xirr: null, endPerRupee: null };
    units += baseAmt / nav;
    cashflows[p] = { date: dates[g], amount: -baseAmt };
  }
  const endNav = aligned[endIdx];
  if (endNav === null) return { xirr: null, endPerRupee: null };
  const endVal = units * endNav;
  cashflows[span - 1] = { date: dates[endIdx], amount: endVal };
  const xr = calcXirrStrict(cashflows, financeEngine);
  return {
    xirr: xr.value !== null ? roundOrNull(xr.value, 4) : null,
    endPerRupee: Number.isFinite(endVal) ? roundOrNull(endVal / baseAmt, 6) : null
  };
}

function computeFixedMonthlyReturn(aligned, dates, startIdx, endIdx) {
  if (startIdx < 0 || endIdx >= aligned.length || startIdx >= endIdx) return null;
  for (let g = startIdx; g <= endIdx; g++) {
    if (aligned[g] === null) return null;
  }
  const days = daysBetweenUtc(dates[startIdx], dates[endIdx]);
  if (!Number.isFinite(days) || days <= 0) return null;
  const ratio = aligned[endIdx] / aligned[startIdx];
  if (days < 365) return roundOrNull((ratio - 1) * 100, 4);
  return roundOrNull((Math.pow(ratio, 365 / days) - 1) * 100, 4);
}

/**
 * Compute pointwise median wealth curve of ₹1,00,000 invested at startIdx across fixed eligible members.
 */
function buildCategoryWealthCurve(codes, alignedByCode, startIdx, endIdx) {
  const eligible = [];
  for (const code of codes) {
    const arr = alignedByCode.get(code);
    if (!arr) continue;
    let ok = true;
    for (let g = startIdx; g <= endIdx; g++) {
      if (arr[g] === null) { ok = false; break; }
    }
    if (ok) eligible.push(arr);
  }
  if (eligible.length < 3) {
    return { eligibleCount: eligible.length, values: null, reason: "short_history" };
  }
  const span = endIdx - startIdx + 1;
  const values = new Array(span);
  const scratch = new Array(eligible.length);
  for (let p = 0; p < span; p++) {
    const g = startIdx + p;
    for (let i = 0; i < eligible.length; i++) {
      scratch[i] = (100000 * eligible[i][g]) / eligible[i][startIdx];
    }
    values[p] = roundOrNull(median(scratch), 2);
  }
  return { eligibleCount: eligible.length, values, reason: null };
}

export function buildSnapshot(opts) {
  const log = opts.quiet ? () => {} : (...m) => console.log(...m);
  const sourceDir = opts.source;
  const outRoot = opts.outRoot;

  if (!fs.existsSync(path.join(sourceDir, "funds_index.json"))) {
    throw new Error(`Source directory does not contain funds_index.json: ${sourceDir}`);
  }

  log(`[packer] Reading source: ${sourceDir}`);
  const { data: idxObj } = readJsonStrict(path.join(sourceDir, "funds_index.json"));
  const { data: meta } = readJsonStrict(path.join(sourceDir, "nav_monthly_meta.json"));
  const { data: quality } = readJsonStrict(path.join(sourceDir, "quality_report.json"));
  const decoded = decodeFundsIndex(idxObj);
  validateMonthMeta(meta);

  const numShards = meta.num_shards;
  const relFiles = listApprovedSourceFiles(sourceDir, numShards);
  const releaseId = computeReleaseId(idxObj.data_as_of, sourceDir, relFiles);
  log(`[packer] Release ID: ${releaseId} (${relFiles.length} source files)`);

  // Check optional files presence
  const hasPairsFile = relFiles.includes("direct_regular_pairs.json");
  const hasBenchFile = relFiles.includes("benchmark_standins.json");
  const hasRfFile = relFiles.includes("risk_free_rates.json");
  const hasStocksFile = relFiles.includes("stock_categorisation.json");

  const rfInfo = hasRfFile ? readJsonStrict(path.join(sourceDir, "risk_free_rates.json")).data : null;
  const stocksInfo = hasStocksFile ? readJsonStrict(path.join(sourceDir, "stock_categorisation.json")).data : null;

  // Load & validate all NAV and detail shards strictly
  const navAll = Object.create(null);
  const detailAll = Object.create(null);
  for (let i = 0; i < numShards; i++) {
    const sk = String(i).padStart(2, "0");
    const { data: navShard } = readJsonStrict(path.join(sourceDir, `nav_shards/shard_${sk}.json`));
    for (const [code, ser] of Object.entries(navShard)) {
      if (!isValidSchemeCode(code)) throw new Error(`Invalid code in nav shard ${sk}: ${code}`);
      if (getShardKey(code, numShards) !== sk) throw new Error(`Misplaced code ${code} in nav shard ${sk}`);
      if (!decoded.validCodes.has(code)) throw new Error(`Unindexed code ${code} in nav shard ${sk}`);
      if (!ser || !Number.isInteger(ser.s) || ser.s < 0 || !Array.isArray(ser.v)) {
        throw new Error(`Invalid NAV entry for ${code} in shard ${sk}`);
      }
      if (ser.s + ser.v.length > meta.months.length) {
        throw new Error(`NAV series exceeds axis length for ${code}`);
      }
      navAll[code] = ser;
    }

    const { data: detShard } = readJsonStrict(path.join(sourceDir, `funds_detail_shards/detail_${sk}.json`));
    for (const [code, det] of Object.entries(detShard)) {
      if (!isValidSchemeCode(code)) throw new Error(`Invalid code in detail shard ${sk}: ${code}`);
      if (getShardKey(code, numShards) !== sk) throw new Error(`Misplaced code ${code} in detail shard ${sk}`);
      if (!decoded.validCodes.has(code)) throw new Error(`Unindexed code ${code} in detail shard ${sk}`);
      detailAll[code] = det;
    }
  }

  const { months, month_end_dates: endDates, rf_annual_pct: rfAnnualPct } = meta;
  const E = months.length - 1;
  const calPeriods = buildCalendarYearPeriods(months, E);
  const calKeys = calPeriods.map((p) => p.year).reverse().map((y) => `year${y}`);
  const calPeriodsByKey = new Map(calPeriods.map((p) => [`year${p.year}`, p]));

  // Align all known local benchmark proxy series once
  const niftyDef = meta.benchmark_standins?.nifty50_spliced;
  const niftyAligned = niftyDef?.series ? alignSeries(niftyDef.series, months.length) : null;
  const proxyAlignedById = Object.create(null);
  if (niftyAligned) proxyAlignedById.nifty50_spliced = niftyAligned;
  for (const [key, def] of Object.entries(meta.benchmark_standins || {})) {
    if (key === "nifty50_spliced") continue;
    if (def?.code && navAll[def.code]) {
      proxyAlignedById[key] = alignSeries(navAll[def.code], months.length);
    } else if (def?.series) {
      proxyAlignedById[key] = alignSeries(def.series, months.length);
    }
  }
  const proxyLabelById = {
    nifty50_spliced: "UTI Nifty 50 · proxy",
    nifty500_direct: "MO Nifty 500 · proxy (2019+)",
    midcap150_direct: "MO Midcap 150 · proxy (2019+)",
    smallcap250_direct: "MO Smallcap 250 · proxy (2019+)",
    next50_direct: "ICICI Pru Next 50 · proxy"
  };

  // Build aligned arrays for eligible funds and coverage for ALL funds
  const coverage = Object.create(null);
  const alignedByCode = new Map();

  const horizonEntries = Object.entries(HORIZON_MONTHS); // [key, winMonths]
  const eligibleCodes = [];
  const fundIndexMap = Object.create(null);

  const returnsRows = [];
  const sipRows = [];
  const rollingRows = [];
  const riskRows = [];
  const calendarRows = [];
  const referenceRows = [];
  const disclosureRows = [];
  const disclosureIndex = Object.create(null);
  const taxonomyRows = [];
  const taxonomyIndex = Object.create(null);
  const fundMetaByCode = Object.create(null);
  const benchProxyByCode = Object.create(null);

  let ssdCount = 0;
  let rpCount = 0;
  let aumCount = 0;
  let teCount = 0;
  let missingSeriesCount = 0;
  let internalGapCount = 0;
  let defaultAumCount = 0;
  let defaultSsdCount = 0;
  let defaultTerCount = 0;

  // Coverage + Disclosures for every indexed code
  for (let fi = 0; fi < decoded.funds.length; fi++) {
    const f = decoded.funds[fi];
    const code = f.code;
    const ser = navAll[code] || null;
    const det = detailAll[code] || null;
    const info = inspectSeries(ser, months);

    if (!info.hasSeries) missingSeriesCount++;
    if (info.hasInternalGap) internalGapCount++;
    if (f.aum !== null) aumCount++;
    if (f.te !== null) teCount++;
    if (det?.ssd) ssdCount++;
    if (det?.rp) rpCount++;
    if (inDefaultCohort(f)) {
      if (f.aum !== null) defaultAumCount++;
      if (det?.ssd) defaultSsdCount++;
      if (f.ter !== null) defaultTerCount++;
    }

    // Trailing consecutive months ending at E
    let trailingMonths = 0;
    if (ser && info.hasSeries && info.endIdx === E) {
      for (let g = E; g >= info.startIdx; g--) {
        const v = ser.v[g - ser.s];
        if (typeof v === "number" && Number.isFinite(v) && v > 0) trailingMonths++;
        else break;
      }
    }

    const horizons = {};
    for (const [hk, win] of horizonEntries) {
      horizons[hk] = ser ? checkContinuousWindow(ser, E - win, E, months).ok : false;
    }

    const gapIndices = [];
    if (info.hasInternalGap) {
      for (let g = info.startIdx; g <= info.endIdx; g++) {
        const v = ser.v[g - ser.s];
        if (!(typeof v === "number" && Number.isFinite(v) && v > 0)) gapIndices.push(g);
      }
    }

    const terMonth = f.plan === "Direct"
      ? (det?.ter_d_month || det?.ter_detail?.date || null)
      : (f.plan === "Regular" ? (det?.ter_r_month || det?.ter_detail?.date || null) : null);

    const aumDate = det?.aum_as_of || det?.rp?.as_of || null;

    coverage[code] = {
      hasSeries: info.hasSeries,
      startIdx: info.startIdx,
      endIdx: info.endIdx,
      startMonth: info.startMonth,
      endMonth: info.endMonth,
      trailingMonths,
      gaps: gapIndices,
      gapMonths: info.gapMonths,
      horizons,
      firstNav: det?.first_nav_date || null,
      terMonth,
      aumDate,
      hasSsd: !!det?.ssd,
      hasRp: !!det?.rp,
      hasTe: f.te !== null
    };

    // Disclosures row (compact, for all funds with any disclosure value)
    const rp = det?.rp || null;
    const capOk = !!(rp && rp.cap_sum_ok === true);
    const ddd = typeof det?.max_dd_daily === "number" && Number.isFinite(det.max_dd_daily) ? roundOrNull(det.max_dd_daily, 2) : null;
    const riskLabel = det?.ssd?.risk_current || det?.ssd?.risk_launch || null;
    const s25 = typeof rp?.s25 === "number" && Number.isFinite(rp.s25) ? rp.s25 : null;
    const lc = capOk && typeof rp.lc === "number" ? roundOrNull(rp.lc, 2) : null;
    const mc = capOk && typeof rp.mc === "number" ? roundOrNull(rp.mc, 2) : null;
    const sc = capOk && typeof rp.sc === "number" ? roundOrNull(rp.sc, 2) : null;
    const cash = capOk && typeof rp.cash === "number" ? roundOrNull(rp.cash, 2) : null;
    const manager = det?.ssd?.fund_manager ? String(det.ssd.fund_manager).slice(0, 240) : null;
    const benchmark = det?.benchmark || det?.ssd?.benchmark || null;

    if (ddd !== null || riskLabel !== null || s25 !== null || lc !== null || manager !== null || benchmark !== null || aumDate !== null) {
      disclosureIndex[code] = disclosureRows.length;
      disclosureRows.push([ddd, riskLabel, s25, lc, mc, sc, cash, manager, benchmark, aumDate]);
    }

    // Canonical taxonomy + riskometer + themes + tracked index + benchmark proxy + opt-in pre-2013 twin
    const mapped = mapFundType(f);
    const riskLevel = normalizeRiskometer(riskLabel);
    const benchNorm = normalizeBenchmarkName(benchmark || det?.te_bench || "");
    const trackedIndex = mapped.isIndex ? extractTrackedIndex(f, benchNorm) : "";
    const benchProxy = matchBenchmarkProxy(benchNorm, f.grp);
    const tags = deriveThemeTags(f, mapped, benchNorm);
    const twinInfo = f.plan === "Direct" ? getVerifiedTwin(f, decoded.byCode) : { twin: null };
    const twinCode = twinInfo?.twin?.code || null;
    let pre2013TwinCode = null;
    let pre2013Months = 0;
    let spliced5y = null, spliced10y = null, spliced15y = null, spliced20y = null;
    if (twinCode && navAll[twinCode] && ser && info.hasSeries) {
      const twinAligned = alignSeries(navAll[twinCode], months.length);
      const fundAligned = alignSeries(ser, months.length);
      // Count earlier valid months in twin before fund's first valid month
      const dirStart = info.startIdx;
      let earliest = dirStart;
      for (let g = dirStart - 1; g >= 0; g--) {
        if (twinAligned[g] !== null) earliest = g;
        else break;
      }
      if (earliest < dirStart && twinAligned[dirStart] !== null && fundAligned[dirStart] !== null) {
        // Stitch returns using twin ratio prior to dirStart, fund returns from dirStart onwards
        const spliced = new Array(months.length).fill(null);
        spliced[dirStart] = fundAligned[dirStart];
        for (let g = dirStart - 1; g >= earliest; g--) {
          const rNext = twinAligned[g + 1] / twinAligned[g];
          spliced[g] = spliced[g + 1] / rNext;
        }
        for (let g = dirStart; g <= E; g++) spliced[g] = fundAligned[g];
        pre2013TwinCode = twinCode;
        pre2013Months = dirStart - earliest;
        spliced5y = computeFixedMonthlyReturn(spliced, endDates, E - 60, E);
        spliced10y = computeFixedMonthlyReturn(spliced, endDates, E - 120, E);
        spliced15y = computeFixedMonthlyReturn(spliced, endDates, E - 180, E);
        spliced20y = computeFixedMonthlyReturn(spliced, endDates, E - 240, E);
      }
    }
    taxonomyIndex[code] = taxonomyRows.length;
    taxonomyRows.push([
      mapped.treeGroup,
      mapped.treeCat,
      riskLevel,
      mapped.isIndex ? 1 : 0,
      mapped.isLocked ? 1 : 0,
      trackedIndex || null,
      tags.length ? tags.join(",") : null,
      benchNorm || null,
      benchProxy ? benchProxy.id : null,
      benchProxy ? benchProxy.label : null,
      pre2013TwinCode,
      pre2013Months,
      spliced5y,
      spliced10y,
      spliced15y,
      spliced20y
    ]);
    fundMetaByCode[code] = { plan: f.plan, opt: f.opt, status: f.status, seg: f.seg, anom: f.anom, treeGroup: mapped.treeGroup, treeCat: mapped.treeCat };
    if (benchProxy && proxyAlignedById[benchProxy.id]) {
      benchProxyByCode[code] = benchProxy;
    }

    // Performance metrics ONLY for eligible active unflagged Growth known-plan funds with series
    const perfCheck = isPerformanceEligible(f);
    if (!perfCheck.ok || !ser || !info.hasSeries) continue;

    const aligned = alignSeries(ser, months.length);
    alignedByCode.set(code, aligned);

    const rowIdx = eligibleCodes.length;
    eligibleCodes.push(code);
    fundIndexMap[code] = rowIdx;

    // 1. Completed-month horizon returns
    returnsRows.push([
      computeFixedMonthlyReturn(aligned, endDates, E - 12, E),
      computeFixedMonthlyReturn(aligned, endDates, E - 36, E),
      computeFixedMonthlyReturn(aligned, endDates, E - 60, E),
      computeFixedMonthlyReturn(aligned, endDates, E - 84, E),
      computeFixedMonthlyReturn(aligned, endDates, E - 120, E),
      computeFixedMonthlyReturn(aligned, endDates, E - 180, E),
      computeFixedMonthlyReturn(aligned, endDates, E - 240, E)
    ]);

    // 2. SIP XIRRs + unit end value per ₹1 monthly contribution (scale-invariant)
    const sipXirrs = [];
    const sipUnitEnds = [];
    for (const win of [12, 36, 60, 84, 120, 180, 240]) {
      const s = computeSipForWindow(aligned, endDates, E - win, E);
      sipXirrs.push(s.xirr);
      sipUnitEnds.push(s.endPerRupee);
    }
    sipRows.push(sipXirrs.concat(sipUnitEnds));

    // 3. Rolling 1/3/5/7/10/15/20Y distributions (mean, median, low, high, positive%, windows)
    const rollEntry = [];
    const allowRef = allowsDefaultEquityReference(f.grp);
    let beat5y = null;
    for (const [, win] of horizonEntries) {
      const r = computeRollingCagr(
        aligned, months, endDates, win,
        (win === 60 && allowRef) ? niftyAligned : null
      );
      rollEntry.push(
        roundOrNull(r.mean, 2),
        roundOrNull(r.median, 2),
        roundOrNull(r.min, 2),
        roundOrNull(r.max, 2),
        roundOrNull(r.posPct, 1),
        r.count
      );
      if (win === 60 && allowRef) {
        beat5y = r.beatPct !== null ? roundOrNull(r.beatPct, 1) : null;
      }
    }
    rollingRows.push(rollEntry);

    // 4. Risk 3Y (exact 36 continuous returns ending at E) + strict full-history drawdown
    let vol3y = null, sharpe3y = null, sortino3y = null;
    let alpha3y = null, beta3y = null, upCap3y = null, dnCap3y = null;
    if (E - 36 >= 0 && checkContinuousWindow(ser, E - 36, E, months).ok) {
      const slice = aligned.slice(E - 36, E + 1);
      const moRets = computeMonthlyReturns(slice);
      const rfMo = rfAnnualPctToMonthlyDecimal(rfAnnualPct, E - 36, E);
      const benchMo = (allowRef && niftyAligned)
        ? computeMonthlyReturns(niftyAligned.slice(E - 36, E + 1))
        : null;
      const risk = computeRiskMetricsStrict(moRets, rfMo, benchMo, !allowRef);
      vol3y = roundOrNull(risk.vol, 2);
      sharpe3y = roundOrNull(risk.sharpe, 2);
      sortino3y = roundOrNull(risk.sortino, 2);
      if (allowRef) {
        alpha3y = roundOrNull(risk.alpha, 2);
        beta3y = roundOrNull(risk.beta, 2);
        upCap3y = roundOrNull(risk.upCapture, 1);
        dnCap3y = roundOrNull(risk.downCapture, 1);
      }
    }

    // Strict full-history monthly drawdown: null if internal gap exists!
    let ddm = null, maxRecMo = null, ongoingRecMo = null;
    if (!info.hasInternalGap && info.startIdx !== null && info.endIdx !== null) {
      const fullSlice = aligned.slice(info.startIdx, info.endIdx + 1);
      if (fullSlice.length >= 2 && fullSlice.every((v) => v !== null)) {
        const dd = computeDrawdownEpisodes(fullSlice, months.slice(info.startIdx, info.endIdx + 1), endDates.slice(info.startIdx, info.endIdx + 1));
        ddm = roundOrNull(dd.maxDrawdown, 2);
        maxRecMo = dd.longestCompletedMonths;
        ongoingRecMo = dd.ongoingRecoveryMonths;
      }
    }
    riskRows.push([vol3y, sharpe3y, sortino3y, ddm, maxRecMo, ongoingRecMo]);
    referenceRows.push([alpha3y, beta3y, upCap3y, dnCap3y, beat5y]);

    // 5. Calendar year returns (strictly continuous inside each year)
    const calVals = calKeys.map((yk) => {
      const p = calPeriodsByKey.get(yk);
      if (!p) return null;
      const v0 = aligned[p.startIdx], v1 = aligned[p.endIdx];
      if (v0 === null || v1 === null) return null;
      for (let g = p.startIdx; g <= p.endIdx; g++) {
        if (aligned[g] === null) return null;
      }
      return roundOrNull(((v1 / v0) - 1) * 100, 2);
    });
    calendarRows.push(calVals);
  }

  // 6. Consistency pack: per-fund proxy 3Y Information Ratio, beat category %, beat matched benchmark %, top-half calendar years %
  const peerCalMedians = Object.create(null); // `${plan}::${treeGroup}::${treeCat}` -> Array(calKeys.length)
  const peerRollMedians = Object.create(null); // `${peerKey}` -> { win: Array(months.length) }
  const peerGroups = new Map();
  for (const code of eligibleCodes) {
    const fm = fundMetaByCode[code];
    if (!fm || fm.opt !== "Growth" || fm.status !== "Active" || fm.seg || fm.anom) continue;
    const pk = `${fm.plan}::${fm.treeGroup}::${fm.treeCat}`;
    if (!peerGroups.has(pk)) peerGroups.set(pk, []);
    peerGroups.get(pk).push(code);
  }
  const consistencyWins = [12, 36, 60, 84, 120, 180, 240];
  const consistencyKeys = ["1y", "3y", "5y", "7y", "10y", "15y", "20y"];
  const calIdxByFullYear = calPeriods.map((p) => p.year).reverse();
  const fullCalMask = calKeys.map((_, idx) => !calPeriodsByKey.get(calKeys[idx])?.isPartial);

  for (const [pk, codes] of peerGroups.entries()) {
    // Calendar year medians (require >= 3 eligible peers in that year)
    const cMeds = calKeys.map((_, yi) => {
      const vals = [];
      for (const c of codes) {
        const v = calendarRows[fundIndexMap[c]]?.[yi];
        if (v !== null && v !== undefined) vals.push(v);
      }
      return vals.length >= 3 ? median(vals) : null;
    });
    peerCalMedians[pk] = cMeds;

    // Rolling return medians per ending month index g (for 1Y..20Y; require >= 3 peers)
    peerRollMedians[pk] = Object.create(null);
    for (const win of consistencyWins) {
      const arr = new Array(months.length).fill(null);
      if (E >= win) {
        for (let g = win; g <= E; g++) {
          const vals = [];
          for (const c of codes) {
            const al = alignedByCode.get(c);
            const v0 = al?.[g - win];
            const v1 = al?.[g];
            if (v0 > 0 && v1 > 0) vals.push(v1 / v0);
          }
          if (vals.length >= 3) arr[g] = median(vals);
        }
      }
      peerRollMedians[pk][win] = arr;
    }
  }

  const consistencyRows = [];
  for (let ri = 0; ri < eligibleCodes.length; ri++) {
    const code = eligibleCodes[ri];
    const fm = fundMetaByCode[code];
    const pk = `${fm.plan}::${fm.treeGroup}::${fm.treeCat}`;
    const aligned = alignedByCode.get(code);
    const calVals = calendarRows[ri];
    const cMeds = peerCalMedians[pk] || [];
    const bp = benchProxyByCode[code] || null;
    const bpAligned = bp ? proxyAlignedById[bp.id] : null;

    // 3Y Information Ratio vs strictly matched local benchmark proxy
    let ir3y = null;
    if (bpAligned && E - 36 >= 0) {
      const fSlice = aligned.slice(E - 36, E + 1);
      const bSlice = bpAligned.slice(E - 36, E + 1);
      if (fSlice.every((v) => v !== null) && bSlice.every((v) => v !== null)) {
        const fRets = computeMonthlyReturns(fSlice);
        const bRets = computeMonthlyReturns(bSlice);
        ir3y = roundOrNull(computeInformationRatio(fRets, bRets), 2);
      }
    }

    const beatCats = [];
    const beatBenches = [];
    const topHalves = [];
    for (let wi = 0; wi < consistencyWins.length; wi++) {
      const win = consistencyWins[wi];
      const yrs = win / 12;
      // Beat category rolling %
      const medRatios = peerRollMedians[pk]?.[win];
      let catHit = 0, catTot = 0;
      let benHit = 0, benTot = 0;
      if (E >= win) {
        for (let g = win; g <= E; g++) {
          const v0 = aligned[g - win], v1 = aligned[g];
          if (!(v0 > 0 && v1 > 0)) continue;
          const fRatio = v1 / v0;
          if (medRatios && medRatios[g] !== null) {
            catTot++;
            if (fRatio > medRatios[g]) catHit++;
          }
          if (bpAligned) {
            const b0 = bpAligned[g - win], b1 = bpAligned[g];
            if (b0 > 0 && b1 > 0) {
              benTot++;
              if (fRatio > (b1 / b0)) benHit++;
            }
          }
        }
      }
      beatCats.push(catTot >= 6 || (win >= 120 && catTot >= 3) ? roundOrNull((catHit / catTot) * 100, 1) : null);
      beatBenches.push(benTot >= 6 || (win >= 120 && benTot >= 3) ? roundOrNull((benHit / benTot) * 100, 1) : null);

      // Top half of category in % of last N completed calendar years
      let thHit = 0, thTot = 0;
      let seenFull = 0;
      for (let yi = 0; yi < calVals.length && seenFull < yrs; yi++) {
        if (!fullCalMask[yi]) continue;
        seenFull++;
        if (calVals[yi] !== null && cMeds[yi] !== null && cMeds[yi] !== undefined) {
          thTot++;
          if (calVals[yi] >= cMeds[yi]) thHit++;
        }
      }
      topHalves.push(thTot >= 1 ? roundOrNull((thHit / thTot) * 100, 1) : null);
    }

    consistencyRows.push([
      ir3y,
      bp ? (proxyLabelById[bp.id] || bp.label) : null,
      ...beatCats,
      ...beatBenches,
      ...topHalves
    ]);
  }
  void calIdxByFullYear;

  // Build cohorts summary for derived/categories.json
  const cohortsRaw = buildCohorts(decoded.funds, ["Direct", "Regular"]);
  const calYearsForCat = calPeriods;
  const calKeySet = new Map(calPeriods.map((p) => [p.key, p]));

  const categoriesOut = cohortsRaw.map((c) => {
    const horizonsSummary = {};
    for (const [hk, win] of horizonEntries) {
      const vals = [];
      for (const code of c.codes) {
        const rIdx = fundIndexMap[code];
        if (rIdx === undefined) continue;
        const v = returnsRows[rIdx][["1y", "3y", "5y", "7y", "10y", "15y", "20y"].indexOf(hk)];
        if (v !== null) vals.push(v);
      }
      const dist = distributionSummary(vals);
      horizonsSummary[hk] = {
        eligible: dist.n,
        median: roundOrNull(dist.median, 2),
        q1: roundOrNull(dist.q1, 2),
        q3: roundOrNull(dist.q3, 2),
        min: roundOrNull(dist.min, 2),
        max: roundOrNull(dist.max, 2),
        p10: roundOrNull(dist.p10, 2),
        p90: roundOrNull(dist.p90, 2)
      };
    }

    const calendarSummary = {};
    for (const cp of calYearsForCat) {
      const vals = [];
      for (const code of c.codes) {
        const arr = alignedByCode.get(code);
        if (!arr) continue;
        let ok = true;
        for (let g = cp.startIdx; g <= cp.endIdx; g++) {
          if (arr[g] === null) { ok = false; break; }
        }
        if (ok) vals.push(((arr[cp.endIdx] / arr[cp.startIdx]) - 1) * 100);
      }
      calendarSummary[cp.key] = {
        eligible: vals.length,
        median: vals.length ? roundOrNull(median(vals), 2) : null
      };
    }

    // Distribution of fund medians (rolling 1/3/5/7/10/15/20Y) — NOT pooled unequal windows!
    const rollingMedianDist = {};
    const rollSpecs = horizonEntries.map(([key], i) => ({ key, medOffset: i * 6 + 1 }));
    for (const rs of rollSpecs) {
      const fundMeds = [];
      for (const code of c.codes) {
        const rIdx = fundIndexMap[code];
        if (rIdx === undefined) continue;
        const mVal = rollingRows[rIdx][rs.medOffset];
        if (mVal !== null) fundMeds.push(mVal);
      }
      const d = distributionSummary(fundMeds);
      rollingMedianDist[rs.key] = {
        n: d.n,
        p10: roundOrNull(d.p10, 2),
        q1: roundOrNull(d.q1, 2),
        median: roundOrNull(d.median, 2),
        q3: roundOrNull(d.q3, 2),
        p90: roundOrNull(d.p90, 2),
        min: roundOrNull(d.min, 2),
        max: roundOrNull(d.max, 2)
      };
    }

    // Risk & TER & AUM distributions
    const terVals = c.codes.map((cd) => decoded.byCode[cd]?.ter).filter((v) => v !== null);
    const volVals = c.codes.map((cd) => fundIndexMap[cd] !== undefined ? riskRows[fundIndexMap[cd]][0] : null).filter((v) => v !== null);
    const ddVals = c.codes.map((cd) => fundIndexMap[cd] !== undefined ? riskRows[fundIndexMap[cd]][3] : null).filter((v) => v !== null);
    const aumVals = c.codes.map((cd) => decoded.byCode[cd]?.aum).filter((v) => v !== null);
    const aumDates = Array.from(new Set(c.codes.map((cd) => coverage[cd]?.aumDate).filter(Boolean))).sort();

    return {
      key: c.key,
      plan: c.plan,
      grp: c.grp,
      groupSlug: c.groupSlug,
      cat: c.cat,
      categoryId: c.categoryId,
      isBroadGroup: c.isBroadGroup,
      count: c.count,
      codes: c.codes,
      horizons: horizonsSummary,
      calendar: calendarSummary,
      rollingMedianDist,
      ter: {
        eligible: terVals.length,
        median: terVals.length ? roundOrNull(median(terVals), 2) : null,
        min: terVals.length ? roundOrNull(Math.min(...terVals), 2) : null,
        max: terVals.length ? roundOrNull(Math.max(...terVals), 2) : null
      },
      vol3y: {
        eligible: volVals.length,
        median: volVals.length ? roundOrNull(median(volVals), 2) : null
      },
      ddm: {
        eligible: ddVals.length,
        median: ddVals.length ? roundOrNull(median(ddVals), 2) : null
      },
      aum: {
        eligible: aumVals.length,
        median: aumVals.length ? roundOrNull(median(aumVals), 0) : null,
        dates: aumDates
      }
    };
  });

  // Build Home derived payload (instant first paint)
  const defaultCohort = decoded.funds.filter(inDefaultCohort);
  const shortcuts = HOME_SHORTCUTS.map((sc) => ({
    id: sc.id,
    label: sc.label,
    subtitle: sc.subtitle,
    count: defaultCohort.filter(sc.predicate).length,
    screenerQuery: sc.screenerQuery
  }));

  function buildHomeComparison(plan) {
    const findCat = (grp, cat) => categoriesOut.find((c) => c.plan === plan && c.grp === grp && c.cat === cat);
    const homeTableCats = [
      ["Equity", "Large Cap"],
      ["Equity", "Flexi Cap"],
      ["Equity", "Mid Cap"],
      ["Equity", "Small Cap"],
      ["Equity", "Large & Mid Cap"],
      ["Equity", "Multi Cap"],
      ["Hybrid", "Aggressive Hybrid"],
      ["Debt", "Short Term"],
      ["Debt", "Liquid"]
    ].map(([g, ct]) => findCat(g, ct)).filter(Boolean);

    const chartTargets = [
      { grp: "Equity", cat: "Flexi Cap", label: "Flexi Cap" },
      { grp: "Equity", cat: "Mid Cap", label: "Mid Cap" },
      { grp: "Equity", cat: "Large Cap", label: "Large Cap" }
    ];
    const homeSeriesByRange = {};
    for (const [hk, win] of horizonEntries) {
      const startIdx = E - win;
      if (startIdx < 0) continue;
      homeSeriesByRange[hk] = {
        startMonth: months[startIdx],
        endMonth: months[E],
        months: months.slice(startIdx, E + 1),
        dates: endDates.slice(startIdx, E + 1),
        series: chartTargets.map((t) => {
          const coh = findCat(t.grp, t.cat);
          if (!coh) return { id: getCategoryId(t.grp, t.cat), label: t.label, eligibleCount: 0, totalCount: 0, values: null, reason: "not_disclosed" };
          const curve = buildCategoryWealthCurve(coh.codes, alignedByCode, startIdx, E);
          return {
            id: coh.categoryId,
            label: t.label,
            grp: t.grp,
            cat: t.cat,
            eligibleCount: curve.eligibleCount,
            totalCount: coh.count,
            values: curve.values,
            reason: curve.reason
          };
        })
      };
    }

    const homeCalYears = calPeriods.map((p) => ({
      key: p.key,
      label: p.shortLabel,
      isPartial: p.isPartial,
      startMonth: p.startMonth,
      endMonth: p.endMonth
    }));

    return {
      chartByRange: homeSeriesByRange,
      calendarColumns: homeCalYears,
      categoryRows: homeTableCats.map((c) => ({
        categoryId: c.categoryId,
        groupSlug: c.groupSlug,
        grp: c.grp,
        cat: c.cat,
        count: c.count,
        horizons: c.horizons,
        calendar: Object.fromEntries(homeCalYears.map((cy) => [cy.key, c.calendar[cy.key] || { eligible: 0, median: null }]))
      }))
    };
  }

  const homePayload = {
    schemaVersion: SCHEMA_VERSION,
    releaseId,
    dataAsOf: idxObj.data_as_of,
    completedEndDate: meta.completed_end_date,
    completedEndMonth: meta.completed_end_month,
    totalIndexed: decoded.funds.length,
    defaultCohortCount: defaultCohort.length,
    shortcuts,
    ...buildHomeComparison("Direct"),
    regular: buildHomeComparison("Regular")
  };

  // Horizon coverage for default & regular cohorts
  const defaultHorizons = {};
  const regularHorizons = {};
  const regularCohort = decoded.funds.filter((f) => f.status === "Active" && f.plan === "Regular" && f.opt === "Growth" && !f.seg && !f.anom);
  for (const [hk] of horizonEntries) {
    defaultHorizons[hk] = defaultCohort.filter((f) => coverage[f.code].horizons[hk]).length;
    regularHorizons[hk] = regularCohort.filter((f) => coverage[f.code].horizons[hk]).length;
  }

  homePayload.coverage20y = { Direct: defaultHorizons["20y"], Regular: regularHorizons["20y"] };

  // Last NAV date distribution
  const lastDtDist = {};
  for (const f of decoded.funds) {
    const k = f.lastDt || "unknown";
    lastDtDist[k] = (lastDtDist[k] || 0) + 1;
  }
  const topLastDt = Object.entries(lastDtDist).sort((a, b) => b[1] - a[1])[0] || [null, 0];

  // Compact columnar encoding for coverage.json (drastically smaller over uncompressed HTTP)
  const HORIZON_ORDER = ["1y", "3y", "5y", "7y", "10y", "15y", "20y"];
  const covRows = decoded.funds.map((f) => {
    const c = coverage[f.code];
    let hMask = 0;
    for (let hi = 0; hi < HORIZON_ORDER.length; hi++) {
      if (c.horizons[HORIZON_ORDER[hi]]) hMask |= (1 << hi);
    }
    const flags = (c.hasSeries ? 1 : 0) | (c.hasSsd ? 2 : 0) | (c.hasRp ? 4 : 0) | (c.hasTe ? 8 : 0);
    return [
      f.code,
      flags,
      c.startIdx,
      c.endIdx,
      c.trailingMonths,
      c.gaps.length ? c.gaps : 0,
      hMask,
      c.firstNav || "",
      c.terMonth || "",
      c.aumDate || ""
    ];
  });

  // Derived family JSON payloads
  const derivedFiles = {
    "derived/home.json": homePayload,
    "derived/categories.json": {
      schemaVersion: SCHEMA_VERSION,
      releaseId,
      calendarColumns: calYearsForCat.map((p) => ({
        key: p.key,
        year: p.year,
        label: p.label,
        shortLabel: p.shortLabel,
        isPartial: p.isPartial,
        startMonth: p.startMonth,
        endMonth: p.endMonth
      })),
      cohorts: categoriesOut
    },
    "derived/coverage.json": {
      schemaVersion: SCHEMA_VERSION,
      releaseId,
      completedEndDate: meta.completed_end_date,
      completedEndMonth: meta.completed_end_month,
      horizonOrder: HORIZON_ORDER,
      cols: ["code", "flags", "startIdx", "endIdx", "trailingMonths", "gaps", "hMask", "firstNav", "terMonth", "aumDate"],
      rows: covRows
    },
    "derived/metrics/returns_monthly.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: ["monthly1y", "monthly3y", "monthly5y", "monthly7y", "monthly10y", "monthly15y", "monthly20y"],
      index: fundIndexMap,
      rows: returnsRows
    },
    "derived/metrics/sip.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: [
        "sip1y", "sip3y", "sip5y", "sip7y", "sip10y", "sip15y", "sip20y",
        "sipUnitEnd1y", "sipUnitEnd3y", "sipUnitEnd5y", "sipUnitEnd7y", "sipUnitEnd10y", "sipUnitEnd15y", "sipUnitEnd20y"
      ],
      index: fundIndexMap,
      rows: sipRows
    },
    "derived/metrics/rolling.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: horizonEntries.flatMap(([key]) => ["mean", "median", "low", "high", "positive", "windows"].map((metric) => metric + key)),
      index: fundIndexMap,
      rows: rollingRows
    },
    "derived/metrics/risk.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: ["vol3y", "sharpe3y", "sortino3y", "ddm", "maxRecMo", "ongoingRecMo"],
      index: fundIndexMap,
      rows: riskRows
    },
    "derived/metrics/calendar.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: calKeys,
      index: fundIndexMap,
      rows: calendarRows
    },
    "derived/metrics/reference.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      referenceId: "nifty50_spliced",
      referenceLabel: "UTI Nifty 50 · linked fund proxy",
      cols: ["alpha3y", "beta3y", "upCap3y", "dnCap3y", "beat5y"],
      index: fundIndexMap,
      rows: referenceRows
    },
    "derived/metrics/disclosures.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: ["ddd", "riskLabel", "s25", "lc", "mc", "sc", "cash", "manager", "benchmark", "aumDate"],
      index: disclosureIndex,
      rows: disclosureRows
    },
    "derived/metrics/taxonomy.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: [
        "treeGroup", "treeCat", "riskLevel", "isIndex", "isLocked", "trackedIndex", "tags",
        "benchNorm", "benchProxyId", "benchProxyLabel",
        "pre2013TwinCode", "pre2013Months", "spliced5y", "spliced10y", "spliced15y", "spliced20y"
      ],
      index: taxonomyIndex,
      rows: taxonomyRows
    },
    "derived/metrics/consistency.json": {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      cols: [
        "ir3y", "benchProxy",
        ...consistencyKeys.map((k) => `beatCat${k}`),
        ...consistencyKeys.map((k) => `beatBench${k}`),
        ...consistencyKeys.map((k) => `topHalf${k}`)
      ],
      index: fundIndexMap,
      rows: consistencyRows
    }
  };

  // Structural parity check (never hardcode snapshot-specific values in the general packer)
  if (decoded.funds.length === 0) throw new Error("Empty funds index");
  const sample122 = alignedByCode.get("122639");
  if (sample122 && sample122[E] !== null && sample122[E - 60] !== null) {
    const val = (100000 * sample122[E]) / sample122[E - 60];
    if (!Number.isFinite(val) || val <= 0) {
      throw new Error(`Invalid spot check value for 122639: ${val}`);
    }
  }

  // Stage into sibling temp directory on the same volume
  const releasesDir = path.join(outRoot, "releases");
  fs.mkdirSync(releasesDir, { recursive: true });
  const stageDir = path.join(outRoot, `.tmp-release-${releaseId}-${process.pid}-${Date.now()}`);
  const finalDir = path.join(releasesDir, releaseId);

  fs.mkdirSync(stageDir, { recursive: true });
  const fileManifest = {};

  try {
    // Copy approved source files intact
    for (const rel of relFiles) {
      const srcPath = path.join(sourceDir, rel);
      const dstPath = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      const buf = fs.readFileSync(srcPath);
      fs.writeFileSync(dstPath, buf);
      fileManifest[rel] = { bytes: buf.length, sha256: sha256Buffer(buf) };
    }

    // Write validated derived JSONs
    for (const [rel, obj] of Object.entries(derivedFiles)) {
      const buf = assertJsonFinite(obj, rel);
      const dstPath = path.join(stageDir, rel);
      fs.mkdirSync(path.dirname(dstPath), { recursive: true });
      fs.writeFileSync(dstPath, buf);
      fileManifest[rel] = { bytes: buf.length, sha256: sha256Buffer(buf) };
    }

    const rfLatest = rfInfo?.rows?.length ? rfInfo.rows[rfInfo.rows.length - 1]?.date : null;
    const sources = [
      {
        id: "amfi_nav_daily",
        label: "AMFI daily NAV snapshot",
        status: "available",
        asOf: idxObj.data_as_of,
        frequency: "Daily (batch)",
        covered: decoded.funds.length,
        total: decoded.funds.length,
        unit: "scheme codes",
        limitation: `Latest release cutoff ${idxObj.data_as_of}; typical last NAV date ${topLastDt[0]} (${topLastDt[1]} plans). Per-plan dates shown.`,
        url: "https://www.amfiindia.com/net-asset-value"
      },
      {
        id: "amfi_nav_monthly",
        label: "AMFI completed monthly NAV archive",
        status: "available",
        asOf: meta.completed_end_date,
        frequency: "Monthly (closed)",
        covered: decoded.funds.length - missingSeriesCount,
        total: decoded.funds.length,
        unit: "scheme codes",
        limitation: `${months[0]} to ${months[E]} (${months.length} months). ${missingSeriesCount} without a completed month, ${internalGapCount} with internal gaps. Current open month excluded.`,
        url: "https://www.amfiindia.com/net-asset-value/nav-history"
      },
      {
        id: "ter",
        label: "SEBI revised TER disclosures",
        status: "available",
        asOf: quality?.join_coverage?.ter_matched ? "2026-12" : null,
        frequency: "Monthly",
        covered: defaultTerCount,
        total: defaultCohort.length,
        unit: "default Direct Growth plans",
        limitation: `Matched across ${quality?.join_coverage?.ter_matched ?? 0} of ${decoded.funds.length} web entries (${quality?.join_coverage?.ter_pct ?? 0}%). Name-based matching; ${quality?.join_coverage?.ter_direct_gt_regular_exceptions ?? 0} TER anomaly rows flagged.`,
        url: "https://www.amfiindia.com/ter-of-mf-schemes"
      },
      {
        id: "ssd_xml",
        label: "Scheme Summary Documents (SSD XML)",
        status: ssdCount > 0 ? "available" : "missing",
        asOf: null,
        frequency: "Periodic",
        covered: ssdCount,
        total: decoded.funds.length,
        unit: "web entries",
        limitation: "Free-text fields (manager, exit load, minimums) may be truncated or mixed. Displayed as labelled excerpts with source links; no tenure inference.",
        url: "https://portal.amfiindia.com/"
      },
      {
        id: "stress_rp",
        label: "Mid/Small-cap stress & risk disclosures",
        status: rpCount > 0 ? "available" : "missing",
        asOf: "2026-11",
        frequency: "Monthly",
        covered: rpCount,
        total: decoded.funds.length,
        unit: "web entries",
        limitation: "Covers sparse equity cohort (mostly mid/small cap disclosures). Provides scheme-level AUM, liquidation days, top-10 investor concentration, and cap/cash splits where validated.",
        url: "https://www.amfiindia.com/"
      },
      {
        id: "tracking_error",
        label: "Reported tracking error",
        status: teCount > 0 ? "available" : "missing",
        asOf: null,
        frequency: "Daily/Periodic",
        covered: teCount,
        total: decoded.funds.length,
        unit: "web entries",
        limitation: "Available only for covered passive schemes; stated index name kept separate from proxy fund overlay.",
        url: "https://www.amfiindia.com/"
      },
      {
        id: "rf_proxy",
        label: "Liquid-fund risk-free rate proxy",
        status: hasRfFile ? "proxy" : "missing",
        asOf: rfLatest || meta.completed_end_date,
        frequency: "Monthly",
        covered: months.length,
        total: months.length,
        unit: "months",
        limitation: rfInfo?.note || "Regular Liquid median through Jan 2013, Direct Liquid thereafter. Not an RBI 91-day T-bill series.",
        url: null
      },
      {
        id: "reference_funds",
        label: "Reference index fund NAV proxies",
        status: hasBenchFile ? "proxy" : "missing",
        asOf: meta.completed_end_date,
        frequency: "Monthly",
        covered: Object.keys(meta.benchmark_standins || {}).length,
        total: Object.keys(meta.benchmark_standins || {}).length,
        unit: "reference series",
        limitation: "Actual AMFI index-fund NAVs (not licensed NSE/BSE TRI). Linked Nifty 50 proxy uses Regular 100822 through Jan 2013 and Direct 120716 returns from Feb 2013.",
        url: null
      },
      {
        id: "stock_categorisation",
        label: "AMFI stock market-cap classification list",
        status: hasStocksFile ? "available" : "missing",
        asOf: stocksInfo?.source_file ? "2026-06-30" : null,
        frequency: "Semi-annual",
        covered: stocksInfo?.count || 0,
        total: stocksInfo?.count || 0,
        unit: "securities",
        limitation: "Classifies securities by Large/Mid/Small Cap only. Contains NO scheme-to-stock portfolio weights; cannot compute fund overlap.",
        url: null
      },
      {
        id: "holdings_archive",
        label: "Security-level fund holdings disclosures",
        status: "unavailable",
        asOf: null,
        frequency: "Monthly (not yet ingested)",
        covered: 0,
        total: decoded.funds.length,
        unit: "scheme portfolios",
        limitation: "Not present in this release. Holdings Explorer and stock overlap matrices are disabled rather than estimated.",
        url: null
      },
      {
        id: "official_indices",
        label: "Official TRI index time series",
        status: "unavailable",
        asOf: null,
        frequency: "Not licensed",
        covered: 0,
        total: 0,
        unit: "indices",
        limitation: "No licensed NSE/BSE/CRISIL TRI series included. Proxy fund NAVs are explicitly labelled everywhere.",
        url: null
      },
      {
        id: "idcw_distributions",
        label: "Complete distribution-adjusted IDCW history",
        status: "unavailable",
        asOf: null,
        frequency: "Not ingested",
        covered: 0,
        total: 0,
        unit: "payout events",
        limitation: "IDCW/Bonus options are searchable for NAV/facts but excluded from total-return comparisons.",
        url: null
      }
    ];

    const capabilities = {
      aum: { status: aumCount > 0 ? "partial" : "unavailable", covered: aumCount, defaultCovered: defaultAumCount, total: decoded.funds.length },
      ssd: { status: ssdCount > 0 ? "partial" : "unavailable", covered: ssdCount, defaultCovered: defaultSsdCount, total: decoded.funds.length },
      stress: { status: rpCount > 0 ? "partial" : "unavailable", covered: rpCount, total: decoded.funds.length },
      trackingError: { status: teCount > 0 ? "partial" : "unavailable", covered: teCount, total: decoded.funds.length },
      ter: { status: defaultTerCount > 0 ? "available" : "unavailable", covered: quality?.join_coverage?.ter_matched ?? defaultTerCount, defaultCovered: defaultTerCount, total: decoded.funds.length },
      holdings: { status: "unavailable", covered: 0, total: decoded.funds.length },
      officialIndices: { status: "unavailable", covered: 0, total: 0 },
      proxyReference: { status: niftyAligned ? "proxy" : "unavailable", id: "nifty50_spliced" },
      riskFreeInput: { status: hasRfFile ? "proxy" : "unavailable", source: meta.rf_source || "liquid_fund_proxy" },
      dailyChartData: { status: "unavailable", note: "Scalar daily drawdown and trailing index returns only; no daily time-series curve." },
      historicalMembership: { status: "unavailable", note: "Today's surviving active list and current categories apply (survivorship bias)." }
    };

    const counts = {
      historicalTotal: quality?.historical_total_schemes ?? null,
      navallTotal: quality?.navall_total_schemes ?? null,
      indexedTotal: decoded.funds.length,
      activeStatus: decoded.funds.filter((f) => f.status === "Active").length,
      infrequentStatus: decoded.funds.filter((f) => f.status !== "Active").length,
      segregated: decoded.funds.filter((f) => f.seg).length,
      anomalies: decoded.funds.filter((f) => f.anom).length,
      unknownPlan: decoded.funds.filter((f) => f.plan === "Unknown").length,
      unknownOption: decoded.funds.filter((f) => f.opt === "Unknown").length,
      defaultCohort: defaultCohort.length,
      regularCohort: regularCohort.length,
      eligibleForPrecompute: eligibleCodes.length,
      amcCount: decoded.dicts.amc.length,
      groupCount: decoded.dicts.grp.length,
      categoryLabelCount: decoded.dicts.cat.length,
      missingSeries: missingSeriesCount,
      internalGaps: internalGapCount,
      typicalLastDate: topLastDt[0],
      typicalLastDateCount: topLastDt[1],
      defaultHorizons,
      regularHorizons
    };

    const warnings = [
      "Historical research only. Past performance does not indicate future returns.",
      "Pre-2013 Direct plan observations reflect the scheme code under its current classification; Direct plans formally launched in Jan 2013.",
      "Default Screener and category statistics reflect today's surviving active entries and current categories (survivorship bias).",
      "No security-level holdings, official TRI index paths, or distribution-adjusted IDCW histories are present in this snapshot.",
      `Risk-free rate uses the liquid-fund proxy (${meta.rf_source || "liquid_fund_proxy"}).`
    ];

    const manifest = {
      schemaVersion: SCHEMA_VERSION,
      calcVersion: CALC_VERSION,
      releaseId,
      builtAtUtc: new Date().toISOString(),
      dataAsOf: idxObj.data_as_of,
      completedEndDate: meta.completed_end_date,
      completedEndMonth: meta.completed_end_month,
      firstMonth: months[0],
      monthCount: months.length,
      numShards,
      files: fileManifest,
      sources,
      capabilities,
      counts,
      warnings
    };

    const manifestBuf = assertJsonFinite(manifest, "manifest.json");
    fs.writeFileSync(path.join(stageDir, "manifest.json"), manifestBuf);

    // Move stageDir -> finalDir atomically (refuse overwrite if digest mismatch)
    if (fs.existsSync(finalDir)) {
      const existingManifest = JSON.parse(fs.readFileSync(path.join(finalDir, "manifest.json"), "utf8"));
      const sameFiles = JSON.stringify(existingManifest.files) === JSON.stringify(manifest.files);
      if (!sameFiles) {
        throw new Error(`Release ID collision with different contents: ${releaseId}`);
      }
      log(`[packer] Release ${releaseId} already exists with identical manifest; keeping existing immutable dir.`);
      fs.rmSync(stageDir, { recursive: true, force: true });
    } else {
      fs.renameSync(stageDir, finalDir);
      log(`[packer] Wrote immutable release: ${finalDir}`);
    }

    if (opts.simulateFailBeforeSwitch) {
      throw new Error("Simulated failure before pointer switch (current.json untouched).");
    }

    if (opts.publishLocal) {
      const pointer = { schemaVersion: SCHEMA_VERSION, releaseId };
      const pointerTmp = path.join(outRoot, `.current.json.tmp.${process.pid}.${Date.now()}`);
      const pointerDst = path.join(outRoot, "current.json");
      const fd = fs.openSync(pointerTmp, "w");
      fs.writeSync(fd, JSON.stringify(pointer, null, 2) + "\n");
      fs.fsyncSync(fd);
      fs.closeSync(fd);
      fs.renameSync(pointerTmp, pointerDst);
      log(`[packer] Atomically switched ${pointerDst} -> ${releaseId}`);
    } else {
      log(`[packer] Candidate ready (pass --publish-local to update app/current.json).`);
    }

    return {
      releaseId,
      finalDir,
      published: opts.publishLocal,
      counts,
      manifest
    };
  } catch (err) {
    if (fs.existsSync(stageDir)) {
      fs.rmSync(stageDir, { recursive: true, force: true });
    }
    throw err;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = parseArgs(process.argv.slice(2));
  try {
    const res = buildSnapshot(args);
    if (!args.quiet) {
      console.log(`[packer] Summary: ${res.counts.indexedTotal} indexed, ${res.counts.defaultCohort} default cohort, ${res.counts.eligibleForPrecompute} precomputed, 1/3/5/7/10/15/20Y default=${JSON.stringify(res.counts.defaultHorizons)}`);
    }
  } catch (err) {
    console.error(`[packer] FAILED: ${err.message}`);
    process.exit(1);
  }
}
