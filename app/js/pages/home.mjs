/* Home page controller (D1 + Grove A1). */

import { mountShell, updateFooterAndPin, renderFatalLoadError } from "../ui/shell.mjs";
import { mountGroupedSearch } from "../ui/search.mjs";
import { renderLineChart } from "../ui/chart.mjs";
import { loadHome, loadCore, getPinnedReleaseFromUrl } from "../data_client.js";
import { escapeHtml, fmtPct } from "../ui/formats.mjs";
import { formatMonthShort, formatDateShort } from "../domain/dates.mjs";
import { getRecentFunds, getScreenerViews, getColumnViews, getBookmarks, readPref } from "../state/prefs.mjs";

const SHORTCUT_ICONS = {
  equity: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none"><path d="M3 14l5-5 3 3 6-6M13 6h4v4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  debt: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none"><path d="M10 2.5L4 5v4.5c0 4 2.7 6.8 6 8 3.3-1.2 6-4 6-8V5l-6-2.5z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`,
  hybrid: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none"><circle cx="8" cy="10" r="4.5" stroke="currentColor" stroke-width="1.8"/><circle cx="12" cy="10" r="4.5" stroke="currentColor" stroke-width="1.8"/></svg>`,
  "index-etf": `<svg width="18" height="18" viewBox="0 0 20 20" fill="none"><rect x="3" y="10" width="3" height="6.5" rx="1" stroke="currentColor" stroke-width="1.7"/><rect x="8.5" y="6.5" width="3" height="10" rx="1" stroke="currentColor" stroke-width="1.7"/><rect x="14" y="3.5" width="3" height="13" rx="1" stroke="currentColor" stroke-width="1.7"/></svg>`,
  international: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none"><circle cx="10" cy="10" r="7" stroke="currentColor" stroke-width="1.7"/><path d="M3 10h14M10 3c2 2 3 4.5 3 7s-1 5-3 7c-2-2-3-4.5-3-7s1-5 3-7z" stroke="currentColor" stroke-width="1.6"/></svg>`,
  gold: `<svg width="18" height="18" viewBox="0 0 20 20" fill="none"><path d="M3 15l2-5h10l2 5H3zm3-7 1.5-4h5L14 8H6z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`
};

const pinnedRelease = getPinnedReleaseFromUrl();
const pinSuffix = pinnedRelease ? `&release=${encodeURIComponent(pinnedRelease)}` : "";
const pinFirst = pinnedRelease ? `?release=${encodeURIComponent(pinnedRelease)}` : "";

mountShell({ activePage: "home", title: "Explore mutual funds", pinnedReleaseId: pinnedRelease });

// Rewrite tool links when release pinned
if (pinnedRelease) {
  document.querySelectorAll("#toolList a, #preset20y, #homeOpenScreenerBtn, #preset10y, #presetIdx").forEach((a) => {
    const href = a.getAttribute("href");
    if (!href) return;
    a.setAttribute("href", href.includes("?") ? `${href}${pinSuffix}` : `${href}${pinFirst}`);
  });
}

// Mount hero search immediately; warms full index lazily on focus
mountGroupedSearch(document.getElementById("homeSearchMount"), {
  hero: true,
  pinnedReleaseId: pinnedRelease,
  placeholder: window.innerWidth < 520 ? "Find a fund, AMC or category" : "Search by fund, AMC, category, code or ISIN",
  loadData: () => loadCore()
});

let homeData = null;
let plan = "Direct";
const comparison = () => plan === "Regular" ? homeData.regular : homeData;
const ranges = () => ["1y", "3y", "5y", "10y", "15y", "20y"].filter((key) => comparison().chartByRange[key]);

function changeComparison(nextPlan, range) {
  plan = nextPlan;
  chartRange = range;
  const url = new URL(location.href);
  if (plan === "Regular") url.searchParams.set("plan", "regular");
  else url.searchParams.delete("plan");
  if (range === "5y") url.searchParams.delete("range");
  else url.searchParams.set("range", range);
  history.replaceState(null, "", url);
  hiddenChartIds.clear();
  document.getElementById("homePlan").value = plan;
  document.getElementById("open20").hidden = plan === "Regular" && range === "20y";
  document.getElementById("homeOpenScreenerBtn").href = `screener.html?q=plan%3A${plan.toLowerCase()}${pinSuffix}`;
  renderHomeChart();
  renderCatTable();
}

let chartRange = "5y";
let tableView = "trailing";
const hiddenChartIds = new Set();

function renderShortcuts() {
  const el = document.getElementById("shortcutGrid");
  el.innerHTML = homeData.shortcuts.map((sc) => {
    const href = `screener.html?q=${encodeURIComponent(sc.screenerQuery)}${pinSuffix}`;
    return `
      <a class="shortcut-tile" href="${href}" data-shortcut="${escapeHtml(sc.id)}" title="${escapeHtml(sc.subtitle)} · Direct Growth">
        <span class="shortcut-icon" aria-hidden="true">${SHORTCUT_ICONS[sc.id] || ""}</span>
        <span class="shortcut-name">${escapeHtml(sc.label)}</span>
        <span class="shortcut-count">${sc.count.toLocaleString("en-IN")} plans</span>
      </a>
    `;
  }).join("");
}

function renderHomeChart() {
  const bucket = comparison().chartByRange[chartRange];
  const wrap = document.getElementById("homeChartWrap");
  if (!bucket) {
    wrap.innerHTML = `<div class="chart-card"><div class="chart-empty">No completed ${escapeHtml(chartRange.toUpperCase())} series in this release.</div></div>`;
    return;
  }

  const controlsHtml = `
    <div class="seg-group" role="group" aria-label="Chart range">
      ${ranges().map((r) => `
        <button type="button" class="seg-btn${r === chartRange ? " active" : ""}" data-hr="${r}" aria-pressed="${r === chartRange}">${r.toUpperCase()}</button>
      `).join("")}
    </div>
  `;

  const countsSummary = bucket.series.map((s) => `${s.label} ${s.eligibleCount}/${s.totalCount}`).join(" · ");
  const rangeLbl = `${formatMonthShort(bucket.startMonth)} – ${formatMonthShort(bucket.endMonth)}`;
  const validSeries = bucket.series
    .filter((s) => Array.isArray(s.values))
    .map((s) => ({
      id: s.id,
      label: s.label,
      values: s.values
    }));

  if (!validSeries.length) {
    const alternative = plan === "Direct" && homeData.regular?.chartByRange[chartRange]?.series.some(s => s.values);
    wrap.innerHTML = `<div class="chart-card">
      <div class="chart-head"><h2>Category performance</h2><div class="chart-actions">${controlsHtml}</div></div>
      <div class="chart-empty">Too few ${plan} Growth plans have a continuous ${chartRange.toUpperCase()} history in these categories.
        ${alternative ? '<button type="button" class="btn" id="useRegular">See Regular Growth for this period</button>' : ""}
      </div></div>`;
    wrap.querySelector("#useRegular")?.addEventListener("click", () => changeComparison("Regular", chartRange));
    return;
  }
  const unavail = bucket.series.filter((s) => !Array.isArray(s.values));
  renderLineChart(wrap, {
    title: "Category performance",
    subtitle: `Median growth of ₹1 lakh · ${plan} Growth · ${rangeLbl}`,
    unitsLabel: "INR",
    sourceLine: `Eligible plans · ${countsSummary}${unavail.length ? ` · Unavailable: ${unavail.map((u) => u.label).join(", ")}` : ""}`,
    exportName: `mfindex-home-${plan}-${chartRange}`,
    labels: bucket.months,
    dates: bucket.dates,
    series: validSeries,
    valueMode: "currency",
    hiddenIds: hiddenChartIds,
    onToggleSeries: (id, on) => { if (on) hiddenChartIds.delete(id); else hiddenChartIds.add(id); },
    headerControlsHtml: controlsHtml
  });
}

function hmClass(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return "";
  if (v >= 20) return "hm-cell hm-pos-3";
  if (v >= 10) return "hm-cell hm-pos-2";
  if (v > 0) return "hm-cell hm-pos-1";
  if (v <= -10) return "hm-cell hm-neg-2";
  if (v < 0) return "hm-cell hm-neg-1";
  return "hm-cell";
}

function renderCatTable() {
  const wrap = document.getElementById("homeCatTableWrap");
  const sub = document.getElementById("catReturnsSub");
  const rows = comparison().categoryRows;
  const lineage = document.getElementById("homeLineage");
  lineage.hidden = plan !== "Direct";
  lineage.querySelector("a").href = `methodology.html${pinFirst}#history`;

  if (tableView === "trailing") {
    sub.textContent = `${plan} Growth · Median returns through ${formatMonthShort(homeData.completedEndMonth)}. Based on current members with complete histories.`;
    wrap.innerHTML = `
      <table class="data-table">
        <caption class="sr-only">Category median trailing returns</caption>
        <thead>
          <tr>
            <th scope="col">Category</th>
            <th scope="col" class="num">Plans</th>
            ${ranges().map(h => `<th scope="col" class="num">${h.toUpperCase()} ${h === "1y" ? "(%)" : "CAGR"}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows.map((r) => {
            const href = `categories.html?group=${encodeURIComponent(r.groupSlug)}&category=${encodeURIComponent(r.categoryId)}&plan=${plan.toLowerCase()}&period=${chartRange}${pinSuffix}`;
            return `
              <tr>
                <td>
                  <a href="${href}" style="font-weight:500;color:var(--ink);">${escapeHtml(r.cat)}</a>
                  <span class="subtle" style="font-size:11.5px;margin-left:6px;">${escapeHtml(r.grp)}</span>
                </td>
                <td class="num muted">${r.count}</td>
                ${ranges().map((hk) => {
                  const h = r.horizons[hk];
                  if (!h || h.eligible === 0 || h.median === null) {
                    return `<td class="num"><span class="na-cell" tabindex="0" data-tip="No eligible plans with continuous ${hk.toUpperCase()} monthly data">—</span></td>`;
                  }
                  return `<td class="num ${h.median < 0 ? "neg-val" : ""}" data-tip="${h.eligible} of ${r.count} eligible">${escapeHtml(fmtPct(h.median, { signed: false }))}</td>`;
                }).join("")}
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;
  } else {
    const cols = [...comparison().calendarColumns].reverse();
    sub.textContent = `${plan} Growth · Median returns by calendar year. YTD covers completed months only.`;
    wrap.innerHTML = `
      <table class="data-table">
        <caption class="sr-only">Category median calendar-year returns</caption>
        <thead>
          <tr>
            <th scope="col">Category</th>
            <th scope="col" class="num">Plans</th>
            ${cols.map((c) => `<th scope="col" class="num">${escapeHtml(c.label)}</th>`).join("")}
          </tr>
        </thead>
        <tbody>
          ${rows.map((r) => {
            const href = `categories.html?group=${encodeURIComponent(r.groupSlug)}&category=${encodeURIComponent(r.categoryId)}&plan=${plan.toLowerCase()}&period=${chartRange}&view=calendar${pinSuffix}`;
            return `
              <tr>
                <td>
                  <a href="${href}" style="font-weight:500;color:var(--ink);">${escapeHtml(r.cat)}</a>
                  <span class="subtle" style="font-size:11.5px;margin-left:6px;">${escapeHtml(r.grp)}</span>
                </td>
                <td class="num muted">${r.count}</td>
                ${cols.map((c) => {
                  const cell = r.calendar[c.key];
                  if (!cell || !cell.eligible || cell.median === null) {
                    return `<td class="num"><span class="na-cell">—</span></td>`;
                  }
                  return `<td class="num ${hmClass(cell.median)} ${cell.median < 0 ? "neg-val" : ""}" data-tip="${cell.eligible} of ${r.count} eligible">${escapeHtml(fmtPct(cell.median, { signed: true }))}</td>`;
                }).join("")}
              </tr>
            `;
          }).join("")}
        </tbody>
      </table>
    `;
  }
}

function renderRecent() {
  const recent = getRecentFunds();
  const savedViews = getScreenerViews();
  const colViewsCount = ["screener", "compare", "lab"].reduce((s, sc) => s + getColumnViews(sc).length, 0);
  const bmCount = getBookmarks().size;
  const labDraft = readPref("labWorkspace", null);
  const hasLab = labDraft && Array.isArray(labDraft.order) && labDraft.order.length > 0
    && labDraft.order.some((id) => labDraft.portfolios?.[id]?.holdings?.length > 0);

  // Compact single-row Continue / Saved strip above Category returns (hidden for first-time visitors!)
  const topStrip = document.getElementById("homeSavedStrip");
  if (topStrip && (savedViews.length || hasLab || bmCount || colViewsCount || recent.length)) {
    const chips = [];
    for (const v of savedViews.slice(0, 3)) {
      const qs = new URLSearchParams();
      if (v.q) qs.set("q", v.q);
      if (v.tab) qs.set("tab", v.tab);
      if (v.cols?.length) qs.set("cols", v.cols.join(","));
      if (pinnedRelease) qs.set("release", pinnedRelease);
      chips.push(`<a class="chip" href="screener.html?${escapeHtml(qs.toString())}">${escapeHtml(v.name)}</a>`);
    }
    if (hasLab) chips.push(`<a class="chip" href="backtest.html${pinFirst}">Resume Portfolio Lab</a>`);
    if (bmCount) chips.push(`<a class="chip" href="saved.html${pinFirst}">${bmCount} bookmarked</a>`);
    if (colViewsCount) chips.push(`<a class="chip" href="saved.html${pinFirst}">${colViewsCount} custom view${colViewsCount === 1 ? "" : "s"}</a>`);
    topStrip.style.display = "flex";
    topStrip.innerHTML = `<strong style="font-size:12.5px;color:var(--ink-secondary);">Continue</strong>${chips.join("")}<a href="saved.html${pinFirst}" style="margin-left:auto;font-size:12.5px;font-weight:500;">All saved →</a>`;
  }

  if (!recent.length && !hasLab) return;

  const section = document.getElementById("recentSection");
  section.style.display = "block";
  const resumeLink = document.getElementById("resumeLabLink");
  if (hasLab) {
    resumeLink.style.display = "inline";
    resumeLink.href = `backtest.html${pinFirst}`;
  }
  const strip = document.getElementById("recentStrip");
  strip.innerHTML = recent.map((item) => `
    <a class="recent-chip" href="fund.html?code=${encodeURIComponent(item.code)}${pinSuffix}">
      <span style="font-weight:500;">${escapeHtml(item.name)}</span>
      <span class="subtle">${escapeHtml(item.plan)} · ${escapeHtml(item.code)}</span>
    </a>
  `).join("");
}

document.querySelectorAll("[data-home-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    tableView = btn.getAttribute("data-home-view");
    document.querySelectorAll("[data-home-view]").forEach((b) => {
      const active = b === btn;
      b.classList.toggle("active", active);
      b.setAttribute("aria-pressed", String(active));
    });
    if (homeData) renderCatTable();
  });
});

async function boot() {
  try {
    const res = await loadHome();
    homeData = res.home;
    updateFooterAndPin({
      releaseId: res.releaseId,
      dataAsOf: homeData.dataAsOf,
      completedEndDate: homeData.completedEndDate
    }, res.pinnedByUrl ? res.releaseId : null);

    document.getElementById("homeClocksLine").textContent =
      `Daily NAV cutoff ${formatDateShort(homeData.dataAsOf)} · Completed months through ${formatDateShort(homeData.completedEndDate)} · ${homeData.defaultCohortCount.toLocaleString("en-IN")} Direct Growth plans (${homeData.totalIndexed.toLocaleString("en-IN")} indexed)`;

    if (homeData.regular?.chartByRange["20y"]) {
      document.getElementById("homeHistory").hidden = false;
      document.getElementById("preset20y").textContent = `${homeData.coverage20y.Regular} Regular plans with 20Y history →`;
      document.getElementById("open20").onclick = () => changeComparison("Regular", "20y");
      document.getElementById("homePlan").onchange = (e) => changeComparison(e.target.value, chartRange);
    }
    document.getElementById("homeChartWrap").onclick = (e) => {
      const btn = e.target.closest("[data-hr]");
      if (btn) changeComparison(plan, btn.dataset.hr);
    };
    renderShortcuts();
    const params = new URLSearchParams(location.search);
    const requestedPlan = params.get("plan") === "regular" && homeData.regular ? "Regular" : "Direct";
    const requestedRange = params.get("range")?.toLowerCase();
    changeComparison(requestedPlan, ranges().includes(requestedRange) ? requestedRange : "5y");
    renderRecent();
    const hHead = document.querySelector("#catReturnsHeading")?.closest(".section-head");
    if (hHead) hHead.style.alignItems = "center";
  } catch (err) {
    renderFatalLoadError(document.getElementById("homeFatal"), err, () => boot());
  }
}

boot();
