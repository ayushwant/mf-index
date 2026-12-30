/* Portfolio Lab controller (D3 + Grove A3): up to 20 hypothetical portfolios, independent
 * active/included/visible state, stacked multi-horizon tables, rolling strategy sweeps,
 * drawdown episodes, fund return correlation, honest overlap notice, and crash stress tests.
 */

import { mountShell, updateFooterAndPin, showToast, getThemeColors, renderFatalLoadError } from "../ui/shell.mjs";
import { confirmDialog } from "../ui/dialog.mjs";
import { mountGroupedSearch } from "../ui/search.mjs";
import { renderLineChart, renderDistributionBars } from "../ui/chart.mjs";
import { renderColumnPicker } from "../ui/column-picker.mjs";
import { loadCore, loadSeries, loadDetails, getPinnedReleaseFromUrl } from "../data_client.js";
import { LAB_COLUMN_DEFS } from "../domain/columns.mjs";
import { computeInformationRatio } from "../domain/taxonomy.mjs";
import {
  MAX_PORTFOLIOS, MAX_HOLDINGS_PER_PORTFOLIO, TOTAL_WEIGHT_BPS,
  parseWeightBps, formatBps, equalWeightsBps, scaleWeightsTo10000Bps,
  validatePortfolioHoldings, simulateStrict, simulateRollingStrategy,
  simulateStrategyPath, buildAlignedReferenceSeries, VALID_REBALANCE
} from "../domain/simulate.mjs";
import {
  isPerformanceEligible, inspectSeries, findCommonContiguousSuffix, checkContinuousWindow, explainReason
} from "../domain/eligibility.mjs";
import { EVENT_WINDOWS, REFERENCE_LABELS } from "../domain/cohorts.mjs";
import { formatMonthShort, formatDateShort, HORIZON_MONTHS } from "../domain/dates.mjs";
import { computePearsonCorrelation, evaluateEventWindow } from "../domain/risk.mjs";
import { escapeHtml, fmtInr, fmtPct, fmtNum } from "../ui/formats.mjs";
import { readPref, writePref, consumeLabTransfer } from "../state/prefs.mjs";

const F = window.MF_FINANCE;
const SEC = window.MF_SECURITY;
const pinnedRelease = getPinnedReleaseFromUrl();
const pinSuffix = pinnedRelease ? `&release=${encodeURIComponent(pinnedRelease)}` : "";

mountShell({ activePage: "backtest", title: "Portfolio Lab", pinnedReleaseId: pinnedRelease });

let core = null;
let seriesMap = {};
let detailMap = {};
let simCache = new Map();
let pendingTransfer = null;
let lastRemovedHolding = null;
let idCounter = 1;
let customEvent = { label: "Custom event", startMonth: "2024-09", endMonth: "2025-02" };
let selectedEventId = "covid-2020";
let rollingWinMonths = 36;
let corrRangeKey = "3y";
let tableColGroup = "overview"; // overview | flows | risk | costs
let labColsOpen = false;
let labCustomColIds = null; // null -> use group preset
let labColSearch = "";
let labActiveColViewId = null;
let seriesChooserOpen = false;

const LOCKED_BASES = [
  { id: "base_n50", label: "Nifty 50 (proxy)", desc: "UTI Nifty 50 Reg→Dir linked proxy (2006+)", refKey: "nifty50_spliced", holdings: [{ code: "120716", weightBps: 10000 }] },
  { id: "base_n500", label: "Nifty 500 (proxy)", desc: "Motilal Oswal Nifty 500 Direct (2019+)", holdings: [{ code: "147625", weightBps: 10000 }] },
  { id: "base_6040", label: "60/40 N50 + Liquid", desc: "60% UTI Nifty 50 Dir + 40% Quantum Liquid Dir", holdings: [{ code: "120716", weightBps: 6000 }, { code: "103734", weightBps: 4000 }] },
  { id: "base_gold", label: "Gold FoF (proxy)", desc: "Quantum Gold ETF FoF Direct (2011+)", holdings: [{ code: "115132", weightBps: 10000 }] }
];
let analysisRangeKey = "5y";

function nextId() {
  return `p_${Date.now().toString(36)}_${idCounter++}`;
}

function createEmptyWorkspace() {
  const id = nextId();
  return {
    version: 1,
    releaseId: core?.releaseId || null,
    workspaceId: `ws_${Date.now().toString(36)}`,
    order: [id],
    portfolios: {
      [id]: { name: "Portfolio 1", holdings: [] } // holdings: [{ code, weightBps, draft? }]
    },
    activeId: id,
    includedIds: [id],
    periods: [36, 60, 120, 240],
    includeShared: false,
    endMonth: null,
    mode: "lumpsum", // lumpsum | sip | stepup | lumpsum_sip
    lumpRupees: 100000,
    monthlyRupees: 10000,
    stepPct: 10,
    rebalance: "annual",
    reference: "nifty50_spliced",
    differenceBaseId: "",
    visibleSeries: null // null -> default subset (active + up to 2 checked + ref)
  };
}

let ws = null;

function persistWorkspace() {
  ws.releaseId = core?.releaseId || ws.releaseId;
  writePref("labWorkspace", ws);
}

function clearSimCache() {
  simCache.clear();
}

function activePort() {
  return ws.portfolios[ws.activeId] || null;
}

function getAllReferencedCodes() {
  const set = new Set();
  for (const id of ws.order) {
    const p = ws.portfolios[id];
    if (!p) continue;
    for (const h of p.holdings) {
      if (core.validCodes.has(h.code)) set.add(h.code);
    }
  }
  for (const k of ["nifty50_direct", "nifty50_regular", "nifty500_direct", "midcap150_direct", "smallcap250_direct", "next50_direct"]) {
    if (core.meta.benchmark_standins?.[k]?.code) set.add(core.meta.benchmark_standins[k].code);
  }
  for (const bc of ["103734", "115132"]) {
    if (core.validCodes.has(bc)) set.add(bc);
  }
  return Array.from(set);
}

async function ensureReferencedData() {
  const codes = getAllReferencedCodes();
  const [sMap, dMap] = await Promise.all([loadSeries(codes), loadDetails(codes)]);
  seriesMap = sMap;
  detailMap = dMap;
}

function parseInboundState() {
  // 1. Check URL fragment share (#ws=...) or legacy ?p= / ?funds=
  const hash = window.location.hash || "";
  const sp = new URLSearchParams(window.location.search);
  let loadedFromExternal = false;

  if (hash.startsWith("#ws=")) {
    try {
      const json = decodeURIComponent(hash.slice(4));
      const obj = JSON.parse(json);
      if (obj && obj.version === 1 && Array.isArray(obj.order) && obj.portfolios && obj.order.length <= MAX_PORTFOLIOS) {
        ws = sanitizeImportedWorkspace(obj);
        loadedFromExternal = true;
        showToast("Loaded shared workspace preview from URL (saved workspace preserved until you edit).");
      }
    } catch {
      showToast("Could not decode shared workspace fragment.", { error: true });
    }
  } else if (sp.get("p")) {
    const decoded = SEC.parseLegacySharedPortfolios(sp.get("p"), core.validCodes);
    if (decoded) {
      ws = createEmptyWorkspace();
      ws.order = [];
      ws.portfolios = {};
      ws.includedIds = [];
      for (const item of decoded.portfolios.slice(0, MAX_PORTFOLIOS)) {
        const pid = nextId();
        ws.order.push(pid);
        ws.portfolios[pid] = {
          name: item.name,
          holdings: item.holdings.map((h) => ({ code: h.code, weightBps: h.weightBps }))
        };
        ws.includedIds.push(pid);
      }
      ws.activeId = ws.order[0];
      loadedFromExternal = true;
      if (decoded.unresolved.length) {
        showToast(`Legacy link contained unresolved codes kept for review: ${decoded.unresolved.join(", ")}`, { error: true });
      } else {
        showToast("Imported legacy shared portfolio link as a draft.");
      }
    }
  }

  if (!loadedFromExternal) {
    const saved = readPref("labWorkspace", null);
    if (saved && saved.version === 1 && Array.isArray(saved.order) && saved.portfolios && saved.order.length) {
      ws = sanitizeImportedWorkspace(saved);
    } else {
      ws = createEmptyWorkspace();
    }
  }

  // 2. Check one-shot transfer from Fund/Screener/Compare
  const tr = consumeLabTransfer();
  if (tr && Array.isArray(tr.codes) && tr.codes.length) {
    pendingTransfer = {
      codes: tr.codes.filter((c) => core.validCodes.has(c)),
      source: tr.source || "selection",
      mode: tr.mode || null,
      lumpRupees: tr.lumpRupees || null,
      monthlyRupees: tr.monthlyRupees || null,
      stepPct: tr.stepPct ?? null,
      reference: tr.reference ?? null
    };
  } else if (sp.get("funds")) {
    const codes = sp.get("funds").split(",").map((s) => s.trim()).filter((c) => core.validCodes.has(c));
    if (codes.length) {
      pendingTransfer = { codes: codes.slice(0, MAX_HOLDINGS_PER_PORTFOLIO), source: "link" };
    }
  }
}

function sanitizeImportedWorkspace(raw) {
  const base = createEmptyWorkspace();
  const order = [];
  const portfolios = {};
  for (const id of (raw.order || []).slice(0, MAX_PORTFOLIOS)) {
    const p = raw.portfolios?.[id];
    if (!p || typeof p !== "object") continue;
    const cleanHoldings = (Array.isArray(p.holdings) ? p.holdings : [])
      .slice(0, MAX_HOLDINGS_PER_PORTFOLIO)
      .map((h) => ({
        code: String(h.code || "").trim(),
        weightBps: Number.isInteger(h.weightBps) ? Math.max(0, Math.min(TOTAL_WEIGHT_BPS, h.weightBps)) : 0
      }));
    order.push(String(id));
    portfolios[String(id)] = {
      name: SEC.sanitizeLabel(p.name || "Portfolio", 48) || "Portfolio",
      holdings: cleanHoldings
    };
  }
  if (!order.length) return base;
  const activeId = portfolios[raw.activeId] ? raw.activeId : order[0];
  const includedIds = (Array.isArray(raw.includedIds) ? raw.includedIds : order).filter((id) => portfolios[id]);
  return {
    ...base,
    ...raw,
    order,
    portfolios,
    activeId,
    includedIds,
    periods: Array.isArray(raw.periods) && raw.periods.length ? raw.periods.filter((m) => [12, 36, 60, 84, 120, 180, 240].includes(m)).sort((a, b) => a - b) : [36, 60, 120, 240],
    rebalance: VALID_REBALANCE.includes(raw.rebalance) ? raw.rebalance : "annual",
    mode: ["lumpsum", "sip", "stepup", "lumpsum_sip"].includes(raw.mode) ? raw.mode : "lumpsum",
    lumpRupees: Number.isFinite(Number(raw.lumpRupees)) && Number(raw.lumpRupees) >= 100 ? Number(raw.lumpRupees) : 100000,
    monthlyRupees: Number.isFinite(Number(raw.monthlyRupees)) && Number(raw.monthlyRupees) >= 100 ? Number(raw.monthlyRupees) : 10000,
    stepPct: Number.isFinite(Number(raw.stepPct)) ? Math.max(0, Math.min(100, Number(raw.stepPct))) : 10,
    visibleSeries: Array.isArray(raw.visibleSeries) ? raw.visibleSeries : null
  };
}

function getEffectiveEndIdx() {
  const maxIdx = core.meta.months.length - 1;
  if (!ws.endMonth) return maxIdx;
  const idx = core.meta.months.indexOf(ws.endMonth);
  return idx >= 0 ? idx : maxIdx;
}

function runPortfolioSim(pid, startIdx, endIdx, skipExtras = true) {
  const p = ws.portfolios[pid];
  if (!p) return { ok: false, reason: "invalid_input", detail: "Missing portfolio" };
  const sortedKey = p.holdings.map((h) => `${h.code}:${h.weightBps}`).sort().join(",");
  const cacheKey = `${core.releaseId}|${sortedKey}|${startIdx}|${endIdx}|${ws.mode}|${ws.lumpRupees}|${ws.monthlyRupees}|${ws.stepPct}|${ws.rebalance}`;
  if (simCache.has(cacheKey)) return simCache.get(cacheKey);
  const res = simulateStrict({
    holdings: p.holdings,
    seriesMap,
    meta: core.meta,
    byCode: core.byCode,
    startIdx,
    endIdx,
    mode: ws.mode,
    lumpRupees: ws.lumpRupees,
    monthlyRupees: ws.monthlyRupees,
    stepPct: ws.stepPct,
    rebalance: ws.rebalance,
    financeEngine: F,
    skipExtras
  });
  simCache.set(cacheKey, res);
  return res;
}

function runRefSim(startIdx, endIdx) {
  if (!ws.reference || ws.reference === "none") return null;
  const refObj = buildAlignedReferenceSeries(ws.reference, core.meta, seriesMap);
  if (!refObj) return null;
  const slice = refObj.values.slice(startIdx, endIdx + 1);
  if (!slice.every((v) => v !== null)) {
    return { ok: false, reason: "short_history", detail: `${REFERENCE_LABELS[ws.reference]?.shortLabel || ws.reference} lacks data for this span` };
  }
  return simulateStrict({
    holdings: [{ code: "REF", weightBps: 10000 }],
    seriesMap: { REF: { s: startIdx, v: slice } },
    meta: core.meta,
    startIdx,
    endIdx,
    mode: ws.mode,
    lumpRupees: ws.lumpRupees,
    monthlyRupees: ws.monthlyRupees,
    stepPct: ws.stepPct,
    rebalance: "none",
    financeEngine: F,
    skipExtras: true
  });
}

function computeWeightedTer(holdings) {
  let coveredBps = 0;
  let weightedSum = 0;
  for (const h of holdings) {
    if (h.weightBps <= 0) continue;
    const f = core.byCode[h.code];
    if (f && f.ter !== null) {
      coveredBps += h.weightBps;
      weightedSum += f.ter * h.weightBps;
    }
  }
  if (!coveredBps) return { val: null, coveragePct: 0 };
  return { val: weightedSum / coveredBps, coveragePct: coveredBps / 100 };
}

function getDefaultVisibleSeriesIds() {
  const lockedBaseIds = (ws.includedBases || []).filter((bid) => LOCKED_BASES.some((b) => b.id === bid && !b.refKey));
  if (Array.isArray(ws.visibleSeries)) {
    const allowed = new Set([...ws.order, "ref", ...lockedBaseIds]);
    return new Set([ws.activeId, ...ws.visibleSeries.filter((id) => id === "ref" ? ws.reference !== "none" : allowed.has(id))]);
  }
  const out = new Set();
  if (ws.activeId) out.add(ws.activeId);
  for (const id of ws.includedIds) {
    if (out.size >= 3) break;
    out.add(id);
  }
  for (const bid of lockedBaseIds) out.add(bid);
  if (ws.reference && ws.reference !== "none") out.add("ref");
  return out;
}

function hasValidPortfolio() {
  return ws.order.some(id => validatePortfolioHoldings(ws.portfolios[id].holdings, core.byCode).ok);
}

function getNavSections() {
  const secs = [
    { id: "lab-build", label: "Build portfolios" },
    { id: "lab-compare", label: "Compare" },
    ...ws.periods.map((m) => ({ id: `period-${m}`, label: `${m / 12} year${m === 12 ? "" : "s"}`, nested: true })),
    ...(ws.includeShared ? [{ id: "period-shared", label: "Shared span", nested: true }] : []),
    { id: "lab-growth", label: "Growth" },
    { id: "lab-rolling", label: "Rolling returns" },
    { id: "lab-drawdown", label: "Drawdown" },
    { id: "lab-corr", label: "Move together" },
    { id: "lab-overlap", label: "Holdings overlap" },
    { id: "lab-crashes", label: "Past crashes" },
    { id: "lab-coverage", label: "Coverage" }
  ];
  if (!hasValidPortfolio()) return secs.slice(0, 1);
  return secs;
}

function renderRail() {
  const secs = getNavSections().filter(s => document.getElementById(s.id));
  const rail = document.getElementById("labRail");
  rail.innerHTML = `<div class="lab-rail-lbl">On this page</div>` + secs.map((s, i) => `
    <a href="#${s.id}" class="${s.nested ? "nested" : ""}${i === 0 ? " active" : ""}">${escapeHtml(s.label)}</a>
  `).join("");
  rail.querySelectorAll("a").forEach((a) => {
    a.addEventListener("click", () => {
      rail.querySelectorAll("a").forEach((x) => x.classList.remove("active"));
      a.classList.add("active");
    });
  });

  const jump = document.getElementById("labJumpSelect");
  jump.innerHTML = secs.map((s) => `<option value="${s.id}">${s.nested ? "  — " : ""}${escapeHtml(s.label)}</option>`).join("");
  requestAnimationFrame(updateLabPosition);
  jump.onchange = () => {
    document.getElementById(jump.value)?.scrollIntoView({ behavior: "smooth" });
  };
}

// Highlight the section the reader has reached, including after a portfolio edit.
function updateLabPosition() {
  const links = [...document.querySelectorAll("#labRail a")];
  const current = links.filter(a => document.getElementById(a.hash.slice(1))?.getBoundingClientRect().top <= 168).at(-1) || links[0];
  if (!current) return;
  for (const a of links) a.classList.toggle("active", a === current);
  const jump = document.getElementById("labJumpSelect");
  if (document.activeElement !== jump) jump.value = current.hash.slice(1);
}
window.addEventListener("scroll", updateLabPosition, { passive: true });

function renderTransferBar() {
  const host = document.getElementById("labTransferBar");
  if (!pendingTransfer || !pendingTransfer.codes.length) {
    host.innerHTML = "";
    return;
  }
  const names = pendingTransfer.codes.map((c) => core.byCode[c]?.name || c);
  host.innerHTML = `
    <div class="banner banner--accent" style="margin-bottom:16px;flex-wrap:wrap;">
      <div>
        <strong>Incoming funds (${pendingTransfer.codes.length}):</strong> ${escapeHtml(names.slice(0, 4).join(", "))}${names.length > 4 ? ` + ${names.length - 4} more` : ""}.
        Choose how to add them without overwriting existing portfolios.
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm btn-primary" id="trNewEqual" ${ws.order.length >= MAX_PORTFOLIOS ? "disabled" : ""}>New mix (equal weights)</button>
        <button type="button" class="btn btn-sm" id="trAddActive">Add to active mix</button>
        <button type="button" class="btn btn-sm btn-ghost" id="trDismiss">Dismiss</button>
      </div>
    </div>
  `;
  host.querySelector("#trDismiss").addEventListener("click", () => { pendingTransfer = null; renderTransferBar(); });
  host.querySelector("#trNewEqual")?.addEventListener("click", async () => {
    if (ws.order.length >= MAX_PORTFOLIOS) return;
    const eq = equalWeightsBps(pendingTransfer.codes.length);
    const starter = ws.order.length === 1 && !activePort().holdings.length && activePort().name === "Portfolio 1";
    const pid = starter ? ws.activeId : nextId();
    if (!starter) ws.order.push(pid);
    ws.portfolios[pid] = {
      name: `Portfolio ${ws.order.length}`,
      holdings: pendingTransfer.codes.map((c, i) => ({ code: c, weightBps: eq[i] }))
    };
    ws.activeId = pid;
    if (!ws.includedIds.includes(pid)) ws.includedIds.push(pid);
    if (pendingTransfer.mode) ws.mode = pendingTransfer.mode;
    if (pendingTransfer.lumpRupees) ws.lumpRupees = pendingTransfer.lumpRupees;
    if (pendingTransfer.monthlyRupees) ws.monthlyRupees = pendingTransfer.monthlyRupees;
    if (pendingTransfer.stepPct !== null) ws.stepPct = pendingTransfer.stepPct;
    if (pendingTransfer.reference) ws.reference = pendingTransfer.reference;
    pendingTransfer = null;
    clearSimCache();
    persistWorkspace();
    await ensureReferencedData();
    renderAll();
    showToast("Created new portfolio with equal weights.");
  });
  host.querySelector("#trAddActive").addEventListener("click", async () => {
    const p = activePort();
    if (!p) return;
    let added = 0;
    for (const c of pendingTransfer.codes) {
      if (p.holdings.some((h) => h.code === c)) continue;
      if (p.holdings.length >= MAX_HOLDINGS_PER_PORTFOLIO) {
        showToast(`Reached ${MAX_HOLDINGS_PER_PORTFOLIO} holdings cap in active mix; remaining codes skipped.`, { error: true });
        break;
      }
      const isFirst = p.holdings.length === 0 && pendingTransfer.codes.length === 1;
      p.holdings.push({ code: c, weightBps: isFirst ? TOTAL_WEIGHT_BPS : 0 });
      added++;
    }
    pendingTransfer = null;
    clearSimCache();
    persistWorkspace();
    await ensureReferencedData();
    renderAll();
    showToast(`Added ${added} fund${added === 1 ? "" : "s"} to "${p.name}". Existing weights preserved.`);
  });
}

function getAllPeriodsToRender() {
  const E = getEffectiveEndIdx();
  const list = [];
  const seenSpans = new Set();

  for (const win of ws.periods) {
    const s = E - win;
    const key = `period-${win}`;
    if (s < 0) {
      list.push({ id: key, label: `${win / 12} year${win === 12 ? "" : "s"}`, startIdx: null, endIdx: E, win, outOfAxis: true });
      continue;
    }
    seenSpans.add(`${s}-${E}`);
    list.push({ id: key, label: `${win / 12} year${win === 12 ? "" : "s"}`, startIdx: s, endIdx: E, win, outOfAxis: false });
  }

  if (ws.includeShared) {
    const validIncludedCodes = new Set();
    for (const pid of ws.includedIds) {
      const p = ws.portfolios[pid];
      if (!p) continue;
      const hv = validatePortfolioHoldings(p.holdings, core.byCode);
      if (hv.ok) hv.positiveHoldings.forEach((h) => validIncludedCodes.add(h.code));
    }
    if (validIncludedCodes.size) {
      const com = findCommonContiguousSuffix(Array.from(validIncludedCodes), seriesMap, core.meta.months, E);
      if (com.ok && !seenSpans.has(`${com.startIdx}-${com.endIdx}`)) {
        list.push({ id: "period-shared", label: "Shared span", startIdx: com.startIdx, endIdx: com.endIdx, win: com.intervals, outOfAxis: false });
      }
    }
  }
  return list;
}

function renderAll() {
  renderTransferBar();
  const main = document.getElementById("labMain");
  const theme = getThemeColors();
  const active = activePort();
  const activeHoldings = active?.holdings || [];
  const totalBps = activeHoldings.reduce((s, h) => s + (h.weightBps || 0), 0);
  const diffBps = TOTAL_WEIGHT_BPS - totalBps;
  const activeIncluded = ws.includedIds.includes(ws.activeId);
  const activeValidation = active ? validatePortfolioHoldings(active.holdings, core.byCode) : { ok: false, detail: "No portfolio" };
  const E = getEffectiveEndIdx();
  const endMonthStr = core.meta.months[E];

  main.innerHTML = `
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:16px;">
      <div>
        <p class="subtle" style="margin:3px 0 0;">Build and compare up to ${MAX_PORTFOLIOS} hypothetical portfolios · Up to 20 years through ${formatMonthShort(endMonthStr)}.</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <button type="button" class="btn btn-sm" id="btnExportJson">Export JSON</button>
        <button type="button" class="btn btn-sm" id="btnImportJson">Import JSON</button>
        <input type="file" id="inpImportFile" accept="application/json,.json" style="display:none;" />
        <button type="button" class="btn btn-sm" id="btnShareWs">Share link</button>
      </div>
    </div>

    <!-- A. BUILDER -->
    <section id="lab-build" aria-label="Build portfolios">
      <div class="lab-builder-grid">
        <div class="portfolio-list-col">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <strong class="num" style="font-size:14px;">Portfolios ${ws.order.length} / ${MAX_PORTFOLIOS}</strong>
            <button type="button" class="btn btn-sm btn-primary" id="btnNewPort" ${ws.order.length >= MAX_PORTFOLIOS ? "disabled title='Maximum 20 portfolios reached'" : ""}>+ New</button>
          </div>
          <div class="subtle" style="font-size:12px;">Click name to edit · Tick box to compare</div>
          <div class="portfolio-list-scroll" id="portListScroll">
            <div class="lab-base-lbl">Base / Benchmarks (locked)</div>
            ${LOCKED_BASES.map((b) => {
              const isBaseTicked = b.refKey ? ws.reference === b.refKey : (ws.includedBases || []).includes(b.id);
              const isJudge = b.refKey ? ws.differenceBaseId === "ref" && ws.reference === b.refKey : ws.differenceBaseId === b.id;
              return `
                <div class="port-row port-row--base" title="${escapeHtml(b.desc)}">
                  <input type="checkbox" data-base-chk="${escapeHtml(b.id)}" aria-label="Include base ${escapeHtml(b.label)}" ${isBaseTicked ? "checked" : ""} />
                  <div class="port-row-main" style="cursor:default;">
                    <div class="port-row-name" style="font-size:12.5px;display:flex;align-items:center;gap:5px;min-width:0;">
                      <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(b.label)}</span>
                      <span class="base-lock-badge">${isJudge ? "Base" : "Lock"}</span>
                    </div>
                  </div>
                  <button type="button" class="pill-x" data-dup-base="${escapeHtml(b.id)}" title="Duplicate as editable portfolio" aria-label="Duplicate ${escapeHtml(b.label)}" ${ws.order.length >= MAX_PORTFOLIOS ? "disabled" : ""}>+</button>
                </div>
              `;
            }).join("")}
            <div class="lab-base-lbl" style="margin-top:10px;">Your mixes</div>
            ${ws.order.map((pid, idx) => {
              const p = ws.portfolios[pid];
              const isAct = pid === ws.activeId;
              const isInc = ws.includedIds.includes(pid);
              const isBasePin = ws.differenceBaseId === pid;
              const v = validatePortfolioHoldings(p.holdings, core.byCode);
              return `
                <div class="port-row${isAct ? " active" : ""}" data-port-row="${escapeHtml(pid)}">
                  <input type="checkbox" data-inc-chk="${escapeHtml(pid)}" aria-label="Include ${escapeHtml(p.name)} in comparison" ${isInc ? "checked" : ""} />
                  <div class="port-row-main" role="button" tabindex="0" data-act-pick="${escapeHtml(pid)}">
                    <div class="port-row-name">${escapeHtml(p.name)}${isBasePin ? ` <span class="base-lock-badge">Base</span>` : ""}</div>
                    <div class="port-row-meta">${p.holdings.length} fund${p.holdings.length === 1 ? "" : "s"}${!v.ok && p.holdings.length ? ` · <span class="warn-val">${escapeHtml(v.detail)}</span>` : v.ok ? " · 100%" : ""}</div>
                  </div>
                  <div style="display:flex;flex-direction:column;gap:1px;">
                    <button type="button" class="pill-x" data-move-up="${idx}" ${idx === 0 ? "disabled" : ""} aria-label="Move ${escapeHtml(p.name)} up" style="font-size:11px;">▲</button>
                    <button type="button" class="pill-x" data-move-dn="${idx}" ${idx === ws.order.length - 1 ? "disabled" : ""} aria-label="Move ${escapeHtml(p.name)} down" style="font-size:11px;">▼</button>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        </div>

        <!-- Active Portfolio Editor -->
        <div style="min-width:0;">
          ${active ? `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
              <div style="display:flex;align-items:center;gap:10px;flex:1 1 220px;min-width:0;">
                <input type="text" class="input" id="activePortName" value="${escapeHtml(active.name)}" maxlength="48" aria-label="Active portfolio name" style="font-weight:500;font-size:14px;flex:1;min-width:0;max-width:340px;" />
                ${!activeIncluded ? `<span class="pill pill--warn">Excluded from comparison</span>` : ""}
              </div>
              <div style="display:flex;gap:6px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm${ws.differenceBaseId === ws.activeId ? " btn-soft" : ""}" id="btnPinAsBase">${ws.differenceBaseId === ws.activeId ? "Pinned as Base" : "Pin as Base"}</button>
                <button type="button" class="btn btn-sm" id="btnDupPort" ${ws.order.length >= MAX_PORTFOLIOS ? "disabled title='Maximum 20 portfolios reached'" : ""}>Duplicate</button>
                <button type="button" class="btn btn-sm btn-danger" id="btnDelPort" ${ws.order.length <= 1 ? "disabled title='Keep at least one portfolio'" : ""}>Delete</button>
              </div>
            </div>

            <div class="alloc-strip" aria-label="Entered weight allocation bar">
              ${activeHoldings.map((h, i) => h.weightBps > 0 ? `<div class="alloc-seg" style="width:${Math.min(100, (h.weightBps / 100)).toFixed(2)}%;background:${theme.series[i % theme.series.length]};" title="${escapeHtml(core.byCode[h.code]?.name || h.code)}: ${formatBps(h.weightBps)}%"></div>` : "").join("")}
            </div>

            <div id="labFundSearchMount" style="margin-bottom:10px;"></div>

            <div id="activeHoldingsList">
              ${activeHoldings.length === 0 ? `
                <div class="chart-empty" style="padding:26px 16px;">Search above to add mutual funds to <strong>${escapeHtml(active.name)}</strong> (up to ${MAX_HOLDINGS_PER_PORTFOLIO} holdings per mix).</div>
              ` : activeHoldings.map((h, i) => {
                const f = core.byCode[h.code];
                const dot = theme.series[i % theme.series.length];
                const perf = f ? isPerformanceEligible(f) : { ok: false, reason: "invalid_input", detail: "Code outside release" };
                return `
                  <div class="holding-row">
                    <span class="holding-dot" style="background:${dot};"></span>
                    <div style="min-width:0;">
                      ${f ? `<a href="fund.html?code=${encodeURIComponent(h.code)}${pinSuffix}" style="font-weight:550;color:var(--ink);">${escapeHtml(f.name)}</a>` : `<strong class="neg-val mono">${escapeHtml(h.code)} (unresolved)</strong>`}
                      <div class="subtle" style="font-size:12px;">
                        ${f ? `${escapeHtml(f.cat)} · ${escapeHtml(f.plan)} · ${escapeHtml(f.opt)}${f.ter !== null ? ` · TER ${fmtPct(f.ter)}` : ""}` : "Outside current release"}
                        ${!perf.ok ? ` · <span class="neg-val">${escapeHtml(explainReason(perf.reason, perf.detail))}</span>` : ""}
                      </div>
                    </div>
                    <div style="display:flex;align-items:center;gap:4px;justify-content:flex-end;">
                      <input type="text" inputmode="decimal" class="input holding-weight-inp" data-w-idx="${i}" value="${escapeHtml(h.draft !== undefined ? h.draft : formatBps(h.weightBps))}" aria-label="Weight percent for ${escapeHtml(f?.name || h.code)}" />
                      <span class="subtle">%</span>
                    </div>
                    <button type="button" class="btn btn-sm btn-ghost" data-rm-h="${i}" aria-label="Remove ${escapeHtml(f?.name || h.code)}" style="padding:0;min-width:30px;">×</button>
                  </div>
                `;
              }).join("")}
            </div>

            <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-top:12px;padding-top:12px;border-top:1px solid var(--line);">
              <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
                <span class="pill ${totalBps === TOTAL_WEIGHT_BPS && activeHoldings.length ? "pill--accent" : "pill--warn"}" id="labTotalPill">
                  ${(totalBps / 100).toFixed(totalBps % 100 === 0 ? 0 : 2)}% total
                </span>
                <span class="subtle" id="labTotalMsg">
                  ${activeHoldings.length === 0 ? "Add at least one fund" : (diffBps === 0 ? "Target weights complete" : (diffBps > 0 ? `${(diffBps / 100).toFixed(2)}% unassigned` : `${(Math.abs(diffBps) / 100).toFixed(2)}% over 100%`))}
                </span>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn btn-sm" id="btnEqualW" ${activeHoldings.length ? "" : "disabled"}>Equal weights</button>
                <button type="button" class="btn btn-sm" id="btnScaleW" ${totalBps > 0 && totalBps !== TOTAL_WEIGHT_BPS ? "" : "disabled"}>Scale to 100%</button>
              </div>
            </div>
          ` : `<p class="muted">Create a portfolio to begin.</p>`}
        </div>
      </div>
    </section>

    <!-- B. SHARED SETTINGS & STACKED COMPARISON TABLES -->
    <section id="lab-compare" class="lab-section" aria-labelledby="compareHeading">
      <div class="section-head">
        <div>
          <h2 id="compareHeading">Compare portfolios</h2>
          <p class="subtle" style="margin:2px 0 0;">The same dates, contributions and rebalancing apply to all selected portfolios.</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <div class="seg-group" role="group" aria-label="Comparison table column group">
            ${[["overview", "Overview"], ["flows", "Cash flows"], ["risk", "Risk"], ["costs", "TER"]].map(([k, l]) => `
              <button type="button" class="seg-btn${tableColGroup === k ? " active" : ""}" data-lcol="${k}">${l}</button>
            `).join("")}
          </div>
          <button type="button" class="btn btn-sm${labColsOpen ? " btn-soft" : ""}" id="btnLabCols" aria-expanded="${labColsOpen}">Columns</button>
          <button type="button" class="btn btn-sm" id="btnLabCsv">Export CSV</button>
        </div>
      </div>
      <div class="dsl-drawer" id="labColsDrawer" style="display:${labColsOpen ? "block" : "none"};margin-bottom:12px;"></div>

      <div class="compare-toolbar">
        <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
          <span class="subtle">Periods</span>
          ${[12, 36, 60, 84, 120, 180, 240].map((m) => `
            <button type="button" class="btn btn-sm ${ws.periods.includes(m) ? "btn-soft" : ""}" data-per-tog="${m}" aria-pressed="${ws.periods.includes(m)}">${m / 12}Y</button>
          `).join("")}
          <button type="button" class="btn btn-sm ${ws.includeShared ? "btn-soft" : ""}" id="btnTogShared" aria-pressed="${ws.includeShared}">Shared</button>
        </div>

        <label class="subtle" style="display:inline-flex;align-items:center;gap:6px;">
          Rebalance
          <select class="select" id="selReb" style="height:34px;">
            <option value="annual"${ws.rebalance === "annual" ? " selected" : ""}>Annual (Dec)</option>
            <option value="semiannual"${ws.rebalance === "semiannual" ? " selected" : ""}>Semi-annual (Jun/Dec)</option>
            <option value="quarterly"${ws.rebalance === "quarterly" ? " selected" : ""}>Quarterly</option>
            <option value="monthly"${ws.rebalance === "monthly" ? " selected" : ""}>Monthly</option>
            <option value="none"${ws.rebalance === "none" ? " selected" : ""}>Never (buy &amp; hold)</option>
          </select>
        </label>

        <div class="seg-group" role="group" aria-label="Cash-flow mode">
          ${[["lumpsum", "Lump sum"], ["sip", "SIP"], ["stepup", "Step-up"], ["lumpsum_sip", "Lump + SIP"]].map(([m, l]) => `
            <button type="button" class="seg-btn${ws.mode === m ? " active" : ""}" data-lmode="${m}">${l}</button>
          `).join("")}
        </div>

        ${ws.mode === "lumpsum" || ws.mode === "lumpsum_sip" ? `
          <label class="subtle" style="display:inline-flex;align-items:center;gap:5px;">
            Lump ₹
            <input type="number" class="input num" id="inpLump" value="${ws.lumpRupees}" min="100" max="1000000000" step="10000" style="width:110px;height:34px;" />
          </label>
        ` : ""}
        ${ws.mode !== "lumpsum" ? `
          <label class="subtle" style="display:inline-flex;align-items:center;gap:5px;">
            SIP ₹
            <input type="number" class="input num" id="inpMonthly" value="${ws.monthlyRupees}" min="100" max="1000000000" step="1000" style="width:100px;height:34px;" />
          </label>
        ` : ""}
        ${ws.mode === "stepup" || ws.mode === "lumpsum_sip" ? `
          <label class="subtle" style="display:inline-flex;align-items:center;gap:5px;">
            Step %
            <input type="number" class="input num" id="inpStep" value="${ws.stepPct}" min="0" max="100" step="1" style="width:62px;height:34px;" />
          </label>
        ` : ""}

        <label class="subtle" style="display:inline-flex;align-items:center;gap:5px;">
          Ref
          <select class="select" id="selRef" style="height:34px;max-width:190px;">
            <option value="none"${ws.reference === "none" ? " selected" : ""}>None</option>
            <option value="nifty50_spliced"${ws.reference === "nifty50_spliced" ? " selected" : ""}>Nifty 50 linked proxy</option>
            <option value="nifty50_direct"${ws.reference === "nifty50_direct" ? " selected" : ""}>Nifty 50 Direct (2013+)</option>
            <option value="nifty500_direct"${ws.reference === "nifty500_direct" ? " selected" : ""}>Nifty 500 Direct (2019+)</option>
            <option value="midcap150_direct"${ws.reference === "midcap150_direct" ? " selected" : ""}>Midcap 150 Direct (2019+)</option>
          </select>
        </label>

        <label class="subtle" style="display:inline-flex;align-items:center;gap:5px;">
          End
          <select class="select" id="selEndMo" style="height:34px;">
            <option value="">Latest (${formatMonthShort(core.meta.months[core.meta.months.length - 1])})</option>
            ${core.meta.months.slice(1, -1).reverse().map((m) => `
              <option value="${m}"${ws.endMonth === m ? " selected" : ""}>${formatMonthShort(m)}</option>
            `).join("")}
          </select>
        </label>

        <label class="subtle" style="display:inline-flex;align-items:center;gap:5px;">
          Delta vs
          <select class="select" id="selDiffBase" style="height:34px;max-width:150px;">
            <option value="">None</option>
            ${ws.includedIds.map((pid) => `<option value="${escapeHtml(pid)}"${ws.differenceBaseId === pid ? " selected" : ""}>${escapeHtml(ws.portfolios[pid]?.name || pid)}</option>`).join("")}
            ${(ws.includedBases || []).map((bid) => { const b = LOCKED_BASES.find((x) => x.id === bid); return b ? `<option value="${escapeHtml(bid)}"${ws.differenceBaseId === bid ? " selected" : ""}>${escapeHtml(b.label)}</option>` : ""; }).join("")}
            ${ws.reference !== "none" ? `<option value="ref"${ws.differenceBaseId === "ref" ? " selected" : ""}>Reference</option>` : ""}
          </select>
        </label>
      </div>

      <div id="stackedTablesMount"></div>
    </section>

    <!-- C. ACTIVE PORTFOLIO ANALYSIS -->
    <div id="labAnalysisMount"></div>
  `;

  wireBuilderAndControls(active);
  if (!hasValidPortfolio()) {
    document.getElementById("lab-compare").hidden = true;
    renderRail();
    return;
  }
  renderStackedTables();
  renderAnalysisSections(active, activeValidation, E);
  renderRail();
}

function wireBuilderAndControls(active) {
  // Search combobox inside editor
  const searchMount = document.getElementById("labFundSearchMount");
  if (searchMount && active) {
    mountGroupedSearch(searchMount, {
      fundsOnly: true,
      fundFilter: (f) => isPerformanceEligible(f).ok,
      pinnedReleaseId: pinnedRelease,
      placeholder: "Search active Growth mutual funds to add (by name, AMC, code)…",
      loadData: () => Promise.resolve(core),
      onSelectFund: async (f) => {
        if (active.holdings.some((h) => h.code === f.code)) {
          showToast(`${f.name} is already in ${active.name}.`, { error: true });
          return;
        }
        if (active.holdings.length >= MAX_HOLDINGS_PER_PORTFOLIO) {
          showToast(`Maximum ${MAX_HOLDINGS_PER_PORTFOLIO} holdings per portfolio.`, { error: true });
          return;
        }
        const isFirst = active.holdings.length === 0;
        active.holdings.push({ code: f.code, weightBps: isFirst ? TOTAL_WEIGHT_BPS : 0 });
        clearSimCache();
        persistWorkspace();
        await ensureReferencedData();
        renderAll();
        if (!isFirst) {
          const lastInp = document.querySelector(`[data-w-idx="${active.holdings.length - 1}"]`);
          if (lastInp) { lastInp.focus(); lastInp.select(); }
        }
      }
    });
  }

  // Portfolio list
  document.getElementById("btnNewPort")?.addEventListener("click", () => {
    if (ws.order.length >= MAX_PORTFOLIOS) return;
    const pid = nextId();
    ws.order.push(pid);
    ws.portfolios[pid] = { name: `Portfolio ${ws.order.length}`, holdings: [] };
    ws.activeId = pid;
    ws.includedIds.push(pid);
    persistWorkspace();
    renderAll();
  });

  document.querySelectorAll("[data-inc-chk]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      e.stopPropagation();
      const pid = chk.getAttribute("data-inc-chk");
      if (e.target.checked) {
        if (!ws.includedIds.includes(pid)) ws.includedIds.push(pid);
      } else {
        ws.includedIds = ws.includedIds.filter((id) => id !== pid);
      }
      persistWorkspace();
      renderAll();
    });
  });

  document.querySelectorAll("[data-act-pick]").forEach((el) => {
    el.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); el.click(); }
    });
    el.addEventListener("click", () => {
      ws.activeId = el.getAttribute("data-act-pick");
      persistWorkspace();
      renderAll();
    });
  });

  document.querySelectorAll("[data-move-up]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const i = Number(btn.getAttribute("data-move-up"));
      if (i > 0) {
        [ws.order[i - 1], ws.order[i]] = [ws.order[i], ws.order[i - 1]];
        persistWorkspace();
        renderAll();
      }
    });
  });
  document.querySelectorAll("[data-move-dn]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const i = Number(btn.getAttribute("data-move-dn"));
      if (i < ws.order.length - 1) {
        [ws.order[i + 1], ws.order[i]] = [ws.order[i], ws.order[i + 1]];
        persistWorkspace();
        renderAll();
      }
    });
  });

  // Active editor
  document.getElementById("activePortName")?.addEventListener("input", (e) => {
    if (!active) return;
    active.name = SEC.sanitizeLabel(e.target.value, 48) || "Untitled";
    persistWorkspace();
    const rowNm = document.querySelector(`[data-act-pick="${ws.activeId}"] .port-row-name`);
    if (rowNm) rowNm.textContent = active.name;
  });

  document.querySelectorAll("[data-base-chk]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const b = LOCKED_BASES.find((x) => x.id === chk.dataset.baseChk);
      if (!b) return;
      if (b.refKey) {
        ws.reference = e.target.checked ? b.refKey : "none";
        if (Array.isArray(ws.visibleSeries)) {
          const vs = new Set(ws.visibleSeries);
          if (e.target.checked) vs.add("ref"); else vs.delete("ref");
          ws.visibleSeries = Array.from(vs);
        }
      } else {
        const cur = new Set(ws.includedBases || []);
        if (e.target.checked) cur.add(b.id);
        else cur.delete(b.id);
        ws.includedBases = Array.from(cur);
        if (Array.isArray(ws.visibleSeries)) {
          const vs = new Set(ws.visibleSeries);
          if (e.target.checked) vs.add(b.id); else vs.delete(b.id);
          ws.visibleSeries = Array.from(vs);
        }
      }
      clearSimCache();
      persistWorkspace();
      renderAll();
    });
  });

  document.querySelectorAll("[data-dup-base]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (ws.order.length >= MAX_PORTFOLIOS) return;
      const b = LOCKED_BASES.find((x) => x.id === btn.dataset.dupBase);
      if (!b) return;
      const id = nextId();
      ws.portfolios[id] = { name: `${b.label.slice(0, 32)} copy`, holdings: b.holdings.map((h) => ({ ...h })) };
      ws.order.push(id);
      ws.activeId = id;
      ws.includedIds.push(id);
      clearSimCache();
      persistWorkspace();
      renderAll();
      showToast(`Created editable copy of "${b.label}".`);
    });
  });

  document.getElementById("btnPinAsBase")?.addEventListener("click", () => {
    if (!active) return;
    ws.differenceBaseId = ws.differenceBaseId === ws.activeId ? "" : ws.activeId;
    persistWorkspace();
    renderAll();
    showToast(ws.differenceBaseId ? `"${active.name}" pinned as comparison Base (deltas computed vs it).` : "Unpinned Base portfolio.");
  });

  document.getElementById("btnLabCols")?.addEventListener("click", () => {
    labColsOpen = !labColsOpen;
    const cd = document.getElementById("labColsDrawer");
    const btn = document.getElementById("btnLabCols");
    if (cd) cd.style.display = labColsOpen ? "block" : "none";
    btn?.classList.toggle("btn-soft", labColsOpen);
    btn?.setAttribute("aria-expanded", String(labColsOpen));
    if (labColsOpen && cd) renderLabColumnPicker(cd);
  });

  document.getElementById("btnDupPort")?.addEventListener("click", () => {
    if (!active || ws.order.length >= MAX_PORTFOLIOS) return;
    const pid = nextId();
    ws.order.push(pid);
    ws.portfolios[pid] = {
      name: `${active.name} copy`.slice(0, 48),
      holdings: active.holdings.map((h) => ({ code: h.code, weightBps: h.weightBps }))
    };
    ws.activeId = pid;
    ws.includedIds.push(pid);
    persistWorkspace();
    renderAll();
    showToast(`Duplicated "${active.name}".`);
  });

  document.getElementById("btnDelPort")?.addEventListener("click", async (e) => {
    if (!active || ws.order.length <= 1) return;
    const ok = await confirmDialog({
      title: "Delete portfolio?",
      body: `Remove "${active.name}" and its holdings from this Lab workspace?`,
      confirmLabel: "Delete",
      danger: true,
      opener: e.currentTarget
    });
    if (!ok) return;
    const oldIdx = ws.order.indexOf(ws.activeId);
    const delId = ws.activeId;
    ws.order.splice(oldIdx, 1);
    delete ws.portfolios[delId];
    ws.includedIds = ws.includedIds.filter((id) => id !== delId);
    if (ws.differenceBaseId === delId) ws.differenceBaseId = "";
    if (Array.isArray(ws.visibleSeries)) ws.visibleSeries = ws.visibleSeries.filter((id) => id !== delId);
    ws.activeId = ws.order[Math.max(0, Math.min(oldIdx, ws.order.length - 1))];
    clearSimCache();
    persistWorkspace();
    renderAll();
  });

  // Weight inputs (exact bps, preserve draft text on partial/invalid typing)
  document.querySelectorAll("[data-w-idx]").forEach((inp) => {
    inp.addEventListener("input", () => {
      if (!active) return;
      const i = Number(inp.getAttribute("data-w-idx"));
      const h = active.holdings[i];
      h.draft = inp.value;
      const p = parseWeightBps(inp.value);
      if (p.ok) {
        h.weightBps = p.bps;
        const tot = active.holdings.reduce((s, x) => s + (x.weightBps || 0), 0);
        const pill = document.getElementById("labTotalPill");
        if (pill) {
          pill.textContent = `${(tot / 100).toFixed(tot % 100 === 0 ? 0 : 2)}% total`;
          pill.className = `pill ${tot === TOTAL_WEIGHT_BPS ? "pill--accent" : "pill--warn"}`;
        }
      }
    });
    inp.addEventListener("change", () => {
      if (!active) return;
      const i = Number(inp.getAttribute("data-w-idx"));
      const h = active.holdings[i];
      const p = parseWeightBps(inp.value);
      if (!p.ok) {
        showToast(p.error, { error: true });
        return;
      }
      h.weightBps = p.bps;
      delete h.draft;
      clearSimCache();
      persistWorkspace();
      renderAll();
    });
  });

  document.querySelectorAll("[data-rm-h]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!active) return;
      const i = Number(btn.getAttribute("data-rm-h"));
      const [removed] = active.holdings.splice(i, 1);
      lastRemovedHolding = { pid: ws.activeId, index: i, holding: removed };
      clearSimCache();
      persistWorkspace();
      renderAll();
      showToast(`Removed ${core.byCode[removed.code]?.name || removed.code}.`);
    });
  });

  document.getElementById("btnEqualW")?.addEventListener("click", () => {
    if (!active || !active.holdings.length) return;
    const eq = equalWeightsBps(active.holdings.length);
    active.holdings.forEach((h, i) => { h.weightBps = eq[i]; delete h.draft; });
    clearSimCache();
    persistWorkspace();
    renderAll();
  });

  document.getElementById("btnScaleW")?.addEventListener("click", () => {
    if (!active) return;
    const scaled = scaleWeightsTo10000Bps(active.holdings.map((h) => h.weightBps));
    if (!scaled) { showToast("Cannot scale when all weights sum to 0%.", { error: true }); return; }
    active.holdings.forEach((h, i) => { h.weightBps = scaled[i]; delete h.draft; });
    clearSimCache();
    persistWorkspace();
    renderAll();
  });

  // Shared controls
  document.querySelectorAll("[data-per-tog]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const m = Number(btn.getAttribute("data-per-tog"));
      if (ws.periods.includes(m)) {
        if (ws.periods.length > 1 || ws.includeShared) ws.periods = ws.periods.filter((x) => x !== m);
      } else {
        ws.periods = [...ws.periods, m].sort((a, b) => a - b);
      }
      persistWorkspace();
      renderAll();
    });
  });
  document.getElementById("btnTogShared")?.addEventListener("click", () => {
    ws.includeShared = !ws.includeShared;
    persistWorkspace();
    renderAll();
  });
  document.querySelectorAll("[data-lcol]").forEach((btn) => {
    btn.addEventListener("click", () => {
      tableColGroup = btn.getAttribute("data-lcol");
      labCustomColIds = null;
      labActiveColViewId = null;
      renderStackedTables();
      document.querySelectorAll("[data-lcol]").forEach((b) => b.classList.toggle("active", b === btn));
    });
  });
  document.querySelectorAll("[data-lmode]").forEach((btn) => {
    btn.addEventListener("click", () => { ws.mode = btn.getAttribute("data-lmode"); clearSimCache(); persistWorkspace(); renderAll(); });
  });
  document.getElementById("selReb")?.addEventListener("change", (e) => { ws.rebalance = e.target.value; clearSimCache(); persistWorkspace(); renderAll(); });
  document.getElementById("selRef")?.addEventListener("change", (e) => { ws.reference = e.target.value; clearSimCache(); persistWorkspace(); renderAll(); });
  document.getElementById("selEndMo")?.addEventListener("change", (e) => { ws.endMonth = e.target.value || null; clearSimCache(); persistWorkspace(); renderAll(); });
  document.getElementById("selDiffBase")?.addEventListener("change", (e) => { ws.differenceBaseId = e.target.value; persistWorkspace(); renderStackedTables(); });
  document.getElementById("inpLump")?.addEventListener("change", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v >= 100 && v <= 1e9) { ws.lumpRupees = v; clearSimCache(); persistWorkspace(); renderAll(); }
    else showToast("Lump sum must be ₹100–₹100 Cr.", { error: true });
  });
  document.getElementById("inpMonthly")?.addEventListener("change", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v >= 100 && v <= 1e9) { ws.monthlyRupees = v; clearSimCache(); persistWorkspace(); renderAll(); }
    else showToast("Monthly SIP must be ₹100–₹100 Cr.", { error: true });
  });
  document.getElementById("inpStep")?.addEventListener("change", (e) => {
    const v = Number(e.target.value);
    if (Number.isFinite(v) && v >= 0 && v <= 100) { ws.stepPct = v; clearSimCache(); persistWorkspace(); renderAll(); }
  });

  // Export / Import JSON / Share Link / CSV
  document.getElementById("btnExportJson")?.addEventListener("click", () => {
    const clean = {
      version: 1,
      releaseId: core.releaseId,
      order: ws.order,
      portfolios: Object.fromEntries(ws.order.map((id) => [id, {
        name: ws.portfolios[id].name,
        holdings: ws.portfolios[id].holdings.map((h) => ({ code: h.code, weightBps: h.weightBps }))
      }])),
      activeId: ws.activeId,
      includedIds: ws.includedIds,
      periods: ws.periods,
      includeShared: ws.includeShared,
      endMonth: ws.endMonth,
      mode: ws.mode,
      lumpRupees: ws.lumpRupees,
      monthlyRupees: ws.monthlyRupees,
      stepPct: ws.stepPct,
      rebalance: ws.rebalance,
      reference: ws.reference
    };
    const blob = new Blob([JSON.stringify(clean, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `mfindex-lab-workspace-${ws.order.length}mix.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast(`Exported ${ws.order.length} portfolios to JSON.`);
  });
  document.getElementById("btnImportJson")?.addEventListener("click", () => document.getElementById("inpImportFile")?.click());
  document.getElementById("inpImportFile")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const txt = await file.text();
      if (txt.length > 200000) throw new Error("Workspace JSON exceeds 200 KB limit.");
      const obj = JSON.parse(txt);
      if (!obj || obj.version !== 1 || !Array.isArray(obj.order) || !obj.portfolios) throw new Error("Invalid workspace schema.");
      if (obj.order.length > MAX_PORTFOLIOS) throw new Error(`Workspace has ${obj.order.length} portfolios (max ${MAX_PORTFOLIOS}).`);
      ws = sanitizeImportedWorkspace(obj);
      clearSimCache();
      persistWorkspace();
      await ensureReferencedData();
      renderAll();
      showToast(`Imported ${ws.order.length} portfolios.`);
    } catch (err) {
      showToast(`Import failed: ${err.message}`, { error: true });
    }
    e.target.value = "";
  });

  document.getElementById("btnShareWs")?.addEventListener("click", async () => {
    const compact = {
      version: 1,
      releaseId: core.releaseId,
      order: ws.order,
      portfolios: Object.fromEntries(ws.order.map((id, i) => [id, {
        name: `Mix ${i + 1}`,
        holdings: ws.portfolios[id].holdings.map((h) => ({ code: h.code, weightBps: h.weightBps }))
      }])),
      activeId: ws.activeId,
      includedIds: ws.includedIds,
      periods: ws.periods,
      mode: ws.mode,
      lumpRupees: ws.lumpRupees,
      monthlyRupees: ws.monthlyRupees,
      stepPct: ws.stepPct,
      rebalance: ws.rebalance,
      reference: ws.reference
    };
    const encoded = encodeURIComponent(JSON.stringify(compact));
    if (encoded.length > 6000) {
      showToast("Workspace exceeds 6,000-char URL limit; use Export JSON instead.", { error: true });
      return;
    }
    const url = `${window.location.origin}${window.location.pathname}#ws=${encoded}`;
    try {
      await navigator.clipboard.writeText(url);
      showToast("Shareable workspace URL copied (private names replaced with Mix 1..N).");
    } catch {
      showToast("Clipboard unavailable; use Export JSON to share.");
    }
  });

  document.getElementById("btnLabCsv")?.addEventListener("click", exportLongCsv);
}

function renderLabColumnPicker(container) {
  const defaultIds = {
    overview: ["endValue", "returnPct", "vol", "maxDd", "worstMo", "recovery"],
    flows: ["invested", "endValue", "returnPct"],
    risk: ["vol", "sharpe", "sortino", "ir", "maxDd", "bestMo", "worstMo"],
    costs: ["endValue", "ter"]
  }[tableColGroup] || ["endValue", "returnPct", "vol", "maxDd", "worstMo", "recovery"];
  renderColumnPicker(container, {
    scope: "lab",
    allCols: LAB_COLUMN_DEFS,
    visibleIds: (labCustomColIds && labCustomColIds.length) ? labCustomColIds : defaultIds,
    search: labColSearch,
    activeViewId: labActiveColViewId,
    onSearchChange: (q) => { labColSearch = q; },
    onChangeIds: (nextIds) => {
      labCustomColIds = nextIds;
      labActiveColViewId = null;
      renderStackedTables();
      renderLabColumnPicker(container);
    },
    onReset: () => {
      labCustomColIds = null;
      labActiveColViewId = null;
      labColSearch = "";
      renderStackedTables();
      renderLabColumnPicker(container);
    },
    onSelectView: (v) => {
      labActiveColViewId = v.id;
      labCustomColIds = v.cols.filter((id) => LAB_COLUMN_DEFS.some((c) => c.id === id));
      renderStackedTables();
      renderLabColumnPicker(container);
    }
  });
}

function renderStackedTables() {
  const cd = document.getElementById("labColsDrawer");
  if (labColsOpen && cd) renderLabColumnPicker(cd);
  const mount = document.getElementById("stackedTablesMount");
  if (!mount) return;
  const theme = getThemeColors();
  const includedOrdered = ws.order.filter((id) => ws.includedIds.includes(id));

  if (!includedOrdered.length) {
    mount.innerHTML = `<div class="banner" style="margin-top:16px;">No portfolios ticked for comparison. Check one or more portfolios in the builder above.</div>`;
    return;
  }

  const periods = getAllPeriodsToRender();
  const colsByGroup = {
    overview: [
      { label: "End value", fn: (r) => fmtInr(r.endValue), raw: (r) => r.endValue, money: true },
      { label: ws.mode === "lumpsum" ? "CAGR" : "XIRR", fn: (r) => r.isSubYear ? "—" : fmtPct(ws.mode === "lumpsum" ? r.cagr : r.xirr, { signed: true }), raw: (r) => r.isSubYear ? null : (ws.mode === "lumpsum" ? r.cagr : r.xirr), signed: true, pp: true },
      { label: "Volatility", fn: (r) => fmtPct(r.vol), raw: (r) => r.vol, pp: true },
      { label: "Max fall", fn: (r) => fmtPct(r.maxDrawdown), raw: (r) => r.maxDrawdown, signed: true, pp: true },
      { label: "Worst month", fn: (r) => fmtPct(r.worstMonth, { signed: true }), raw: (r) => r.worstMonth, signed: true, pp: true },
      { label: "Recovery", fn: (r) => r.isRecovered ? `${r.longestCompletedMonths} mo` : `${r.ongoingRecoveryMonths} mo*`, raw: (r) => r.longestRecoveryMonths }
    ],
    flows: [
      { label: "Invested", fn: (r) => fmtInr(r.totalInvested), raw: (r) => r.totalInvested, money: true },
      { label: "End value", fn: (r) => fmtInr(r.endValue), raw: (r) => r.endValue, money: true },
      { label: "Gain (₹)", fn: (r) => fmtInr(r.gain, { signed: true }), raw: (r) => r.gain, signed: true, money: true },
      { label: "Abs change", fn: (r) => fmtPct(r.absReturn, { signed: true }), raw: (r) => r.absReturn, signed: true, pp: true },
      { label: ws.mode === "lumpsum" ? "CAGR" : "XIRR", fn: (r) => r.isSubYear ? "—" : fmtPct(ws.mode === "lumpsum" ? r.cagr : r.xirr, { signed: true }), raw: (r) => r.isSubYear ? null : (ws.mode === "lumpsum" ? r.cagr : r.xirr), signed: true, pp: true }
    ],
    risk: [
      { label: "Volatility", fn: (r) => fmtPct(r.vol), raw: (r) => r.vol, pp: true },
      { label: "Sharpe", fn: (r) => fmtNum(r.sharpe), raw: (r) => r.sharpe },
      { label: "Sortino", fn: (r) => fmtNum(r.sortino), raw: (r) => r.sortino },
      { label: "Max fall", fn: (r) => fmtPct(r.maxDrawdown), raw: (r) => r.maxDrawdown, signed: true, pp: true },
      { label: "Best month", fn: (r) => fmtPct(r.bestMonth, { signed: true }), raw: (r) => r.bestMonth, signed: true, pp: true },
      { label: "Worst month", fn: (r) => fmtPct(r.worstMonth, { signed: true }), raw: (r) => r.worstMonth, signed: true, pp: true }
    ],
    costs: [
      { label: "End value", fn: (r) => fmtInr(r.endValue), raw: (r) => r.endValue, money: true },
      { label: "Wt. TER", fn: (_, pid) => {
        if (pid === "ref") return "—";
        const wt = computeWeightedTer(ws.portfolios[pid].holdings);
        return wt.val !== null ? `${fmtPct(wt.val)}${wt.coveragePct < 100 ? ` (${wt.coveragePct.toFixed(0)}% cov)` : ""}` : "—";
      } },
      { label: "Rebalance", fn: (r) => r.rebalance }
    ]
  };
  const allLabColMap = {
    endValue: { label: "End value", fn: (r) => fmtInr(r.endValue), raw: (r) => r.endValue, money: true },
    invested: { label: "Invested", fn: (r) => fmtInr(r.totalInvested), raw: (r) => r.totalInvested, money: true },
    returnPct: { label: ws.mode === "lumpsum" ? "CAGR" : "XIRR", fn: (r) => r.isSubYear ? "—" : fmtPct(ws.mode === "lumpsum" ? r.cagr : r.xirr, { signed: true }), raw: (r) => r.isSubYear ? null : (ws.mode === "lumpsum" ? r.cagr : r.xirr), signed: true, pp: true },
    vol: { label: "Volatility", fn: (r) => fmtPct(r.vol), raw: (r) => r.vol, pp: true },
    sharpe: { label: "Sharpe", fn: (r) => fmtNum(r.sharpe), raw: (r) => r.sharpe },
    sortino: { label: "Sortino", fn: (r) => fmtNum(r.sortino), raw: (r) => r.sortino },
    ir: { label: "Info Ratio", fn: (r, _, refR) => { const v = refR?.ok ? computeInformationRatio(r.monthlyReturns, refR.monthlyReturns) : null; return v !== null ? fmtNum(v) : "—"; }, raw: (r, refR) => refR?.ok ? computeInformationRatio(r.monthlyReturns, refR.monthlyReturns) : null, signed: true },
    maxDd: { label: "Max fall", fn: (r) => fmtPct(r.maxDrawdown), raw: (r) => r.maxDrawdown, signed: true, pp: true },
    worstMo: { label: "Worst month", fn: (r) => fmtPct(r.worstMonth, { signed: true }), raw: (r) => r.worstMonth, signed: true, pp: true },
    bestMo: { label: "Best month", fn: (r) => fmtPct(r.bestMonth, { signed: true }), raw: (r) => r.bestMonth, signed: true, pp: true },
    recovery: { label: "Recovery", fn: (r) => r.isRecovered ? `${r.longestCompletedMonths} mo` : `${r.ongoingRecoveryMonths} mo*`, raw: (r) => r.longestRecoveryMonths },
    ter: { label: "Wt. TER", fn: (_, pid) => {
      if (pid === "ref" || String(pid).startsWith("base_")) return "—";
      const wt = computeWeightedTer(ws.portfolios[pid].holdings);
      return wt.val !== null ? `${fmtPct(wt.val)}${wt.coveragePct < 100 ? ` (${wt.coveragePct.toFixed(0)}%)` : ""}` : "—";
    } }
  };
  const cols = (labCustomColIds && labCustomColIds.length)
    ? labCustomColIds.filter((id) => allLabColMap[id]).map((id) => allLabColMap[id])
    : (colsByGroup[tableColGroup] || colsByGroup.overview);

  mount.innerHTML = periods.map((per) => {
    if (per.outOfAxis) {
      return `
        <div class="period-table-block" id="${per.id}">
          <div class="period-table-head">
            <h3>${escapeHtml(per.label)}</h3>
            <span class="subtle">Period exceeds completed-month axis (starts ${formatMonthShort(core.meta.months[0])})</span>
          </div>
          <div style="padding:18px 16px;" class="subtle">Insufficient history in this release to evaluate ${escapeHtml(per.label)} ending ${formatMonthShort(core.meta.months[per.endIdx])}.</div>
        </div>
      `;
    }

    const hasEarlyDirect = core.meta.months[per.startIdx] < "2013-01" && includedOrdered.some(pid =>
      ws.portfolios[pid].holdings.some(h => h.weightBps > 0 && core.byCode[h.code]?.plan === "Direct" && seriesMap[h.code]?.s <= per.startIdx));
    const rowSims = includedOrdered.map((pid) => ({ pid, name: ws.portfolios[pid].name, res: runPortfolioSim(pid, per.startIdx, per.endIdx, true), isRef: false }));
    const refRes = runRefSim(per.startIdx, per.endIdx);
    const hasRefRow = ws.reference && ws.reference !== "none";
    for (const bid of (ws.includedBases || [])) {
      const b = LOCKED_BASES.find((x) => x.id === bid);
      if (!b || b.refKey) continue;
      const bRes = simulateStrict({
        holdings: b.holdings, seriesMap, meta: core.meta, byCode: core.byCode,
        startIdx: per.startIdx, endIdx: per.endIdx, mode: ws.mode,
        lumpRupees: ws.lumpRupees, monthlyRupees: ws.monthlyRupees, stepPct: ws.stepPct,
        rebalance: ws.rebalance, financeEngine: F
      });
      rowSims.push({ pid: b.id, name: `${b.label} (locked)`, res: bRes, isRef: true });
    }
    if (hasRefRow) {
      rowSims.push({ pid: "ref", name: REFERENCE_LABELS[ws.reference]?.label || ws.reference, res: refRes, isRef: true });
    }
    const baseEntry = ws.differenceBaseId ? rowSims.find((x) => x.pid === ws.differenceBaseId && x.res?.ok) : null;
    const validCount = rowSims.filter((x) => !x.isRef && x.res?.ok).length;

    return `
      <div class="period-table-block" id="${per.id}">
        <div class="period-table-head">
          <div>
            <h3>${escapeHtml(per.label)}</h3>
            <span class="subtle">${formatMonthShort(core.meta.months[per.startIdx])} – ${formatMonthShort(core.meta.months[per.endIdx])} · ${ws.mode === "lumpsum" ? `${fmtInr(ws.lumpRupees)} lump sum` : (ws.mode === "stepup" ? `${fmtInr(ws.monthlyRupees)}/mo +${ws.stepPct}%/yr` : (ws.mode === "lumpsum_sip" ? `${fmtInr(ws.lumpRupees)} + ${fmtInr(ws.monthlyRupees)}/mo` : `${fmtInr(ws.monthlyRupees)}/mo SIP`))}</span>
          </div>
          <span class="subtle">${validCount} of ${includedOrdered.length} eligible</span>
        </div>
        ${hasEarlyDirect ? `<p class="subtle" style="padding-inline:16px">Earlier NAVs may predate the current Direct plan. <a href="methodology.html${pinSuffix.replace("&", "?")}#history">About earlier history</a></p>` : ""}
        <div class="table-scroll">
          <table class="data-table">
            <thead>
              <tr>
                <th class="sticky-col" style="min-width:200px;">Portfolio</th>
                ${cols.map((c) => `<th class="num">${escapeHtml(c.label)}</th>`).join("")}
              </tr>
            </thead>
            <tbody>
              ${rowSims.map((row) => {
                const dotColor = row.isRef ? theme.ref : theme.series[ws.order.indexOf(row.pid) % theme.series.length];
                if (!row.res || !row.res.ok) {
                  return `
                    <tr>
                      <td class="sticky-col">
                        <span style="display:inline-flex;align-items:center;gap:7px;">
                          <span style="width:8px;height:8px;border-radius:99px;background:${dotColor};"></span>
                          <span>${escapeHtml(row.name)}</span>
                        </span>
                      </td>
                      <td colspan="${cols.length}" class="subtle">${!row.isRef && !ws.portfolios[row.pid].holdings.length ? "Add funds to this portfolio to compare it." : escapeHtml(explainReason(row.res?.reason || "short_history", row.res?.detail || null))}</td>
                    </tr>
                  `;
                }
                return `
                  <tr>
                    <td class="sticky-col">
                      <span style="display:inline-flex;align-items:center;gap:7px;">
                        <span style="width:8px;height:8px;border-radius:99px;background:${dotColor};flex-shrink:0;"></span>
                        <span style="font-weight:${row.pid === ws.activeId ? 600 : 400};">${escapeHtml(row.name)}</span>
                      </span>
                    </td>
                    ${cols.map((c) => {
                      const txt = c.fn(row.res, row.pid, refRes);
                      const rv = c.raw ? c.raw(row.res, refRes) : null;
                      let delta = "";
                      if (baseEntry && row.pid !== baseEntry.pid && c.raw && typeof rv === "number") {
                        const bv = c.raw(baseEntry.res, refRes);
                        if (typeof bv === "number" && Math.abs(rv - bv) > 1e-6) {
                          const d = rv - bv;
                          delta = `<div class="subtle" style="font-size:11px;">${c.money ? fmtInr(d, { signed: true }) : (c.pp ? `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(2)} pp` : `${d > 0 ? "+" : "−"}${Math.abs(d).toFixed(2)}`)}</div>`;
                        }
                      }
                      const isNeg = c.signed && typeof rv === "number" && rv < 0;
                      return `<td class="num ${isNeg ? "neg-val" : ""}">${escapeHtml(txt)}${delta}</td>`;
                    }).join("")}
                  </tr>
                `;
              }).join("")}
            </tbody>
          </table>
        </div>
      </div>
    `;
  }).join("");
}

function renderAnalysisSections(active, activeValidation, E) {
  const mount = document.getElementById("labAnalysisMount");
  if (!mount || !active) return;

  if (!activeValidation.ok) {
    mount.innerHTML = `
      <section id="lab-growth" class="lab-section">
        <div class="banner banner--warn">
          <div><strong>Active mix “${escapeHtml(active.name)}” is incomplete:</strong> ${escapeHtml(activeValidation.detail)}. Comparison tables for other valid mixes remain above.</div>
          <a href="#lab-build" class="btn btn-sm">Fix weights ↑</a>
        </div>
      </section>
      <section id="lab-overlap" class="lab-section panel panel-pad">
        <h2>Holdings overlap</h2>
        <p class="muted" style="margin:6px 0 0;">Stock-level holdings aren't available for this release. Correlation above measures how returns moved together.</p>
      </section>
    `;
    return;
  }

  const win = HORIZON_MONTHS[analysisRangeKey] || 60;
  let startIdx = Math.max(0, E - win);
  // Check common suffix for active portfolio if selected analysis range exceeds it
  const actCodes = activeValidation.positiveHoldings.map((h) => h.code);
  const actCommon = findCommonContiguousSuffix(actCodes, seriesMap, core.meta.months, E);
  const shortRange = E < win || !actCommon.ok || startIdx < actCommon.startIdx;

  const theme = getThemeColors();
  const visibleIds = getDefaultVisibleSeriesIds();

  mount.innerHTML = `
    <section id="lab-growth" class="lab-section">
      <div class="section-head">
        <div>
          <h2>Growth · ${escapeHtml(active.name)}</h2>
          <p class="subtle" style="margin:2px 0 0;">${formatMonthShort(core.meta.months[startIdx])} – ${formatMonthShort(core.meta.months[E])} · Selected portfolio and comparisons.</p>
        </div>
        <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <div class="seg-group">
            ${["1y", "3y", "5y", "7y", "10y", "15y", "20y"].map((r) => `
              <button type="button" class="seg-btn${analysisRangeKey === r ? " active" : ""}" data-ar="${r}">${r.toUpperCase()}</button>
            `).join("")}
          </div>
          <button type="button" class="btn btn-sm" id="btnToggleSeriesChooser">${seriesChooserOpen ? "Hide series" : `Show series (${visibleIds.size} of ${ws.order.length + (ws.includedBases || []).length + (ws.reference !== "none" ? 1 : 0)})`}</button>
        </div>
      </div>
      ${seriesChooserOpen ? `
        <div class="dsl-drawer" style="margin-bottom:12px;">
          <div style="display:flex;gap:8px 14px;flex-wrap:wrap;">
            ${ws.order.map((pid) => `
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
                <input type="checkbox" data-vis-chk="${escapeHtml(pid)}" ${pid === ws.activeId ? "disabled" : ""} ${visibleIds.has(pid) ? "checked" : ""} style="accent-color:var(--accent);" />
                ${escapeHtml(ws.portfolios[pid].name)}
              </label>
            `).join("")}
            ${(ws.includedBases || []).map((bid) => {
              const b = LOCKED_BASES.find((x) => x.id === bid && !x.refKey);
              if (!b) return "";
              return `
                <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
                  <input type="checkbox" data-vis-chk="${escapeHtml(bid)}" ${visibleIds.has(bid) ? "checked" : ""} style="accent-color:var(--accent);" />
                  ${escapeHtml(b.label)} <span class="base-lock-badge">Lock</span>
                </label>
              `;
            }).join("")}
            ${ws.reference !== "none" ? `
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:13px;cursor:pointer;">
                <input type="checkbox" data-vis-chk="ref" ${visibleIds.has("ref") ? "checked" : ""} style="accent-color:var(--accent);" />
                ${escapeHtml(REFERENCE_LABELS[ws.reference]?.shortLabel || "Reference proxy")}
              </label>
            ` : ""}
          </div>
        </div>
      ` : ""}
      <div id="labGrowthChart"></div>
    </section>

    <section id="lab-drawdown" class="lab-section">
      <div id="labDdChart"></div>
    </section>

    <section id="lab-rolling" class="lab-section">
      <div class="section-head">
        <div>
          <h2>Rolling returns &amp; start-date sensitivity · ${escapeHtml(active.name)}</h2>
          <p class="subtle" style="margin:2px 0 0;">Re-runs the strategy index restarting target weights at every eligible starting month.</p>
        </div>
        <div class="seg-group">
          ${[12, 36, 60, 84, 120, 180, 240].map((w) => `
            <button type="button" class="seg-btn${rollingWinMonths === w ? " active" : ""}" data-lrw="${w}">${w / 12}Y</button>
          `).join("")}
        </div>
      </div>
      <div id="labRollingMount"></div>
    </section>

    <section id="lab-corr" class="lab-section">
      <div class="section-head">
        <div>
          <h2>Move-together check · ${escapeHtml(active.name)}</h2>
          <p class="subtle" style="margin:2px 0 0;">How closely did each pair of funds move together each month? +1 means they moved together, 0 means no linear relationship and −1 means opposite moves.</p>
        </div>
        <div class="seg-group">
          ${[["3y", "3Y"], ["5y", "5Y"], ["10y", "10Y"], ["15y", "15Y"], ["20y", "20Y"], ["shared", "Shared"]].map(([k, l]) => `
            <button type="button" class="seg-btn${corrRangeKey === k ? " active" : ""}" data-crk="${k}">${l}</button>
          `).join("")}
        </div>
      </div>
      <div id="labCorrMount"></div>
    </section>

    <section id="lab-overlap" class="lab-section">
      <h2>Holdings overlap</h2>
      <div class="panel panel-pad" style="margin-top:10px;">
        <p class="muted" style="margin:0;font-size:14.5px;">Stock-level holdings aren't available for this release. Correlation above measures how returns moved together.</p>
        <p class="subtle" style="margin:6px 0 0;">No overlap percentages, top-stock lists, or 0% placeholders are generated without verified matched portfolio disclosures.</p>
      </div>
    </section>

    <section id="lab-crashes" class="lab-section">
      <div class="section-head">
        <div>
          <h2>Past crashes · ${escapeHtml(active.name)}</h2>
          <p class="subtle" style="margin:2px 0 0;">Product-defined calendar stress windows (not official peak-to-trough dates). Strategy index reset at event start.</p>
        </div>
      </div>
      <div id="labCrashesMount"></div>
    </section>

    <section id="lab-coverage" class="lab-section">
      <h2>Coverage &amp; provenance · ${escapeHtml(active.name)}</h2>
      <div id="labCoverageMount" class="panel" style="overflow:hidden;margin-top:10px;"></div>
    </section>
  `;

  // Bind analysis controls
  mount.querySelectorAll("[data-ar]").forEach((btn) => {
    btn.addEventListener("click", () => { analysisRangeKey = btn.getAttribute("data-ar"); renderAnalysisSections(active, activeValidation, E); });
  });
  mount.querySelector("#btnToggleSeriesChooser")?.addEventListener("click", () => { seriesChooserOpen = !seriesChooserOpen; renderAnalysisSections(active, activeValidation, E); });
  mount.querySelectorAll("[data-vis-chk]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const next = new Set(getDefaultVisibleSeriesIds());
      const id = chk.getAttribute("data-vis-chk");
      if (chk.checked) next.add(id); else next.delete(id);
      ws.visibleSeries = Array.from(next);
      persistWorkspace();
      renderAnalysisSections(active, activeValidation, E);
    });
  });
  mount.querySelectorAll("[data-lrw]").forEach((btn) => {
    btn.addEventListener("click", () => { rollingWinMonths = Number(btn.getAttribute("data-lrw")); renderRollingLab(active, activeValidation, E); mount.querySelectorAll("[data-lrw]").forEach((b) => b.classList.toggle("active", b === btn)); });
  });
  mount.querySelectorAll("[data-crk]").forEach((btn) => {
    btn.addEventListener("click", () => { corrRangeKey = btn.getAttribute("data-crk"); renderCorrLab(activeValidation, E); mount.querySelectorAll("[data-crk]").forEach((b) => b.classList.toggle("active", b === btn)); });
  });

  if (shortRange) {
    const message = actCommon.ok
      ? `Continuous history starts in ${formatMonthShort(core.meta.months[actCommon.startIdx])}. Choose a shorter period.`
      : "Check the selected end month and the coverage of each fund.";
    for (const id of ["labGrowthChart", "labDdChart"]) {
      mount.querySelector("#" + id).innerHTML = `<div class="chart-card chart-empty">${win / 12}Y history unavailable for ${escapeHtml(active.name)}. ${message}</div>`;
    }
    renderRollingLab(active, activeValidation, E);
    renderCorrLab(activeValidation, E);
    renderCrashesLab(activeValidation, E);
    renderCoverageLab(activeValidation);
    return;
  }

  // 1. Growth & Drawdown charts
  const labels = core.meta.months.slice(startIdx, E + 1);
  const dates = core.meta.month_end_dates.slice(startIdx, E + 1);
  const gSeries = [];
  const dSeries = [];
  let addedActive = false;

  ws.order.forEach((pid, idx) => {
    if (!visibleIds.has(pid)) return;
    const r = runPortfolioSim(pid, startIdx, E, true);
    if (!r || !r.ok) return;
    if (pid === ws.activeId) addedActive = true;
    gSeries.push({ id: pid, label: ws.portfolios[pid].name, values: r.values, color: theme.series[idx % theme.series.length] });
    dSeries.push({ id: pid, label: ws.portfolios[pid].name, values: r.drawdownSeries, color: theme.series[idx % theme.series.length] });
  });
  if (ws.mode !== "lumpsum" && addedActive) {
    const ar = runPortfolioSim(ws.activeId, startIdx, E, true);
    if (ar?.ok) gSeries.push({ id: "invested", label: "Total invested", values: ar.invested, dashed: true, color: theme.invested, width: 1.7 });
  }
  if (visibleIds.has("ref") && ws.reference !== "none") {
    const rr = runRefSim(startIdx, E);
    if (rr?.ok) {
      gSeries.push({ id: "ref", label: REFERENCE_LABELS[ws.reference]?.label || ws.reference, values: rr.values, dashed: true, isRef: true });
      dSeries.push({ id: "ref", label: REFERENCE_LABELS[ws.reference]?.label || ws.reference, values: rr.drawdownSeries, dashed: true, isRef: true });
    }
  }
  const basePalette = ["#0d7a6f", "#b45309", "#6355b8", "#a63d60"];
  (ws.includedBases || []).forEach((bid, bi) => {
    if (!visibleIds.has(bid)) return;
    const b = LOCKED_BASES.find((x) => x.id === bid && !x.refKey);
    if (!b) return;
    const br = simulateStrict({
      holdings: b.holdings, seriesMap, meta: core.meta, byCode: core.byCode,
      startIdx, endIdx: E, mode: ws.mode,
      lumpRupees: ws.lumpRupees, monthlyRupees: ws.monthlyRupees, stepPct: ws.stepPct,
      rebalance: ws.rebalance, financeEngine: F
    });
    if (br?.ok) {
      const col = basePalette[bi % basePalette.length];
      gSeries.push({ id: bid, label: `${b.label} (locked)`, values: br.values, dashed: true, color: col, width: 1.8 });
      dSeries.push({ id: bid, label: `${b.label} (locked)`, values: br.drawdownSeries, dashed: true, color: col, width: 1.6 });
    }
  });

  renderLineChart(mount.querySelector("#labGrowthChart"), {
    title: ws.mode === "lumpsum" ? `Growth of ${fmtInr(ws.lumpRupees)}` : `Portfolio value (${ws.mode.toUpperCase()})`,
    subtitle: `${formatMonthShort(labels[0])} – ${formatMonthShort(labels[labels.length - 1])} · ${ws.rebalance} rebalance`,
    valueMode: "currency",
    isSipBalance: ws.mode !== "lumpsum",
    labels, dates, series: gSeries,
    syncGroup: "lab-sync",
    exportName: `mfindex-lab-growth-${core.releaseId}`,
    sourceLine: `Hypothetical returns before taxes and exit loads`
  });

  renderLineChart(mount.querySelector("#labDdChart"), {
    title: "Drawdown & recovery (strategy index)",
    subtitle: "Excludes cash flows to isolate allocation decline (%)",
    valueMode: "drawdown",
    height: 220,
    labels, dates, series: dSeries,
    syncGroup: "lab-sync",
    exportName: `mfindex-lab-drawdown-${core.releaseId}`,
    sourceLine: "Synchronized cursor with Growth chart above"
  });

  renderRollingLab(active, activeValidation, E);
  renderCorrLab(activeValidation, E);
  renderCrashesLab(activeValidation, E);
  renderCoverageLab(activeValidation);
}

function renderRollingLab(active, activeValidation, E) {
  const host = document.getElementById("labRollingMount");
  if (!host) return;
  const refAligned = ws.reference !== "none" ? buildAlignedReferenceSeries(ws.reference, core.meta, seriesMap)?.values : null;
  const roll = simulateRollingStrategy({
    holdings: activeValidation.positiveHoldings,
    seriesMap, meta: core.meta,
    winMonths: rollingWinMonths, endIdx: E, rebalance: ws.rebalance, benchAligned: refAligned
  });
  if (!roll.count) {
    host.innerHTML = `<div class="chart-card"><div class="chart-empty">No complete ${rollingWinMonths / 12}Y rolling strategy windows available for all positive holdings in ${escapeHtml(active.name)}.</div></div>`;
    return;
  }
  host.innerHTML = `
    <div class="kpi-row">
      <div class="kpi-item"><div class="kpi-lbl">Valid windows</div><div class="kpi-val">${roll.count}</div><div class="kpi-sub">${roll.singleWindow ? "Single window only" : `${formatMonthShort(roll.firstEndMonth)} – ${formatMonthShort(roll.lastEndMonth)}`}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Median CAGR</div><div class="kpi-val">${fmtPct(roll.median, { signed: true })}</div><div class="kpi-sub">Mean ${fmtPct(roll.mean, { signed: true })}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Worst window</div><div class="kpi-val ${roll.min < 0 ? "neg-val" : ""}">${fmtPct(roll.min, { signed: true })}</div><div class="kpi-sub">${formatMonthShort(roll.minRange.startMonth)} – ${formatMonthShort(roll.minRange.endMonth)}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Best window</div><div class="kpi-val">${fmtPct(roll.max, { signed: true })}</div><div class="kpi-sub">${formatMonthShort(roll.maxRange.startMonth)} – ${formatMonthShort(roll.maxRange.endMonth)}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Negative share</div><div class="kpi-val">${fmtPct(roll.negPct, { decimals: 1 })}</div><div class="kpi-sub">${roll.negCount} of ${roll.count} windows &lt; 0%</div></div>
    </div>
    <div id="labRollLine"></div>
  `;
  const rSeries = [{ id: "roll", label: `${active.name} (${rollingWinMonths / 12}Y)`, values: roll.pts.map((p) => p.value) }];
  if (roll.pts.some((p) => p.benchValue !== null)) {
    rSeries.push({ id: "ref", label: REFERENCE_LABELS[ws.reference]?.shortLabel || "Reference proxy", values: roll.pts.map((p) => p.benchValue), dashed: true, isRef: true });
  }
  renderLineChart(host.querySelector("#labRollLine"), {
    title: `${rollingWinMonths / 12}Y rolling strategy CAGR`,
    subtitle: "Target weights restarted at every candidate start month",
    valueMode: "rate",
    height: 240,
    labels: roll.pts.map((p) => p.endMonth),
    dates: roll.pts.map((p) => p.endDate),
    series: rSeries,
    exportName: `mfindex-lab-rolling-${rollingWinMonths / 12}y`,
    sourceLine: `${ws.rebalance} rebalance · Overlapping windows are descriptive`
  });
}

function renderCorrLab(activeValidation, E) {
  const host = document.getElementById("labCorrMount");
  if (!host) return;
  const pos = activeValidation.positiveHoldings;
  if (pos.length < 2) {
    host.innerHTML = `<div class="panel panel-pad"><p class="muted" style="margin:0;">Add at least two positive-weight holdings to inspect pairwise return correlations.</p></div>`;
    return;
  }
  const codes = pos.map((h) => h.code);
  let sIdx = 0;
  let eIdx = E;
  if (corrRangeKey === "shared") {
    const com = findCommonContiguousSuffix(codes, seriesMap, core.meta.months, E);
    if (!com.ok) { host.innerHTML = `<div class="panel panel-pad muted">Insufficient shared history (${escapeHtml(explainReason(com.reason, com.detail))}).</div>`; return; }
    sIdx = com.startIdx; eIdx = com.endIdx;
  } else {
    const w = HORIZON_MONTHS[corrRangeKey] || 36;
    sIdx = E - w;
    if (sIdx < 0) { host.innerHTML = `<div class="panel panel-pad muted">This period starts before the available history.</div>`; return; }
    for (const c of codes) {
      const chk = checkContinuousWindow(seriesMap[c], sIdx, E, core.meta.months);
      if (!chk.ok) {
        host.innerHTML = `<div class="panel panel-pad muted">${escapeHtml(core.byCode[c].name)} lacks full ${corrRangeKey.toUpperCase()} history (${escapeHtml(chk.detail)}). Try Shared.</div>`;
        return;
      }
    }
  }
  const retsByCode = codes.map((c) => {
    const ser = seriesMap[c];
    const r = [];
    for (let g = sIdx + 1; g <= eIdx; g++) r.push(ser.v[g - ser.s] / ser.v[g - 1 - ser.s] - 1);
    return r;
  });

  host.innerHTML = `
    <div class="panel" style="overflow:hidden;">
      <div class="table-scroll">
        <table class="corr-table">
          <thead>
            <tr>
              <th class="sticky-col">${formatMonthShort(core.meta.months[sIdx])} – ${formatMonthShort(core.meta.months[eIdx])} (n=${eIdx - sIdx})</th>
              ${codes.map((c) => `<th title="${escapeHtml(core.byCode[c].name)}">${escapeHtml(core.byCode[c].name)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${codes.map((ci, i) => `
              <tr>
                <th class="sticky-col" title="${escapeHtml(core.byCode[ci].name)}">${escapeHtml(core.byCode[ci].name)}</th>
                ${codes.map((cj, j) => {
                  if (i === j) return `<td style="background:var(--bg-subtle);color:var(--ink-muted);">—</td>`;
                  const r = computePearsonCorrelation(retsByCode[i], retsByCode[j]);
                  if (r.value === null) return `<td class="na-cell">—</td>`;
                  const bg = r.value >= 0.9 ? "#f9d8d5" : r.value >= 0.75 ? "#ffebcd" : r.value >= 0.5 ? "#edf6f2" : r.value >= 0 ? "#ddf1eb" : "#c9ebdf";
                  return `<td class="corr-cell" tabindex="0" data-pair="${i}:${j}" style="background:${bg};" title="${escapeHtml(core.byCode[ci].name)} vs ${escapeHtml(core.byCode[cj].name)}: r=${r.value.toFixed(2)} (n=${r.n})">${r.value.toFixed(2)}</td>`;
                }).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
    <div class="subtle" data-corr-details aria-live="polite" style="margin-top:8px;">Select a cell for the pair’s correlation. Shared holdings are measured separately.</div>
  `;
  host.querySelectorAll("[data-pair]").forEach((td) => {
    td.addEventListener("keydown", e => {
      if (e.key === "Enter" || e.key === " ") { e.preventDefault(); td.click(); }
    });
    td.addEventListener("click", () => {
      const [i, j] = td.getAttribute("data-pair").split(":").map(Number);
      const r = computePearsonCorrelation(retsByCode[i], retsByCode[j]);
      const selectedCorrPair = `${core.byCode[codes[i]].name} × ${core.byCode[codes[j]].name}: Pearson r = ${r.value !== null ? r.value.toFixed(3) : "—"} across ${r.n} paired monthly returns (${formatMonthShort(core.meta.months[sIdx])} – ${formatMonthShort(core.meta.months[eIdx])}).`;
      const details = host.querySelector("[data-corr-details]");
      details.textContent = selectedCorrPair;
    });
  });
}

function renderCrashesLab(activeValidation, E) {
  const host = document.getElementById("labCrashesMount");
  if (!host) return;
  const allEvents = [...EVENT_WINDOWS, { id: "custom", ...customEvent }];
  const refAligned = ws.reference !== "none" ? buildAlignedReferenceSeries(ws.reference, core.meta, seriesMap)?.values : null;

  const evals = allEvents.map((ev) => {
    const portEv = evaluateEventWindow(
      ev,
      (s, e) => simulateStrategyPath({ holdings: activeValidation.positiveHoldings, seriesMap, months: core.meta.months, startIdx: s, endIdx: e, rebalance: ws.rebalance }),
      core.meta.months, core.meta.month_end_dates, E
    );
    const refEv = refAligned ? evaluateEventWindow(
      ev,
      (s, e) => {
        const sl = refAligned.slice(s, e + 1);
        return sl.every((v) => v !== null) ? { ok: true, values: sl } : { ok: false };
      },
      core.meta.months, core.meta.month_end_dates, E
    ) : null;
    return { ev, portEv, refEv };
  });

  const chosen = evals.find((x) => x.ev.id === selectedEventId) || evals[3] || evals[0];

  const refLabel = ws.reference !== "none" ? (REFERENCE_LABELS[ws.reference]?.shortLabel || ws.reference) : "None";

  host.innerHTML = `
    <div class="panel" style="overflow:hidden;margin-bottom:14px;">
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th>Event window</th>
              <th>Months</th>
              <th class="num">Portfolio</th>
              <th class="num">Intra-event DD</th>
              <th>Reference used</th>
              <th class="num">Ref return</th>
              <th>Recovery</th>
              <th class="num">Next 1Y</th>
              <th class="num">Next 3Y</th>
            </tr>
          </thead>
          <tbody>
            ${evals.map(({ ev, portEv, refEv }) => `
              <tr data-ev-row="${escapeHtml(ev.id)}" style="cursor:pointer;${ev.id === chosen.ev.id ? "background:var(--accent-wash);" : ""}">
                <td><strong>${escapeHtml(ev.label)}</strong></td>
                <td class="subtle">${formatMonthShort(ev.startMonth)} – ${formatMonthShort(ev.endMonth)}</td>
                <td class="num ${typeof portEv.eventReturnPct === "number" && portEv.eventReturnPct < 0 ? "neg-val" : ""}">${portEv.eventReturnPct !== null ? fmtPct(portEv.eventReturnPct, { signed: true }) : `<span class="na-cell" data-tip="${escapeHtml(explainReason(portEv.reason, portEv.detail))}">—</span>`}</td>
                <td class="num ${typeof portEv.minDrawdownPct === "number" && portEv.minDrawdownPct < 0 ? "neg-val" : ""}">${portEv.minDrawdownPct !== null ? fmtPct(portEv.minDrawdownPct) : "—"}</td>
                <td class="subtle" title="${escapeHtml(ws.reference !== "none" ? (REFERENCE_LABELS[ws.reference]?.description || ws.reference) : "No reference selected")}">${escapeHtml(refLabel)}</td>
                <td class="num ${typeof refEv?.eventReturnPct === "number" && refEv.eventReturnPct < 0 ? "neg-val" : ""}">${refEv?.eventReturnPct != null ? fmtPct(refEv.eventReturnPct, { signed: true }) : "—"}</td>
                <td class="subtle">${portEv.status === "at_or_above_start" ? "At or above start (0 mo)" : (portEv.status === "recovered" ? `${portEv.recoveryMonthsFromEnd} mo (${formatMonthShort(portEv.recoveryMonth)})` : (portEv.status === "unrecovered" ? "Unrecovered through cutoff" : explainReason(portEv.reason, portEv.detail)))}</td>
                <td class="num ${typeof portEv.followUp1YPct === "number" && portEv.followUp1YPct < 0 ? "neg-val" : ""}">${portEv.followUp1YPct !== null ? fmtPct(portEv.followUp1YPct, { signed: true }) : "—"}</td>
                <td class="num ${typeof portEv.followUp3YPct === "number" && portEv.followUp3YPct < 0 ? "neg-val" : ""}">${portEv.followUp3YPct !== null ? fmtPct(portEv.followUp3YPct, { signed: true }) : "—"}</td>
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>
    <div id="labEventChart"></div>
  `;

  host.querySelectorAll("[data-ev-row]").forEach((tr) => {
    tr.addEventListener("click", () => { selectedEventId = tr.getAttribute("data-ev-row"); renderCrashesLab(activeValidation, E); });
  });

  if (chosen.portEv.series) {
    const baseP = chosen.portEv.series.values[0];
    const pCurve = chosen.portEv.series.values.map((v) => ((v / baseP) - 1) * 100);
    const evSeries = [{ id: "port", label: activePort()?.name || "Portfolio", values: pCurve }];
    if (chosen.refEv?.series) {
      const baseR = chosen.refEv.series.values[0];
      evSeries.push({ id: "ref", label: REFERENCE_LABELS[ws.reference]?.shortLabel || "Reference", values: chosen.refEv.series.values.map((v) => ((v / baseR) - 1) * 100), dashed: true, isRef: true });
    }
    renderLineChart(host.querySelector("#labEventChart"), {
      title: `Event path: ${chosen.ev.label}`,
      subtitle: `${formatMonthShort(chosen.ev.startMonth)} – ${formatMonthShort(chosen.ev.endMonth)} · Cumulative change from start (%)`,
      valueMode: "percent",
      height: 220,
      labels: chosen.portEv.series.months,
      dates: chosen.portEv.series.dates,
      series: evSeries,
      exportName: `mfindex-lab-event-${chosen.ev.id}`,
      sourceLine: "Rebased to 0% at event start month"
    });
  }
}

function renderCoverageLab(activeValidation) {
  const host = document.getElementById("labCoverageMount");
  if (!host) return;
  const rows = activeValidation.positiveHoldings.map((h) => {
    const f = core.byCode[h.code];
    const info = inspectSeries(seriesMap[h.code], core.meta.months);
    return { h, f, info };
  });
  host.innerHTML = `
    <div class="table-scroll">
      <table class="data-table">
        <thead><tr><th>Holding</th><th>Code / Plan</th><th class="num">Weight</th><th>First → Last completed</th><th class="num">Months</th><th>Gaps</th></tr></thead>
        <tbody>
          ${rows.map(({ h, f, info }) => `
            <tr>
              <td><a href="fund.html?code=${encodeURIComponent(h.code)}${pinSuffix}" style="font-weight:550;color:var(--ink);">${escapeHtml(f?.name || h.code)}</a></td>
              <td class="subtle mono">${escapeHtml(h.code)} · ${escapeHtml(f?.plan || "—")}</td>
              <td class="num">${formatBps(h.weightBps)}%</td>
              <td class="subtle">${info.hasSeries ? `${formatMonthShort(info.startMonth)} – ${formatMonthShort(info.endMonth)}` : "None yet"}</td>
              <td class="num">${info.validCount}</td>
              <td class="subtle">${info.gapMonths.length ? escapeHtml(info.gapMonths.join(", ")) : "None"}</td>
            </tr>
          `).join("")}
        </tbody>
      </table>
    </div>
    <div style="padding:10px 14px;border-top:1px solid var(--line);font-size:12.5px;color:var(--ink-secondary);">
      Reference: ${ws.reference !== "none" ? escapeHtml(REFERENCE_LABELS[ws.reference]?.description || ws.reference) : "None selected"}.
      Release <strong class="mono">${escapeHtml(core.releaseId)}</strong> · <a href="methodology.html#portfolios">Methodology</a>
    </div>
  `;
}

function exportLongCsv() {
  const csv = (v) => SEC.csvCell(v);
  const periods = getAllPeriodsToRender().filter((p) => !p.outOfAxis);
  const included = ws.order.filter((id) => ws.includedIds.includes(id));
  const lines = [
    ["Portfolio", "Period", "StartMonth", "EndMonth", "Mode", "Rebalance", "InvestedINR", "EndValueINR", "GainINR", "RatePct", "VolatilityPct", "MaxDrawdownPct", "Status", "ReleaseId"].map(csv).join(",")
  ];
  for (const per of periods) {
    for (const pid of included) {
      const r = runPortfolioSim(pid, per.startIdx, per.endIdx, true);
      lines.push([
        ws.portfolios[pid].name, per.label, core.meta.months[per.startIdx], core.meta.months[per.endIdx],
        ws.mode, ws.rebalance,
        r?.ok ? Math.round(r.totalInvested) : null,
        r?.ok ? Math.round(r.endValue) : null,
        r?.ok ? Math.round(r.gain) : null,
        r?.ok ? (ws.mode === "lumpsum" ? r.cagr : r.xirr) : null,
        r?.ok ? r.vol : null,
        r?.ok ? r.maxDrawdown : null,
        r?.ok ? "ok" : (r?.reason || "unavailable"),
        core.releaseId
      ].map(csv).join(","));
    }
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `mfindex-lab-comparison-${core.releaseId}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast("Exported long-form comparison CSV.");
}

async function boot() {
  try {
    core = await loadCore();
    updateFooterAndPin({
      releaseId: core.releaseId,
      dataAsOf: core.dataAsOf,
      completedEndDate: core.completedEndDate
    }, core.pinnedByUrl ? core.releaseId : null);

    parseInboundState();
    await ensureReferencedData();
    document.getElementById("labLoading").style.display = "none";
    document.getElementById("labShell").style.display = "grid";
    renderAll();
  } catch (err) {
    document.getElementById("labLoading").style.display = "none";
    renderFatalLoadError(document.getElementById("labFatal"), err, () => boot());
  }
}

boot();
