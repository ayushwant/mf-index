/* Fund Details page controller (D4). */

import { mountShell, updateFooterAndPin, showToast, infoTipBtn, renderFatalLoadError } from "../ui/shell.mjs";
import { mountGroupedSearch } from "../ui/search.mjs";
import { renderLineChart, renderDistributionBars } from "../ui/chart.mjs";
import {
  loadCore, loadCoverage, loadSeries, loadDetails, loadCategories, loadFamily, getPinnedReleaseFromUrl
} from "../data_client.js";
import { selectField } from "../domain/metrics.mjs";
import { getVerifiedTwin } from "../domain/decode.mjs";
import {
  isPerformanceEligible, hasPre2013DirectLineageCaveat, checkContinuousWindow,
  inspectSeries, safeHttpUrl, explainReason
} from "../domain/eligibility.mjs";
import {
  allowsDefaultEquityReference, EVENT_WINDOWS, REFERENCE_LABELS, getCategoryId, getGroupSlug, median, isBroadGroupCategory
} from "../domain/cohorts.mjs";
import {
  formatDateShort, formatMonthShort, resolveRangeIndices, HORIZON_KEYS, HORIZON_MONTHS
} from "../domain/dates.mjs";
import {
  simulateStrict, buildAlignedReferenceSeries
} from "../domain/simulate.mjs";
import {
  computeRollingCagr, computeCalendarYearReturns, evaluateEventWindow
} from "../domain/risk.mjs";
import {
  escapeHtml, fmtInr, fmtCrore, fmtNav, fmtPct, fmtNum
} from "../ui/formats.mjs";
import {
  getBookmarks, toggleBookmark, recordRecentFund, stageLabTransfer
} from "../state/prefs.mjs";

const F = window.MF_FINANCE;
const pinnedRelease = getPinnedReleaseFromUrl();
const pinSuffix = pinnedRelease ? `&release=${encodeURIComponent(pinnedRelease)}` : "";
const pinFirst = pinnedRelease ? `?release=${encodeURIComponent(pinnedRelease)}` : "";

mountShell({ activePage: "home", title: "Fund details", pinnedReleaseId: pinnedRelease });

const root = document.getElementById("fundRoot");
let core = null;
let coverage = null;
let categories = null;
let returnsMonthly = null;
let fund = null;
let detail = null;
let seriesMap = {};
let twinInfo = { twin: null, reason: null };

let state = {
  code: null,
  range: "5y",
  customFrom: null,
  customTo: null,
  mode: "lumpsum", // lumpsum | sip | stepup | drawdown | rolling | nav
  lumpRupees: 100000,
  monthlyRupees: 10000,
  stepPct: 10,
  showRef: true,
  refId: "nifty50_spliced",
  showCatMedian: true,
  rollingWin: 60,
  expandedCalYear: null
};

const hiddenLegendIds = new Set();

function parseUrlParams() {
  const sp = new URLSearchParams(window.location.search);
  state.code = sp.get("code")?.trim() || null;
  const r = sp.get("range")?.toLowerCase();
  if (r && (HORIZON_KEYS.includes(r) || r === "custom" || r === "max")) state.range = r;
  state.customFrom = sp.get("from") || null;
  state.customTo = sp.get("to") || null;
  const rolling = sp.get("rolling");
  if (HORIZON_KEYS.includes(rolling)) state.rollingWin = HORIZON_MONTHS[rolling];
  const m = sp.get("mode")?.toLowerCase();
  if (m && ["lumpsum", "sip", "stepup", "drawdown", "rolling", "nav"].includes(m)) state.mode = m;
}

function syncUrl(replace = true) {
  const u = new URL(window.location.href);
  if (state.code) u.searchParams.set("code", state.code);
  u.searchParams.set("range", state.range);
  u.searchParams.set("mode", state.mode);
  if (state.mode === "rolling") u.searchParams.set("rolling", `${state.rollingWin / 12}y`);
  else u.searchParams.delete("rolling");
  if (state.range === "custom" && state.customFrom && state.customTo) {
    u.searchParams.set("from", state.customFrom);
    u.searchParams.set("to", state.customTo);
  } else {
    u.searchParams.delete("from");
    u.searchParams.delete("to");
  }
  if (pinnedRelease) u.searchParams.set("release", pinnedRelease);
  if (replace) window.history.replaceState({}, "", u.toString());
  else window.history.pushState({}, "", u.toString());
}

function renderPickerState(messageHtml) {
  root.innerHTML = `
    <div style="max-width:640px;margin:40px auto;">
      <h1>Find a mutual fund plan</h1>
      ${messageHtml ? `<div class="banner banner--warn" style="margin:14px 0;">${messageHtml}</div>` : `<p class="muted" style="margin:8px 0 18px;">Search by scheme name, AMFI code, ISIN, or fund house.</p>`}
      <div id="fundPickerMount" style="margin-bottom:18px;"></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap;">
        <a class="btn btn-sm" href="screener.html${pinFirst}">Browse Screener</a>
        <a class="btn btn-sm" href="index.html${pinFirst}">Back to Home</a>
      </div>
    </div>
  `;
  mountGroupedSearch(document.getElementById("fundPickerMount"), {
    hero: true,
    fundsOnly: true,
    pinnedReleaseId: pinnedRelease,
    placeholder: "Search scheme name, code (e.g. 122639) or ISIN…",
    loadData: () => loadCore()
  });
}

function getUnambiguousMinimum(rawText) {
  if (!rawText || typeof rawText !== "string") return null;
  const trimmed = rawText.trim();
  // Guard: 122639 has "SIP - Monthly: 1000 /Quarterly : 3000, SWP..." in min_lumpsum
  if (/sip|swp|stp|quarterly|monthly|fortnightly|daily|weekly/i.test(trimmed)) return null;
  const num = Number(trimmed.replace(/[₹,\s]/g, ""));
  if (Number.isFinite(num) && num > 0 && num <= 1e7) return fmtInr(num);
  return null;
}

function alignFundArray(ser, totalMonths) {
  const out = new Array(totalMonths).fill(null);
  if (!ser || !Array.isArray(ser.v)) return out;
  for (let i = 0; i < ser.v.length; i++) {
    const v = ser.v[i];
    if (ser.s + i < totalMonths && typeof v === "number" && Number.isFinite(v) && v > 0) out[ser.s + i] = v;
  }
  return out;
}

function buildPeerMedianCurve(peerCodes, startIdx, endIdx) {
  const eligible = [];
  for (const c of peerCodes) {
    const ser = seriesMap[c];
    if (!ser) continue;
    if (checkContinuousWindow(ser, startIdx, endIdx, core.meta.months).ok) {
      const arr = [];
      for (let g = startIdx; g <= endIdx; g++) arr.push(ser.v[g - ser.s]);
      eligible.push(arr);
    }
  }
  if (eligible.length < 3) return { count: eligible.length, values: null };
  const span = endIdx - startIdx + 1;
  const out = new Array(span);
  for (let p = 0; p < span; p++) {
    const vals = eligible.map((arr) => {
      if (state.mode === "lumpsum" || state.mode === "nav") {
        return (state.lumpRupees * arr[p]) / arr[0];
      }
      // SIP / stepup median wealth
      let u = 0;
      for (let j = 0; j < p; j++) {
        const contrib = state.mode === "stepup"
          ? state.monthlyRupees * Math.pow(1 + state.stepPct / 100, Math.floor(j / 12))
          : state.monthlyRupees;
        u += contrib / arr[j];
      }
      return u * arr[p];
    });
    out[p] = median(vals);
  }
  return { count: eligible.length, values: out };
}

function chooseDefaultRangeIfUnavailable() {
  const E = core.meta.months.length - 1;
  const ser = seriesMap[fund.code];
  if (!ser) return;
  const hasExplicitRange = new URLSearchParams(window.location.search).has("range");
  if (hasExplicitRange) return;
  for (const rk of ["5y", "3y", "1y"]) {
    const win = HORIZON_MONTHS[rk];
    if (E - win >= 0 && checkContinuousWindow(ser, E - win, E, core.meta.months).ok) {
      state.range = rk;
      return;
    }
  }
  state.range = "max";
}

function resolveCurrentSpan() {
  const E = core.meta.months.length - 1;
  const ser = seriesMap[fund.code];
  const info = inspectSeries(ser, core.meta.months);
  if (!info.hasSeries) return { ok: false, reason: "no_completed_month" };
  if (state.range === "max") {
    // Latest contiguous suffix from info.endIdx backwards
    let s = info.endIdx;
    while (s > info.startIdx && checkContinuousWindow(ser, s - 1, info.endIdx, core.meta.months).ok) s--;
    if (s >= info.endIdx) return { ok: false, reason: "short_history", detail: "At least 2 completed months needed" };
    return { ok: true, startIdx: s, endIdx: info.endIdx, label: `${formatMonthShort(core.meta.months[s])} – ${formatMonthShort(core.meta.months[info.endIdx])}` };
  }
  const res = resolveRangeIndices(core.meta, state.range, E, state.customFrom, state.customTo);
  if (!res.valid) return { ok: false, reason: res.reason, detail: res.detail };
  const chk = checkContinuousWindow(ser, res.startIdx, res.endIdx, core.meta.months);
  if (!chk.ok) return { ok: false, reason: chk.reason, detail: chk.detail, missingMonth: chk.missingMonth };
  return { ok: true, startIdx: res.startIdx, endIdx: res.endIdx, label: `${formatMonthShort(core.meta.months[res.startIdx])} – ${formatMonthShort(core.meta.months[res.endIdx])}` };
}

function renderHeroChart() {
  const wrap = document.getElementById("fundChartWrap");
  if (!wrap) return;
  const perf = isPerformanceEligible(fund);
  const ser = seriesMap[fund.code];
  const info = inspectSeries(ser, core.meta.months);

  const rollingMode = perf.ok && state.mode === "rolling";
  const selected = rollingMode ? `${state.rollingWin / 12}y` : state.range;
  const ranges = rollingMode ? HORIZON_KEYS : [...HORIZON_KEYS, "max"];
  const controlsHtml = `
    <div class="seg-group" role="group" aria-label="${rollingMode ? "Rolling window" : "Chart range"}">
      ${ranges.map(rk => `
        <button type="button" class="seg-btn${selected === rk ? " active" : ""}" data-fr="${rk}" aria-pressed="${selected === rk}">${rk === "max" ? "Max" : rk.toUpperCase()}</button>
      `).join("")}
    </div>
  `;

  if (!info.hasSeries) {
    wrap.innerHTML = `
      <div class="chart-card">
        <div class="chart-head">
          <div>
            <div class="chart-title">Historical performance</div>
            <div class="chart-subtitle">Completed calendar months</div>
          </div>
        </div>
        <div class="chart-empty">
          <strong>No completed month-end NAV yet.</strong>
          <div style="margin-top:6px;">
            ${fund.lastDt ? `Latest observed daily NAV is ${fmtNav(fund.nav)} on ${formatDateShort(fund.lastDt)}.` : "No NAV observations available."}
            Completed monthly history becomes available after this scheme closes its first full calendar month.
          </div>
        </div>
      </div>
    `;
    return;
  }

  if (!perf.ok && state.mode !== "nav") {
    state.mode = "nav";
  }

  const span = resolveCurrentSpan();
  const modeBar = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
      <div class="seg-group" role="group" aria-label="Chart view mode">
        ${perf.ok ? `
          <button type="button" class="seg-btn${state.mode === "lumpsum" ? " active" : ""}" data-fm="lumpsum">Lump sum</button>
          <button type="button" class="seg-btn${state.mode === "sip" ? " active" : ""}" data-fm="sip">SIP</button>
          <button type="button" class="seg-btn${state.mode === "stepup" ? " active" : ""}" data-fm="stepup">Step-up</button>
          <button type="button" class="seg-btn${state.mode === "drawdown" ? " active" : ""}" data-fm="drawdown">Drawdown</button>
          <button type="button" class="seg-btn${state.mode === "rolling" ? " active" : ""}" data-fm="rolling">Rolling</button>
        ` : ""}
        <button type="button" class="seg-btn${state.mode === "nav" ? " active" : ""}" data-fm="nav">Raw NAV</button>
      </div>
      ${perf.ok && allowsDefaultEquityReference(fund.grp) ? `
        <label style="font-size:13px;color:var(--ink-secondary);display:inline-flex;align-items:center;gap:6px;cursor:pointer;">
          <input type="checkbox" id="chkFundRef" ${state.showRef ? "checked" : ""} style="accent-color:var(--accent);" />
          Show Nifty 50 proxy
        </label>
      ` : ""}
    </div>
  `;

  if (!span.ok && !rollingMode) {
    wrap.innerHTML = `
      <div class="chart-card">
        <div class="chart-head">
          <div>
            <div class="chart-title">${escapeHtml(state.range.toUpperCase())} history unavailable</div>
            <div class="chart-subtitle">${escapeHtml(explainReason(span.reason, span.detail))}</div>
          </div>
          ${controlsHtml}
        </div>
        ${modeBar}
        <div class="chart-empty">
          <strong>${escapeHtml(explainReason(span.reason, span.detail))}.</strong>
          <div style="margin-top:8px;">
            Observed series spans ${formatMonthShort(info.startMonth)} – ${formatMonthShort(info.endMonth)}${info.gapMonths.length ? ` (internal gap: ${info.gapMonths.join(", ")})` : ""}.
            ${twinInfo.twin ? ` <a href="fund.html?code=${encodeURIComponent(twinInfo.twin.code)}&range=${encodeURIComponent(state.range)}${pinSuffix}">Switch to ${escapeHtml(twinInfo.twin.plan)} (${escapeHtml(twinInfo.twin.code)})</a>.` : ""}
          </div>
          <div style="margin-top:12px;">
            <button type="button" class="btn btn-sm btn-soft" id="btnUseMaxRange">Show available range (Max)</button>
          </div>
        </div>
      </div>
    `;
    bindHeroControls(wrap);
    wrap.querySelector("#btnUseMaxRange")?.addEventListener("click", () => {
      state.range = "max";
      syncUrl(true);
      renderHeroChart();
    });
    return;
  }

  const labels = rollingMode ? core.meta.months : core.meta.months.slice(span.startIdx, span.endIdx + 1);
  const dates = rollingMode ? core.meta.month_end_dates : core.meta.month_end_dates.slice(span.startIdx, span.endIdx + 1);
  const lineageWarn = hasPre2013DirectLineageCaveat(fund, labels[0]);

  let chartCfg = null;
  if (state.mode === "nav") {
    const rawVals = [];
    for (let g = span.startIdx; g <= span.endIdx; g++) rawVals.push(ser.v[g - ser.s]);
    chartCfg = {
      title: `Raw NAV · ${span.label}`,
      subtitle: "Unadjusted month-end NAV (₹) — do not compare raw NAV levels across different schemes",
      valueMode: "nav",
      labels, dates,
      series: [{ id: fund.code, label: fund.name, values: rawVals }],
      sourceLine: `AMFI code ${fund.code} · Observed month-ends${lineageWarn ? " · Includes pre-2013 observations under current Direct classification" : ""}`
    };
  } else if (state.mode === "rolling") {
    const aligned = alignFundArray(ser, core.meta.months.length);
    const refAligned = (state.showRef && allowsDefaultEquityReference(fund.grp))
      ? buildAlignedReferenceSeries(state.refId, core.meta, seriesMap)?.values
      : null;
    const roll = computeRollingCagr(aligned, core.meta.months, core.meta.month_end_dates, state.rollingWin, refAligned);
    if (!roll.count) {
      wrap.innerHTML = `<div class="chart-card">
        <div class="chart-head"><h2>${selected.toUpperCase()} rolling CAGR</h2><div class="chart-actions">${controlsHtml}</div></div>
        ${modeBar}<div class="chart-empty">No complete ${state.rollingWin / 12}-year window. Choose a shorter rolling period.</div>
      </div>`;
      bindHeroControls(wrap);
      return;
    }
    const rollSeries = [{
      id: fund.code,
      label: `${fund.name} (${Math.round(state.rollingWin / 12)}Y roll)`,
      values: roll.pts.map((p) => p.value)
    }];
    if (refAligned && roll.pts.some((p) => p.benchValue !== null)) {
      rollSeries.push({
        id: "ref",
        label: REFERENCE_LABELS[state.refId]?.shortLabel || "Nifty 50 proxy",
        values: roll.pts.map((p) => p.benchValue),
        dashed: true,
        isRef: true
      });
    }
    chartCfg = {
      title: `${Math.round(state.rollingWin / 12)}Y Rolling CAGR`,
      subtitle: `${roll.count} complete windows · ${roll.firstEndMonth ? `${formatMonthShort(roll.firstEndMonth)} – ${formatMonthShort(roll.lastEndMonth)}` : "—"}`,
      valueMode: "rate",
      labels: roll.pts.map((p) => p.endMonth),
      dates: roll.pts.map((p) => p.endDate),
      series: rollSeries,
      sourceLine: `Overlapping windows · One month between start dates${lineageWarn ? " · Includes pre-2013 observations under the current Direct code" : ""}`
    };
  } else {
    const refObj = (state.showRef && allowsDefaultEquityReference(fund.grp))
      ? buildAlignedReferenceSeries(state.refId, core.meta, seriesMap)
      : null;
    const refSlice = refObj ? refObj.values.slice(span.startIdx, span.endIdx + 1) : null;
    const simMode = state.mode === "drawdown" ? "lumpsum" : state.mode;
    const sim = simulateStrict({
      holdings: [{ code: fund.code, weightBps: 10000 }],
      seriesMap,
      meta: core.meta,
      byCode: core.byCode,
      startIdx: span.startIdx,
      endIdx: span.endIdx,
      mode: simMode,
      lumpRupees: state.lumpRupees,
      monthlyRupees: state.monthlyRupees,
      stepPct: state.stepPct,
      rebalance: "none",
      financeEngine: F,
      skipExtras: true
    });

    if (!sim.ok) {
      wrap.innerHTML = `<div class="chart-card"><div class="chart-empty">${escapeHtml(explainReason(sim.reason, sim.detail))}</div></div>`;
      return;
    }

    if (state.mode === "drawdown") {
      const series = [{ id: fund.code, label: fund.name, values: sim.drawdownSeries }];
      if (refSlice && refSlice.every((v) => v !== null)) {
        let peak = refSlice[0];
        const refDd = refSlice.map((v) => { if (v > peak) peak = v; return ((v / peak) - 1) * 100; });
        series.push({
          id: "ref",
          label: REFERENCE_LABELS[state.refId]?.label || "Nifty 50 proxy",
          values: refDd,
          dashed: true,
          isRef: true
        });
      }
      chartCfg = {
        title: `Underwater drawdown · ${span.label}`,
        subtitle: "Monthly peak-to-trough decline from running high (%)",
        valueMode: "drawdown",
        labels, dates, series,
        sourceLine: `Completed month-end series · Daily max DD (${detail?.max_dd_daily != null ? fmtPct(detail.max_dd_daily) : "—"}) is scalar only`
      };
    } else {
      const isSip = state.mode === "sip" || state.mode === "stepup";
      const series = [{ id: fund.code, label: fund.name, values: sim.values }];
      if (isSip) {
        series.push({
          id: "invested",
          label: "Total invested",
          values: sim.invested,
          dashed: true,
          color: "#7a8d95",
          width: 1.7
        });
      }
      if (refObj && refSlice && refSlice.every((v) => v !== null)) {
        // Simulate reference with identical flows
        const refSim = simulateStrict({
          holdings: [{ code: "REF", weightBps: 10000 }],
          seriesMap: { REF: { s: span.startIdx, v: refSlice } },
          meta: core.meta,
          startIdx: span.startIdx,
          endIdx: span.endIdx,
          mode: simMode,
          lumpRupees: state.lumpRupees,
          monthlyRupees: state.monthlyRupees,
          stepPct: state.stepPct,
          rebalance: "none",
          financeEngine: F,
          skipExtras: true
        });
        if (refSim.ok) {
          series.push({
            id: "ref",
            label: REFERENCE_LABELS[state.refId]?.label || "Nifty 50 proxy",
            values: refSim.values,
            dashed: true,
            isRef: true
          });
        }
      }
      const modeTitle = state.mode === "lumpsum"
        ? `Growth of ${fmtInr(state.lumpRupees)}`
        : (state.mode === "stepup"
          ? `Step-up SIP (${fmtInr(state.monthlyRupees)}/mo, +${state.stepPct}%/yr)`
          : `Monthly SIP (${fmtInr(state.monthlyRupees)}/mo)`);
      const outcomeStr = sim.isSubYear
        ? `Abs ${fmtPct(sim.absReturn, { signed: true })}`
        : (isSip ? `XIRR ${fmtPct(sim.xirr, { signed: true })}` : `CAGR ${fmtPct(sim.cagr, { signed: true })}`);
      chartCfg = {
        title: modeTitle,
        subtitle: `${span.label} · ${outcomeStr} · End ${fmtInr(sim.endValue)} (invested ${fmtInr(sim.totalInvested)})`,
        valueMode: "currency",
        isSipBalance: isSip,
        labels, dates, series,
        sourceLine: `${fund.code} · Pre-tax, pre-load illustration${lineageWarn ? " · Pre-2013 Direct lineage caveat applies" : ""}${refObj ? " · Proxy fund NAV shown, not official TRI" : ""}`
      };
    }
  }

  wrap.innerHTML = `<div id="fundChartInner"></div>`;
  renderLineChart(wrap.querySelector("#fundChartInner"), {
    ...chartCfg,
    exportName: `mfindex-${fund.code}-${selected}-${state.mode}`,
    hiddenIds: hiddenLegendIds,
    onToggleSeries: (id, on) => { if (on) hiddenLegendIds.delete(id); else hiddenLegendIds.add(id); },
    headerControlsHtml: controlsHtml,
    onRendered: (el) => {
      // Inject mode bar cleanly right under header
      const head = el.querySelector(".chart-head");
      if (head) head.insertAdjacentHTML("afterend", modeBar);
      bindHeroControls(el);
    }
  });
}

function bindHeroControls(container) {
  container.querySelectorAll("[data-fr]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (state.mode === "rolling") {
        state.rollingWin = HORIZON_MONTHS[btn.dataset.fr];
        document.querySelectorAll("[data-rw]").forEach(b => b.classList.toggle("active", Number(b.dataset.rw) === state.rollingWin));
        renderRollingSection();
      } else state.range = btn.dataset.fr;
      syncUrl(true);
      renderHeroChart();
    });
  });
  container.querySelectorAll("[data-fm]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.mode = btn.getAttribute("data-fm");
      syncUrl(true);
      renderHeroChart();
    });
  });
  container.querySelector("#chkFundRef")?.addEventListener("change", (e) => {
    state.showRef = e.target.checked;
    renderHeroChart();
  });
}

function renderAllSections() {
  const perf = isPerformanceEligible(fund);
  const ser = seriesMap[fund.code];
  const info = inspectSeries(ser, core.meta.months);
  const cov = coverage[fund.code] || {};
  const E = core.meta.months.length - 1;
  const aligned = info.hasSeries ? alignFundArray(ser, core.meta.months.length) : null;
  const bmSet = getBookmarks();
  const isBm = bmSet.has(fund.code);

  const validSsdUrl = safeHttpUrl(detail?.ssd_xml_url);
  const validAmcUrl = safeHttpUrl(detail?.amc_website);
  const minLumpSafe = getUnambiguousMinimum(detail?.ssd?.min_lumpsum);
  const minSipSafe = getUnambiguousMinimum(detail?.ssd?.min_sip);
  const aumDate = detail?.aum_as_of || detail?.rp?.as_of || null;
  const terDate = fund.plan === "Direct"
    ? (detail?.ter_d_month || detail?.ter_detail?.date || null)
    : (fund.plan === "Regular" ? (detail?.ter_r_month || detail?.ter_detail?.date || null) : null);

  const hasRp = !!detail?.rp;
  const capOk = hasRp && detail.rp.cap_sum_ok === true;
  const lineageWarn = hasPre2013DirectLineageCaveat(fund, info.startMonth);

  // Build peer cohort
  const catId = getCategoryId(fund.grp, fund.cat);
  const peerCohort = categories?.cohorts?.find((c) => c.plan === fund.plan && c.grp === fund.grp && c.cat === fund.cat);
  const peerCodes = peerCohort ? peerCohort.codes.slice() : [];

  // Trailing daily vs Completed monthly returns table rows
  const dailyRetRows = [
    ["1D", fund.ret.d1, "Prev observed NAV (gap ≤10d)"],
    ["~1M", fund.ret.m1, "Approx. 30-day absolute"],
    ["~3M", fund.ret.m3, "Approx. 91-day absolute"],
    ["~6M", fund.ret.m6, "Approx. 182-day absolute"],
    ["1Y", fund.ret.y1, "Anniversary ±10d (ACT/365)"],
    ["3Y", fund.ret.y3, "Anniversary ±10d CAGR"],
    ["5Y", fund.ret.y5, "Anniversary ±10d CAGR"],
    ["10Y", fund.ret.y10, "Anniversary ±10d CAGR"],
    ["15Y", fund.ret.y15, "Anniversary ±10d CAGR"],
    ["20Y", fund.ret.y20, "Anniversary ±10d CAGR"],
    ["Since 1st NAV", fund.ret.si, `From ${cov.firstNav ? formatDateShort(cov.firstNav) : "first NAV"} (≥30d)`]
  ];

  const monthlyHorizonResults = [1, 3, 5, 7, 10, 15, 20].map((y) => {
    if (!perf.ok || !info.hasSeries) return { y, ok: false, reason: perf.ok ? "no_completed_month" : perf.reason };
    const startIdx = E - y * 12;
    if (startIdx < 0) return { y, ok: false, reason: "short_history" };
    const lump = simulateStrict({
      holdings: [{ code: fund.code, weightBps: 10000 }],
      seriesMap, meta: core.meta, byCode: core.byCode,
      startIdx, endIdx: E, mode: "lumpsum", lumpRupees: 100000, financeEngine: F, skipExtras: true
    });
    if (!lump.ok) return { y, ok: false, reason: lump.reason, detail: lump.missingMonth || lump.detail };
    const sip = simulateStrict({
      holdings: [{ code: fund.code, weightBps: 10000 }],
      seriesMap, meta: core.meta, byCode: core.byCode,
      startIdx, endIdx: E, mode: "sip", monthlyRupees: 10000, financeEngine: F, skipExtras: true
    });
    return {
      y, ok: true,
      startMonth: core.meta.months[startIdx],
      endMonth: core.meta.months[E],
      cagr: lump.cagr,
      lumpEnd: lump.endValue,
      sipInvested: sip.ok ? sip.totalInvested : null,
      sipEnd: sip.ok ? sip.endValue : null,
      sipXirr: sip.ok ? sip.xirr : null
    };
  });

  // Calendar year returns (plus partial current month through latest observed NAV when beyond completed cutoff)
  const calYears = (perf.ok && aligned) ? computeCalendarYearReturns(aligned, core.meta.months, E).reverse() : [];
  let openMonthInfo = null;
  if (perf.ok && aligned && fund.lastDt && fund.lastDt > core.completedEndDate && typeof fund.nav === "number" && Number.isFinite(fund.nav)) {
    const endCompletedNav = aligned[E];
    const openYm = fund.lastDt.slice(0, 7);
    if (openYm > core.meta.completed_end_month && Number.isFinite(endCompletedNav) && endCompletedNav > 0) {
      const mtdPct = ((fund.nav / endCompletedNav) - 1) * 100;
      const openYr = openYm.slice(0, 4);
      const prevDecIdx = core.meta.months.indexOf(`${Number(openYr) - 1}-12`);
      const prevDecNav = prevDecIdx >= 0 ? aligned[prevDecIdx] : null;
      const ytdLatestPct = Number.isFinite(prevDecNav) && prevDecNav > 0 ? ((fund.nav / prevDecNav) - 1) * 100 : null;
      openMonthInfo = { ym: openYm, date: fund.lastDt, mtdPct, ytdLatestPct };
      const yrRow = calYears.find((y) => String(y.year) === openYr);
      if (yrRow) {
        yrRow.label = `${openYr} YTD (to ${formatDateShort(fund.lastDt)})`;
        yrRow.completedYtd = yrRow.value;
        if (ytdLatestPct !== null) yrRow.value = ytdLatestPct;
        yrRow.endDateLabel = formatDateShort(fund.lastDt);
        yrRow.monthly = [...yrRow.monthly, { month: openYm, value: mtdPct, partial: true, date: fund.lastDt }];
      }
    }
  }

  // Risk & recovery summary
  let risk3ySim = null;
  let fullDdSim = null;
  if (perf.ok && info.hasSeries) {
    if (E - 36 >= 0 && checkContinuousWindow(ser, E - 36, E, core.meta.months).ok) {
      risk3ySim = simulateStrict({
        holdings: [{ code: fund.code, weightBps: 10000 }],
        seriesMap, meta: core.meta, byCode: core.byCode,
        startIdx: E - 36, endIdx: E, mode: "lumpsum", lumpRupees: 100000, financeEngine: F, skipExtras: true
      });
    }
    if (!info.gapMonths.length && info.endIdx - info.startIdx >= 1) {
      fullDdSim = simulateStrict({
        holdings: [{ code: fund.code, weightBps: 10000 }],
        seriesMap, meta: core.meta, byCode: core.byCode,
        startIdx: info.startIdx, endIdx: info.endIdx, mode: "lumpsum", lumpRupees: 100000, financeEngine: F, skipExtras: true
      });
    }
  }

  // Stress events for this fund
  const eventResults = (perf.ok && info.hasSeries)
    ? EVENT_WINDOWS.map((ev) => evaluateEventWindow(
      ev,
      (s, e) => checkContinuousWindow(ser, s, e, core.meta.months).ok
        ? { ok: true, values: aligned.slice(s, e + 1) }
        : { ok: false, ...checkContinuousWindow(ser, s, e, core.meta.months) },
      core.meta.months, core.meta.month_end_dates, E
    ))
    : [];

  // Anchors (only show sections that apply)
  const anchors = [
    { id: "returns", label: "Returns" },
    ...(perf.ok && info.hasSeries ? [{ id: "consistency", label: "Consistency" }, { id: "risk", label: "Risk & recovery" }] : []),
    { id: "costs", label: "Management & costs" },
    ...(hasRp ? [{ id: "disclosures", label: "Liquidity & cap mix" }] : []),
    ...(peerCodes.length ? [{ id: "peers", label: "Peers" }] : []),
    { id: "coverage", label: "Coverage & limits" }
  ];

  root.innerHTML = `
    <h1>${escapeHtml(fund.name)}</h1>
    <div class="fund-header">
      <div style="min-width:0;flex:1 1 360px;">
        <div class="fund-meta-row">
          <span>${escapeHtml(fund.amc)}</span>
          <span>·</span>
          <a href="categories.html?group=${encodeURIComponent(getGroupSlug(fund.grp))}&category=${encodeURIComponent(catId)}&plan=${fund.plan === "Regular" ? "regular" : "direct"}${pinSuffix}">${escapeHtml(fund.cat)}</a>
          <span>·</span>
          <span class="pill">${escapeHtml(fund.plan)} · ${escapeHtml(fund.opt)}</span>
          <span class="mono subtle">Code ${escapeHtml(fund.code)}</span>
          ${fund.isin ? `<span class="mono subtle">${escapeHtml(fund.isin)}</span>` : ""}
          ${fund.seg ? `<span class="pill pill--warn">Segregated</span>` : ""}
          ${fund.anom ? `<span class="pill pill--neg">Anomaly flag</span>` : ""}
          ${fund.status !== "Active" ? `<span class="pill pill--warn">${escapeHtml(fund.status)}</span>` : ""}
        </div>
        ${twinInfo.twin ? `
          <div style="margin-top:10px;display:flex;align-items:center;gap:8px;flex-wrap:wrap;font-size:13.5px;">
            <span class="muted">Plan variant:</span>
            <div class="seg-group" role="group" aria-label="Switch plan variant">
              <span class="seg-btn active">${escapeHtml(fund.plan)}</span>
              <a class="seg-btn" style="text-decoration:none;display:inline-flex;align-items:center;" href="fund.html?code=${encodeURIComponent(twinInfo.twin.code)}&range=${encodeURIComponent(state.range)}&mode=${encodeURIComponent(state.mode)}${pinSuffix}">${escapeHtml(twinInfo.twin.plan)} (${escapeHtml(twinInfo.twin.code)})</a>
            </div>
          </div>
        ` : (fund.twin ? `<div class="subtle" style="margin-top:6px;">Twin switch unavailable (${escapeHtml(twinInfo.reason || "unverified link")}).</div>` : "")}
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="btn btn-sm" id="btnBookmark" aria-pressed="${isBm}">${isBm ? "★ Bookmarked" : "☆ Bookmark"}</button>
        <a class="btn btn-sm" href="compare.html?funds=${encodeURIComponent(fund.code)}${pinSuffix}">Compare</a>
        ${perf.ok ? `<button type="button" class="btn btn-sm btn-primary" id="btnAddToLab">+ Add to Lab</button>` : ""}
      </div>
    </div>

    ${!perf.ok ? `<div class="banner banner--warn" style="margin-bottom:16px;"><div><strong>Performance comparison unavailable:</strong> ${escapeHtml(explainReason(perf.reason, perf.detail))}. Dated NAV and scheme facts remain visible below.</div></div>` : ""}
    ${lineageWarn ? `<div class="banner banner--warn" style="margin-bottom:16px;"><div><strong>Lineage caveat:</strong> Pre-2013 observations reflect AMFI code <span class="mono">${escapeHtml(fund.code)}</span> under its <em>current</em> Direct classification. Direct plans were formally introduced in Jan 2013.</div></div>` : ""}

    <section class="fund-hero-grid" aria-label="Performance chart and key facts">
      <div id="fundChartWrap"></div>
      <aside class="fact-list" aria-label="Scheme facts">
        <div class="fact-row">
          <span class="fact-lbl">Latest NAV</span>
          <span class="fact-val">${fmtNav(fund.nav)}<small>${fund.lastDt ? formatDateShort(fund.lastDt) : "Date unavailable"}${fund.ret.d1 !== null ? ` · 1D ${fmtPct(fund.ret.d1, { signed: true })}` : ""}</small></span>
        </div>
        <div class="fact-row">
          <span class="fact-lbl">TER (${escapeHtml(fund.plan)})</span>
          <span class="fact-val">${fund.ter !== null ? fmtPct(fund.ter) : "Not disclosed"}<small>${terDate ? escapeHtml(terDate) : (fund.plan === "Unknown" ? "Unknown plan" : "Date unavailable")}${fund.terAnomaly ? " · Review anomaly" : ""}</small></span>
        </div>
        <div class="fact-row">
          <span class="fact-lbl">Scheme AUM</span>
          <span class="fact-val">${fund.aum !== null ? fmtCrore(fund.aum, 2) : "Not disclosed"}<small>${fund.aum !== null ? (aumDate ? `As of ${escapeHtml(aumDate)}` : "Date unavailable") : "Not in current release"}</small></span>
        </div>
        <div class="fact-row">
          <span class="fact-lbl">Scheme launch</span>
          <span class="fact-val">${fund.launch ? formatDateShort(fund.launch) : "—"}${fund.age !== null ? `<small>${fund.age.toFixed(1)} yrs scheme age</small>` : ""}</span>
        </div>
        <div class="fact-row">
          <span class="fact-lbl">First plan NAV</span>
          <span class="fact-val">${cov.firstNav ? formatDateShort(cov.firstNav) : "—"}<small>${info.hasSeries ? `${info.validCount} completed months` : "No completed month yet"}</small></span>
        </div>
        <div class="fact-row">
          <span class="fact-lbl">Risk label (SSD)</span>
          <span class="fact-val">${escapeHtml(detail?.ssd?.risk_current || detail?.ssd?.risk_launch || "Not disclosed")}<small>${detail?.ssd ? "Source: SSD XML" : "No SSD in release"}</small></span>
        </div>
        <div class="fact-row">
          <span class="fact-lbl">Stated benchmark</span>
          <span class="fact-val">${escapeHtml(detail?.benchmark || detail?.ssd?.benchmark || "Not disclosed")}<small>Separate from plotted proxy</small></span>
        </div>
        <div class="fact-row">
          <span class="fact-lbl">Minimum investment</span>
          <span class="fact-val">${minLumpSafe || minSipSafe ? `${minLumpSafe ? `Lump ${minLumpSafe}` : ""}${minLumpSafe && minSipSafe ? " · " : ""}${minSipSafe ? `SIP ${minSipSafe}` : ""}` : "See SSD excerpt"}</span>
        </div>
      </aside>
    </section>

    <nav class="anchor-nav" id="fundAnchorNav" aria-label="Page sections">
      ${anchors.map((a, i) => `<a href="#${a.id}" class="${i === 0 ? "active" : ""}">${escapeHtml(a.label)}</a>`).join("")}
    </nav>

    <section class="fund-section" id="returns">
      <div class="section-head">
        <div>
          <h2>Historical returns</h2>
          <p class="subtle" style="margin:2px 0 0;">Completed-month outcomes end at ${formatDateShort(core.completedEndDate)}${openMonthInfo ? `; current month (${formatMonthShort(openMonthInfo.ym)}) runs through ${formatDateShort(openMonthInfo.date)}` : ""}.</p>
        </div>
      </div>

      <div class="panel" style="overflow:hidden;">
        <div class="period-table-head">
          <h3>Completed months (lump sum &amp; SIP)</h3>
          <span class="subtle">Through ${formatMonthShort(core.meta.completed_end_month)}</span>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Horizon</th><th class="num">CAGR</th><th class="num">₹1L end</th><th class="num">₹10k SIP end</th><th class="num">SIP XIRR</th></tr></thead>
            <tbody>
              ${monthlyHorizonResults.map((r) => r.ok ? `
                <tr>
                  <td><strong>${r.y}Y</strong><div class="subtle" style="font-size:11px;">${formatMonthShort(r.startMonth)} → ${formatMonthShort(core.meta.completed_end_month)}</div></td>
                  <td class="num ${r.cagr < 0 ? "neg-val" : ""}">${fmtPct(r.cagr, { signed: true })}</td>
                  <td class="num">${fmtInr(r.lumpEnd)}</td>
                  <td class="num">${r.sipEnd !== null ? fmtInr(r.sipEnd) : "—"}</td>
                  <td class="num ${typeof r.sipXirr === "number" && r.sipXirr < 0 ? "neg-val" : ""}">${r.sipXirr !== null ? fmtPct(r.sipXirr, { signed: true }) : "—"}</td>
                </tr>
              ` : `
                <tr>
                  <td><strong>${r.y}Y</strong></td>
                  <td colspan="4" class="subtle">${escapeHtml(explainReason(r.reason, r.detail))}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <details class="panel daily-disclosure" style="margin-top:14px;overflow:hidden;">
        <summary>
          <span>Daily trailing returns (as of ${fund.lastDt ? formatDateShort(fund.lastDt) : "—"})</span>
        </summary>
        <div class="table-scroll">
          <table class="data-table">
            <thead><tr><th>Period</th><th class="num">Return (%)</th><th>Basis</th></tr></thead>
            <tbody>
              ${dailyRetRows.map(([lbl, v, basis]) => `
                <tr>
                  <td><strong>${escapeHtml(lbl)}</strong></td>
                  <td class="num ${typeof v === "number" && v < 0 ? "neg-val" : ""}">${typeof v === "number" ? fmtPct(v, { signed: true }) : `<span class="na-cell" tabindex="0" data-tip="Insufficient daily history or gap outside ±10d window">—</span>`}</td>
                  <td class="subtle">${escapeHtml(basis)}</td>
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </details>

      ${calYears.length ? `
        <div class="panel" style="margin-top:20px;overflow:hidden;">
          <div class="period-table-head">
            <h3>Calendar-year returns</h3>
            <span class="subtle">Click a year to expand monthly returns (current month marked partial through latest NAV)</span>
          </div>
          <div class="table-scroll">
            <table class="data-table" id="fundCalTable">
              <thead>
                <tr>
                  <th>Year</th>
                  <th class="num">Return (%)</th>
                  <th>Period</th>
                  <th class="num">Details</th>
                </tr>
              </thead>
              <tbody>
                ${calYears.map((yr) => `
                  <tr data-cal-yr="${escapeHtml(yr.key)}" style="cursor:pointer;">
                    <td><strong>${escapeHtml(yr.label)}</strong></td>
                    <td class="num ${typeof yr.value === "number" && yr.value < 0 ? "neg-val" : ""}">${yr.value !== null ? fmtPct(yr.value, { signed: true }) : `<span class="na-cell" tabindex="0" data-tip="${escapeHtml(explainReason(yr.reason, yr.detail))}">—</span>`}</td>
                    <td class="subtle">${formatMonthShort(yr.startMonth)} → ${yr.endDateLabel ? escapeHtml(yr.endDateLabel) : formatMonthShort(yr.endMonth)}</td>
                    <td class="num"><button type="button" class="btn btn-sm btn-ghost" data-cal-toggle="${escapeHtml(yr.key)}">${state.expandedCalYear === yr.key ? "Hide" : "Months"}</button></td>
                  </tr>
                  ${state.expandedCalYear === yr.key ? `
                    <tr class="expanded-row">
                      <td colspan="4">
                        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(100px,1fr));gap:8px;">
                          ${yr.monthly.map((m) => `
                            <div style="border:1px solid ${m.partial ? "var(--accent-border)" : "var(--line)"};border-radius:6px;padding:6px 8px;background:${m.partial ? "var(--accent-wash)" : "#fff"};">
                              <div class="subtle" style="font-size:11.5px;">${formatMonthShort(m.month)}${m.partial ? " *" : ""}</div>
                              <div class="num ${typeof m.value === "number" && m.value < 0 ? "neg-val" : ""}" style="font-weight:600;font-size:13px;">${m.value !== null ? fmtPct(m.value, { signed: true }) : "—"}</div>
                              ${m.partial ? `<div class="subtle" style="font-size:10.5px;">to ${escapeHtml(formatDateShort(m.date))}</div>` : ""}
                            </div>
                          `).join("")}
                        </div>
                      </td>
                    </tr>
                  ` : ""}
                `).join("")}
              </tbody>
            </table>
          </div>
        </div>
      ` : ""}
    </section>

    ${perf.ok && info.hasSeries ? `
      <section class="fund-section" id="consistency">
        <div class="section-head">
          <div>
            <h2>Rolling consistency ${infoTipBtn("Monthly-stepped full-window CAGRs across all eligible observations. Overlapping windows are descriptive, not independent trials.", "#risk")}</h2>
            <p class="subtle" style="margin:2px 0 0;">Each window starts one month after the previous one.</p>
          </div>
          <div class="seg-group" role="group" aria-label="Rolling window">
            ${[12, 36, 60, 84, 120, 180, 240].map((w) => `
              <button type="button" class="seg-btn${state.rollingWin === w ? " active" : ""}" data-rw="${w}">${w / 12}Y</button>
            `).join("")}
          </div>
        </div>
        <div id="fundRollingWrap"></div>
      </section>

      <section class="fund-section" id="risk">
        <div class="section-head">
          <div>
            <h2>Risk &amp; recovery ${infoTipBtn("Sample std dev of monthly returns × √12. Sharpe & Sortino use the liquid-fund proxy rate.", "#risk")}</h2>
            <p class="subtle" style="margin:2px 0 0;">Completed-month series; scalar daily maximum drawdown shown separately.</p>
          </div>
        </div>
        <div class="kpi-row">
          <div class="kpi-item">
            <div class="kpi-lbl">3Y volatility (ann.)</div>
            <div class="kpi-val">${risk3ySim?.ok && risk3ySim.vol !== null ? fmtPct(risk3ySim.vol) : "—"}</div>
            <div class="kpi-sub">36 completed monthly returns</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-lbl">3Y Sharpe ratio</div>
            <div class="kpi-val">${risk3ySim?.ok && risk3ySim.sharpe !== null ? fmtNum(risk3ySim.sharpe) : "—"}</div>
            <div class="kpi-sub">vs liquid-fund proxy</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-lbl">3Y Sortino ratio</div>
            <div class="kpi-val">${risk3ySim?.ok && risk3ySim.sortino !== null ? fmtNum(risk3ySim.sortino) : "—"}</div>
            <div class="kpi-sub">MAR = monthly proxy rate</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-lbl">Max DD (full monthly)</div>
            <div class="kpi-val ${fullDdSim?.maxDrawdown < 0 ? "neg-val" : ""}">${fullDdSim?.ok ? fmtPct(fullDdSim.maxDrawdown) : "—"}</div>
            <div class="kpi-sub">${info.gapMonths.length ? `Blocked by gap (${info.gapMonths[0]})` : (fullDdSim?.maxDrawdownEpisode ? `${formatMonthShort(fullDdSim.maxDrawdownEpisode.peakMonth)} → ${formatMonthShort(fullDdSim.maxDrawdownEpisode.troughMonth)}` : "—")}</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-lbl">Max DD (daily scalar)</div>
            <div class="kpi-val ${detail?.max_dd_daily < 0 ? "neg-val" : ""}">${detail?.max_dd_daily != null ? fmtPct(detail.max_dd_daily) : "—"}</div>
            <div class="kpi-sub">No daily curve in v1</div>
          </div>
          <div class="kpi-item">
            <div class="kpi-lbl">Recovery duration</div>
            <div class="kpi-val">${fullDdSim?.ok ? `${fullDdSim.isRecovered ? `${fullDdSim.longestCompletedMonths} mo max` : `${fullDdSim.ongoingRecoveryMonths} mo ongoing`}` : "—"}</div>
            <div class="kpi-sub">${fullDdSim?.ok ? (fullDdSim.isRecovered ? "Currently at peak" : `Current DD ${fmtPct(fullDdSim.currentDrawdown)}`) : "—"}</div>
          </div>
        </div>

        <div class="panel" style="overflow:hidden;margin-top:16px;">
          <div class="period-table-head">
            <h3>Calendar stress windows</h3>
            <span class="subtle">Product-defined calendar periods (not official peak-to-trough dates)</span>
          </div>
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Event</th><th>Window</th><th class="num">Change</th><th class="num">Max intra-DD</th><th>Recovery</th><th class="num">Next 1Y</th><th class="num">Next 3Y</th></tr></thead>
              <tbody>
                ${eventResults.map((ev) => `
                  <tr>
                    <td><strong>${escapeHtml(ev.label)}</strong></td>
                    <td class="subtle">${formatMonthShort(ev.startMonth)} – ${formatMonthShort(ev.endMonth)}</td>
                    <td class="num ${typeof ev.eventReturnPct === "number" && ev.eventReturnPct < 0 ? "neg-val" : ""}">${ev.eventReturnPct !== null ? fmtPct(ev.eventReturnPct, { signed: true }) : "—"}</td>
                    <td class="num ${typeof ev.minDrawdownPct === "number" && ev.minDrawdownPct < 0 ? "neg-val" : ""}">${ev.minDrawdownPct !== null ? fmtPct(ev.minDrawdownPct) : "—"}</td>
                    <td class="subtle">${ev.status === "at_or_above_start" ? "At or above start" : (ev.status === "recovered" ? `${ev.recoveryMonthsFromEnd} mo (${formatMonthShort(ev.recoveryMonth)})` : (ev.status === "unrecovered" ? "Unrecovered through cutoff" : explainReason(ev.reason, ev.detail)))}</td>
                    <td class="num ${typeof ev.followUp1YPct === "number" && ev.followUp1YPct < 0 ? "neg-val" : ""}">${ev.followUp1YPct !== null ? fmtPct(ev.followUp1YPct, { signed: true }) : "—"}</td>
                    <td class="num ${typeof ev.followUp3YPct === "number" && ev.followUp3YPct < 0 ? "neg-val" : ""}">${ev.followUp3YPct !== null ? fmtPct(ev.followUp3YPct, { signed: true }) : "—"}</td>
                  </tr>
                `).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    ` : ""}

    <section class="fund-section" id="costs">
      <div class="section-head">
        <div>
          <h2>Management, costs &amp; documents</h2>
          <p class="subtle" style="margin:2px 0 0;">Source excerpts preserved verbatim with disclosure dates; no manager tenure inference.</p>
        </div>
      </div>
      <div class="two-col-grid">
        <div class="panel panel-pad">
          <h3 style="margin-bottom:10px;">Total expense ratio breakdown</h3>
          ${detail?.ter_detail ? `
            <div class="fact-row"><span class="fact-lbl">Disclosure date</span><span class="fact-val">${escapeHtml(detail.ter_detail.date || terDate || "—")}</span></div>
            <div class="fact-row"><span class="fact-lbl">Match method</span><span class="fact-val">${escapeHtml(detail.ter_method || "—")}</span></div>
            <div class="fact-row"><span class="fact-lbl">Direct TER</span><span class="fact-val">${detail.ter_detail.d_ter != null ? fmtPct(detail.ter_detail.d_ter) : "—"}<small>BER ${detail.ter_detail.d_ber ?? "—"}% · Brok ${detail.ter_detail.d_brok ?? "—"}% · Stat ${detail.ter_detail.d_stat ?? "—"}%</small></span></div>
            <div class="fact-row"><span class="fact-lbl">Regular TER</span><span class="fact-val">${detail.ter_detail.r_ter != null ? fmtPct(detail.ter_detail.r_ter) : "—"}<small>BER ${detail.ter_detail.r_ber ?? "—"}% · Brok ${detail.ter_detail.r_brok ?? "—"}% · Stat ${detail.ter_detail.r_stat ?? "—"}%</small></span></div>
            ${fund.terGap !== null ? `<div class="fact-row"><span class="fact-lbl">Regular − Direct gap</span><span class="fact-val">${fmtNum(fund.terGap)} pp</span></div>` : ""}
          ` : `<p class="subtle">Detailed fee breakdown unavailable for this plan.</p>`}
          ${fund.te !== null ? `<div class="fact-row"><span class="fact-lbl">Tracking error</span><span class="fact-val">${fmtPct(fund.te)}<small>${escapeHtml(detail?.te_date || "Date unavailable")} ${detail?.te_bench ? `· ${escapeHtml(detail.te_bench)}` : ""}</small></span></div>` : ""}
        </div>

        <div class="panel panel-pad">
          <h3 style="margin-bottom:10px;">Document excerpts</h3>
          <div style="margin-bottom:12px;">
            <div class="subtle" style="font-weight:600;margin-bottom:3px;">Fund manager (SSD excerpt)</div>
            <div style="font-size:13.5px;color:var(--ink);line-height:20px;">${escapeHtml(detail?.ssd?.fund_manager || "Not disclosed in this release.")}</div>
          </div>
          <div style="margin-bottom:12px;">
            <div class="subtle" style="font-weight:600;margin-bottom:3px;">Exit load (SSD excerpt — may be truncated)</div>
            <div style="font-size:13.5px;color:var(--ink);line-height:20px;">${escapeHtml(detail?.ssd?.exit_load || "Not disclosed in this release.")}</div>
          </div>
          ${fund.prev.length ? `<div style="margin-bottom:12px;"><div class="subtle" style="font-weight:600;margin-bottom:3px;">Former names</div><div style="font-size:13.5px;">${fund.prev.map(escapeHtml).join(" · ")}</div></div>` : ""}
          <div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:10px;">
            ${validSsdUrl ? `<a class="btn btn-sm" href="${escapeHtml(validSsdUrl)}" target="_blank" rel="noopener noreferrer">SSD XML source ↗</a>` : ""}
            ${validAmcUrl ? `<a class="btn btn-sm" href="${escapeHtml(validAmcUrl)}" target="_blank" rel="noopener noreferrer">AMC website ↗</a>` : ""}
          </div>
        </div>
      </div>
    </section>

    ${hasRp ? `
      <section class="fund-section" id="disclosures">
        <div class="section-head">
          <div>
            <h2>Liquidity &amp; cap mix disclosure</h2>
            <p class="subtle" style="margin:2px 0 0;">From mid/small-cap stress report (${escapeHtml(detail.rp.as_of || "date unavailable")}). Investor concentration is distinct from top-10 stock holdings.</p>
          </div>
        </div>
        <div class="kpi-row">
          <div class="kpi-item"><div class="kpi-lbl">Scheme AUM</div><div class="kpi-val">${detail.rp.aum_cr != null ? fmtCrore(detail.rp.aum_cr, 2) : "—"}</div><div class="kpi-sub">As of ${escapeHtml(detail.rp.as_of || "—")}</div></div>
          <div class="kpi-item"><div class="kpi-lbl">25% liquidation</div><div class="kpi-val">${detail.rp.s25 != null ? `${detail.rp.s25} days` : "—"}</div></div>
          <div class="kpi-item"><div class="kpi-lbl">50% liquidation</div><div class="kpi-val">${detail.rp.s50 != null ? `${detail.rp.s50} days` : "—"}</div></div>
          <div class="kpi-item"><div class="kpi-lbl">Top-10 investor share</div><div class="kpi-val">${detail.rp.top10_inv_pct != null ? fmtPct(detail.rp.top10_inv_pct) : "—"}</div><div class="kpi-sub">Unitholders, not stocks</div></div>
          ${capOk ? `
            <div class="kpi-item"><div class="kpi-lbl">Reported cap mix</div><div class="kpi-val" style="font-size:15px;">LC ${detail.rp.lc ?? 0}% · MC ${detail.rp.mc ?? 0}% · SC ${detail.rp.sc ?? 0}%</div><div class="kpi-sub">Cash ${detail.rp.cash ?? 0}% (sum validated)</div></div>
          ` : `<div class="kpi-item"><div class="kpi-lbl">Reported cap mix</div><div class="kpi-val">—</div><div class="kpi-sub">Suppressed (cap sum check failed)</div></div>`}
        </div>
      </section>
    ` : ""}

    ${peerCodes.length ? `
      <section class="fund-section" id="peers">
        <div class="section-head">
          <div>
            <h2>${escapeHtml(fund.cat)} peers (${escapeHtml(fund.plan)} · ${escapeHtml(fund.opt)})</h2>
            <p class="subtle" style="margin:2px 0 0;">${peerCodes.length} active unflagged plans under current category classification (survivorship bias applies).</p>
          </div>
          <a class="btn btn-sm" href="screener.html?q=${encodeURIComponent(`plan:${fund.plan.toLowerCase()} option:${fund.opt.toLowerCase()} group:"${fund.grp}" category:"${fund.cat}"`)}${pinSuffix}">All peers in Screener →</a>
        </div>
        <div class="panel" style="overflow:hidden;">
          <div class="table-scroll">
            <table class="data-table">
              <thead><tr><th>Scheme</th><th class="num">TER</th><th class="num">3Y CAGR</th><th class="num">5Y CAGR</th><th class="num">Action</th></tr></thead>
              <tbody>
                ${peerCodes.slice(0, 12).map((pc) => {
                  const pf = core.byCode[pc];
                  if (!pf) return "";
                  const isSelf = pc === fund.code;
                  const m3 = selectField(pf, "monthly3y", { families: { returns_monthly: returnsMonthly } }, false);
                  const m5 = selectField(pf, "monthly5y", { families: { returns_monthly: returnsMonthly } }, false);
                  return `
                    <tr${isSelf ? ` style="background:var(--accent-wash);"` : ""}>
                      <td><a href="fund.html?code=${encodeURIComponent(pc)}${pinSuffix}" style="font-weight:${isSelf ? 650 : 500};color:var(--ink);">${escapeHtml(pf.name)}</a>${isSelf ? ` <span class="subtle">(current)</span>` : ""}</td>
                      <td class="num">${pf.ter !== null ? fmtPct(pf.ter) : "—"}</td>
                      <td class="num ${typeof m3 === "number" && m3 < 0 ? "neg-val" : ""}">${m3 !== null ? fmtPct(m3, { signed: true }) : "—"}</td>
                      <td class="num ${typeof m5 === "number" && m5 < 0 ? "neg-val" : ""}">${m5 !== null ? fmtPct(m5, { signed: true }) : "—"}</td>
                      <td class="num">${isSelf ? `<span class="subtle">—</span>` : `<a class="btn btn-sm" href="compare.html?funds=${encodeURIComponent(`${fund.code},${pc}`)}${pinSuffix}">Compare</a>`}</td>
                    </tr>
                  `;
                }).join("")}
              </tbody>
            </table>
          </div>
        </div>
      </section>
    ` : ""}

    <section class="fund-section" id="coverage">
      <h2>Coverage &amp; data limitations</h2>
      <div class="panel panel-pad" style="margin-top:12px;">
        <p class="muted" style="margin:0 0 10px;font-size:14px;">
          Release <strong class="mono">${escapeHtml(core.releaseId)}</strong> · Daily cutoff ${formatDateShort(core.dataAsOf)} · Completed months through ${formatDateShort(core.completedEndDate)}.
          Observed history covers ${info.hasSeries ? `${formatMonthShort(info.startMonth)} – ${formatMonthShort(info.endMonth)} (${info.validCount} months${info.gapMonths.length ? `, missing: ${info.gapMonths.join(", ")}` : ", gap-free"})` : "no completed month yet"}.
        </p>
        <p class="subtle" style="margin:0;">
          Security-level stock holdings, official TRI index series, and complete distribution-adjusted IDCW histories are unavailable in this release.
          <a href="methodology.html${pinFirst}#limitations">Read full methodology &amp; limitations →</a>
        </p>
      </div>
    </section>
  `;

  // Wire buttons
  document.getElementById("btnBookmark")?.addEventListener("click", (e) => {
    const res = toggleBookmark(fund.code);
    e.currentTarget.setAttribute("aria-pressed", String(res.added));
    e.currentTarget.textContent = res.added ? "★ Bookmarked" : "☆ Bookmark";
    showToast(res.ok ? (res.added ? "Bookmarked locally on this device." : "Removed from bookmarks.") : "Updated in session memory only (storage unavailable).", { error: !res.ok });
  });

  document.getElementById("btnAddToLab")?.addEventListener("click", () => {
    stageLabTransfer({ codes: [fund.code], source: "fund", mode: state.mode === "sip" || state.mode === "stepup" ? state.mode : "lumpsum" });
    window.location.href = `backtest.html${pinFirst}`;
  });

  // Calendar expanders
  root.querySelectorAll("[data-cal-toggle]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const k = btn.getAttribute("data-cal-toggle");
      state.expandedCalYear = state.expandedCalYear === k ? null : k;
      renderAllSections();
    });
  });

  // Rolling window selector
  root.querySelectorAll("[data-rw]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.rollingWin = Number(btn.getAttribute("data-rw"));
      root.querySelectorAll("[data-rw]").forEach((b) => b.classList.toggle("active", b === btn));
      renderRollingSection();
      if (state.mode === "rolling") { syncUrl(); renderHeroChart(); }
    });
  });

  // Section anchors active highlight
  const navLinks = root.querySelectorAll("#fundAnchorNav a");
  navLinks.forEach((a) => {
    a.addEventListener("click", () => {
      navLinks.forEach((x) => x.classList.remove("active"));
      a.classList.add("active");
    });
  });

  renderHeroChart();
  if (perf.ok && info.hasSeries) renderRollingSection();
}

function renderRollingSection() {
  const wrap = document.getElementById("fundRollingWrap");
  if (!wrap) return;
  const ser = seriesMap[fund.code];
  const aligned = alignFundArray(ser, core.meta.months.length);
  const allowRef = allowsDefaultEquityReference(fund.grp);
  const refAligned = allowRef ? buildAlignedReferenceSeries(state.refId, core.meta, seriesMap)?.values : null;

  const items = [];
  const selectedRoll = computeRollingCagr(aligned, core.meta.months, core.meta.month_end_dates, state.rollingWin, refAligned);

  for (const w of [12, 36, 60, 84, 120, 180, 240]) {
    const r = w === state.rollingWin
      ? selectedRoll
      : computeRollingCagr(aligned, core.meta.months, core.meta.month_end_dates, w, null);
    if (r.count > 0) {
      items.push({
        label: `${w / 12}Y Rolling`,
        n: r.count,
        p10: r.p10, q1: r.q1, median: r.median, q3: r.q3, p90: r.p90
      });
    }
  }

  wrap.innerHTML = `
    <div class="kpi-row">
      <div class="kpi-item"><div class="kpi-lbl">${state.rollingWin / 12}Y windows</div><div class="kpi-val">${selectedRoll.count}</div><div class="kpi-sub">${selectedRoll.singleWindow ? "Single window only" : (selectedRoll.firstEndMonth ? `${formatMonthShort(selectedRoll.firstEndMonth)} – ${formatMonthShort(selectedRoll.lastEndMonth)}` : "Insufficient history")}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Median / Mean</div><div class="kpi-val">${selectedRoll.median !== null ? `${fmtPct(selectedRoll.median, { signed: true })}` : "—"}</div><div class="kpi-sub">Mean ${selectedRoll.mean !== null ? fmtPct(selectedRoll.mean, { signed: true }) : "—"}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Low / High</div><div class="kpi-val" style="font-size:16px;">${selectedRoll.min !== null ? `${fmtPct(selectedRoll.min, { signed: true })} / ${fmtPct(selectedRoll.max, { signed: true })}` : "—"}</div><div class="kpi-sub">${selectedRoll.minRange ? `Min ended ${formatMonthShort(selectedRoll.minRange.endMonth)}` : "—"}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Positive (&gt;0%)</div><div class="kpi-val">${selectedRoll.posPct !== null ? fmtPct(selectedRoll.posPct, { decimals: 1 }) : "—"}</div><div class="kpi-sub">${selectedRoll.posCount} of ${selectedRoll.count} windows</div></div>
      ${allowRef ? `<div class="kpi-item"><div class="kpi-lbl">Beat Nifty 50 proxy</div><div class="kpi-val">${selectedRoll.beatPct !== null ? fmtPct(selectedRoll.beatPct, { decimals: 1 }) : "—"}</div><div class="kpi-sub">${selectedRoll.beatCount}/${selectedRoll.beatEligible}${selectedRoll.tieCount ? ` (${selectedRoll.tieCount} ties)` : ""}</div></div>` : ""}
    </div>
    <div id="fundDistBars"></div>
  `;
  renderDistributionBars(wrap.querySelector("#fundDistBars"), {
    title: `${fund.name} · Rolling CAGR distribution`,
    subtitle: "Observed monthly-stepped full-window CAGRs",
    sourceLine: `AMFI ${fund.code} · Through ${formatMonthShort(core.meta.completed_end_month)}`,
    exportName: `mfindex-${fund.code}-rolling-dist`,
    items
  });
}

async function boot() {
  parseUrlParams();
  try {
    core = await loadCore();
    updateFooterAndPin({
      releaseId: core.releaseId,
      dataAsOf: core.dataAsOf,
      completedEndDate: core.completedEndDate
    }, core.pinnedByUrl ? core.releaseId : null);

    if (!state.code) {
      renderPickerState("");
      return;
    }
    if (!core.validCodes.has(state.code)) {
      renderPickerState(`Plan code <strong class="mono">${escapeHtml(state.code)}</strong> is outside this release (${escapeHtml(core.releaseId)}).`);
      return;
    }

    fund = core.byCode[state.code];
    document.title = `${fund.name} · MFIndex`;
    recordRecentFund(fund);
    twinInfo = getVerifiedTwin(fund, core.byCode);

    const neededCodes = [fund.code];
    if (twinInfo.twin) neededCodes.push(twinInfo.twin.code);
    for (const refKey of ["nifty50_direct", "nifty50_regular"]) {
      if (core.meta.benchmark_standins?.[refKey]?.code) neededCodes.push(core.meta.benchmark_standins[refKey].code);
    }

    const [covData, catData, rmData, sMap, dMap] = await Promise.all([
      loadCoverage(),
      loadCategories(),
      loadFamily("returns_monthly"),
      loadSeries(neededCodes),
      loadDetails([fund.code])
    ]);
    coverage = covData;
    categories = catData;
    returnsMonthly = rmData;
    seriesMap = sMap;
    detail = dMap[fund.code] || null;

    chooseDefaultRangeIfUnavailable();
    renderAllSections();
  } catch (err) {
    renderFatalLoadError(root, err, () => boot());
  }
}

boot();
