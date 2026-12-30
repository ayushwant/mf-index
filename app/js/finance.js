/* Shared financial calculation engine (UMD: works in Browser & Node v26).
 * Matches scripts/build_models.py formulas identically:
 * - Day-count basis: ACT/365 (`days / 365.0`) for both CAGR and XIRR
 * - Volatility: sample std dev (`ddof = 1`) of monthly returns * sqrt(12) * 100
 * - Sharpe: (mean(r - rf) * 12) / (std(r - rf, ddof=1) * sqrt(12)); null if std <= 1e-12
 * - Sortino: MAR = rf; downside dev = sqrt(sum(min(0, r - rf)^2) / N) * sqrt(12); null if <= 1e-12
 * - Beta/Alpha: excess-return OLS (`r - rf` vs `bench - rf`)
 * - Up/Down Capture: Morningstar geometric per-month return ratio
 * - Rebalancing: Calendar-anchored (Dec annual, Jun/Dec semiannual, Mar/Jun/Sep/Dec quarterly)
 */
(function (root, factory) {
  if (typeof module !== "undefined" && module.exports) {
    module.exports = factory();
  } else {
    root.MF_FINANCE = factory();
  }
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  var MS_PER_DAY = 86400000;

  function parseIsoDateUtc(iso) {
    var parts = String(iso).split("-");
    var y = parseInt(parts[0], 10);
    var m = parseInt(parts[1], 10) - 1;
    var d = parseInt(parts[2] || "1", 10);
    return Date.UTC(y, m, d);
  }

  function daysBetween(startIso, endIso) {
    return Math.round((parseIsoDateUtc(endIso) - parseIsoDateUtc(startIso)) / MS_PER_DAY);
  }

  function calcCagr(startVal, endVal, startIso, endIso) {
    if (!isFinite(startVal) || !isFinite(endVal) || startVal <= 0 || endVal <= 0) return null;
    var days = daysBetween(startIso, endIso);
    if (days <= 0) return null;
    if (days < 365) {
      return ((endVal / startVal) - 1) * 100; // absolute % for < 1Y
    }
    var years = days / 365.0;
    return (Math.pow(endVal / startVal, 1 / years) - 1) * 100;
  }

  function calcXirr(cashflows) {
    // cashflows: [{ date: "YYYY-MM-DD", amount: number }] (- outflow, + inflow)
    if (!Array.isArray(cashflows) || cashflows.length < 2) return null;
    var hasPos = false;
    var hasNeg = false;
    var t0 = parseIsoDateUtc(cashflows[0].date);
    var maxT = t0;
    for (var i = 0; i < cashflows.length; i++) {
      var amt = cashflows[i].amount;
      var t = parseIsoDateUtc(cashflows[i].date);
      if (t < t0) t0 = t;
      if (t > maxT) maxT = t;
      if (amt > 0) hasPos = true;
      if (amt < 0) hasNeg = true;
    }
    if (!hasPos || !hasNeg) return null;

    var times = new Array(cashflows.length);
    var amts = new Array(cashflows.length);
    for (var j = 0; j < cashflows.length; j++) {
      times[j] = (parseIsoDateUtc(cashflows[j].date) - t0) / (MS_PER_DAY * 365.0);
      amts[j] = cashflows[j].amount;
    }

    function npv(rate) {
      if (rate <= -0.999999) return NaN;
      var base = 1 + rate;
      var sum = 0;
      for (var k = 0; k < amts.length; k++) {
        sum += amts[k] / Math.pow(base, times[k]);
      }
      return sum;
    }

    function dnpv(rate) {
      if (rate <= -0.999999) return NaN;
      var base = 1 + rate;
      var sum = 0;
      for (var k = 0; k < amts.length; k++) {
        if (times[k] === 0) continue;
        sum -= (times[k] * amts[k]) / Math.pow(base, times[k] + 1);
      }
      return sum;
    }

    // 1. Try Newton-Raphson with domain guard r > -0.999
    var guess = 0.1;
    for (var it = 0; it < 60; it++) {
      var f = npv(guess);
      if (!isFinite(f)) break;
      if (Math.abs(f) < 1e-8) return guess * 100;
      var df = dnpv(guess);
      if (!isFinite(df) || Math.abs(df) < 1e-12) break;
      var next = guess - f / df;
      if (next <= -0.999) next = (guess - 0.999) / 2;
      if (next > 1000) break;
      if (Math.abs(next - guess) < 1e-9) {
        if (Math.abs(npv(next)) < 1e-5) return next * 100;
        break;
      }
      guess = next;
    }

    // 2. Bracketed bisection fallback (r in (-0.999, up to 1000))
    var lo = -0.999;
    var fLo = npv(lo);
    if (!isFinite(fLo)) return null;
    var hi = 1.0;
    var fHi = npv(hi);
    var brackets = [2, 5, 10, 25, 100, 500, 1000];
    var bIdx = 0;
    while (isFinite(fHi) && fLo * fHi > 0 && bIdx < brackets.length) {
      hi = brackets[bIdx++];
      fHi = npv(hi);
    }
    if (!isFinite(fHi) || fLo * fHi > 0) return null;

    for (var bi = 0; bi < 120; bi++) {
      var mid = (lo + hi) / 2;
      var fMid = npv(mid);
      if (!isFinite(fMid)) return null;
      if (Math.abs(fMid) < 1e-7 || (hi - lo) < 1e-9) {
        return mid * 100;
      }
      if (fLo * fMid <= 0) {
        hi = mid;
        fHi = fMid;
      } else {
        lo = mid;
        fLo = fMid;
      }
    }
    return null;
  }

  function sampleMean(arr) {
    if (!arr.length) return null;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  function sampleStd(arr, meanVal) {
    var n = arr.length;
    if (n < 2) return null;
    var m = meanVal !== undefined ? meanVal : sampleMean(arr);
    var s = 0;
    for (var i = 0; i < n; i++) {
      var d = arr[i] - m;
      s += d * d;
    }
    return Math.sqrt(s / (n - 1));
  }

  /**
   * Compute drawdown series and stats from a value array (handles ongoing underwater drawdown!).
   */
  function computeDrawdowns(values) {
    if (!values || !values.length) {
      return {
        series: [], maxDrawdown: null, maxRecoveryMonths: 0,
        currentDrawdown: null, isRecovered: true, ongoingRecoveryMonths: 0
      };
    }
    var peak = values[0];
    var peakIdx = 0;
    var maxDd = 0;
    var maxRec = 0;
    var series = new Array(values.length);
    series[0] = 0;
    for (var i = 1; i < values.length; i++) {
      var v = values[i];
      if (v >= peak) {
        var rec = i - peakIdx;
        if (rec > maxRec) maxRec = rec;
        peak = v;
        peakIdx = i;
        series[i] = 0;
      } else {
        var dd = peak > 0 ? ((v / peak) - 1) * 100 : 0;
        if (dd < maxDd) maxDd = dd;
        series[i] = dd;
      }
    }
    var last = values[values.length - 1];
    var isRecovered = last >= peak;
    var ongoing = isRecovered ? 0 : (values.length - 1 - peakIdx);
    if (ongoing > maxRec) maxRec = ongoing;
    return {
      series: series,
      maxDrawdown: maxDd,
      maxRecoveryMonths: maxRec,
      currentDrawdown: series[series.length - 1],
      isRecovered: isRecovered,
      ongoingRecoveryMonths: ongoing
    };
  }

  /**
   * Compute monthly risk ratios (Volatility, Sharpe, Sortino, Beta, Alpha, Up/Down Capture).
   * - moRets: decimal monthly returns
   * - rfMoRets: decimal monthly risk-free rates aligned with moRets
   * - benchMoRets: optional decimal monthly benchmark returns
   * - suppressBenchRelative: true for Debt/Liquid/Commodities
   */
  function computeRiskMetrics(moRets, rfMoRets, benchMoRets, suppressBenchRelative) {
    var n = moRets.length;
    if (n < 12) {
      return {
        stdDev: null, sharpe: null, sortino: null,
        beta: null, alpha: null, upCapture: null, downCapture: null
      };
    }
    var meanR = sampleMean(moRets);
    var stdR = sampleStd(moRets, meanR);
    var stdAnn = stdR !== null ? stdR * Math.sqrt(12) * 100 : null;

    var ex = new Array(n);
    var sumDnSq = 0;
    for (var i = 0; i < n; i++) {
      var rf = (rfMoRets && isFinite(rfMoRets[i])) ? rfMoRets[i] : 0;
      var e = moRets[i] - rf;
      ex[i] = e;
      if (e < 0) sumDnSq += e * e;
    }
    var meanEx = sampleMean(ex);
    var stdEx = sampleStd(ex, meanEx);
    var sharpe = (stdEx !== null && stdEx > 1e-12) ? (meanEx * 12) / (stdEx * Math.sqrt(12)) : null;

    var dnDev = Math.sqrt(sumDnSq / n);
    var sortino = dnDev > 1e-12 ? (meanEx * 12) / (dnDev * Math.sqrt(12)) : null;

    var beta = null;
    var alpha = null;
    var upCapture = null;
    var downCapture = null;

    if (!suppressBenchRelative && benchMoRets && benchMoRets.length === n) {
      var bEx = new Array(n);
      var upF = 1, upB = 1, upN = 0;
      var dnF = 1, dnB = 1, dnN = 0;
      for (var k = 0; k < n; k++) {
        var rfk = (rfMoRets && isFinite(rfMoRets[k])) ? rfMoRets[k] : 0;
        bEx[k] = benchMoRets[k] - rfk;
        if (benchMoRets[k] > 0) {
          upF *= (1 + moRets[k]);
          upB *= (1 + benchMoRets[k]);
          upN++;
        } else if (benchMoRets[k] < 0) {
          dnF *= (1 + moRets[k]);
          dnB *= (1 + benchMoRets[k]);
          dnN++;
        }
      }
      var meanBEx = sampleMean(bEx);
      var cov = 0, varB = 0;
      for (var j = 0; j < n; j++) {
        cov += (ex[j] - meanEx) * (bEx[j] - meanBEx);
        varB += (bEx[j] - meanBEx) * (bEx[j] - meanBEx);
      }
      cov /= (n - 1);
      varB /= (n - 1);
      if (varB > 1e-12) {
        beta = cov / varB;
        alpha = (meanEx - beta * meanBEx) * 12 * 100;
      }
      // Morningstar geometric per-month ratio (avoids ^(12/n) blow-up on small n)
      if (upN >= 3) {
        var gUpB = Math.pow(upB, 1 / upN) - 1;
        if (Math.abs(gUpB) > 1e-12) {
          upCapture = ((Math.pow(upF, 1 / upN) - 1) / gUpB) * 100;
        }
      }
      if (dnN >= 3) {
        var gDnB = Math.pow(dnB, 1 / dnN) - 1;
        if (Math.abs(gDnB) > 1e-12) {
          downCapture = ((Math.pow(dnF, 1 / dnN) - 1) / gDnB) * 100;
        }
      }
    }

    return {
      stdDev: stdAnn,
      sharpe: sharpe,
      sortino: sortino,
      beta: beta,
      alpha: alpha,
      upCapture: upCapture,
      downCapture: downCapture
    };
  }

  function isRebalanceMonth(monthIso, mode) {
    // monthIso: "YYYY-MM"
    if (mode === "none") return false;
    if (mode === "monthly") return true;
    var m = parseInt(String(monthIso).slice(5, 7), 10);
    if (mode === "annual") return m === 12;
    if (mode === "semiannual") return m === 6 || m === 12;
    if (mode === "quarterly") return m === 3 || m === 6 || m === 9 || m === 12;
    return false;
  }

  /**
   * Expand compact shard entry { s: startIdx, v: [...] } and return full-length
   * carry-forward array over [0..totalMonths-1] plus gap counter inside [reqStart..reqEnd].
   */
  function getNavAt(seriesEntry, idx) {
    if (!seriesEntry || !Array.isArray(seriesEntry.v)) return null;
    var pos = idx - seriesEntry.s;
    if (pos < 0 || pos >= seriesEntry.v.length) return null;
    var v = seriesEntry.v[pos];
    return (v !== null && v !== undefined && isFinite(v) && v > 0) ? v : null;
  }

  function firstValidIndex(seriesEntry) {
    if (!seriesEntry || !Array.isArray(seriesEntry.v)) return null;
    for (var i = 0; i < seriesEntry.v.length; i++) {
      var v = seriesEntry.v[i];
      if (v !== null && v !== undefined && isFinite(v) && v > 0) {
        return seriesEntry.s + i;
      }
    }
    return null;
  }

  function lastValidIndex(seriesEntry) {
    if (!seriesEntry || !Array.isArray(seriesEntry.v)) return null;
    for (var i = seriesEntry.v.length - 1; i >= 0; i--) {
      var v = seriesEntry.v[i];
      if (v !== null && v !== undefined && isFinite(v) && v > 0) {
        return seriesEntry.s + i;
      }
    }
    return null;
  }

  /**
   * Simulate Lump Sum OR Monthly SIP (+ optional Annual Step-Up) portfolio over completed months.
   *
   * opts:
   * - holdings: [{ code, weight }]
   * - seriesMap: { [code]: { s: startIdx, v: number[] } }
   * - months: ["2006-04", ..., "2026-11"]
   * - monthEndDates: ["2006-04-30", ..., "2026-11-30"]
   * - rfAnnualPct: number[] aligned with months (annualized %)
   * - startIdx, endIdx: inclusive indices into `months`
   * - mode: "lumpsum" | "sip"
   * - amount: initial lump sum OR initial monthly SIP
   * - stepUpPct: annual SIP step-up % (e.g. 0, 5, 10, 15)
   * - rebalance: "none" | "annual" | "semiannual" | "quarterly"
   */
  function simulatePortfolio(opts) {
    var holdings = (opts.holdings || []).filter(function (h) {
      return h && Number(h.weight) > 0 && opts.seriesMap && opts.seriesMap[h.code];
    });
    if (!holdings.length) return null;

    var totalW = 0;
    for (var i = 0; i < holdings.length; i++) totalW += Number(holdings[i].weight);
    if (totalW <= 0) return null;

    var norm = holdings.map(function (h) {
      return {
        code: h.code,
        w: Number(h.weight) / totalW,
        series: opts.seriesMap[h.code]
      };
    });

    var effStart = opts.startIdx;
    var effEnd = opts.endIdx;
    for (var j = 0; j < norm.length; j++) {
      var fIdx = firstValidIndex(norm[j].series);
      var lIdx = lastValidIndex(norm[j].series);
      if (fIdx === null || lIdx === null) return null;
      if (fIdx > effStart) effStart = fIdx;
      if (lIdx < effEnd) effEnd = lIdx;
    }
    if (effStart >= effEnd) return null;

    // Build gap-filled NAV matrix inside [effStart..effEnd] using carry-forward
    var span = effEnd - effStart + 1;
    var navMatrix = new Array(norm.length);
    var gapCount = 0;
    for (var k = 0; k < norm.length; k++) {
      var row = new Array(span);
      var lastGood = null;
      for (var t = effStart; t <= effEnd; t++) {
        var nv = getNavAt(norm[k].series, t);
        if (nv !== null) {
          lastGood = nv;
          row[t - effStart] = nv;
        } else {
          if (lastGood !== null) {
            gapCount++;
            row[t - effStart] = lastGood;
          } else {
            return null;
          }
        }
      }
      navMatrix[k] = row;
    }

    var mode = opts.mode === "sip" ? "sip" : "lumpsum";
    var amount = Math.max(100, Number(opts.amount) || 100000);
    var stepUpPct = Math.max(0, Number(opts.stepUpPct) || 0);
    var rebalance = opts.rebalance || "none";

    var units = new Array(norm.length).fill(0);
    var values = new Array(span);
    var investedArr = new Array(span);
    var dates = new Array(span);
    var monthsOut = new Array(span);
    var cashflows = [];
    var totalInvested = 0;
    var curSip = amount;

    for (var p = 0; p < span; p++) {
      var mIdx = effStart + p;
      var mIso = opts.months[mIdx];
      var dIso = opts.monthEndDates[mIdx];
      monthsOut[p] = mIso;
      dates[p] = dIso;

      if (mode === "lumpsum") {
        if (p === 0) {
          for (var a = 0; a < norm.length; a++) {
            units[a] = (amount * norm[a].w) / navMatrix[a][0];
          }
          totalInvested = amount;
          cashflows.push({ date: dIso, amount: -amount });
        }
      } else {
        // Monthly SIP purchase on every month except final valuation month so each installment compounds >= 1 month
        if (p < span - 1) {
          if (p >= 12 && p % 12 === 0 && stepUpPct > 0) {
            curSip = curSip * (1 + stepUpPct / 100);
          }
          for (var b = 0; b < norm.length; b++) {
            units[b] += (curSip * norm[b].w) / navMatrix[b][p];
          }
          totalInvested += curSip;
          cashflows.push({ date: dIso, amount: -curSip });
        }
      }

      var portVal = 0;
      for (var c = 0; c < norm.length; c++) {
        portVal += units[c] * navMatrix[c][p];
      }
      values[p] = portVal;
      investedArr[p] = totalInvested;

      // Calendar-anchored rebalancing (not on final point)
      if (p < span - 1 && isRebalanceMonth(mIso, rebalance)) {
        for (var r = 0; r < norm.length; r++) {
          units[r] = (portVal * norm[r].w) / navMatrix[r][p];
        }
      }
    }

    var endVal = values[span - 1];
    var startDate = dates[0];
    var endDate = dates[span - 1];
    var totalDays = daysBetween(startDate, endDate);
    var isSubYear = totalDays < 365;
    cashflows.push({ date: endDate, amount: endVal });

    var absReturn = totalInvested > 0 ? ((endVal / totalInvested) - 1) * 100 : null;
    var cagr = mode === "lumpsum" ? calcCagr(totalInvested, endVal, startDate, endDate) : null;
    var xirr = isSubYear ? null : calcXirr(cashflows);

    // Pure time-weighted monthly return series (strips out SIP inflows so volatility/Sharpe/DD reflect asset behavior!)
    var twrValues = new Array(span);
    twrValues[0] = 100;
    var twrUnits = new Array(norm.length);
    for (var u = 0; u < norm.length; u++) twrUnits[u] = (100 * norm[u].w) / navMatrix[u][0];
    var moRets = [];
    var rfMoRets = [];
    for (var q = 1; q < span; q++) {
      var prevTwr = twrValues[q - 1];
      var curTwr = 0;
      for (var u2 = 0; u2 < norm.length; u2++) curTwr += twrUnits[u2] * navMatrix[u2][q];
      twrValues[q] = curTwr;
      moRets.push((curTwr / prevTwr) - 1);
      var rfAnn = (opts.rfAnnualPct && isFinite(opts.rfAnnualPct[effStart + q])) ? opts.rfAnnualPct[effStart + q] : 6.0;
      rfMoRets.push(Math.pow(1 + rfAnn / 100, 1 / 12) - 1);
      if (q < span - 1 && isRebalanceMonth(monthsOut[q], rebalance)) {
        for (var u3 = 0; u3 < norm.length; u3++) twrUnits[u3] = (curTwr * norm[u3].w) / navMatrix[u3][q];
      }
    }

    var dd = computeDrawdowns(twrValues);
    var risk = computeRiskMetrics(moRets, rfMoRets, null, true);

    // Calendar-year returns (using time-weighted curve)
    var yearlyReturns = {};
    var monthToPos = {};
    for (var z = 0; z < monthsOut.length; z++) monthToPos[monthsOut[z]] = z;
    var startYr = parseInt(monthsOut[0].slice(0, 4), 10);
    var endYr = parseInt(monthsOut[span - 1].slice(0, 4), 10);
    for (var yr = startYr; yr <= endYr; yr++) {
      var prevDec = (yr - 1) + "-12";
      var currEnd = (yr === endYr) ? monthsOut[span - 1] : (yr + "-12");
      if (monthToPos[prevDec] !== undefined && monthToPos[currEnd] !== undefined && monthToPos[currEnd] > monthToPos[prevDec]) {
        var v0 = twrValues[monthToPos[prevDec]];
        var v1 = twrValues[monthToPos[currEnd]];
        var key = (yr === endYr && !monthsOut[span - 1].endsWith("-12"))
          ? (yr + " (Jan–" + monthShort(parseInt(monthsOut[span - 1].slice(5, 7), 10)) + ")")
          : String(yr);
        yearlyReturns[key] = ((v1 / v0) - 1) * 100;
      }
    }

    // Rolling 3Y / 5Y CAGR series on TWR
    function rollingSeries(winMonths) {
      var pts = [];
      for (var ri = winMonths; ri < span; ri++) {
        var rVal = calcCagr(twrValues[ri - winMonths], twrValues[ri], dates[ri - winMonths], dates[ri]);
        pts.push({ month: monthsOut[ri], value: rVal });
      }
      if (!pts.length) return { pts: [], mean: null, min: null, max: null, posPct: null };
      var vals = pts.map(function (x) { return x.value; }).filter(function (v) { return v !== null; });
      if (!vals.length) return { pts: [], mean: null, min: null, max: null, posPct: null };
      var pos = vals.filter(function (v) { return v > 0; }).length;
      return {
        pts: pts,
        mean: sampleMean(vals),
        min: Math.min.apply(null, vals),
        max: Math.max.apply(null, vals),
        posPct: (pos / vals.length) * 100
      };
    }

    return {
      mode: mode,
      effectiveStart: effStart,
      effectiveEnd: effEnd,
      startMonth: monthsOut[0],
      endMonth: monthsOut[span - 1],
      startDate: startDate,
      endDate: endDate,
      years: totalDays / 365.0,
      isSubYear: isSubYear,
      months: monthsOut,
      dates: dates,
      values: values,
      twrValues: twrValues,
      invested: investedArr,
      totalInvested: totalInvested,
      endValue: endVal,
      gain: endVal - totalInvested,
      absReturn: absReturn,
      cagr: cagr,
      xirr: xirr,
      drawdowns: dd.series,
      maxDrawdown: dd.maxDrawdown,
      maxRecoveryMonths: dd.maxRecoveryMonths,
      currentDrawdown: dd.currentDrawdown,
      isRecovered: dd.isRecovered,
      ongoingRecoveryMonths: dd.ongoingRecoveryMonths,
      stdDev: risk.stdDev,
      sharpe: risk.sharpe,
      sortino: risk.sortino,
      yearlyReturns: yearlyReturns,
      roll3Y: rollingSeries(36),
      roll5Y: rollingSeries(60),
      gapCount: gapCount
    };
  }

  function monthShort(m1Based) {
    var names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
    return names[Math.max(0, Math.min(11, m1Based - 1))];
  }

  return {
    daysBetween: daysBetween,
    calcCagr: calcCagr,
    calcXirr: calcXirr,
    computeDrawdowns: computeDrawdowns,
    computeRiskMetrics: computeRiskMetrics,
    isRebalanceMonth: isRebalanceMonth,
    firstValidIndex: firstValidIndex,
    lastValidIndex: lastValidIndex,
    simulatePortfolio: simulatePortfolio,
    monthShort: monthShort
  };
});
