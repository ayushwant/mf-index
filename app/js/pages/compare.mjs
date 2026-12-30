/* Compare Funds page controller (D5): 2-5 plans on identical dates, amounts, and modes. */

import { mountShell, updateFooterAndPin, showToast, getThemeColors, renderFatalLoadError } from "../ui/shell.mjs";
import { mountGroupedSearch } from "../ui/search.mjs";
import { renderLineChart } from "../ui/chart.mjs";
import { renderColumnPicker } from "../ui/column-picker.mjs";
import { loadCore, loadSeries, loadDetails, loadFamily, getPinnedReleaseFromUrl } from "../data_client.js";
import { COMPARE_COLUMN_DEFS } from "../domain/columns.mjs";
import { computeInformationRatio } from "../domain/taxonomy.mjs";
import {
  isPerformanceEligible, findCommonContiguousSuffix, checkContinuousWindow, explainReason
} from "../domain/eligibility.mjs";
import {
  allowsDefaultEquityReference, EVENT_WINDOWS, REFERENCE_LABELS, median
} from "../domain/cohorts.mjs";
import {
  formatMonthShort, formatDateShort, resolveRangeIndices, HORIZON_MONTHS
} from "../domain/dates.mjs";
import {
  simulateStrict, buildAlignedReferenceSeries
} from "../domain/simulate.mjs";
import {
  computePearsonCorrelation, computeRollingCagr, evaluateEventWindow
} from "../domain/risk.mjs";
import {
  escapeHtml, fmtInr, fmtCrore, fmtPct, fmtNum
} from "../ui/formats.mjs";
import {
  getSavedComparisons, saveSavedComparisons, getLastCompare, saveLastCompare, stageLabTransfer
} from "../state/prefs.mjs";

const F = window.MF_FINANCE;
const pinnedRelease = getPinnedReleaseFromUrl();
const pinSuffix = pinnedRelease ? `&release=${encodeURIComponent(pinnedRelease)}` : "";
const pinFirst = pinnedRelease ? `?release=${encodeURIComponent(pinnedRelease)}` : "";

mountShell({ activePage: "compare", title: "Compare funds", pinnedReleaseId: pinnedRelease });

const root = document.getElementById("compareRoot");
let core = null;
let seriesMap = {};
let detailMap = {};
let taxonomyFam = null;
let restoredFromLast = false;

let state = {
  codes: [],          // ordered valid codes (max 5)
  invalidCodes: [],   // incoming unknown/ineligible codes shown with Remove/Replace
  oversizeNotice: false,
  mode: "lumpsum",    // lumpsum | sip | stepup
  amount: 100000,
  monthly: 10000,
  step: 10,
  range: "5y",        // 1y|3y|5y|7y|10y|15y|20y|common|custom
  from: "",
  to: "",
  ref: "nifty50_spliced", // none | nifty50_spliced | nifty500_direct | ...
  diffOnly: false,
  baseCode: "",       // optional baseline code for delta display
  colsOpen: false,
  colIds: null,       // null -> default COMPARE_COLUMN_DEFS
  colSearch: "",
  activeColViewId: null
};

const hiddenSeriesIds = new Set();

function parseUrl() {
  const sp = new URLSearchParams(window.location.search);
  const rawFunds = sp.get("funds");
  if (rawFunds) {
    const parts = rawFunds.split(",").map((s) => s.trim()).filter(Boolean);
    const unique = [];
    for (const p of parts) {
      if (!unique.includes(p)) unique.push(p);
    }
    if (unique.length > 5) {
      state.oversizeNotice = true;
      state.invalidCodes = unique;
      state.codes = [];
    } else {
      for (const c of unique) {
        if (core.validCodes.has(c)) state.codes.push(c);
        else state.invalidCodes.push(c);
      }
    }
  }
  const m = sp.get("mode")?.toLowerCase();
  if (m && ["lumpsum", "sip", "stepup"].includes(m)) state.mode = m;
  const amt = Number(sp.get("amount"));
  if (Number.isFinite(amt) && amt >= 100) state.amount = amt;
  const mo = Number(sp.get("monthly"));
  if (Number.isFinite(mo) && mo >= 100) state.monthly = mo;
  const st = Number(sp.get("step"));
  if (Number.isFinite(st) && st >= 0 && st <= 100) state.step = st;
  const r = sp.get("range")?.toLowerCase();
  if (r && ["1y", "3y", "5y", "7y", "10y", "15y", "20y", "common", "custom"].includes(r)) state.range = r;
  if (sp.get("from")) state.from = sp.get("from");
  if (sp.get("to")) state.to = sp.get("to");
  if (sp.get("ref")) state.ref = sp.get("ref");
  if (sp.get("diff") === "1") state.diffOnly = true;
  if (sp.get("base")) state.baseCode = sp.get("base");
}

function buildShareUrl(pinCurrent = false) {
  const u = new URL(window.location.href);
  u.search = "";
  if (state.codes.length) u.searchParams.set("funds", state.codes.join(","));
  u.searchParams.set("mode", state.mode);
  if (state.mode === "lumpsum") u.searchParams.set("amount", String(state.amount));
  else u.searchParams.set("monthly", String(state.monthly));
  if (state.mode === "stepup") u.searchParams.set("step", String(state.step));
  u.searchParams.set("range", state.range);
  if (state.range === "custom" && state.from && state.to) {
    u.searchParams.set("from", state.from);
    u.searchParams.set("to", state.to);
  }
  u.searchParams.set("ref", state.ref);
  if (state.diffOnly) u.searchParams.set("diff", "1");
  if (state.baseCode && state.codes.includes(state.baseCode)) u.searchParams.set("base", state.baseCode);
  if (pinCurrent && core?.releaseId) u.searchParams.set("release", core.releaseId);
  else if (pinnedRelease) u.searchParams.set("release", pinnedRelease);
  return u.toString();
}

function syncUrl() {
  window.history.replaceState({}, "", buildShareUrl(false));
  if (state.codes.length) {
    saveLastCompare({
      codes: state.codes, mode: state.mode, amount: state.amount,
      monthly: state.monthly, step: state.step, range: state.range,
      from: state.from, to: state.to, ref: state.ref
    });
  }
}

function openFundPickerModal(replaceIdx = null, opener = document.activeElement) {
  const backdrop = document.createElement("div");
  backdrop.className = "dialog-backdrop open";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.innerHTML = `
    <div class="dialog-panel">
      <div class="dialog-head">
        <h3>${replaceIdx !== null ? "Replace fund" : "Add fund to compare"}</h3>
        <button type="button" class="btn btn-sm btn-ghost" data-close>Close</button>
      </div>
      <div class="dialog-body">
        <div id="cmpPickerMount"></div>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);
  const close = () => { backdrop.remove(); opener?.focus?.(); };
  backdrop.querySelector("[data-close]").addEventListener("click", close);
  backdrop.addEventListener("click", (e) => { if (e.target === backdrop) close(); });
  backdrop.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });

  const ctrl = mountGroupedSearch(backdrop.querySelector("#cmpPickerMount"), {
    fundsOnly: true,
    dropdown: false,
    pinnedReleaseId: pinnedRelease,
    placeholder: "Search active fund name, code, or ISIN…",
    loadData: () => Promise.resolve(core),
    onSelectFund: async (f) => {
      if (state.codes.includes(f.code)) {
        showToast(`${f.name} is already selected.`, { error: true });
        return;
      }
      if (replaceIdx !== null) state.codes[replaceIdx] = f.code;
      else if (state.codes.length < 5) state.codes.push(f.code);
      close();
      await ensureDataAndRender();
    }
  });
  setTimeout(() => ctrl.focus(), 20);
}

async function ensureDataAndRender() {
  syncUrl();
  const needed = [...state.codes];
  for (const k of ["nifty50_direct", "nifty50_regular", "nifty500_direct", "midcap150_direct", "smallcap250_direct", "next50_direct"]) {
    if (core.meta.benchmark_standins?.[k]?.code) needed.push(core.meta.benchmark_standins[k].code);
  }
  const [sMap, dMap] = await Promise.all([loadSeries(needed), loadDetails(state.codes)]);
  seriesMap = sMap;
  detailMap = dMap;
  render();
}

function resolveEffectiveSpan(eligibleCodes) {
  const E = core.meta.months.length - 1;
  if (!eligibleCodes.length) return { ok: false, reason: "invalid_input" };
  if (state.range === "common") {
    return findCommonContiguousSuffix(eligibleCodes, seriesMap, core.meta.months, E);
  }
  const res = resolveRangeIndices(core.meta, state.range, E, state.from, state.to);
  if (!res.valid) return { ok: false, reason: res.reason, detail: res.detail };
  for (const c of eligibleCodes) {
    const chk = checkContinuousWindow(seriesMap[c], res.startIdx, res.endIdx, core.meta.months);
    if (!chk.ok) {
      return {
        ok: false,
        reason: chk.reason,
        detail: `${core.byCode[c].name} (${c}): ${chk.detail}`,
        limitingCode: c
      };
    }
  }
  return { ok: true, startIdx: res.startIdx, endIdx: res.endIdx };
}

function exportCsv(eligibleCodes, sims, span) {
  const sec = window.MF_SECURITY;
  const csv = (v) => sec ? sec.csvCell(v) : (v === null || v === undefined ? "" : String(v));
  const lines = [
    ["Metric", "Unit", "Start", "End", "Release", ...eligibleCodes.map((c) => `${core.byCode[c].name} (${c})`)].map(csv).join(",")
  ];
  const push = (label, unit, getter) => {
    lines.push([label, unit, core.meta.months[span.startIdx], core.meta.months[span.endIdx], core.releaseId, ...eligibleCodes.map((c, i) => getter(c, sims[i]))].map(csv).join(","));
  };
  push("Total invested", "INR", (_, s) => s?.ok ? Math.round(s.totalInvested) : null);
  push("Ending value", "INR", (_, s) => s?.ok ? Math.round(s.endValue) : null);
  push("Net gain", "INR", (_, s) => s?.ok ? Math.round(s.gain) : null);
  push(state.mode === "lumpsum" ? "CAGR" : "XIRR", "%", (_, s) => s?.ok ? (state.mode === "lumpsum" ? s.cagr : s.xirr) : null);
  push("Volatility (ann.)", "%", (_, s) => s?.ok ? s.vol : null);
  push("Max drawdown (monthly)", "%", (_, s) => s?.ok ? s.maxDrawdown : null);
  push("Sharpe", "ratio", (_, s) => s?.ok ? s.sharpe : null);
  push("TER (plan)", "%", (c) => core.byCode[c].ter);
  push("Scheme AUM", "INR Cr", (c) => core.byCode[c].aum);
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `mfindex-compare-${core.releaseId}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast("CSV exported with dates, units, and release ID.");
}

function render() {
  const theme = getThemeColors();
  const slotHtml = [];
  for (let i = 0; i < state.codes.length; i++) {
    const code = state.codes[i];
    const f = core.byCode[code];
    const perf = isPerformanceEligible(f);
    const dotColor = theme.series[i % theme.series.length];
    slotHtml.push(`
      <div class="slot-card">
        <div>
          <div style="display:flex;align-items:center;gap:7px;">
            <span style="width:9px;height:9px;border-radius:99px;background:${dotColor};flex-shrink:0;"></span>
            <a href="fund.html?code=${encodeURIComponent(code)}${pinSuffix}" class="slot-name">${escapeHtml(f.name)}</a>
          </div>
          <div class="slot-sub">${escapeHtml(f.cat)} · ${escapeHtml(f.plan)} · ${escapeHtml(f.opt)}${!perf.ok ? ` · <span class="neg-val">Ineligible</span>` : ""}</div>
        </div>
        <div class="slot-actions">
          <button type="button" data-replace="${i}">Replace</button>
          <button type="button" data-remove="${i}">Remove</button>
        </div>
      </div>
    `);
  }
  if (state.codes.length < 5) {
    slotHtml.push(`
      <button type="button" class="slot-card slot-card--empty" id="btnAddSlot" aria-label="Add fund to compare">
        <span style="font-size:20px;line-height:1;">+</span>
        <span style="font-size:13.5px;font-weight:500;">Add fund (${state.codes.length} of 5)</span>
      </button>
    `);
  }

  const eligibleCodes = state.codes.filter((c) => isPerformanceEligible(core.byCode[c]).ok);
  const allSameCohort = eligibleCodes.length >= 2 && eligibleCodes.every((c) => {
    const f0 = core.byCode[eligibleCodes[0]];
    const f = core.byCode[c];
    return f.grp === f0.grp && f.cat === f0.cat && f.plan === f0.plan && f.opt === f0.opt;
  });
  const anyEquity = eligibleCodes.some((c) => allowsDefaultEquityReference(core.byCode[c].grp));

  const savedList = getSavedComparisons();

  root.innerHTML = `
    <h1>Compare funds</h1>
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
      <div>
        <p class="subtle" style="margin:3px 0 0;">Compare 2–5 plans across identical completed-month dates and cash-flow assumptions.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        ${state.codes.length ? `<button type="button" class="btn btn-sm" id="btnSaveCmp">Save comparison</button>` : ""}
        ${state.codes.length >= 2 ? `<button type="button" class="btn btn-sm" id="btnCopyLink">Copy link</button>` : ""}
        ${eligibleCodes.length >= 1 ? `<button type="button" class="btn btn-sm btn-primary" id="btnSendLab">Send to Lab →</button>` : ""}
      </div>
    </div>

    ${state.oversizeNotice ? `
      <div class="banner banner--error" style="margin-bottom:14px;">
        <div><strong>Link rejected:</strong> Incoming comparison requested ${state.invalidCodes.length} codes (maximum is 5). No codes were silently dropped.</div>
        <button type="button" class="btn btn-sm" id="btnClearInvalid">Start fresh</button>
      </div>
    ` : ""}

    ${!state.oversizeNotice && state.invalidCodes.length ? `
      <div class="banner banner--warn" style="margin-bottom:14px;">
        <div><strong>Unrecognized codes in link:</strong> <span class="mono">${escapeHtml(state.invalidCodes.join(", "))}</span></div>
        <button type="button" class="btn btn-sm" id="btnClearInvalid">Dismiss</button>
      </div>
    ` : ""}

    <div class="compare-slots">${slotHtml.join("")}</div>

    ${savedList.length && state.codes.length < 2 ? `
      <div style="margin-bottom:16px;display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <span class="subtle">Saved comparisons:</span>
        ${savedList.slice(0, 6).map((sc, idx) => `
          <button type="button" class="pill" data-load-cmp="${idx}">${escapeHtml(sc.label)} (${sc.codes.length})</button>
        `).join("")}
      </div>
    ` : ""}

    ${state.codes.length === 0 ? `
      <div class="panel panel-pad" style="text-align:center;padding:44px 20px;">
        <h2>Choose 2 to 5 funds to compare</h2>
        <p class="muted" style="margin:8px 0 18px;">Add plans using the slots above or launch directly from Screener or Fund Details.</p>
        <div style="display:flex;justify-content:center;gap:10px;flex-wrap:wrap;">
          <button type="button" class="btn btn-primary" id="btnEmptyAdd1">+ Add first fund</button>
          <a class="btn" href="screener.html${pinFirst}">Pick from Screener</a>
        </div>
      </div>
    ` : state.codes.length === 1 ? `
      <div class="panel panel-pad" style="text-align:center;padding:36px 20px;">
        <h2>Add one more fund to compare</h2>
        <p class="muted" style="margin:8px 0 16px;">Selected: <strong>${escapeHtml(core.byCode[state.codes[0]].name)}</strong>.</p>
        <button type="button" class="btn btn-primary" id="btnEmptyAdd1">+ Add second fund</button>
      </div>
    ` : `
      <div class="compare-toolbar">
        <div class="seg-group" role="group" aria-label="Investment mode">
          <button type="button" class="seg-btn${state.mode === "lumpsum" ? " active" : ""}" data-cmode="lumpsum">Lump sum</button>
          <button type="button" class="seg-btn${state.mode === "sip" ? " active" : ""}" data-cmode="sip">SIP</button>
          <button type="button" class="seg-btn${state.mode === "stepup" ? " active" : ""}" data-cmode="stepup">Step-up SIP</button>
        </div>

        <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--ink-secondary);">
          ${state.mode === "lumpsum" ? "Amount ₹" : "Monthly ₹"}
          <input type="number" class="input num" id="inpCmpAmt" value="${state.mode === "lumpsum" ? state.amount : state.monthly}" min="100" max="1000000000" step="1000" style="width:118px;height:34px;" />
        </label>

        ${state.mode === "stepup" ? `
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--ink-secondary);">
            Step %/yr
            <input type="number" class="input num" id="inpCmpStep" value="${state.step}" min="0" max="100" step="1" style="width:68px;height:34px;" />
          </label>
        ` : ""}

        <div class="seg-group" role="group" aria-label="Period">
          ${["1y", "3y", "5y", "7y", "10y", "15y", "20y", "common"].map((r) => `
            <button type="button" class="seg-btn${state.range === r ? " active" : ""}" data-cr="${r}">${r === "common" ? "Common" : r.toUpperCase()}</button>
          `).join("")}
        </div>

        <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--ink-secondary);">
          Ref
          <select class="select" id="selCmpRef" style="height:34px;max-width:210px;">
            <option value="none"${state.ref === "none" ? " selected" : ""}>No reference</option>
            ${anyEquity || state.ref !== "none" ? `
              <option value="nifty50_spliced"${state.ref === "nifty50_spliced" ? " selected" : ""}>Nifty 50 linked proxy</option>
              <option value="nifty50_direct"${state.ref === "nifty50_direct" ? " selected" : ""}>Nifty 50 Direct (2013+)</option>
              <option value="nifty500_direct"${state.ref === "nifty500_direct" ? " selected" : ""}>Nifty 500 Direct (2019+)</option>
              <option value="midcap150_direct"${state.ref === "midcap150_direct" ? " selected" : ""}>Midcap 150 Direct (2019+)</option>
              <option value="smallcap250_direct"${state.ref === "smallcap250_direct" ? " selected" : ""}>Smallcap 250 Direct (2019+)</option>
            ` : ""}
          </select>
        </label>

        <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
          <input type="checkbox" id="chkDiffOnly" ${state.diffOnly ? "checked" : ""} style="accent-color:var(--accent);" />
          Differences only
        </label>
      </div>

      <div id="compareBody"></div>
    `}
  `;

  // Wire slot actions
  root.querySelector("#btnAddSlot")?.addEventListener("click", (e) => openFundPickerModal(null, e.currentTarget));
  root.querySelector("#btnEmptyAdd1")?.addEventListener("click", (e) => openFundPickerModal(null, e.currentTarget));
  root.querySelectorAll("[data-replace]").forEach((btn) => {
    btn.addEventListener("click", () => openFundPickerModal(Number(btn.getAttribute("data-replace")), btn));
  });
  root.querySelectorAll("[data-remove]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-remove"));
      const removed = state.codes.splice(idx, 1)[0];
      if (state.baseCode === removed) state.baseCode = "";
      syncUrl();
      render();
    });
  });
  root.querySelector("#btnClearInvalid")?.addEventListener("click", () => {
    state.invalidCodes = [];
    state.oversizeNotice = false;
    syncUrl();
    render();
  });
  root.querySelectorAll("[data-load-cmp]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const item = savedList[Number(btn.getAttribute("data-load-cmp"))];
      if (!item) return;
      state.codes = item.codes.filter((c) => core.validCodes.has(c)).slice(0, 5);
      if (item.mode) state.mode = item.mode;
      if (item.range) state.range = item.range;
      await ensureDataAndRender();
    });
  });

  root.querySelector("#btnCopyLink")?.addEventListener("click", async () => {
    const url = buildShareUrl(true);
    try {
      await navigator.clipboard.writeText(url);
      showToast("Reproducible comparison link copied (release & dates pinned).");
    } catch {
      showToast(url);
    }
  });
  root.querySelector("#btnSaveCmp")?.addEventListener("click", () => {
    const cur = getSavedComparisons();
    const label = state.codes.map((c) => core.byCode[c].name.split(" ").slice(0, 2).join(" ")).join(" vs ").slice(0, 48);
    cur.unshift({ id: `cmp_${Date.now()}`, label, codes: state.codes.slice(), mode: state.mode, range: state.range, ts: new Date().toISOString().slice(0, 10) });
    const ok = saveSavedComparisons(cur);
    showToast(ok ? "Saved comparison inside Compare." : "Saved in memory only (storage unavailable).", { error: !ok });
  });
  root.querySelector("#btnSendLab")?.addEventListener("click", () => {
    stageLabTransfer({
      codes: state.codes.filter((c) => isPerformanceEligible(core.byCode[c]).ok),
      source: "compare",
      mode: state.mode,
      lumpRupees: state.amount,
      monthlyRupees: state.monthly,
      stepPct: state.step,
      reference: state.ref === "none" ? null : state.ref
    });
    window.location.href = `backtest.html${pinFirst}`;
  });

  if (state.codes.length >= 2) {
    root.querySelectorAll("[data-cmode]").forEach((btn) => {
      btn.addEventListener("click", () => { state.mode = btn.getAttribute("data-cmode"); syncUrl(); render(); });
    });
    root.querySelectorAll("[data-cr]").forEach((btn) => {
      btn.addEventListener("click", () => { state.range = btn.getAttribute("data-cr"); syncUrl(); render(); });
    });
    root.querySelector("#inpCmpAmt")?.addEventListener("change", (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= 100 && v <= 1e9) {
        if (state.mode === "lumpsum") state.amount = v; else state.monthly = v;
        syncUrl(); render();
      } else {
        showToast("Enter an amount between ₹100 and ₹100 Cr.", { error: true });
      }
    });
    root.querySelector("#inpCmpStep")?.addEventListener("change", (e) => {
      const v = Number(e.target.value);
      if (Number.isFinite(v) && v >= 0 && v <= 100) { state.step = v; syncUrl(); render(); }
    });
    root.querySelector("#selCmpRef")?.addEventListener("change", (e) => { state.ref = e.target.value; syncUrl(); render(); });
    root.querySelector("#chkDiffOnly")?.addEventListener("change", (e) => { state.diffOnly = e.target.checked; syncUrl(); render(); });

    renderComparisonBody(eligibleCodes, allSameCohort);
  }
}

function renderComparisonBody(eligibleCodes, allSameCohort) {
  const body = document.getElementById("compareBody");
  if (!body) return;
  if (eligibleCodes.length < 2) {
    body.innerHTML = `<div class="banner banner--warn">At least two Growth, Active, unflagged plans with known plan classification are required for return comparison.</div>`;
    return;
  }

  const span = resolveEffectiveSpan(eligibleCodes);
  if (!span.ok) {
    const common = findCommonContiguousSuffix(eligibleCodes, seriesMap, core.meta.months, core.meta.months.length - 1);
    body.innerHTML = `
      <div class="banner banner--warn" style="margin-bottom:16px;">
        <div>
          <strong>${escapeHtml(state.range.toUpperCase())} period unavailable:</strong> ${escapeHtml(explainReason(span.reason, span.detail))}.
          ${common.ok ? ` Common contiguous history runs ${formatMonthShort(common.startMonth)} – ${formatMonthShort(common.endMonth)} (${common.intervals} mo).` : ""}
        </div>
        ${common.ok ? `<button type="button" class="btn btn-sm btn-soft" id="btnUseCommon">Use common dates</button>` : ""}
      </div>
    `;
    body.querySelector("#btnUseCommon")?.addEventListener("click", () => {
      state.range = "common";
      syncUrl();
      render();
    });
    return;
  }

  const labels = core.meta.months.slice(span.startIdx, span.endIdx + 1);
  const dates = core.meta.month_end_dates.slice(span.startIdx, span.endIdx + 1);
  const sims = eligibleCodes.map((c) => simulateStrict({
    holdings: [{ code: c, weightBps: 10000 }],
    seriesMap, meta: core.meta, byCode: core.byCode,
    startIdx: span.startIdx, endIdx: span.endIdx,
    mode: state.mode, lumpRupees: state.amount, monthlyRupees: state.monthly, stepPct: state.step,
    rebalance: "none", financeEngine: F
  }));

  const refObj = state.ref !== "none" ? buildAlignedReferenceSeries(state.ref, core.meta, seriesMap) : null;
  let refSim = null;
  let refNote = "";
  // The linked proxy uses the same Direct NAV returns from February 2013.
  const referenceCode = refObj?.isLinked && labels[0] >= "2013-01" ? "120716" : refObj?.code;
  if (referenceCode && eligibleCodes.includes(referenceCode)) {
    refNote = "The reference is already plotted as a selected fund for these dates.";
  } else if (refObj) {
    const slice = refObj.values.slice(span.startIdx, span.endIdx + 1);
    if (slice.every((v) => v !== null)) {
      refSim = simulateStrict({
        holdings: [{ code: "REF", weightBps: 10000 }],
        seriesMap: { REF: { s: span.startIdx, v: slice } },
        meta: core.meta, startIdx: span.startIdx, endIdx: span.endIdx,
        mode: state.mode, lumpRupees: state.amount, monthlyRupees: state.monthly, stepPct: state.step,
        rebalance: "none", financeEngine: F
      });
    } else {
      refNote = `${REFERENCE_LABELS[state.ref]?.label || state.ref} lacks continuous data for ${formatMonthShort(labels[0])} – ${formatMonthShort(labels[labels.length - 1])}; overlay omitted without shortening your funds.`;
    }
  }

  const theme = getThemeColors();
  const growthSeries = eligibleCodes.map((c, i) => ({
    id: c,
    label: core.byCode[c].name,
    values: sims[i].values,
    color: theme.series[i % theme.series.length]
  }));
  const isSip = state.mode !== "lumpsum";
  if (isSip && sims[0]?.ok) {
    growthSeries.push({ id: "invested", label: "Total invested", values: sims[0].invested, dashed: true, color: theme.invested, width: 1.7 });
  }
  if (refSim?.ok) {
    growthSeries.push({ id: "ref", label: REFERENCE_LABELS[state.ref]?.label || "Reference proxy", values: refSim.values, dashed: true, isRef: true });
  }
  const ddSeries = eligibleCodes.map((c, i) => ({
    id: c,
    label: core.byCode[c].name,
    values: sims[i].drawdownSeries,
    color: theme.series[i % theme.series.length]
  }));
  if (refSim?.ok) {
    ddSeries.push({ id: "ref", label: REFERENCE_LABELS[state.ref]?.label || "Reference proxy", values: refSim.drawdownSeries, dashed: true, isRef: true });
  }

  // Dynamic window IR helper vs active reference proxy
  const refMoRets = refSim?.ok ? refSim.monthlyReturns : null;
  const calcIr = (s) => {
    if (!refMoRets || !s?.monthlyReturns) return null;
    return computeInformationRatio(s.monthlyReturns, refMoRets);
  };
  const taxIdx = taxonomyFam?.index || {};
  const taxCols = taxonomyFam?.cols || [];
  const getTaxVal = (code, colName) => {
    const ri = taxIdx[code];
    const ci = taxCols.indexOf(colName);
    if (ri === undefined || ci < 0) return null;
    return taxonomyFam.rows[ri]?.[ci] ?? null;
  };

  // All available dynamic & static comparison metrics (controlled by Columns picker!)
  const allMetricRows = {
    invested: { label: "Total invested (window)", kind: "dynamic", fmt: (s) => fmtInr(s.totalInvested), val: (_, s) => s.totalInvested, money: true },
    endValue: { label: "Ending value (window)", kind: "dynamic", fmt: (s) => fmtInr(s.endValue), val: (_, s) => s.endValue, money: true },
    returnPct: { label: state.mode === "lumpsum" ? "CAGR (ACT/365)" : "XIRR (ACT/365)", kind: "dynamic", fmt: (s) => s.isSubYear ? "—" : fmtPct(state.mode === "lumpsum" ? s.cagr : s.xirr, { signed: true }), val: (_, s) => s.isSubYear ? null : (state.mode === "lumpsum" ? s.cagr : s.xirr), signed: true, pp: true },
    vol: { label: "Volatility (ann. %)", kind: "dynamic", fmt: (s) => fmtPct(s.vol), val: (_, s) => s.vol, pp: true },
    sharpe: { label: "Sharpe ratio", kind: "dynamic", fmt: (s) => fmtNum(s.sharpe), val: (_, s) => s.sharpe },
    sortino: { label: "Sortino ratio", kind: "dynamic", fmt: (s) => fmtNum(s.sortino), val: (_, s) => s.sortino },
    ir: { label: `Info Ratio (vs ${refSim?.ok ? (REFERENCE_LABELS[state.ref]?.shortLabel || "proxy") : "ref"})`, kind: "dynamic", fmt: (s) => { const v = calcIr(s); return v !== null ? fmtNum(v) : "—"; }, val: (_, s) => calcIr(s), signed: true },
    maxDd: { label: "Max monthly drawdown", kind: "dynamic", fmt: (s) => fmtPct(s.maxDrawdown), val: (_, s) => s.maxDrawdown, signed: true, pp: true },
    maxRec: { label: "Longest recovery (mo)", kind: "dynamic", fmt: (s) => s.isRecovered ? `${s.longestCompletedMonths} mo` : `${s.ongoingRecoveryMonths} mo ongoing`, val: (_, s) => s.longestRecoveryMonths },
    ter: { label: "TER (matching plan · static)", kind: "static", fmt: (_, f) => f.ter !== null ? fmtPct(f.ter) : "—", val: (f) => f.ter, pp: true },
    aum: { label: "Scheme AUM (₹ Cr · static)", kind: "static", fmt: (_, f) => f.aum !== null ? fmtCrore(f.aum, 0) : "—", val: (f) => f.aum },
    lastDt: { label: "Latest NAV date (static)", kind: "static", fmt: (_, f) => f.lastDt ? formatDateShort(f.lastDt) : "—", val: (f) => f.lastDt },
    riskLevel: { label: "Riskometer (static)", kind: "static", fmt: (_, f) => getTaxVal(f.code, "riskLevel") || "—", val: (f) => getTaxVal(f.code, "riskLevel") },
    benchmark: { label: "Stated benchmark (static)", kind: "static", fmt: (_, f) => getTaxVal(f.code, "benchNorm") || detailMap[f.code]?.benchmark || "—", val: (f) => getTaxVal(f.code, "benchNorm") || detailMap[f.code]?.benchmark || null }
  };
  const chosenColIds = (state.colIds && state.colIds.length)
    ? state.colIds.filter((id) => allMetricRows[id])
    : COMPARE_COLUMN_DEFS.filter((c) => c.defaultOn).map((c) => c.id);
  const dynRows = chosenColIds.filter((id) => allMetricRows[id].kind === "dynamic").map((id) => allMetricRows[id]);
  const statRows = chosenColIds.filter((id) => allMetricRows[id].kind === "static").map((id) => allMetricRows[id]);
  const metricGroups = [
    ...(dynRows.length ? [{ heading: `Window-computed metrics (${formatMonthShort(labels[0])} – ${formatMonthShort(labels[labels.length - 1])})`, rows: dynRows }] : []),
    ...(statRows.length ? [{ heading: "Static disclosures (latest release)", rows: statRows }] : [])
  ];

  // Pairwise return correlations
  const corrRows = eligibleCodes.map((ci, i) => eligibleCodes.map((cj, j) => {
    if (i === j) return { diag: true, val: null, n: sims[i].monthlyReturns.length };
    const r = computePearsonCorrelation(sims[i].monthlyReturns, sims[j].monthlyReturns);
    return { diag: false, val: r.value, n: r.n, reason: r.reason };
  }));

  // Event stress comparison
  const evResults = EVENT_WINDOWS.map((ev) => ({
    ev,
    perFund: eligibleCodes.map((c) => {
      const ser = seriesMap[c];
      return evaluateEventWindow(
        ev,
        (s, e) => {
          if (!checkContinuousWindow(ser, s, e, core.meta.months).ok) return { ok: false };
          const vals = [];
          for (let g = s; g <= e; g++) vals.push(ser.v[g - ser.s]);
          return { ok: true, values: vals };
        },
        core.meta.months, core.meta.month_end_dates, core.meta.months.length - 1
      );
    })
  }));

  const baseIdx = state.baseCode ? eligibleCodes.indexOf(state.baseCode) : -1;

  body.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
      <span class="subtle">
        Effective period: <strong>${formatMonthShort(labels[0])} – ${formatMonthShort(labels[labels.length - 1])}</strong> (${labels.length - 1} completed months)
        ${allSameCohort ? ` · Homogeneous cohort: ${escapeHtml(core.byCode[eligibleCodes[0]].cat)}` : ` · Mixed categories`}
      </span>
      <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;">
        <label class="subtle" style="display:inline-flex;align-items:center;gap:6px;">
          Delta vs
          <select class="select" id="selBaseCode" style="height:32px;font-size:13px;">
            <option value="">None</option>
            ${eligibleCodes.map((c) => `<option value="${escapeHtml(c)}"${state.baseCode === c ? " selected" : ""}>${escapeHtml(core.byCode[c].name.slice(0, 26))}</option>`).join("")}
          </select>
        </label>
        <button type="button" class="btn btn-sm${state.colsOpen ? " btn-soft" : ""}" id="btnCmpCols" aria-expanded="${state.colsOpen}">Columns</button>
        <button type="button" class="btn btn-sm" id="btnCmpCsv">Export CSV</button>
      </div>
    </div>
    ${restoredFromLast ? `<div class="banner" style="margin-bottom:10px;padding:7px 12px;font-size:12.5px;"><span>Restored your last local comparison from this browser.</span><button type="button" class="btn btn-sm btn-ghost" id="btnClearLastCmp" style="min-height:24px;">Clear</button></div>` : ""}
    <div class="dsl-drawer" id="cmpColsDrawer" style="display:${state.colsOpen ? "block" : "none"};"></div>
    ${labels[0] < "2013-01" && eligibleCodes.some(code => core.byCode[code].plan === "Direct") ? `<p class="subtle">Codes classified as Direct today can include pre-2013 NAVs. <a href="methodology.html${pinFirst}#history">About earlier history</a></p>` : ""}
    ${refNote ? `<div class="banner" style="margin-bottom:12px;">${escapeHtml(refNote)}</div>` : ""}

    <div id="cmpGrowthWrap" style="margin-bottom:16px;"></div>
    <div id="cmpDdWrap" style="margin-bottom:28px;"></div>

    <div class="panel" style="overflow:hidden;margin-bottom:28px;">
      <div class="period-table-head">
        <h2>Side-by-side metrics</h2>
        <span class="subtle">${state.diffOnly ? "Showing rows with differing values or coverage" : "All comparison groups"}</span>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th class="sticky-col" style="min-width:210px;">Metric</th>
              ${eligibleCodes.map((c, i) => `
                <th class="num" style="min-width:160px;">
                  <span style="display:inline-block;width:8px;height:8px;border-radius:99px;background:${theme.series[i % theme.series.length]};margin-right:5px;"></span>
                  ${escapeHtml(core.byCode[c].name.slice(0, 28))}
                </th>
              `).join("")}
            </tr>
          </thead>
          <tbody>
            ${metricGroups.map((grp) => {
              const rowsHtml = grp.rows.map((r) => {
                const displayStrings = eligibleCodes.map((c, i) => r.fmt(sims[i], core.byCode[c]));
                if (state.diffOnly && new Set(displayStrings).size <= 1) return "";
                const rawVals = eligibleCodes.map((c, i) => r.val(core.byCode[c], sims[i]));
                return `
                  <tr>
                    <td class="sticky-col">${escapeHtml(r.label)}</td>
                    ${eligibleCodes.map((c, i) => {
                      const rv = rawVals[i];
                      const disp = displayStrings[i];
                      let deltaHtml = "";
                      if (baseIdx >= 0 && i !== baseIdx && typeof rv === "number" && typeof rawVals[baseIdx] === "number") {
                        const d = rv - rawVals[baseIdx];
                        if (Math.abs(d) > 1e-6) {
                          const dStr = r.money ? fmtInr(d, { signed: true }) : (r.pp ? `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(2)} pp` : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}`);
                          deltaHtml = `<div class="subtle" style="font-size:11px;">${dStr}</div>`;
                        }
                      }
                      const isNeg = r.signed && typeof rv === "number" && rv < 0;
                      return `<td class="num ${isNeg ? "neg-val" : ""}">${escapeHtml(disp)}${deltaHtml}</td>`;
                    }).join("")}
                  </tr>
                `;
              }).join("");
              if (!rowsHtml) return "";
              return `<tr style="background:var(--bg-subtle);"><td colspan="${eligibleCodes.length + 1}" style="font-weight:500;font-size:12px;color:var(--ink-secondary);padding:8px 12px;">${escapeHtml(grp.heading)}</td></tr>${rowsHtml}`;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>

    <div class="two-col-grid" style="margin-bottom:28px;">
      <div class="panel" style="overflow:hidden;">
        <div class="period-table-head">
          <h3>Monthly return correlation</h3>
          <span class="subtle">n=${sims[0].monthlyReturns.length} paired months</span>
        </div>
        <div class="table-scroll">
          <table class="corr-table">
            <thead>
              <tr>
                <th class="sticky-col">Plan</th>
                ${eligibleCodes.map((c) => `<th>${escapeHtml(core.byCode[c].name.split(" ").slice(0, 2).join(" "))}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${eligibleCodes.map((c, i) => `
                <tr>
                  <th class="sticky-col">${escapeHtml(core.byCode[c].name.split(" ").slice(0, 3).join(" "))}</th>
                  ${corrRows[i].map((cell) => {
                    if (cell.diag) return `<td style="background:var(--bg-subtle);color:var(--ink-muted);">—</td>`;
                    if (cell.val === null) return `<td class="na-cell" data-tip="${escapeHtml(explainReason(cell.reason))}">—</td>`;
                    const bg = cell.val >= 0.8 ? "#fae6e7" : (cell.val >= 0.5 ? "#fdf4f4" : (cell.val < 0 ? "#e3f5ed" : "#f7f9fa"));
                    return `<td style="background:${bg};" title="r=${cell.val.toFixed(2)} (n=${cell.n})">${cell.val.toFixed(2)}</td>`;
                  }).join("")}
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>

      <div class="panel" style="overflow:hidden;">
        <div class="period-table-head">
          <h3>Calendar stress windows</h3>
          <span class="subtle">No-flow event return (%)</span>
        </div>
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th>Event</th>
                ${eligibleCodes.map((c) => `<th class="num">${escapeHtml(core.byCode[c].name.split(" ").slice(0, 2).join(" "))}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${evResults.map(({ ev, perFund }) => `
                <tr>
                  <td><strong>${escapeHtml(ev.label)}</strong><div class="subtle" style="font-size:11px;">${formatMonthShort(ev.startMonth)}–${formatMonthShort(ev.endMonth)}</div></td>
                  ${perFund.map((r) => `
                    <td class="num ${typeof r.eventReturnPct === "number" && r.eventReturnPct < 0 ? "neg-val" : ""}">
                      ${r.eventReturnPct !== null ? fmtPct(r.eventReturnPct, { signed: true }) : `<span class="na-cell" data-tip="${escapeHtml(explainReason(r.reason, r.detail))}">—</span>`}
                    </td>
                  `).join("")}
                </tr>
              `).join("")}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  `;

  body.querySelector("#selBaseCode")?.addEventListener("change", (e) => {
    state.baseCode = e.target.value;
    syncUrl();
    renderComparisonBody(eligibleCodes, allSameCohort);
  });
  body.querySelector("#btnClearLastCmp")?.addEventListener("click", () => {
    restoredFromLast = false;
    state.codes = [];
    saveLastCompare(null);
    syncUrl();
    render();
  });
  const cmpColsDrawer = body.querySelector("#cmpColsDrawer");
  const drawCmpPicker = () => {
    if (!cmpColsDrawer) return;
    renderColumnPicker(cmpColsDrawer, {
      scope: "compare",
      allCols: COMPARE_COLUMN_DEFS,
      visibleIds: chosenColIds,
      search: state.colSearch,
      activeViewId: state.activeColViewId,
      onSearchChange: (q) => { state.colSearch = q; },
      onChangeIds: (nextIds) => {
        state.colIds = nextIds;
        state.activeColViewId = null;
        renderComparisonBody(eligibleCodes, allSameCohort);
      },
      onReset: () => {
        state.colIds = null;
        state.activeColViewId = null;
        state.colSearch = "";
        renderComparisonBody(eligibleCodes, allSameCohort);
      },
      onSelectView: (v) => {
        state.activeColViewId = v.id;
        state.colIds = v.cols.filter((id) => allMetricRows[id]);
        renderComparisonBody(eligibleCodes, allSameCohort);
      }
    });
  };
  if (state.colsOpen) drawCmpPicker();
  body.querySelector("#btnCmpCols")?.addEventListener("click", () => {
    state.colsOpen = !state.colsOpen;
    if (cmpColsDrawer) cmpColsDrawer.style.display = state.colsOpen ? "block" : "none";
    const btn = body.querySelector("#btnCmpCols");
    btn?.classList.toggle("btn-soft", state.colsOpen);
    btn?.setAttribute("aria-expanded", String(state.colsOpen));
    if (state.colsOpen) drawCmpPicker();
  });
  body.querySelector("#btnCmpCsv")?.addEventListener("click", () => exportCsv(eligibleCodes, sims, span));

  renderLineChart(body.querySelector("#cmpGrowthWrap"), {
    title: state.mode === "lumpsum" ? `Growth of ${fmtInr(state.amount)}` : (state.mode === "stepup" ? `Step-up SIP (${fmtInr(state.monthly)}/mo, +${state.step}%/yr)` : `Monthly SIP (${fmtInr(state.monthly)}/mo)`),
    subtitle: `${formatMonthShort(labels[0])} – ${formatMonthShort(labels[labels.length - 1])} · Identical cash flows & completed months`,
    valueMode: "currency",
    isSipBalance: isSip,
    labels, dates, series: growthSeries,
    syncGroup: "compare-sync",
    hiddenIds: hiddenSeriesIds,
    onToggleSeries: (id, on) => { if (on) hiddenSeriesIds.delete(id); else hiddenSeriesIds.add(id); },
    exportName: `mfindex-compare-growth-${core.releaseId}`,
    sourceLine: `Before taxes and exit loads${refSim?.ok ? " · Reference is a fund NAV proxy" : ""}`
  });

  renderLineChart(body.querySelector("#cmpDdWrap"), {
    title: "Drawdown from previous peak",
    subtitle: "Strategy index (no cash flows) peak-to-trough decline (%)",
    valueMode: "drawdown",
    height: 220,
    labels, dates, series: ddSeries,
    syncGroup: "compare-sync",
    hiddenIds: hiddenSeriesIds,
    onToggleSeries: (id, on) => { if (on) hiddenSeriesIds.delete(id); else hiddenSeriesIds.add(id); },
    exportName: `mfindex-compare-drawdown-${core.releaseId}`,
    sourceLine: "Hover either chart to inspect synchronized dates"
  });
}

async function boot() {
  try {
    core = await loadCore();
    taxonomyFam = await loadFamily("taxonomy").catch(() => null);
    updateFooterAndPin({
      releaseId: core.releaseId,
      dataAsOf: core.dataAsOf,
      completedEndDate: core.completedEndDate
    }, core.pinnedByUrl ? core.releaseId : null);
    parseUrl();
    if (!state.codes.length && !state.oversizeNotice && !window.location.search.includes("funds=")) {
      const last = getLastCompare();
      if (last) {
        state.codes = last.codes.filter((c) => core.validCodes.has(c));
        state.mode = last.mode || "lumpsum";
        state.amount = last.amount || 100000;
        state.monthly = last.monthly || 10000;
        state.step = last.step ?? 10;
        state.range = last.range || "5y";
        state.ref = last.ref || "nifty50_spliced";
        if (state.codes.length) restoredFromLast = true;
      }
    }
    if (state.codes.length) {
      await ensureDataAndRender();
    } else {
      render();
    }
  } catch (err) {
    renderFatalLoadError(root, err, () => boot());
  }
}

boot();
