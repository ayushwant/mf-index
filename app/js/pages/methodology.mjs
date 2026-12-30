/* Data & Methodology page controller (D10): driven directly by active manifest & shared registries. */

import { mountShell, updateFooterAndPin, showToast, renderFatalLoadError } from "../ui/shell.mjs";
import { openRelease, getPinnedReleaseFromUrl } from "../data_client.js";
import { EVENT_WINDOWS } from "../domain/cohorts.mjs";
import { formatDateShort, formatMonthShort } from "../domain/dates.mjs";
import { escapeHtml } from "../ui/formats.mjs";
import { copyOrDownloadChartPng } from "../ui/chart-export.mjs";

const pinnedRelease = getPinnedReleaseFromUrl();
mountShell({ activePage: "methodology", title: "Data & methodology", pinnedReleaseId: pinnedRelease });

const root = document.getElementById("methRoot");

const SECTIONS = [
  { id: "coverage", label: "Coverage & versions" },
  { id: "sources", label: "Sources & status" },
  { id: "history", label: "Plan history & proxy" },
  { id: "returns", label: "Returns & timing" },
  { id: "risk", label: "Risk & drawdown" },
  { id: "portfolios", label: "Portfolios & stress" },
  { id: "limitations", label: "Limitations" }
];

function renderTimelineSvg(manifest) {
  const W = 780, H = 148;
  const svgInner = `
    <rect x="20" y="34" width="248" height="44" rx="7" fill="#f4f7fb" stroke="#8b9bb0" stroke-width="1.3" stroke-dasharray="5,4"/>
    <text x="144" y="54" text-anchor="middle" font-size="12.5" font-weight="500" fill="#1a2a43">Regular proxy (100822)</text>
    <text x="144" y="70" text-anchor="middle" font-size="11" fill="#53647b">Apr 2006 – Jan 2013</text>

    <rect x="276" y="34" width="484" height="44" rx="7" fill="#eaf1ff" stroke="#2854cd" stroke-width="1.4"/>
    <text x="518" y="54" text-anchor="middle" font-size="12.5" font-weight="500" fill="#1e44ad">Direct proxy (120716)</text>
    <text x="518" y="70" text-anchor="middle" font-size="11" fill="#1e44ad">Feb 2013 – ${escapeHtml(formatMonthShort(manifest.completedEndMonth))}</text>

    <line x1="272" y1="22" x2="272" y2="96" stroke="#b45309" stroke-width="1.3" stroke-dasharray="3,3"/>
    <text x="272" y="16" text-anchor="middle" font-size="11" font-weight="500" fill="#95621c">Direct plans launched (Jan 2013)</text>

    <text x="20" y="114" font-size="11" fill="#64748b">${escapeHtml(formatMonthShort(manifest.firstMonth))}</text>
    <text x="272" y="114" text-anchor="middle" font-size="11" fill="#64748b">Feb 2013</text>
    <text x="760" y="114" text-anchor="end" font-size="11" fill="#64748b">${escapeHtml(formatMonthShort(manifest.completedEndMonth))}</text>
    <text x="760" y="138" text-anchor="end" font-size="11" font-weight="600" fill="#64748b" opacity="0.45">MFIndex</text>
  `;
  return { W, H, svgInner };
}

function render(manifest, releaseId) {
  const c = manifest.counts;
  const tl = renderTimelineSvg(manifest);
  const missingSources = manifest.sources.filter((s) => s.status === "unavailable" || s.status === "missing");

  root.innerHTML = `
    <h1>Data &amp; methodology</h1>
    <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:24px;">
      <div style="width:100%;text-align:center">
        <p class="subtle" style="margin:4px 0 0;">Where the data comes from, how returns are calculated and where history is missing.</p>
      </div>

    </div>

    <div class="meth-layout">
      <nav class="meth-toc" id="methToc" aria-label="Methodology sections">
        ${SECTIONS.map((s, i) => `<a href="#${s.id}" class="${i === 0 ? "active" : ""}">${escapeHtml(s.label)}</a>`).join("")}
      </nav>

      <div style="min-width:0;">
        <section class="meth-section" id="coverage">
          <h2>How current is this release?</h2>
          <div class="kpi-row" style="margin-top:14px;">
            <div class="kpi-item"><div class="kpi-lbl">Release ID</div><div class="kpi-val mono" style="font-size:14px;word-break:break-all;">${escapeHtml(releaseId)}</div><div class="kpi-sub">Schema v${manifest.schemaVersion} · Calc v${escapeHtml(manifest.calcVersion)}</div></div>
            <div class="kpi-item"><div class="kpi-lbl">Daily NAV cutoff</div><div class="kpi-val">${escapeHtml(formatDateShort(manifest.dataAsOf))}</div><div class="kpi-sub">Typical last NAV: ${escapeHtml(formatDateShort(c.typicalLastDate))} (${c.typicalLastDateCount.toLocaleString("en-IN")})</div></div>
            <div class="kpi-item"><div class="kpi-lbl">Completed months end</div><div class="kpi-val">${escapeHtml(formatDateShort(manifest.completedEndDate))}</div><div class="kpi-sub">${c.monthCount ?? manifest.monthCount} months from ${escapeHtml(formatMonthShort(manifest.firstMonth))}</div></div>
            <div class="kpi-item"><div class="kpi-lbl">Searchable / Default</div><div class="kpi-val">${c.indexedTotal.toLocaleString("en-IN")} / ${c.defaultCohort.toLocaleString("en-IN")}</div><div class="kpi-sub">${c.historicalTotal?.toLocaleString("en-IN") ?? "—"} historical archive codes</div></div>
          </div>

          <div class="panel" style="overflow:hidden;margin-top:16px;">
            <div class="period-table-head">
              <h3>Plans with complete histories</h3>
              <span class="subtle">Active, unflagged Growth plans (no internal gaps)</span>
            </div>
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>Cohort</th><th class="num">Total</th><th class="num">1Y</th><th class="num">3Y</th><th class="num">5Y</th><th class="num">7Y</th><th class="num">10Y</th><th class="num">15Y</th><th class="num">20Y</th></tr></thead>
                <tbody>
                  <tr>
                    <td><strong>Direct Growth</strong> (default)</td>
                    <td class="num">${c.defaultCohort.toLocaleString("en-IN")}</td>
                    ${["1y", "3y", "5y", "7y", "10y", "15y", "20y"].map((k) => `<td class="num">${(c.defaultHorizons[k] ?? 0).toLocaleString("en-IN")}</td>`).join("")}
                  </tr>
                  <tr>
                    <td><strong>Regular Growth</strong></td>
                    <td class="num">${c.regularCohort.toLocaleString("en-IN")}</td>
                    ${["1y", "3y", "5y", "7y", "10y", "15y", "20y"].map((k) => `<td class="num">${(c.regularHorizons[k] ?? 0).toLocaleString("en-IN")}</td>`).join("")}
                  </tr>
                </tbody>
              </table>
            </div>
          </div>
          ${missingSources.length ? `<div class="banner banner--warn" style="margin-top:14px;"><div><strong>Missing datasets in this release:</strong> ${escapeHtml(missingSources.map((s) => s.label).join(" · "))}. Unrelated research tools remain usable without them.</div></div>` : ""}
        </section>

        <section class="meth-section" id="sources">
          <h2>Sources &amp; coverage</h2>
          <p>Every dataset reports its actual status, date, matched count, denominator, and limitations.</p>
          <div class="panel" style="overflow:hidden;margin-top:12px;">
            <div class="table-scroll">
              <table class="data-table">
                <thead><tr><th>Dataset</th><th>Status</th><th>As of</th><th class="num">Coverage</th><th>Limitations</th></tr></thead>
                <tbody>
                  ${manifest.sources.map((s) => {
                    const pillCls = s.status === "available" ? "pill--accent" : (s.status === "proxy" ? "pill--warn" : "pill--neg");
                    return `
                      <tr>
                        <td><strong>${escapeHtml(s.label)}</strong><div class="subtle" style="font-size:11.5px;">${escapeHtml(s.frequency)}</div></td>
                        <td><span class="pill ${pillCls}">${escapeHtml(s.status)}</span></td>
                        <td class="subtle" style="white-space:nowrap;">${escapeHtml(s.asOf || "—")}</td>
                        <td class="num" style="white-space:nowrap;">${s.total > 0 ? `${s.covered.toLocaleString("en-IN")} / ${s.total.toLocaleString("en-IN")}` : "—"}</td>
                        <td class="subtle" style="min-width:240px;">${escapeHtml(s.limitation)}${s.url ? ` <a href="${escapeHtml(s.url)}" target="_blank" rel="noopener noreferrer">Source ↗</a>` : ""}</td>
                      </tr>
                    `;
                  }).join("")}
                </tbody>
              </table>
            </div>
          </div>
        </section>

        <section class="meth-section" id="history">
          <h2>Plan history &amp; linked proxy reference</h2>
          <p>Daily trailing returns end on each plan's last observed NAV date, while all comparable charts, SIPs, risk metrics, category medians, and Lab backtests use <strong>completed calendar months only</strong> (through ${escapeHtml(formatDateShort(manifest.completedEndDate))}).</p>
          <div class="chart-card" style="margin:14px 0;">
            <div class="chart-head">
              <div>
                <div class="chart-title">Linked UTI Nifty 50 fund proxy (not official TRI)</div>
                <div class="chart-subtitle">Ratio-chained monthly return reference used only when explicitly selected or for eligible equity comparisons</div>
              </div>
              <button type="button" class="btn btn-sm" id="btnCopyTl">Copy image</button>
            </div>
            <svg role="img" aria-label="Linked Nifty 50 proxy timeline" viewBox="0 0 ${tl.W} ${tl.H}" style="width:100%;height:auto;display:block;">${tl.svgInner}</svg>
          </div>
          <p><strong>Pre-2013 Direct caveat:</strong> SEBI Direct plans launched in January 2013. A small number of scheme codes labelled Direct today carry earlier NAV history; MFIndex displays them as observed history of that code under its current classification without claiming a verified 20-year Direct fee regime.</p>
          <p><strong>No synthetic fills:</strong> Missing months inside a span invalidate that exact span rather than carrying forward old prices. Schemes without a completed month remain searchable with their daily facts.</p>
        </section>

        <section class="meth-section" id="returns">
          <h2>Returns, cash flows &amp; timing</h2>
          <p>All calculations use <strong>ACT/365</strong> UTC day counts. Sub-year periods (&lt; 365 days) display absolute percentage change only — never annualized CAGR or XIRR.</p>
          <div class="formula-box">Lump sum CAGR = 100 × ((End / Start) ^ (365 / days) − 1)
SIP instalment j (0-indexed) = monthly × (1 + stepPct/100) ^ floor(j / 12)   [first step at j=12]
XIRR solves Σ CF_i / (1 + r) ^ ((date_i − date_0) / 365) = 0   [residual verified, ≥ 365 days]</div>
          <div class="panel panel-pad" style="margin-top:12px;">
            <h3 style="margin-bottom:8px;">Worked flat-NAV example</h3>
            <p class="muted" style="margin:0;font-size:14px;">24 monthly instalments across 25 month-end dates (S through E, zero instalment at E) at ₹1,000/month with 10% annual step-up invests 12 × ₹1,000 + 12 × ₹1,100 = <strong>₹25,200</strong>. With a flat ₹10 NAV, ending value equals ₹25,200 and XIRR is exactly <strong>0.00%</strong>. Adding a ₹5,000 initial lump sum at S raises both invested and ending value to <strong>₹30,200</strong>.</p>
          </div>
        </section>

        <section class="meth-section" id="risk">
          <h2>Risk, recovery &amp; correlation</h2>
          <p>Volatility, Sharpe, Sortino, drawdown, recovery, correlation, and calendar returns are calculated on a <strong>₹100 no-flow strategy index</strong> so contribution timing never distorts risk.</p>
          <div class="formula-box">Volatility (ann. %) = 100 × sample_std(monthly_returns, ddof=1) × √12
rf[t] = (1 + rf_annual_pct[t] / 100)^(1/12) − 1   [liquid-fund proxy, no constant substitute]
Sharpe = 12 × mean(r − rf) / (√12 × sample_std(r − rf))
Sortino = 12 × mean(r − rf) / √(12 × mean(min(0, r − rf)²))
Annual quartile: descending unrounded return, average rank for ties, Q = min(4, 1 + floor(4×(k−1)/n)) [n ≥ 4]</div>
          <p><strong>Drawdown episodes:</strong> Distinguishes monotone rising paths (0 underwater months), completed peak-to-recovery episodes, longest completed duration, and ongoing underwater duration. Daily maximum drawdown is stored as a separate scalar with no daily time-series curve.</p>
        </section>

        <section class="meth-section" id="portfolios">
          <h2>Portfolio Lab &amp; calendar stress windows</h2>
          <p>Target weights are validated in exact integer basis points (100.00% = 10,000 bps). MFIndex never silently drops holdings, clips requested date ranges, bridges missing months, or auto-normalizes weights. Rebalancing resets existing holdings to target fractions internally at month-end calendar anchors (Dec annual, Jun/Dec semi-annual, Mar/Jun/Sep/Dec quarterly, every month, or never).</p>
          <div class="panel" style="overflow:hidden;margin-top:12px;">
            <div class="period-table-head"><h3>Product-defined calendar stress windows</h3><span class="subtle">Not official peak-to-trough dates</span></div>
            <table class="data-table">
              <thead><tr><th>Label</th><th>Start observation</th><th>End observation</th></tr></thead>
              <tbody>
                ${EVENT_WINDOWS.map((ev) => `<tr><td><strong>${escapeHtml(ev.label)}</strong></td><td>${escapeHtml(formatMonthShort(ev.startMonth))}</td><td>${escapeHtml(formatMonthShort(ev.endMonth))}</td></tr>`).join("")}
              </tbody>
            </table>
          </div>
        </section>

        <section class="meth-section" id="limitations">
          <h2>Limitations &amp; disclosures</h2>
          <div class="two-col-grid" style="margin-top:12px;">
            <div class="panel panel-pad">
              <h3>Research only</h3>
              <p class="subtle" style="margin:6px 0 0;">Historical outcomes only. MFIndex provides no buy/sell advice, model allocations, ratings, forecasts, or winners.</p>
            </div>
            <div class="panel panel-pad">
              <h3>Pre-tax &amp; pre-friction</h3>
              <p class="subtle" style="margin:6px 0 0;">Simulations use reported NAVs with no additional TER deduction and exclude exit loads, STCG/LTCG taxes, stamp duty, and spreads.</p>
            </div>
            <div class="panel panel-pad">
              <h3>Survivorship &amp; categories</h3>
              <p class="subtle" style="margin:6px 0 0;">Default cohorts reflect today's surviving active schemes and current categories, not point-in-time historical membership.</p>
            </div>
            <div class="panel panel-pad">
              <h3>Missing optional datasets</h3>
              <p class="subtle" style="margin:6px 0 0;">No security-level holdings archive (overlap disabled), no official TRI series, no IDCW total-return adjustment, and sparse AUM (~${manifest.capabilities.aum.covered}/${manifest.capabilities.aum.total}).</p>
            </div>
          </div>
          <p class="subtle" style="margin-top:16px;">Built at UTC: <span class="mono">${escapeHtml(manifest.builtAtUtc)}</span></p>
        </section>
      </div>
    </div>
  `;

  root.querySelector("#btnCopyTl")?.addEventListener("click", async () => {
    try {
      const res = await copyOrDownloadChartPng({
        title: "Linked UTI Nifty 50 fund proxy timeline",
        subtitle: "Plan history & proxy chain (not official TRI)",
        sourceLine: `Release ${releaseId} · MFIndex`,
        plotSvgInner: tl.svgInner,
        plotWidth: tl.W,
        plotHeight: tl.H
      }, "mfindex-proxy-timeline");
      showToast(res.method === "clipboard" ? "Timeline image copied." : `Downloaded ${res.filename}.`);
    } catch (err) {
      showToast(`Export failed: ${err.message}`, { error: true });
    }
  });

  // TOC active state
  const links = root.querySelectorAll("#methToc a");
  links.forEach((a) => {
    a.addEventListener("click", () => {
      links.forEach((x) => x.classList.remove("active"));
      a.classList.add("active");
    });
  });
}

async function boot() {
  try {
    const info = await openRelease(pinnedRelease);
    updateFooterAndPin({
      releaseId: info.releaseId,
      dataAsOf: info.manifest.dataAsOf,
      completedEndDate: info.manifest.completedEndDate
    }, info.pinnedByUrl ? info.releaseId : null);
    render(info.manifest, info.releaseId);
    if (window.location.hash) {
      const target = document.getElementById(window.location.hash.slice(1));
      if (target) target.scrollIntoView();
    }
  } catch (err) {
    renderFatalLoadError(root, err, () => boot());
  }
}

boot();
