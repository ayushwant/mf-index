/* Strict completed-month risk, drawdown episode, correlation, rolling, calendar, and crash statistics. */

import { daysBetweenUtc, buildCalendarYearPeriods } from "./dates.mjs";
import { typedNull } from "./eligibility.mjs";
import { median, quantile } from "./cohorts.mjs";

export function sampleMean(arr) {
  if (!arr || !arr.length) return null;
  let s = 0;
  for (let i = 0; i < arr.length; i++) s += arr[i];
  return s / arr.length;
}

export function sampleStd(arr, meanVal) {
  const n = arr ? arr.length : 0;
  if (n < 2) return null;
  const m = meanVal !== undefined ? meanVal : sampleMean(arr);
  let s = 0;
  for (let i = 0; i < n; i++) {
    const d = arr[i] - m;
    s += d * d;
  }
  return Math.sqrt(s / (n - 1));
}

/**
 * Adjacent decimal monthly returns for a strict contiguous value array.
 * Returns null if any value is non-finite or non-positive.
 */
export function computeMonthlyReturns(values) {
  if (!Array.isArray(values) || values.length < 2) return [];
  const out = new Array(values.length - 1);
  for (let i = 1; i < values.length; i++) {
    const prev = values[i - 1];
    const cur = values[i];
    if (!Number.isFinite(prev) || !Number.isFinite(cur) || prev <= 0 || cur <= 0) {
      return null;
    }
    out[i - 1] = cur / prev - 1;
  }
  return out;
}

/**
 * Convert annual % RF array aligned with month indices to decimal monthly RF returns.
 * Returns null for missing/invalid entries (no silent constant substitution).
 */
export function rfAnnualPctToMonthlyDecimal(rfAnnualPct, startIdx, endIdx) {
  const out = new Array(endIdx - startIdx);
  for (let g = startIdx + 1; g <= endIdx; g++) {
    const ann = rfAnnualPct ? rfAnnualPct[g] : null;
    if (typeof ann !== "number" || !Number.isFinite(ann)) {
      out[g - startIdx - 1] = null;
    } else {
      out[g - startIdx - 1] = Math.pow(1 + ann / 100, 1 / 12) - 1;
    }
  }
  return out;
}

/**
 * Strict risk ratios matching plans/v1/03-calculations.md section 4.
 * - Requires >= 12 returns (and caller ensures exact window length for 3Y = 36).
 * - Suppresses Sharpe/Sortino/Beta/Alpha if any required RF value is null (keeps volatility).
 */
export function computeRiskMetricsStrict(moRets, rfMoRets, benchMoRets = null, suppressBenchRelative = false) {
  const n = moRets ? moRets.length : 0;
  if (!moRets || n < 12) {
    return {
      n,
      vol: null,
      sharpe: null,
      sortino: null,
      beta: null,
      alpha: null,
      upCapture: null,
      downCapture: null,
      rfComplete: false,
      reason: "short_history"
    };
  }
  const meanR = sampleMean(moRets);
  const stdR = sampleStd(moRets, meanR);
  const vol = stdR !== null ? stdR * Math.sqrt(12) * 100 : null;

  const rfComplete = Array.isArray(rfMoRets)
    && rfMoRets.length === n
    && rfMoRets.every((v) => typeof v === "number" && Number.isFinite(v));

  let sharpe = null;
  let sortino = null;
  let beta = null;
  let alpha = null;
  let upCapture = null;
  let downCapture = null;

  if (rfComplete) {
    const ex = new Array(n);
    let sumDnSq = 0;
    for (let i = 0; i < n; i++) {
      const e = moRets[i] - rfMoRets[i];
      ex[i] = e;
      if (e < 0) sumDnSq += e * e;
    }
    const meanEx = sampleMean(ex);
    const stdEx = sampleStd(ex, meanEx);
    sharpe = stdEx !== null && stdEx > 1e-12 ? (meanEx * 12) / (stdEx * Math.sqrt(12)) : null;

    const dnDev = Math.sqrt(sumDnSq / n);
    sortino = dnDev > 1e-12 ? (meanEx * 12) / (dnDev * Math.sqrt(12)) : null;

    if (!suppressBenchRelative && Array.isArray(benchMoRets) && benchMoRets.length === n
        && benchMoRets.every((v) => typeof v === "number" && Number.isFinite(v))) {
      const bEx = new Array(n);
      for (let i = 0; i < n; i++) bEx[i] = benchMoRets[i] - rfMoRets[i];
      const meanBEx = sampleMean(bEx);
      let cov = 0;
      let varB = 0;
      for (let i = 0; i < n; i++) {
        cov += (ex[i] - meanEx) * (bEx[i] - meanBEx);
        varB += (bEx[i] - meanBEx) * (bEx[i] - meanBEx);
      }
      cov /= (n - 1);
      varB /= (n - 1);
      if (varB > 1e-12) {
        beta = cov / varB;
        alpha = 1200 * (meanEx - beta * meanBEx);
      }
    }
  }

  // Up/down capture do not require RF.
  if (!suppressBenchRelative && Array.isArray(benchMoRets) && benchMoRets.length === n
      && benchMoRets.every((v) => typeof v === "number" && Number.isFinite(v))) {
    let upF = 1, upB = 1, upN = 0;
    let dnF = 1, dnB = 1, dnN = 0;
    for (let i = 0; i < n; i++) {
      if (benchMoRets[i] > 0) {
        upF *= 1 + moRets[i];
        upB *= 1 + benchMoRets[i];
        upN++;
      } else if (benchMoRets[i] < 0) {
        dnF *= 1 + moRets[i];
        dnB *= 1 + benchMoRets[i];
        dnN++;
      }
    }
    if (upN >= 3) {
      const gUpB = Math.pow(upB, 1 / upN) - 1;
      if (Math.abs(gUpB) > 1e-12) {
        upCapture = ((Math.pow(upF, 1 / upN) - 1) / gUpB) * 100;
      }
    }
    if (dnN >= 3) {
      const gDnB = Math.pow(dnB, 1 / dnN) - 1;
      if (Math.abs(gDnB) > 1e-12) {
        downCapture = ((Math.pow(dnF, 1 / dnN) - 1) / gDnB) * 100;
      }
    }
  }

  return {
    n,
    vol,
    sharpe,
    sortino,
    beta,
    alpha,
    upCapture,
    downCapture,
    rfComplete,
    reason: null
  };
}

/**
 * Explicit drawdown series and episode decomposition.
 * Distinguishes monotone rising (0 underwater months), completed episodes,
 * longest completed duration, and ongoing underwater duration.
 */
export function computeDrawdownEpisodes(values, months, dates) {
  if (!Array.isArray(values) || values.length === 0) {
    return {
      series: [],
      maxDrawdown: null,
      maxEpisode: null,
      currentDrawdown: null,
      isRecovered: true,
      ongoingRecoveryMonths: 0,
      longestCompletedMonths: 0,
      longestRecoveryMonths: 0,
      episodes: []
    };
  }
  const n = values.length;
  const series = new Array(n);
  series[0] = 0;

  let peak = values[0];
  let peakIdx = 0;
  let inDrawdown = false;
  let troughVal = values[0];
  let troughIdx = 0;
  let troughDd = 0;
  let maxDd = 0;

  const episodes = [];

  for (let i = 1; i < n; i++) {
    const v = values[i];
    if (v >= peak) {
      if (inDrawdown) {
        episodes.push({
          peakIdx,
          troughIdx,
          recoveryIdx: i,
          peakMonth: months?.[peakIdx] ?? null,
          troughMonth: months?.[troughIdx] ?? null,
          recoveryMonth: months?.[i] ?? null,
          peakDate: dates?.[peakIdx] ?? null,
          troughDate: dates?.[troughIdx] ?? null,
          recoveryDate: dates?.[i] ?? null,
          depthPct: troughDd,
          peakToTroughMonths: troughIdx - peakIdx,
          troughToRecoveryMonths: i - troughIdx,
          peakToRecoveryMonths: i - peakIdx,
          isOngoing: false
        });
        inDrawdown = false;
      }
      peak = v;
      peakIdx = i;
      troughVal = v;
      troughIdx = i;
      troughDd = 0;
      series[i] = 0;
    } else {
      const dd = ((v / peak) - 1) * 100;
      series[i] = dd;
      if (!inDrawdown) {
        inDrawdown = true;
        troughVal = v;
        troughIdx = i;
        troughDd = dd;
      } else if (v < troughVal) {
        troughVal = v;
        troughIdx = i;
        troughDd = dd;
      }
      if (dd < maxDd) maxDd = dd;
    }
  }

  let ongoingMonths = 0;
  if (inDrawdown) {
    ongoingMonths = (n - 1) - peakIdx;
    episodes.push({
      peakIdx,
      troughIdx,
      recoveryIdx: null,
      peakMonth: months?.[peakIdx] ?? null,
      troughMonth: months?.[troughIdx] ?? null,
      recoveryMonth: null,
      peakDate: dates?.[peakIdx] ?? null,
      troughDate: dates?.[troughIdx] ?? null,
      recoveryDate: null,
      depthPct: troughDd,
      peakToTroughMonths: troughIdx - peakIdx,
      troughToRecoveryMonths: null,
      peakToRecoveryMonths: null,
      ongoingMonths,
      isOngoing: true
    });
  }

  let longestCompletedMonths = 0;
  let maxEpisode = null;
  for (const ep of episodes) {
    if (!ep.isOngoing && ep.peakToRecoveryMonths > longestCompletedMonths) {
      longestCompletedMonths = ep.peakToRecoveryMonths;
    }
    if (!maxEpisode || ep.depthPct < maxEpisode.depthPct) {
      maxEpisode = ep;
    }
  }

  return {
    series,
    maxDrawdown: maxDd,
    maxEpisode,
    currentDrawdown: series[n - 1],
    isRecovered: !inDrawdown,
    ongoingRecoveryMonths: ongoingMonths,
    longestCompletedMonths,
    longestRecoveryMonths: Math.max(longestCompletedMonths, ongoingMonths),
    episodes: episodes.sort((a, b) => a.depthPct - b.depthPct)
  };
}

/**
 * Pearson correlation of aligned decimal monthly returns (NOT NAV levels).
 * Requires >= 12 paired finite returns and nonzero variance on both series.
 */
export function computePearsonCorrelation(retA, retB) {
  if (!Array.isArray(retA) || !Array.isArray(retB) || retA.length !== retB.length) {
    return typedNull("invalid_input");
  }
  const n = retA.length;
  if (n < 12) {
    return { ...typedNull("short_history", `${n} months`), n };
  }
  for (let i = 0; i < n; i++) {
    if (!Number.isFinite(retA[i]) || !Number.isFinite(retB[i])) {
      return { ...typedNull("missing_month"), n };
    }
  }
  const mA = sampleMean(retA);
  const mB = sampleMean(retB);
  let num = 0, sA = 0, sB = 0;
  for (let i = 0; i < n; i++) {
    const da = retA[i] - mA;
    const db = retB[i] - mB;
    num += da * db;
    sA += da * da;
    sB += db * db;
  }
  if (sA <= 1e-18 || sB <= 1e-18) {
    return { ...typedNull("undefined_metric", "Zero variance"), n };
  }
  const r = Math.max(-1, Math.min(1, num / Math.sqrt(sA * sB)));
  return { value: r, n, reason: null, detail: null };
}

/**
 * Rolling full-window CAGR stats over a series (supports internal gaps by skipping
 * broken windows without connecting them).
 */
export function computeRollingCagr(values, months, dates, winMonths, benchValues = null) {
  if (!Array.isArray(values) || values.length <= winMonths) {
    return {
      winMonths,
      pts: [],
      count: 0,
      possible: 0,
      mean: null,
      median: null,
      min: null,
      max: null,
      minRange: null,
      maxRange: null,
      p10: null,
      q1: null,
      q3: null,
      p90: null,
      posCount: 0,
      posPct: null,
      negCount: 0,
      negPct: null,
      beatCount: 0,
      tieCount: 0,
      beatEligible: 0,
      beatPct: null,
      firstEndMonth: null,
      lastEndMonth: null,
      singleWindow: false
    };
  }

  const pts = [];
  const vals = [];
  let minPt = null;
  let maxPt = null;
  let posCount = 0;
  let negCount = 0;
  let beatCount = 0;
  let tieCount = 0;
  let beatEligible = 0;
  const possible = values.length - winMonths;

  for (let end = winMonths; end < values.length; end++) {
    const start = end - winMonths;
    let clean = true;
    for (let k = start; k <= end; k++) {
      const v = values[k];
      if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) {
        clean = false;
        break;
      }
    }
    if (!clean) continue;
    const days = daysBetweenUtc(dates[start], dates[end]);
    if (!Number.isFinite(days) || days < 365) continue;
    const cagr = (Math.pow(values[end] / values[start], 365 / days) - 1) * 100;
    if (!Number.isFinite(cagr)) continue;

    let benchCagr = null;
    if (Array.isArray(benchValues) && benchValues.length === values.length) {
      let bClean = true;
      for (let k = start; k <= end; k++) {
        const bv = benchValues[k];
        if (typeof bv !== "number" || !Number.isFinite(bv) || bv <= 0) {
          bClean = false;
          break;
        }
      }
      if (bClean) {
        benchCagr = (Math.pow(benchValues[end] / benchValues[start], 365 / days) - 1) * 100;
        if (Number.isFinite(benchCagr)) {
          beatEligible++;
          if (cagr > benchCagr) beatCount++;
          else if (cagr === benchCagr) tieCount++;
        } else {
          benchCagr = null;
        }
      }
    }

    const pt = {
      startMonth: months[start],
      endMonth: months[end],
      startDate: dates[start],
      endDate: dates[end],
      value: cagr,
      benchValue: benchCagr
    };
    pts.push(pt);
    vals.push(cagr);
    if (cagr > 0) posCount++;
    if (cagr < 0) negCount++;
    if (!minPt || cagr < minPt.value) minPt = pt;
    if (!maxPt || cagr > maxPt.value) maxPt = pt;
  }

  const count = pts.length;
  if (count === 0) {
    return {
      winMonths, pts: [], count: 0, possible,
      mean: null, median: null, min: null, max: null, minRange: null, maxRange: null,
      p10: null, q1: null, q3: null, p90: null,
      posCount: 0, posPct: null, negCount: 0, negPct: null,
      beatCount: 0, tieCount: 0, beatEligible: 0, beatPct: null,
      firstEndMonth: null, lastEndMonth: null, singleWindow: false
    };
  }

  return {
    winMonths,
    pts,
    count,
    possible,
    mean: sampleMean(vals),
    median: median(vals),
    min: minPt.value,
    max: maxPt.value,
    minRange: { startMonth: minPt.startMonth, endMonth: minPt.endMonth },
    maxRange: { startMonth: maxPt.startMonth, endMonth: maxPt.endMonth },
    p10: quantile(vals, 0.1),
    q1: quantile(vals, 0.25),
    q3: quantile(vals, 0.75),
    p90: quantile(vals, 0.9),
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
 * Compute calendar-year returns from a full-length nullable array aligned with `months`.
 * Returns array of { key, year, label, shortLabel, isPartial, startMonth, endMonth, value, monthsBreakdown }.
 */
export function computeCalendarYearReturns(alignedValues, months, endIdx = months.length - 1) {
  const periods = buildCalendarYearPeriods(months, endIdx);
  return periods.map((p) => {
    const v0 = alignedValues[p.startIdx];
    const v1 = alignedValues[p.endIdx];
    let ok = typeof v0 === "number" && Number.isFinite(v0) && v0 > 0
      && typeof v1 === "number" && Number.isFinite(v1) && v1 > 0;
    let missingMonth = null;
    if (ok) {
      for (let g = p.startIdx; g <= p.endIdx; g++) {
        const gv = alignedValues[g];
        if (typeof gv !== "number" || !Number.isFinite(gv) || gv <= 0) {
          ok = false;
          missingMonth = months[g];
          break;
        }
      }
    }
    const monthly = [];
    for (let g = p.startIdx + 1; g <= p.endIdx; g++) {
      const a = alignedValues[g - 1];
      const b = alignedValues[g];
      monthly.push({
        month: months[g],
        value: (typeof a === "number" && a > 0 && typeof b === "number" && b > 0) ? ((b / a) - 1) * 100 : null
      });
    }
    return {
      ...p,
      value: ok ? ((v1 / v0) - 1) * 100 : null,
      reason: ok ? null : (missingMonth ? "missing_month" : "short_history"),
      detail: missingMonth,
      monthly
    };
  });
}

/**
 * Evaluate one calendar stress event window on a no-flow strategy series (rebased to 100 at startMonth).
 * Distinguishes: recovered, unrecovered through cutoff, interrupted history, missing event coverage.
 */
export function evaluateEventWindow(eventDef, getValuesForSpan, months, dates, cutoffEndIdx = months.length - 1) {
  const sIdx = months.indexOf(eventDef.startMonth);
  const eIdx = months.indexOf(eventDef.endMonth);
  if (sIdx < 0 || eIdx < 0 || sIdx >= eIdx || eIdx > cutoffEndIdx) {
    return {
      ...eventDef,
      status: "unavailable",
      reason: "short_history",
      detail: "Event outside release axis",
      eventReturnPct: null,
      minDrawdownPct: null,
      recoveryMonthsFromEnd: null,
      recoveryMonth: null,
      followUp1YPct: null,
      followUp3YPct: null,
      series: null
    };
  }
  const spanResult = getValuesForSpan(sIdx, cutoffEndIdx);
  if (!spanResult || !spanResult.ok) {
    // Retry just [sIdx..eIdx] to still distinguish event coverage vs post-event gap
    const eventOnly = getValuesForSpan(sIdx, eIdx);
    if (!eventOnly || !eventOnly.ok) {
      return {
        ...eventDef,
        status: "unavailable",
        reason: eventOnly?.reason || "short_history",
        detail: eventOnly?.detail || null,
        eventReturnPct: null,
        minDrawdownPct: null,
        recoveryMonthsFromEnd: null,
        recoveryMonth: null,
        followUp1YPct: null,
        followUp3YPct: null,
        series: null
      };
    }
    // Event itself is clean, post-event had a gap
    const vals = eventOnly.values;
    const base = vals[0];
    const endV = vals[vals.length - 1];
    let minDd = 0;
    for (let i = 0; i < vals.length; i++) {
      const chg = ((vals[i] / base) - 1) * 100;
      if (chg < minDd) minDd = chg;
    }
    return {
      ...eventDef,
      status: "interrupted_post_event",
      reason: spanResult?.reason || "missing_month",
      detail: spanResult?.detail || null,
      eventReturnPct: ((endV / base) - 1) * 100,
      minDrawdownPct: minDd,
      recoveryMonthsFromEnd: endV >= base ? 0 : null,
      recoveryMonth: endV >= base ? months[eIdx] : null,
      followUp1YPct: null,
      followUp3YPct: null,
      series: { months: months.slice(sIdx, eIdx + 1), dates: dates.slice(sIdx, eIdx + 1), values: vals }
    };
  }

  const vals = spanResult.values;
  const base = vals[0];
  const eventLen = eIdx - sIdx;
  const eventEndVal = vals[eventLen];
  const eventReturnPct = ((eventEndVal / base) - 1) * 100;

  let minDd = 0;
  let troughOffset = 0;
  let peak = vals[0];
  for (let i = 0; i <= eventLen; i++) {
    if (vals[i] > peak) peak = vals[i];
    const dd = ((vals[i] / peak) - 1) * 100;
    if (dd < minDd) {
      minDd = dd;
      troughOffset = i;
    }
  }

  let recoveryStatus = "at_or_above_start";
  let recoveryMonthsFromEnd = 0;
  let recoveryMonth = months[eIdx];
  if (eventEndVal < base) {
    recoveryStatus = "unrecovered";
    recoveryMonthsFromEnd = null;
    recoveryMonth = null;
    for (let i = eventLen + 1; i < vals.length; i++) {
      if (vals[i] >= base) {
        recoveryStatus = "recovered";
        recoveryMonthsFromEnd = i - eventLen;
        recoveryMonth = months[sIdx + i];
        break;
      }
    }
  }

  const followUp1YPct = (eventLen + 12 < vals.length)
    ? ((vals[eventLen + 12] / eventEndVal) - 1) * 100
    : null;
  const followUp3YPct = (eventLen + 36 < vals.length)
    ? ((vals[eventLen + 36] / eventEndVal) - 1) * 100
    : null;

  return {
    ...eventDef,
    status: recoveryStatus,
    reason: null,
    detail: null,
    eventReturnPct,
    minDrawdownPct: minDd,
    troughMonth: months[sIdx + troughOffset],
    recoveryMonthsFromEnd,
    recoveryMonth,
    followUp1YPct,
    followUp3YPct,
    startDate: dates[sIdx],
    endDate: dates[eIdx],
    series: {
      months: months.slice(sIdx, eIdx + 1),
      dates: dates.slice(sIdx, eIdx + 1),
      values: vals.slice(0, eventLen + 1)
    },
    extendedSeries: {
      months: months.slice(sIdx, Math.min(vals.length, eventLen + 37) + sIdx),
      values: vals.slice(0, Math.min(vals.length, eventLen + 37))
    }
  };
}
