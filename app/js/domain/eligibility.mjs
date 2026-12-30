/* Eligibility predicates, missing-data vocabulary, and strict series accessors. */

export const MISSING_REASONS = {
  loading: "Loading data",
  fetch_failed: "Could not load required file",
  not_disclosed: "Not disclosed in this release",
  no_completed_month: "No completed month-end NAV yet",
  short_history: "Insufficient continuous history for this period",
  missing_month: "Missing month-end observation inside this period",
  ineligible_option: "Performance comparison unavailable for non-Growth option",
  flagged_series: "Excluded due to segregated, anomaly, inactive, or unknown-plan flag",
  invalid_input: "Invalid input parameter",
  undefined_metric: "Undefined for this return series"
};

export function typedNull(reason, detail = null) {
  return { value: null, reason, detail };
}

export function typedValue(value, meta = null) {
  if (value === null || value === undefined || (typeof value === "number" && !Number.isFinite(value))) {
    return typedNull("not_disclosed");
  }
  return meta ? { value, reason: null, detail: null, ...meta } : { value, reason: null, detail: null };
}

export function explainReason(reason, detail = null) {
  const base = MISSING_REASONS[reason] || "Unavailable";
  return detail ? `${base} (${detail})` : base;
}

/**
 * Exact default universe defined in plans/v1/01-data.md.
 * Current snapshot yields 1,897 plan codes.
 */
export function inDefaultCohort(f) {
  return !!f && f.status === "Active" && f.plan === "Direct" && f.opt === "Growth" && !f.seg && !f.anom;
}

export function isCohortEligible(f, plan = "Direct") {
  return !!f && f.status === "Active" && f.plan === plan && f.opt === "Growth" && !f.seg && !f.anom;
}

export function isPerformanceEligible(f) {
  if (!f) return { ok: false, reason: "invalid_input", detail: "Missing fund" };
  if (f.plan !== "Direct" && f.plan !== "Regular") {
    return { ok: false, reason: "flagged_series", detail: `Plan: ${f.plan}` };
  }
  if (f.opt !== "Growth") {
    return { ok: false, reason: "ineligible_option", detail: `Option: ${f.opt}` };
  }
  if (f.status !== "Active") {
    return { ok: false, reason: "flagged_series", detail: `Status: ${f.status}` };
  }
  if (f.seg) {
    return { ok: false, reason: "flagged_series", detail: "Segregated portfolio" };
  }
  if (f.anom) {
    return { ok: false, reason: "flagged_series", detail: "NAV anomaly flagged" };
  }
  return { ok: true, reason: null, detail: null };
}

export function isOverseasFoF(f) {
  if (!f || !f.cat) return false;
  const c = f.cat.toLowerCase();
  return c === "fof overseas" || c === "fund of funds investing overseas";
}

export function isGoldCommodity(f) {
  if (!f || f.grp !== "Commodities") return false;
  return /\bgold\b/i.test(f.name || "");
}

export function isDebtOrCommodityGroup(grp) {
  return grp === "Debt" || grp === "Commodities";
}

export function isEtfInferred(f) {
  if (!f) return false;
  return /\betf\b|exchange traded fund/i.test(`${f.cat || ""} ${f.name || ""}`);
}

/**
 * Strict monthly NAV lookup: returns positive finite number or null. Never carries forward.
 */
export function getStrictNav(series, globalMonthIdx) {
  if (!series || !Array.isArray(series.v)) return null;
  const pos = globalMonthIdx - series.s;
  if (pos < 0 || pos >= series.v.length) return null;
  const v = series.v[pos];
  return typeof v === "number" && Number.isFinite(v) && v > 0 ? v : null;
}

/**
 * Analyze a series over the completed axis without altering it.
 */
export function inspectSeries(series, months) {
  if (!series || !Array.isArray(series.v) || !series.v.length) {
    return {
      hasSeries: false,
      startIdx: null,
      endIdx: null,
      startMonth: null,
      endMonth: null,
      validCount: 0,
      gapMonths: [],
      hasInternalGap: false
    };
  }
  let startIdx = null;
  let endIdx = null;
  let validCount = 0;
  for (let i = 0; i < series.v.length; i++) {
    const v = series.v[i];
    if (typeof v === "number" && Number.isFinite(v) && v > 0) {
      const g = series.s + i;
      if (startIdx === null) startIdx = g;
      endIdx = g;
      validCount++;
    }
  }
  if (startIdx === null) {
    return {
      hasSeries: false,
      startIdx: null,
      endIdx: null,
      startMonth: null,
      endMonth: null,
      validCount: 0,
      gapMonths: [],
      hasInternalGap: false
    };
  }
  const gapMonths = [];
  for (let g = startIdx; g <= endIdx; g++) {
    if (getStrictNav(series, g) === null) {
      gapMonths.push(months[g] || String(g));
    }
  }
  return {
    hasSeries: true,
    startIdx,
    endIdx,
    startMonth: months[startIdx] || null,
    endMonth: months[endIdx] || null,
    validCount,
    gapMonths,
    hasInternalGap: gapMonths.length > 0
  };
}

/**
 * Check exact continuous positive observations across [startIdx..endIdx] inclusive.
 * Returns { ok, missingMonth, reason, detail }.
 */
export function checkContinuousWindow(series, startIdx, endIdx, months) {
  if (!series || !Array.isArray(series.v) || !series.v.length) {
    return { ok: false, reason: "no_completed_month", detail: null, missingMonth: null };
  }
  if (!Number.isInteger(startIdx) || !Number.isInteger(endIdx) || startIdx < 0 || endIdx >= months.length || startIdx > endIdx) {
    return { ok: false, reason: "short_history", detail: `Requires ${months[0]} or earlier`, missingMonth: null };
  }
  const info = inspectSeries(series, months);
  if (!info.hasSeries) {
    return { ok: false, reason: "no_completed_month", detail: null, missingMonth: null };
  }
  if (info.startIdx > startIdx) {
    return { ok: false, reason: "short_history", detail: `Starts ${months[info.startIdx]}`, missingMonth: months[startIdx] };
  }
  if (info.endIdx < endIdx) {
    return { ok: false, reason: "missing_month", detail: `Ends ${months[info.endIdx]}`, missingMonth: months[endIdx] };
  }
  for (let g = startIdx; g <= endIdx; g++) {
    if (getStrictNav(series, g) === null) {
      return { ok: false, reason: "missing_month", detail: months[g], missingMonth: months[g] };
    }
  }
  return { ok: true, reason: null, detail: null, missingMonth: null };
}

/**
 * Extract strict values array over [startIdx..endIdx], or return typed failure on first gap.
 */
export function sliceStrictSeries(series, startIdx, endIdx, months) {
  const chk = checkContinuousWindow(series, startIdx, endIdx, months);
  if (!chk.ok) return { ok: false, values: null, ...chk };
  const values = new Array(endIdx - startIdx + 1);
  for (let g = startIdx; g <= endIdx; g++) {
    values[g - startIdx] = getStrictNav(series, g);
  }
  return { ok: true, values, reason: null, detail: null };
}

/**
 * Find the latest common contiguous suffix of valid observations across codes,
 * ending at or before maxEndIdx.
 */
export function findCommonContiguousSuffix(codes, seriesMap, months, maxEndIdx = months.length - 1) {
  if (!Array.isArray(codes) || !codes.length) {
    return { ok: false, reason: "invalid_input", startIdx: null, endIdx: null };
  }
  let jointEnd = maxEndIdx;
  let limitingEndCode = null;
  for (const code of codes) {
    const ser = seriesMap[code];
    if (!ser) {
      return { ok: false, reason: "no_completed_month", detail: code, limitingCode: code, startIdx: null, endIdx: null };
    }
    const info = inspectSeries(ser, months);
    if (!info.hasSeries) {
      return { ok: false, reason: "no_completed_month", detail: code, limitingCode: code, startIdx: null, endIdx: null };
    }
    if (info.endIdx < jointEnd) {
      jointEnd = info.endIdx;
      limitingEndCode = code;
    }
  }
  if (jointEnd < 1) {
    return { ok: false, reason: "short_history", detail: limitingEndCode, startIdx: null, endIdx: null };
  }
  let startIdx = jointEnd;
  let limitingStartCode = null;
  for (let g = jointEnd; g >= 0; g--) {
    let allOk = true;
    let culprit = null;
    for (const code of codes) {
      if (getStrictNav(seriesMap[code], g) === null) {
        allOk = false;
        culprit = code;
        break;
      }
    }
    if (!allOk) {
      limitingStartCode = culprit;
      break;
    }
    startIdx = g;
  }
  if (startIdx >= jointEnd) {
    return {
      ok: false,
      reason: "short_history",
      detail: limitingStartCode || limitingEndCode,
      limitingCode: limitingStartCode || limitingEndCode,
      startIdx: null,
      endIdx: null
    };
  }
  return {
    ok: true,
    startIdx,
    endIdx: jointEnd,
    startMonth: months[startIdx],
    endMonth: months[jointEnd],
    monthsCount: jointEnd - startIdx + 1,
    intervals: jointEnd - startIdx,
    limitingStartCode,
    limitingEndCode,
    excludedTailMonths: maxEndIdx - jointEnd
  };
}

/**
 * Validate http/https external URL only.
 */
export function safeHttpUrl(raw) {
  if (!raw || typeof raw !== "string") return "";
  const trimmed = raw.trim();
  if (!trimmed) return "";
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : "";
  } catch {
    return "";
  }
}

/**
 * Pre-2013 Direct plan lineage caveat (Direct plans formally launched Jan 2013).
 */
export function hasPre2013DirectLineageCaveat(fund, startMonth) {
  return !!fund && fund.plan === "Direct" && typeof startMonth === "string" && startMonth < "2013-01";
}
