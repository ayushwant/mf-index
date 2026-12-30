/* Category Explorer page controller (D6): group return matrix, spreads, rolling medians,
 * comparison growth/drawdown, and exact constituent handoff into Screener.
 */

import { mountShell, updateFooterAndPin, renderFatalLoadError } from "../ui/shell.mjs";
import { renderLineChart, renderDistributionBars } from "../ui/chart.mjs";
import { loadCore, loadCategories, loadFamily, loadSeries, getPinnedReleaseFromUrl } from "../data_client.js";
import { selectField } from "../domain/metrics.mjs";
import { GROUP_SLUGS, SLUG_TO_GROUP, median, allowsDefaultEquityReference } from "../domain/cohorts.mjs";
import { formatMonthShort } from "../domain/dates.mjs";
import { checkContinuousWindow } from "../domain/eligibility.mjs";
import { buildAlignedReferenceSeries } from "../domain/simulate.mjs";
import { escapeHtml, fmtPct, fmtCrore } from "../ui/formats.mjs";

const pinnedRelease = getPinnedReleaseFromUrl();
const pinSuffix = pinnedRelease ? `&release=${encodeURIComponent(pinnedRelease)}` : "";
const pinFirst = pinnedRelease ? `?release=${encodeURIComponent(pinnedRelease)}` : "";

mountShell({ activePage: "categories", title: "Category Explorer", pinnedReleaseId: pinnedRelease });

const root = document.getElementById("catRoot");
let core = null;
let catData = null;
let returnsMonthly = null;

let state = {
  groupSlug: "equity",
  plan: "Direct",
  view: "calendar", // calendar | trailing
  categoryId: null,
  period: "5y",
  search: "",
  compareSet: new Set()
};

function parseUrl() {
  const sp = new URLSearchParams(window.location.search);
  const g = sp.get("group")?.toLowerCase();
  if (g && SLUG_TO_GROUP[g]) state.groupSlug = g;
  const p = sp.get("plan")?.toLowerCase();
  if (p === "regular") state.plan = "Regular";
  else if (p === "direct") state.plan = "Direct";
  const v = sp.get("view")?.toLowerCase();
  if (v === "trailing" || v === "calendar") state.view = v;
  const cat = sp.get("category");
  if (cat) state.categoryId = cat;
  const per = sp.get("period");
  if (per) state.period = per;
}

function syncUrl() {
  const u = new URL(window.location.href);
  u.search = "";
  u.searchParams.set("group", state.groupSlug);
  if (state.categoryId) u.searchParams.set("category", state.categoryId);
  u.searchParams.set("plan", state.plan.toLowerCase());
  u.searchParams.set("view", state.view);
  if (state.period) u.searchParams.set("period", state.period);
  if (pinnedRelease) u.searchParams.set("release", pinnedRelease);
  window.history.replaceState({}, "", u.toString());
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

function getVisibleCohorts() {
  const grpName = SLUG_TO_GROUP[state.groupSlug] || "Equity";
  const q = state.search.trim().toLowerCase();
  return catData.cohorts
    .filter((c) => c.plan === state.plan && c.grp === grpName)
    .filter((c) => !q || c.cat.toLowerCase().includes(q))
    .sort((a, b) => b.count - a.count || a.cat.localeCompare(b.cat));
}

function ensureSelectedCohort(rows) {
  if (!rows.length) { state.categoryId = null; return null; }
  const found = rows.find((c) => c.categoryId === state.categoryId);
  if (found) return found;
  const flexi = rows.find((c) => c.categoryId === "flexi-cap");
  const pick = flexi || rows[0];
  state.categoryId = pick.categoryId;
  return pick;
}

function render() {
  const grpName = SLUG_TO_GROUP[state.groupSlug] || "Equity";
  const availableGroups = Array.from(new Set(catData.cohorts.map((c) => c.grp)))
    .sort()
    .map((g) => ({ grp: g, slug: GROUP_SLUGS[g] || g.toLowerCase() }));

  const rows = getVisibleCohorts();
  const selected = ensureSelectedCohort(rows);
  syncUrl();

  const calCols = [...catData.calendarColumns].reverse();
  const trailCols = ["1y", "3y", "5y", "7y", "10y", "15y", "20y"];

  root.innerHTML = `
    <h1>Category Explorer</h1>
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:18px;">
      <div>
        <p class="subtle" style="margin:3px 0 0;">${escapeHtml(state.plan)} · Growth median completed-month returns through ${formatMonthShort(core.meta.completed_end_month)}. Current classification (survivorship bias applies).</p>
      </div>
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div class="seg-group" role="group" aria-label="Plan cohort">
          <button type="button" class="seg-btn${state.plan === "Direct" ? " active" : ""}" data-plan="Direct">Direct Growth</button>
          <button type="button" class="seg-btn${state.plan === "Regular" ? " active" : ""}" data-plan="Regular">Regular Growth</button>
        </div>
        <div class="seg-group" role="group" aria-label="Matrix view">
          <button type="button" class="seg-btn${state.view === "calendar" ? " active" : ""}" data-view="calendar">Calendar years</button>
          <button type="button" class="seg-btn${state.view === "trailing" ? " active" : ""}" data-view="trailing">Trailing</button>
        </div>
      </div>
    </div>

    <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:14px;">
      <div style="display:flex;gap:6px;flex-wrap:wrap;" role="tablist" aria-label="Category group">
        ${availableGroups.map((g) => `
          <button type="button" class="btn btn-sm ${g.slug === state.groupSlug ? "btn-soft" : ""}" data-grp-slug="${escapeHtml(g.slug)}">${escapeHtml(g.grp)}</button>
        `).join("")}
      </div>
      <input type="search" class="input" id="catSearchInp" value="${escapeHtml(state.search)}" placeholder="Filter categories…" style="width:220px;height:34px;" aria-label="Filter category labels" />
    </div>

    <div class="cat-matrix-wrap">
      <div class="period-table-head">
        <h2>${escapeHtml(grpName)} return matrix (${escapeHtml(state.view === "calendar" ? "Calendar years" : "Trailing CAGR")})</h2>
        <span class="subtle">Click any row to inspect spread, rolling medians &amp; constituents</span>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th class="sticky-col">Category</th>
              <th class="num">Plans</th>
              ${state.view === "calendar"
                ? calCols.map((c) => `<th class="num">${escapeHtml(c.shortLabel)}</th>`).join("")
                : trailCols.map((h) => `<th class="num">${h.toUpperCase()}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${rows.map((c) => `
              <tr class="cat-row${selected && c.categoryId === selected.categoryId ? " selected" : ""}" data-cat-id="${escapeHtml(c.categoryId)}" tabindex="0">
                <td class="sticky-col">
                  ${escapeHtml(c.cat)}
                  ${c.isBroadGroup ? ` <span class="subtle" style="font-size:11px;">(broad)</span>` : ""}
                </td>
                <td class="num">${c.count}</td>
                ${state.view === "calendar"
                  ? calCols.map((col) => {
                    const cell = c.calendar[col.key];
                    if (!cell || !cell.eligible || cell.median === null) return `<td class="num"><span class="na-cell">—</span></td>`;
                    return `<td class="num ${hmClass(cell.median)} ${cell.median < 0 ? "neg-val" : ""}" title="${cell.eligible} of ${c.count} eligible">${fmtPct(cell.median, { signed: true, decimals: 1 })}</td>`;
                  }).join("")
                  : trailCols.map((h) => {
                    const cell = c.horizons[h];
                    if (!cell || !cell.eligible || cell.median === null) return `<td class="num"><span class="na-cell">—</span></td>`;
                    return `<td class="num ${hmClass(cell.median)} ${cell.median < 0 ? "neg-val" : ""}" title="${cell.eligible} of ${c.count} eligible">${fmtPct(cell.median, { signed: true, decimals: 1 })}</td>`;
                  }).join("")}
              </tr>
            `).join("")}
          </tbody>
        </table>
      </div>
    </div>

    <div id="catDetailMount"></div>
  `;

  root.querySelectorAll("[data-plan]").forEach((btn) => {
    btn.addEventListener("click", () => { state.plan = btn.getAttribute("data-plan"); render(); });
  });
  root.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => { state.view = btn.getAttribute("data-view"); render(); });
  });
  root.querySelectorAll("[data-grp-slug]").forEach((btn) => {
    btn.addEventListener("click", () => { state.groupSlug = btn.getAttribute("data-grp-slug"); state.categoryId = null; state.compareSet.clear(); render(); });
  });
  root.querySelector("#catSearchInp")?.addEventListener("input", (e) => {
    state.search = e.target.value;
    const caret = e.target.selectionStart;
    render();
    const inp = root.querySelector("#catSearchInp");
    if (inp) { inp.focus(); inp.setSelectionRange(caret, caret); }
  });
  root.querySelectorAll("[data-cat-id]").forEach((tr) => {
    tr.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") { event.preventDefault(); tr.click(); }
    });
    tr.addEventListener("click", () => {
      state.categoryId = tr.getAttribute("data-cat-id");
      state.compareSet.clear();
      render();
      document.getElementById("catDetailMount")?.scrollIntoView({ block: "start" });
    });
  });

  if (selected) renderDetail(selected);
}

async function renderDetail(cohort) {
  const mount = document.getElementById("catDetailMount");
  if (!mount) return;
  const hKey = ["1y", "3y", "5y", "7y", "10y", "15y", "20y"].includes(state.period) ? state.period : "5y";
  const hInfo = cohort.horizons[hKey] || { eligible: 0, median: null, q1: null, q3: null };
  const E = core.meta.months.length - 1;
  const winMonths = { "1y": 12, "3y": 36, "5y": 60, "7y": 84, "10y": 120, "15y": 180, "20y": 240 }[hKey] || 60;
  const startMonth = E - winMonths >= 0 ? core.meta.months[E - winMonths] : core.meta.months[0];
  const endMonth = core.meta.months[E];

  const allQuery = `plan:${cohort.plan.toLowerCase()} option:growth status:active seg:false anom:false group:"${cohort.grp}" category:"${cohort.cat}"`;
  const eligQuery = `${allQuery} window:${startMonth}..${endMonth}`;

  const rollItems = ["1y", "3y", "5y", "7y", "10y", "15y", "20y"]
    .map((k) => ({ k, d: cohort.rollingMedianDist[k] }))
    .filter(({ d }) => d && d.n >= 3 && d.median !== null)
    .map(({ k, d }) => ({ label: `${k.toUpperCase()} Rolling`, n: d.n, p10: d.p10, q1: d.q1, median: d.median, q3: d.q3, p90: d.p90 }));

  const cmpArr = Array.from(state.compareSet).filter((c) => cohort.codes.includes(c));

  mount.innerHTML = `
    <div class="section-head">
      <div>
        <h2>${escapeHtml(cohort.cat)} · ${escapeHtml(cohort.plan)} Growth${cohort.isBroadGroup ? ` <span class="pill pill--warn">Broad group</span>` : ""}</h2>
        <p class="subtle" style="margin:2px 0 0;">Exact cohort of ${cohort.count} active unflagged plans · ${hInfo.eligible} eligible for full ${hKey.toUpperCase()} window (${formatMonthShort(startMonth)} – ${formatMonthShort(endMonth)}).</p>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <a class="btn btn-sm" href="screener.html?q=${encodeURIComponent(allQuery)}${pinSuffix}">All ${cohort.count} in Screener →</a>
        <a class="btn btn-sm btn-soft" href="screener.html?q=${encodeURIComponent(eligQuery)}${pinSuffix}">Eligible ${hInfo.eligible} for ${hKey.toUpperCase()} →</a>
      </div>
    </div>

    <div style="display:flex;align-items:center;gap:10px;margin-bottom:14px;flex-wrap:wrap;">
      <span class="subtle">Detail horizon:</span>
      <div class="seg-group">
        ${["1y", "3y", "5y", "7y", "10y", "15y", "20y"].map((hk) => `
          <button type="button" class="seg-btn${hk === hKey ? " active" : ""}" data-det-h="${hk}">${hk.toUpperCase()}</button>
        `).join("")}
      </div>
    </div>

    <div class="kpi-row">
      <div class="kpi-item"><div class="kpi-lbl">Sample count</div><div class="kpi-val">${cohort.count}</div><div class="kpi-sub">${hInfo.eligible} with ${hKey.toUpperCase()} history</div></div>
      <div class="kpi-item"><div class="kpi-lbl">${hKey.toUpperCase()} median</div><div class="kpi-val">${hInfo.eligible >= 3 && hInfo.median !== null ? fmtPct(hInfo.median, { signed: true }) : "—"}</div><div class="kpi-sub">${hInfo.eligible < 3 ? "Need ≥ 3 eligible plans" : `Range ${fmtPct(hInfo.min, { signed: true })} to ${fmtPct(hInfo.max, { signed: true })}`}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">IQR (Q1–Q3)</div><div class="kpi-val" style="font-size:17px;">${hInfo.eligible >= 3 && hInfo.q1 !== null ? `${fmtPct(hInfo.q1)} – ${fmtPct(hInfo.q3)}` : "—"}</div><div class="kpi-sub">${hInfo.eligible >= 3 && hInfo.q1 !== null ? `${(hInfo.q3 - hInfo.q1).toFixed(2)} pp spread` : "Suppressed (n < 3)"}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Median 3Y vol</div><div class="kpi-val">${cohort.vol3y.eligible >= 3 && cohort.vol3y.median !== null ? fmtPct(cohort.vol3y.median) : "—"}</div><div class="kpi-sub">n=${cohort.vol3y.eligible} · Max DD ${cohort.ddm.median !== null ? fmtPct(cohort.ddm.median) : "—"}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Median TER (${escapeHtml(cohort.plan)})</div><div class="kpi-val">${cohort.ter.median !== null ? fmtPct(cohort.ter.median) : "—"}</div><div class="kpi-sub">Range ${cohort.ter.min !== null ? `${fmtPct(cohort.ter.min)}–${fmtPct(cohort.ter.max)}` : "—"}</div></div>
      <div class="kpi-item"><div class="kpi-lbl">Disclosed AUM</div><div class="kpi-val">${cohort.aum.eligible ? fmtCrore(cohort.aum.median, 0) : "—"}</div><div class="kpi-sub">${cohort.aum.eligible} of ${cohort.count}${cohort.aum.dates?.length ? ` (${escapeHtml(cohort.aum.dates.slice(-1)[0])})` : ""}</div></div>
    </div>

    <div class="two-col-grid" style="margin:20px 0 28px;">
      <div id="catRollWrap"></div>
      <div id="catGrowthWrap"><div class="chart-card"><div class="skel" style="height:280px;"></div></div></div>
    </div>

    <div class="panel" style="overflow:hidden;">
      <div class="period-table-head">
        <h3>Constituents · ${escapeHtml(cohort.cat)} (${cohort.count})</h3>
        <div style="display:flex;gap:8px;align-items:center;">
          ${cmpArr.length >= 2 && cmpArr.length <= 5 ? `<a class="btn btn-sm btn-primary" href="compare.html?funds=${encodeURIComponent(cmpArr.join(","))}${pinSuffix}">Compare (${cmpArr.length})</a>` : `<span class="subtle">Select 2–5 plans to compare</span>`}
        </div>
      </div>
      <div class="table-scroll">
        <table class="data-table">
          <thead>
            <tr>
              <th style="width:36px;"></th>
              <th>Scheme</th>
              <th class="num">TER</th>
              <th class="num">3Y CAGR</th>
              <th class="num">5Y CAGR</th>
              <th class="num">AUM (₹ Cr)</th>
            </tr>
          </thead>
          <tbody>
            ${cohort.codes.map((code) => {
              const f = core.byCode[code];
              if (!f) return "";
              const checked = state.compareSet.has(code);
              const m3 = selectField(f, "monthly3y", { families: { returns_monthly: returnsMonthly } }, false);
              const m5 = selectField(f, "monthly5y", { families: { returns_monthly: returnsMonthly } }, false);
              return `
                <tr>
                  <td><input type="checkbox" data-cat-cmp="${escapeHtml(code)}" aria-label="Select ${escapeHtml(f.name)} to compare" ${checked ? "checked" : ""} style="accent-color:var(--accent);width:15px;height:15px;" /></td>
                  <td><a href="fund.html?code=${encodeURIComponent(code)}${pinSuffix}" style="font-weight:500;color:var(--ink);">${escapeHtml(f.name)}</a> <span class="subtle mono" style="font-size:11.5px;">${escapeHtml(code)}</span></td>
                  <td class="num">${f.ter !== null ? fmtPct(f.ter) : "—"}</td>
                  <td class="num ${typeof m3 === "number" && m3 < 0 ? "neg-val" : ""}">${m3 !== null ? fmtPct(m3, { signed: true }) : "—"}</td>
                  <td class="num ${typeof m5 === "number" && m5 < 0 ? "neg-val" : ""}">${m5 !== null ? fmtPct(m5, { signed: true }) : "—"}</td>
                  <td class="num">${f.aum !== null ? fmtCrore(f.aum, 0) : `<span class="na-cell" data-tip="Not disclosed in this release">—</span>`}</td>
                </tr>
              `;
            }).join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;

  mount.querySelectorAll("[data-det-h]").forEach((btn) => {
    btn.addEventListener("click", () => { state.period = btn.getAttribute("data-det-h"); syncUrl(); renderDetail(cohort); });
  });
  mount.querySelectorAll("[data-cat-cmp]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const c = chk.getAttribute("data-cat-cmp");
      if (e.target.checked) {
        if (state.compareSet.size >= 5) { e.target.checked = false; return; }
        state.compareSet.add(c);
      } else {
        state.compareSet.delete(c);
      }
      renderDetail(cohort);
    });
  });

  if (rollItems.length) {
    renderDistributionBars(mount.querySelector("#catRollWrap"), {
      title: "Distribution of fund medians",
      subtitle: "Each eligible plan summarized by its median rolling CAGR, then percentiles across plans",
      sourceLine: `${cohort.cat} (${cohort.plan}) · Through ${formatMonthShort(core.meta.completed_end_month)}`,
      exportName: `mfindex-cat-${cohort.categoryId}-rolling`,
      items: rollItems
    });
  } else {
    mount.querySelector("#catRollWrap").innerHTML = `<div class="chart-card"><div class="chart-empty">Fewer than 3 eligible plans with rolling history in this cohort.</div></div>`;
  }

  // Lazy load series for median & Q3 wealth curve
  const sMap = await loadSeries([...cohort.codes, "100822", "120716"]);
  const growthHost = mount.querySelector("#catGrowthWrap");
  if (!growthHost || !document.body.contains(growthHost)) return;
  const startIdx = E - winMonths;
  if (startIdx < 0) {
    growthHost.innerHTML = `<div class="chart-card"><div class="chart-empty">${hKey.toUpperCase()} exceeds release axis.</div></div>`;
    return;
  }
  const eligibleSeries = [];
  for (const c of cohort.codes) {
    const ser = sMap[c];
    if (ser && checkContinuousWindow(ser, startIdx, E, core.meta.months).ok) {
      const arr = [];
      for (let g = startIdx; g <= E; g++) arr.push((100000 * ser.v[g - ser.s]) / ser.v[startIdx - ser.s]);
      eligibleSeries.push(arr);
    }
  }
  if (eligibleSeries.length < 3) {
    growthHost.innerHTML = `<div class="chart-card"><div class="chart-empty">Only ${eligibleSeries.length} of ${cohort.count} plans cover full ${hKey.toUpperCase()} window. At least three plans are needed.</div></div>`;
    return;
  }
  const span = E - startIdx + 1;
  const medVals = new Array(span);
  for (let p = 0; p < span; p++) {
    medVals[p] = median(eligibleSeries.map((a) => a[p]));
  }
  const plotSeries = [{ id: "cat_med", label: `${cohort.cat} median (n=${eligibleSeries.length})`, values: medVals }];
  if (allowsDefaultEquityReference(cohort.grp)) {
    const refObj = buildAlignedReferenceSeries("nifty50_spliced", core.meta, sMap);
    if (refObj) {
      const slice = refObj.values.slice(startIdx, E + 1);
      if (slice.every((v) => v !== null)) {
        const refVals = slice.map((v) => (100000 * v) / slice[0]);
        plotSeries.push({ id: "ref", label: "UTI Nifty 50 · linked proxy", values: refVals, dashed: true, isRef: true });
      }
    }
  }
  renderLineChart(growthHost, {
    title: `Growth of ₹1,00,000 (${hKey.toUpperCase()})`,
    subtitle: `${formatMonthShort(startMonth)} – ${formatMonthShort(endMonth)} · Fixed eligible members`,
    valueMode: "currency",
    height: 260,
    labels: core.meta.months.slice(startIdx, E + 1),
    dates: core.meta.month_end_dates.slice(startIdx, E + 1),
    series: plotSeries,
    exportName: `mfindex-cat-${cohort.categoryId}-${hKey}`,
    sourceLine: `Pointwise median of eligible plans (not a tradable portfolio)`
  });
}

async function boot() {
  try {
    const [c, cats, rm] = await Promise.all([loadCore(), loadCategories(), loadFamily("returns_monthly")]);
    core = c;
    catData = cats;
    returnsMonthly = rm;
    updateFooterAndPin({
      releaseId: core.releaseId,
      dataAsOf: core.dataAsOf,
      completedEndDate: core.completedEndDate
    }, core.pinnedByUrl ? core.releaseId : null);
    parseUrl();
    render();
  } catch (err) {
    renderFatalLoadError(root, err, () => boot());
  }
}

boot();
