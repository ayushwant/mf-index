/* Strict portfolio and single-fund simulator wrapping finance.js (no gap fills, no clipping, no auto-normalization). */

import { daysBetweenUtc } from "./dates.mjs";
import { checkContinuousWindow, sliceStrictSeries, typedNull } from "./eligibility.mjs";
import {
  computeMonthlyReturns,
  rfAnnualPctToMonthlyDecimal,
  computeRiskMetricsStrict,
  computeDrawdownEpisodes,
  computeCalendarYearReturns,
  computeRollingCagr
} from "./risk.mjs";

export const MIN_AMOUNT_RUPEES = 100;
export const MAX_AMOUNT_RUPEES = 1000000000; // ₹100 Cr upper input guard
export const MAX_STEP_PCT = 100;
export const TOTAL_WEIGHT_BPS = 10000;
export const MAX_PORTFOLIOS = 20;
export const MAX_HOLDINGS_PER_PORTFOLIO = 15;

export const VALID_MODES = ["lumpsum", "sip", "stepup", "lumpsum_sip"];
export const VALID_REBALANCE = ["monthly", "quarterly", "semiannual", "annual", "none"];

export function isRebalanceMonthStrict(monthIso, mode) {
  if (mode === "none") return false;
  if (mode === "monthly") return true;
  const m = parseInt(String(monthIso).slice(5, 7), 10);
  if (mode === "annual") return m === 12;
  if (mode === "semiannual") return m === 6 || m === 12;
  if (mode === "quarterly") return m === 3 || m === 6 || m === 9 || m === 12;
  return false;
}

/**
 * Parse percentage string (0..100, at most 2 decimals) into exact integer basis points.
 * Rejects invalid formats without rounding surprises.
 */
export function parseWeightBps(raw) {
  if (raw === null || raw === undefined) return { ok: false, bps: null, error: "Enter a weight" };
  const s = String(raw).trim().replace(/%$/, "").trim();
  if (s === "") return { ok: false, bps: null, error: "Enter a weight" };
  if (!/^\d+(\.\d{1,2})?$/.test(s)) {
    return { ok: false, bps: null, error: "Use 0–100 with up to 2 decimals" };
  }
  const [intPart, fracPart = ""] = s.split(".");
  const bps = Number(intPart) * 100 + Number(fracPart.padEnd(2, "0"));
  if (!Number.isInteger(bps) || bps < 0 || bps > TOTAL_WEIGHT_BPS) {
    return { ok: false, bps: null, error: "Weight must be between 0% and 100%" };
  }
  return { ok: true, bps, error: null };
}

export function formatBps(bps) {
  if (!Number.isInteger(bps)) return "";
  const val = bps / 100;
  return Number.isInteger(val) ? String(val) : val.toFixed(2).replace(/0$/, "");
}

/**
 * Distribute 10,000 bps equally, giving leftover bps in list order.
 */
export function equalWeightsBps(count) {
  if (!Number.isInteger(count) || count <= 0) return [];
  const base = Math.floor(TOTAL_WEIGHT_BPS / count);
  const rem = TOTAL_WEIGHT_BPS - base * count;
  return Array.from({ length: count }, (_, i) => base + (i < rem ? 1 : 0));
}

/**
 * Largest-remainder proportional scaling to exactly 10,000 bps.
 * Returns null if total current bps <= 0.
 */
export function scaleWeightsTo10000Bps(bpsList) {
  if (!Array.isArray(bpsList) || !bpsList.length) return null;
  const total = bpsList.reduce((s, b) => s + (Number.isInteger(b) && b > 0 ? b : 0), 0);
  if (total <= 0) return null;
  const exact = bpsList.map((b, idx) => {
    const pos = Number.isInteger(b) && b > 0 ? b : 0;
    const raw = (pos * TOTAL_WEIGHT_BPS) / total;
    const floorVal = Math.floor(raw);
    return { idx, floorVal, rem: raw - floorVal };
  });
  let sumFloor = exact.reduce((s, x) => s + x.floorVal, 0);
  const need = TOTAL_WEIGHT_BPS - sumFloor;
  const order = exact.slice().sort((a, b) => (b.rem - a.rem) || (a.idx - b.idx));
  const out = exact.map((x) => x.floorVal);
  for (let i = 0; i < need; i++) {
    out[order[i].idx] += 1;
  }
  return out;
}

/**
 * Strict XIRR wrapper using ACT/365 with residual check, >= 365 days span, and both signs.
 * Combines same-day cash flows before solving.
 */
export function calcXirrStrict(cashflows, financeEngine) {
  if (!Array.isArray(cashflows) || cashflows.length < 2) return typedNull("invalid_input");
  const grouped = new Map();
  for (const cf of cashflows) {
    if (!cf || typeof cf.date !== "string" || typeof cf.amount !== "number" || !Number.isFinite(cf.amount)) {
      return typedNull("invalid_input");
    }
    if (cf.amount === 0) continue;
    grouped.set(cf.date, (grouped.get(cf.date) || 0) + cf.amount);
  }
  const merged = Array.from(grouped.entries())
    .map(([date, amount]) => ({ date, amount }))
    .filter((cf) => Math.abs(cf.amount) > 1e-12)
    .sort((a, b) => a.date.localeCompare(b.date));

  if (merged.length < 2) return typedNull("undefined_metric");
  const hasPos = merged.some((c) => c.amount > 0);
  const hasNeg = merged.some((c) => c.amount < 0);
  if (!hasPos || !hasNeg) return typedNull("undefined_metric");

  const spanDays = daysBetweenUtc(merged[0].date, merged[merged.length - 1].date);
  if (!Number.isFinite(spanDays) || spanDays < 365) {
    return typedNull("short_history", "XIRR requires ≥ 365 days");
  }

  let ratePct = null;
  if (financeEngine && typeof financeEngine.calcXirr === "function") {
    ratePct = financeEngine.calcXirr(merged);
  }
  if (ratePct === null || !Number.isFinite(ratePct) || ratePct <= -99.9) {
    return typedNull("undefined_metric", "XIRR did not converge");
  }

  // Independent residual verification
  const r = ratePct / 100;
  const scale = merged.reduce((s, c) => s + Math.abs(c.amount), 0);
  let npv = 0;
  for (const cf of merged) {
    const t = daysBetweenUtc(merged[0].date, cf.date) / 365;
    npv += cf.amount / Math.pow(1 + r, t);
  }
  if (!Number.isFinite(npv) || Math.abs(npv) > Math.max(1e-4, scale * 1e-5)) {
    return typedNull("undefined_metric", "XIRR residual check failed");
  }

  return { value: ratePct, reason: null, detail: null };
}

/**
 * Validate portfolio holdings strictly (before calling simulation).
 */
export function validatePortfolioHoldings(holdings, byCode = null) {
  if (!Array.isArray(holdings) || !holdings.length) {
    return { ok: false, reason: "invalid_input", detail: "No holdings added", positiveHoldings: [], totalBps: 0 };
  }
  if (holdings.length > MAX_HOLDINGS_PER_PORTFOLIO) {
    return { ok: false, reason: "invalid_input", detail: `Exceeds ${MAX_HOLDINGS_PER_PORTFOLIO} fund limit`, positiveHoldings: [], totalBps: 0 };
  }
  const seen = new Set();
  let totalBps = 0;
  const positiveHoldings = [];
  for (const h of holdings) {
    const code = String(h?.code || "").trim();
    if (!code) {
      return { ok: false, reason: "invalid_input", detail: "Missing fund code", positiveHoldings: [], totalBps: 0 };
    }
    if (seen.has(code)) {
      return { ok: false, reason: "invalid_input", detail: `Duplicate fund ${code}`, positiveHoldings: [], totalBps: 0 };
    }
    seen.add(code);
    const bps = h.weightBps;
    if (!Number.isInteger(bps) || bps < 0 || bps > TOTAL_WEIGHT_BPS) {
      return { ok: false, reason: "invalid_input", detail: `Invalid weight for ${code}`, positiveHoldings: [], totalBps: 0 };
    }
    if (byCode) {
      const f = byCode[code];
      if (!f) {
        return { ok: false, reason: "invalid_input", detail: `Unknown code ${code}`, positiveHoldings: [], totalBps: 0 };
      }
      if (bps > 0) {
        if (f.plan !== "Direct" && f.plan !== "Regular") {
          return { ok: false, reason: "flagged_series", detail: `${code} has unknown plan`, positiveHoldings: [], totalBps: 0 };
        }
        if (f.opt !== "Growth") {
          return { ok: false, reason: "ineligible_option", detail: `${code} is ${f.opt}`, positiveHoldings: [], totalBps: 0 };
        }
        if (f.status !== "Active" || f.seg || f.anom) {
          return { ok: false, reason: "flagged_series", detail: `${code} is flagged or inactive`, positiveHoldings: [], totalBps: 0 };
        }
      }
    }
    totalBps += bps;
    if (bps > 0) positiveHoldings.push({ code, weightBps: bps, weightFrac: bps / TOTAL_WEIGHT_BPS });
  }
  if (!positiveHoldings.length) {
    return { ok: false, reason: "invalid_input", detail: "All holdings have 0% weight", positiveHoldings: [], totalBps };
  }
  if (totalBps !== TOTAL_WEIGHT_BPS) {
    const diff = ((TOTAL_WEIGHT_BPS - totalBps) / 100).toFixed(2);
    const msg = totalBps < TOTAL_WEIGHT_BPS ? `${diff}% unassigned` : `${Math.abs(Number(diff)).toFixed(2)}% over 100%`;
    return { ok: false, reason: "invalid_input", detail: msg, positiveHoldings, totalBps };
  }
  return { ok: true, reason: null, detail: null, positiveHoldings, totalBps };
}

export function validateAmounts(mode, lumpRupees, monthlyRupees, stepPct) {
  if (!VALID_MODES.includes(mode)) {
    return { ok: false, detail: `Unsupported mode: ${mode}` };
  }
  if (mode === "lumpsum" || mode === "lumpsum_sip") {
    if (typeof lumpRupees !== "number" || !Number.isFinite(lumpRupees) || lumpRupees < MIN_AMOUNT_RUPEES || lumpRupees > MAX_AMOUNT_RUPEES) {
      return { ok: false, detail: `Lump sum must be between ₹${MIN_AMOUNT_RUPEES} and ₹100 Cr` };
    }
  }
  if (mode === "sip" || mode === "stepup" || mode === "lumpsum_sip") {
    if (typeof monthlyRupees !== "number" || !Number.isFinite(monthlyRupees) || monthlyRupees < MIN_AMOUNT_RUPEES || monthlyRupees > MAX_AMOUNT_RUPEES) {
      return { ok: false, detail: `Monthly SIP must be between ₹${MIN_AMOUNT_RUPEES} and ₹100 Cr` };
    }
  }
  if (mode === "stepup" || mode === "lumpsum_sip") {
    if (typeof stepPct !== "number" || !Number.isFinite(stepPct) || stepPct < 0 || stepPct > MAX_STEP_PCT) {
      return { ok: false, detail: `Step-up must be between 0% and ${MAX_STEP_PCT}%` };
    }
  }
  return { ok: true, detail: null };
}

/**
 * Pure strict simulation of a portfolio or single fund across [startIdx..endIdx].
 * Guards every requirement in plans/v1/03-calculations.md:
 * - No dropped holdings
 * - Exact 10,000 bps total
 * - No clipped ranges
 * - No gap carry-forward
 * - No substituted RF rate
 */
export function simulateStrict({
  holdings,
  seriesMap,
  meta,
  byCode = null,
  startIdx,
  endIdx,
  mode = "lumpsum",
  lumpRupees = 100000,
  monthlyRupees = 10000,
  stepPct = 0,
  rebalance = "annual",
  benchAlignedValues = null,
  suppressBenchRelative = false,
  financeEngine = null,
  skipExtras = false
}) {
  const hv = validatePortfolioHoldings(holdings, byCode);
  if (!hv.ok) return { ok: false, reason: hv.reason, detail: hv.detail };

  const effectiveStepPct = (mode === "stepup" || mode === "lumpsum_sip") ? Number(stepPct || 0) : 0;
  const av = validateAmounts(mode, Number(lumpRupees), Number(monthlyRupees), effectiveStepPct);
  if (!av.ok) return { ok: false, reason: "invalid_input", detail: av.detail };

  if (!VALID_REBALANCE.includes(rebalance)) {
    return { ok: false, reason: "invalid_input", detail: `Invalid rebalance policy: ${rebalance}` };
  }

  const { months, month_end_dates: endDates, rf_annual_pct: rfAnnualPct } = meta;
  if (!Number.isInteger(startIdx) || !Number.isInteger(endIdx) || startIdx < 0 || endIdx >= months.length || startIdx >= endIdx) {
    return { ok: false, reason: "short_history", detail: `Axis spans ${months[0]}–${months[months.length - 1]}` };
  }

  const pos = hv.positiveHoldings;
  const span = endIdx - startIdx + 1;
  const navMatrix = new Array(pos.length);

  // Strict coverage verification for EVERY positive-weight holding
  for (let k = 0; k < pos.length; k++) {
    const code = pos[k].code;
    const ser = seriesMap?.[code];
    const sliced = sliceStrictSeries(ser, startIdx, endIdx, months);
    if (!sliced.ok) {
      const label = byCode?.[code] ? `${code} (${byCode[code].name})` : code;
      return {
        ok: false,
        reason: sliced.reason,
        detail: sliced.detail ? `${label}: ${sliced.detail}` : label,
        limitingCode: code,
        missingMonth: sliced.missingMonth
      };
    }
    navMatrix[k] = sliced.values;
  }

  const units = new Array(pos.length).fill(0);
  const stratUnits = new Array(pos.length);
  for (let k = 0; k < pos.length; k++) {
    stratUnits[k] = (100 * pos[k].weightFrac) / navMatrix[k][0];
  }

  const values = new Array(span);
  const invested = new Array(span);
  const strategyIndex = new Array(span);
  const monthsOut = new Array(span);
  const datesOut = new Array(span);
  const cashflows = [];
  let totalInvested = 0;

  for (let p = 0; p < span; p++) {
    const g = startIdx + p;
    const mIso = months[g];
    const dIso = endDates[g];
    monthsOut[p] = mIso;
    datesOut[p] = dIso;

    // External contribution at this month (always zero at terminal month E)
    let contrib = 0;
    if (mode === "lumpsum") {
      if (p === 0) contrib = Number(lumpRupees);
    } else if (mode === "sip") {
      if (p < span - 1) contrib = Number(monthlyRupees);
    } else if (mode === "stepup") {
      if (p < span - 1) {
        contrib = Number(monthlyRupees) * Math.pow(1 + effectiveStepPct / 100, Math.floor(p / 12));
      }
    } else if (mode === "lumpsum_sip") {
      if (p === 0) contrib += Number(lumpRupees);
      if (p < span - 1) {
        contrib += Number(monthlyRupees) * Math.pow(1 + effectiveStepPct / 100, Math.floor(p / 12));
      }
    }

    if (contrib > 0) {
      for (let k = 0; k < pos.length; k++) {
        units[k] += (contrib * pos[k].weightFrac) / navMatrix[k][p];
      }
      totalInvested += contrib;
      cashflows.push({ date: dIso, amount: -contrib });
    }

    let portVal = 0;
    let stratVal = 0;
    for (let k = 0; k < pos.length; k++) {
      portVal += units[k] * navMatrix[k][p];
      stratVal += stratUnits[k] * navMatrix[k][p];
    }
    if (!Number.isFinite(portVal) || !Number.isFinite(stratVal)) {
      return { ok: false, reason: "undefined_metric", detail: "Non-finite simulation value" };
    }
    values[p] = portVal;
    invested[p] = totalInvested;
    strategyIndex[p] = stratVal;

    // Internal calendar-anchored rebalance (never at terminal month E)
    if (p < span - 1 && isRebalanceMonthStrict(mIso, rebalance)) {
      for (let k = 0; k < pos.length; k++) {
        units[k] = (portVal * pos[k].weightFrac) / navMatrix[k][p];
        stratUnits[k] = (stratVal * pos[k].weightFrac) / navMatrix[k][p];
      }
    }
  }

  const startDate = datesOut[0];
  const endDate = datesOut[span - 1];
  const endValue = values[span - 1];
  const gain = endValue - totalInvested;
  const absReturn = totalInvested > 0 ? ((endValue / totalInvested) - 1) * 100 : null;
  const totalDays = daysBetweenUtc(startDate, endDate);
  const isSubYear = totalDays < 365;

  cashflows.push({ date: endDate, amount: endValue });

  const cagr = (mode === "lumpsum" && !isSubYear)
    ? ((Math.pow(endValue / totalInvested, 365 / totalDays) - 1) * 100)
    : null;
  const xirrRes = (mode === "lumpsum")
    ? (cagr !== null ? { value: cagr, reason: null, detail: null } : typedNull("short_history", "CAGR/XIRR requires ≥ 365 days"))
    : calcXirrStrict(cashflows, financeEngine);

  // Strategy index CAGR (always useful for allocation comparisons regardless of flow mode)
  const strategyCagr = !isSubYear
    ? ((Math.pow(strategyIndex[span - 1] / strategyIndex[0], 365 / totalDays) - 1) * 100)
    : null;

  const moRets = computeMonthlyReturns(strategyIndex);
  const rfMoRets = rfAnnualPctToMonthlyDecimal(rfAnnualPct, startIdx, endIdx);
  const benchMoRets = (Array.isArray(benchAlignedValues) && benchAlignedValues.length === span)
    ? computeMonthlyReturns(benchAlignedValues)
    : null;

  const risk = computeRiskMetricsStrict(moRets, rfMoRets, benchMoRets, suppressBenchRelative);
  const dd = computeDrawdownEpisodes(strategyIndex, monthsOut, datesOut);

  let worstMonth = null;
  let bestMonth = null;
  let worstMonthLabel = null;
  let bestMonthLabel = null;
  if (moRets && moRets.length) {
    for (let i = 0; i < moRets.length; i++) {
      const pct = moRets[i] * 100;
      if (worstMonth === null || pct < worstMonth) {
        worstMonth = pct;
        worstMonthLabel = monthsOut[i + 1];
      }
      if (bestMonth === null || pct > bestMonth) {
        bestMonth = pct;
        bestMonthLabel = monthsOut[i + 1];
      }
    }
  }

  let calendarReturns = null;
  if (!skipExtras) {
    calendarReturns = computeCalendarYearReturns(strategyIndex, monthsOut, span - 1);
  }

  return {
    ok: true,
    reason: null,
    detail: null,
    mode,
    rebalance,
    startIdx,
    endIdx,
    startMonth: monthsOut[0],
    endMonth: monthsOut[span - 1],
    startDate,
    endDate,
    totalDays,
    years: totalDays / 365,
    isSubYear,
    months: monthsOut,
    dates: datesOut,
    values,
    invested,
    strategyIndex,
    monthlyReturns: moRets,
    totalInvested,
    endValue,
    gain,
    absReturn,
    cagr,
    xirr: xirrRes.value,
    xirrReason: xirrRes.reason,
    strategyCagr,
    vol: risk.vol,
    sharpe: risk.sharpe,
    sortino: risk.sortino,
    beta: risk.beta,
    alpha: risk.alpha,
    upCapture: risk.upCapture,
    downCapture: risk.downCapture,
    rfComplete: risk.rfComplete,
    drawdownSeries: dd.series,
    maxDrawdown: dd.maxDrawdown,
    maxDrawdownEpisode: dd.maxEpisode,
    currentDrawdown: dd.currentDrawdown,
    isRecovered: dd.isRecovered,
    ongoingRecoveryMonths: dd.ongoingRecoveryMonths,
    longestCompletedMonths: dd.longestCompletedMonths,
    longestRecoveryMonths: dd.longestRecoveryMonths,
    drawdownEpisodes: dd.episodes,
    worstMonth,
    worstMonthLabel,
    bestMonth,
    bestMonthLabel,
    calendarReturns,
    cashflows
  };
}

/**
 * Pure strategy-index path over [startIdx..endIdx] (fast, used for rolling sweeps and event tests).
 */
export function simulateStrategyPath({ holdings, seriesMap, months, startIdx, endIdx, rebalance = "annual" }) {
  const pos = holdings.filter((h) => h.weightBps > 0);
  if (!pos.length) return { ok: false, reason: "invalid_input", detail: "No positive holdings" };
  const span = endIdx - startIdx + 1;
  const navMatrix = new Array(pos.length);
  for (let k = 0; k < pos.length; k++) {
    const chk = checkContinuousWindow(seriesMap?.[pos[k].code], startIdx, endIdx, months);
    if (!chk.ok) return { ok: false, reason: chk.reason, detail: chk.detail, limitingCode: pos[k].code };
    const arr = new Array(span);
    const ser = seriesMap[pos[k].code];
    for (let p = 0; p < span; p++) arr[p] = ser.v[startIdx + p - ser.s];
    navMatrix[k] = arr;
  }
  const units = pos.map((h, k) => (100 * (h.weightBps / TOTAL_WEIGHT_BPS)) / navMatrix[k][0]);
  const out = new Array(span);
  for (let p = 0; p < span; p++) {
    let val = 0;
    for (let k = 0; k < pos.length; k++) val += units[k] * navMatrix[k][p];
    out[p] = val;
    if (p < span - 1 && isRebalanceMonthStrict(months[startIdx + p], rebalance)) {
      for (let k = 0; k < pos.length; k++) {
        units[k] = (val * (pos[k].weightBps / TOTAL_WEIGHT_BPS)) / navMatrix[k][p];
      }
    }
  }
  return { ok: true, values: out, reason: null, detail: null };
}

/**
 * Rolling strategy CAGR sweep restarting target weights at EVERY candidate start month S.
 */
export function simulateRollingStrategy({ holdings, seriesMap, meta, winMonths, endIdx, rebalance = "annual", benchAligned = null }) {
  const { months, month_end_dates: endDates } = meta;
  const E = Number.isInteger(endIdx) ? endIdx : months.length - 1;
  const pts = [];
  const vals = [];
  let minPt = null, maxPt = null;
  let posCount = 0, negCount = 0;
  let beatCount = 0, tieCount = 0, beatEligible = 0;

  // Single-fund fast path
  const pos = holdings.filter((h) => h.weightBps > 0);
  if (pos.length === 1) {
    const ser = seriesMap?.[pos[0].code];
    const aligned = new Array(E + 1).fill(null);
    if (ser && Array.isArray(ser.v)) {
      for (let g = 0; g <= E; g++) {
        const idx = g - ser.s;
        if (idx >= 0 && idx < ser.v.length && ser.v[idx] > 0) aligned[g] = ser.v[idx];
      }
    }
    return computeRollingCagr(aligned, months.slice(0, E + 1), endDates.slice(0, E + 1), winMonths, benchAligned);
  }

  for (let e = winMonths; e <= E; e++) {
    const s = e - winMonths;
    const sp = simulateStrategyPath({ holdings, seriesMap, months, startIdx: s, endIdx: e, rebalance });
    if (!sp.ok) continue;
    const days = daysBetweenUtc(endDates[s], endDates[e]);
    if (!Number.isFinite(days) || days < 365) continue;
    const cagr = (Math.pow(sp.values[sp.values.length - 1] / sp.values[0], 365 / days) - 1) * 100;
    if (!Number.isFinite(cagr)) continue;

    let benchCagr = null;
    if (Array.isArray(benchAligned) && benchAligned.length > e) {
      let bOk = true;
      for (let k = s; k <= e; k++) {
        if (typeof benchAligned[k] !== "number" || !Number.isFinite(benchAligned[k]) || benchAligned[k] <= 0) {
          bOk = false;
          break;
        }
      }
      if (bOk) {
        benchCagr = (Math.pow(benchAligned[e] / benchAligned[s], 365 / days) - 1) * 100;
        if (Number.isFinite(benchCagr)) {
          beatEligible++;
          if (cagr > benchCagr) beatCount++;
          else if (cagr === benchCagr) tieCount++;
        } else {
          benchCagr = null;
        }
      }
    }
    const pt = { startMonth: months[s], endMonth: months[e], startDate: endDates[s], endDate: endDates[e], value: cagr, benchValue: benchCagr };
    pts.push(pt);
    vals.push(cagr);
    if (cagr > 0) posCount++;
    if (cagr < 0) negCount++;
    if (!minPt || cagr < minPt.value) minPt = pt;
    if (!maxPt || cagr > maxPt.value) maxPt = pt;
  }

  const count = pts.length;
  if (!count) {
    return {
      winMonths, pts: [], count: 0, possible: Math.max(0, E - winMonths + 1),
      mean: null, median: null, min: null, max: null, minRange: null, maxRange: null,
      p10: null, q1: null, q3: null, p90: null,
      posCount: 0, posPct: null, negCount: 0, negPct: null,
      beatCount: 0, tieCount: 0, beatEligible: 0, beatPct: null,
      firstEndMonth: null, lastEndMonth: null, singleWindow: false
    };
  }
  const sorted = vals.slice().sort((a, b) => a - b);
  const q = (p) => {
    const idx = (sorted.length - 1) * p;
    const lo = Math.floor(idx), hi = Math.ceil(idx);
    return lo === hi ? sorted[lo] : sorted[lo] * (1 - (idx - lo)) + sorted[hi] * (idx - lo);
  };
  return {
    winMonths,
    pts,
    count,
    possible: Math.max(0, E - winMonths + 1),
    mean: vals.reduce((a, b) => a + b, 0) / count,
    median: q(0.5),
    min: minPt.value,
    max: maxPt.value,
    minRange: { startMonth: minPt.startMonth, endMonth: minPt.endMonth },
    maxRange: { startMonth: maxPt.startMonth, endMonth: maxPt.endMonth },
    p10: q(0.1),
    q1: q(0.25),
    q3: q(0.75),
    p90: q(0.9),
    posCount,
    posPct: (posCount / count) * 100,
    negCount,
    negPct: (negCount / count) * 100,
    beatCount,
    tieCount,
    beatEligible,
    beatPct: beatEligible > 0 ? (beatCount / beatEligible) * 100 : null,
    firstEndMonth: pts[0].endMonth,
    lastEndMonth: pts[count - 1].endMonth,
    singleWindow: count === 1
  };
}

/**
 * Interval XIRR: opening post-contribution balance as initial outflow, later contributions
 * through interval end, and closing post-contribution balance as final inflow.
 */
export function calcIntervalXirr(openingBalance, openingDate, laterContributions, closingBalance, closingDate, financeEngine) {
  const flows = [{ date: openingDate, amount: -Math.abs(openingBalance) }];
  for (const c of laterContributions) {
    if (c.amount > 0) flows.push({ date: c.date, amount: -c.amount });
  }
  flows.push({ date: closingDate, amount: Math.abs(closingBalance) });
  return calcXirrStrict(flows, financeEngine);
}

/**
 * Build aligned array for a named reference (handles nifty50_spliced safely without carry-forward).
 */
export function buildAlignedReferenceSeries(refId, meta, seriesMap) {
  if (!refId || refId === "none") return null;
  const standins = meta?.benchmark_standins || {};
  const def = standins[refId];
  if (!def) return null;
  const total = meta.months.length;
  const out = new Array(total).fill(null);

  if (refId === "nifty50_spliced" && def.series && Array.isArray(def.series.v)) {
    const s = def.series.s || 0;
    for (let i = 0; i < def.series.v.length; i++) {
      const v = def.series.v[i];
      if (s + i < total && typeof v === "number" && Number.isFinite(v) && v > 0) {
        out[s + i] = v;
      }
    }
    return { id: refId, code: null, isLinked: true, isProxy: true, values: out };
  }
  const code = def.code;
  const ser = seriesMap?.[code];
  if (!ser || !Array.isArray(ser.v)) return null;
  for (let i = 0; i < ser.v.length; i++) {
    const v = ser.v[i];
    if (ser.s + i < total && typeof v === "number" && Number.isFinite(v) && v > 0) {
      out[ser.s + i] = v;
    }
  }
  return { id: refId, code, isLinked: false, isProxy: true, values: out };
}
