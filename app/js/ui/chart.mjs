/* Reusable accessible SVG charts: multi-series line chart (with gap splitting, drag-to-measure,
 * synchronized cursor, legend toggles, MFIndex watermark, PNG export), rolling distribution bars,
 * and Methodology timeline graphic.
 */

import { escapeHtml, fmtInr, fmtPct } from "./formats.mjs";
import { formatMonthShort, daysBetweenUtc } from "../domain/dates.mjs";
import { copyOrDownloadChartPng } from "./chart-export.mjs";
import { showToast, getThemeColors } from "./shell.mjs";

const COPY_ICON = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
  <rect x="8" y="8" width="12" height="13" rx="2.5"/>
  <path d="M15.5 5V4.5A1.5 1.5 0 0 0 14 3H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2" stroke-linecap="round"/>
</svg>`;

// Keep handlers on the live cards so removed charts can be collected.
function refreshCharts() {
  document.querySelectorAll(".chart-card").forEach(card => card.dispatchEvent(new Event("chart-refresh")));
}
let resizeTimer;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(refreshCharts, 120);
});
window.addEventListener("mfindex:theme-change", refreshCharts);
window.addEventListener("mfindex:layout-change", refreshCharts);

const SVG_FONT = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

function niceTicks(minV, maxV, count = 5) {
  const span = maxV - minV;
  if (!(span > 0)) return [minV];
  const rawStep = span / Math.max(1, count);
  const mag = Math.pow(10, Math.floor(Math.log10(rawStep)));
  const norm = rawStep / mag;
  let step;
  if (norm <= 1) step = 1 * mag;
  else if (norm <= 2) step = 2 * mag;
  else if (norm <= 2.5) step = 2.5 * mag;
  else if (norm <= 5) step = 5 * mag;
  else step = 10 * mag;
  const start = Math.floor(minV / step) * step;
  const ticks = [];
  for (let v = start; v <= maxV + step * 0.5; v += step) {
    if (v >= minV - step * 0.01 && v <= maxV + step * 0.01) ticks.push(v);
  }
  if (ticks.length < 2) return [minV, maxV];
  return ticks;
}

function formatAxisTick(val, mode) {
  if (mode === "percent" || mode === "drawdown" || mode === "rate") {
    return `${val < 0 ? "−" : ""}${Math.abs(val).toFixed(Math.abs(val) < 10 && val % 1 !== 0 ? 1 : 0)}%`;
  }
  if (mode === "nav") return `₹${val.toFixed(val < 20 ? 1 : 0)}`;
  return fmtInr(val, { compact: true, decimals: Math.abs(val) >= 1e5 ? 1 : 0 });
}

function formatFullVal(val, mode) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  if (mode === "percent" || mode === "rate") return fmtPct(val, { decimals: 2, signed: true });
  if (mode === "drawdown") return fmtPct(val, { decimals: 2, signed: false });
  if (mode === "nav") return `₹${val.toFixed(4)}`;
  return fmtInr(val);
}

function formatCompactEnd(val, mode) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  if (mode === "percent" || mode === "rate") return fmtPct(val, { decimals: 2, signed: true });
  if (mode === "drawdown") return fmtPct(val, { decimals: 2, signed: false });
  if (mode === "nav") return `₹${val.toFixed(2)}`;
  return fmtInr(val, { compact: true, decimals: 2 });
}

/**
 * Render interactive line chart with optional drag-to-measure and synchronized cursor.
 * config: {
 *   title, subtitle, unitsLabel, sourceLine, exportName,
 *   labels: string[] ("YYYY-MM"), dates: string[] ("YYYY-MM-DD"),
 *   series: [{ id, label, values, color?, dashed?, width?, isRef? }],
 *   valueMode: "currency" | "percent" | "drawdown" | "rate" | "nav",
 *   isSipBalance?: boolean (forbids CAGR on drag measurement),
 *   logScale?: boolean,
 *   height?: number,
 *   hiddenIds?: Set<string>,
 *   onToggleSeries?: (id, visible) => void,
 *   headerControlsHtml?: string,
 *   onCrosshair?: (idx | null) => void,
 *   syncGroup?: string,
 *   emptyMessage?: string
 * }
 */
export function renderLineChart(container, config) {
  if (!container) return null;
  const theme = getThemeColors();
  const valueMode = config.valueMode || "currency";
  const isSigned = valueMode === "percent" || valueMode === "rate";
  const isDD = valueMode === "drawdown";
  const labels = config.labels || [];
  const dates = config.dates || labels.map((m) => (m.length === 7 ? `${m}-28` : m));
  const hiddenIds = new Set(config.hiddenIds ? Array.from(config.hiddenIds) : []);
  const allSeries = (config.series || []).filter((s) => s && Array.isArray(s.values));

  if (!allSeries.length || !labels.length) {
    container.innerHTML = `<div class="chart-card"><div class="chart-empty">${escapeHtml(config.emptyMessage || "No overlapping observations available for this range.")}</div></div>`;
    return null;
  }

  // Assign stable colours keeping series-to-colour fixed even when toggled
  const colored = allSeries.map((s, idx) => ({
    ...s,
    color: s.color || (s.isRef ? theme.ref : theme.series[idx % theme.series.length]),
    dashed: !!s.dashed,
    width: s.width || (s.isRef ? 1.9 : 2.4)
  }));

  const uid = `ch_${Math.random().toString(36).slice(2, 9)}`;
  const containerWidth = Math.max(240, Math.round(container.getBoundingClientRect().width || 720));
  const isNarrow = containerWidth < 520;
  const W = Math.max(230, containerWidth - (window.innerWidth <= 640 ? 26 : 42));
  const H = config.height || (isDD ? 230 : (isNarrow ? 245 : 306));
  const pad = { l: valueMode === "currency" ? 64 : 52, r: 12, t: 18, b: 30 };
  const pw = W - pad.l - pad.r;
  const ph = H - pad.t - pad.b;

  let measureRange = config.measureRange || null; // [i0, i1] sorted

  function getVisible() {
    return colored.filter((s) => !hiddenIds.has(s.id));
  }

  function lastValidVal(s) {
    for (let i = s.values.length - 1; i >= 0; i--) {
      if (typeof s.values[i] === "number" && Number.isFinite(s.values[i])) return s.values[i];
    }
    return null;
  }

  function buildPlotInner(visible) {
    const nPts = labels.length;
    const vals = [];
    for (const s of visible) {
      for (const v of s.values) {
        if (typeof v === "number" && Number.isFinite(v)) vals.push(v);
      }
    }
    if (!vals.length) {
      return { svgInner: `<text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-family="${SVG_FONT}" font-size="13" fill="#60747b">Select at least one series above to plot.</text>`, mapX: () => pad.l, nPts };
    }
    let rawMin = Math.min(...vals);
    let rawMax = Math.max(...vals);
    if (isDD) {
      rawMax = 0;
      rawMin = Math.min(-5, rawMin * 1.08);
    } else if (isSigned && rawMin < 0 && rawMax < 0) {
      rawMax = 0;
    }
    const useLog = !!config.logScale && !isDD && !isSigned && rawMin > 0;
    const minV = isDD ? rawMin : (useLog ? rawMin * 0.92 : rawMin - ((rawMax - rawMin) || 1) * 0.06);
    const maxV = isDD ? 0 : (useLog ? rawMax * 1.08 : rawMax + ((rawMax - rawMin) || 1) * 0.07);

    const mapX = (i) => pad.l + (nPts === 1 ? 0.5 : i / (nPts - 1)) * pw;
    const mapY = (v) => {
      if (useLog) {
        const lmin = Math.log10(Math.max(1e-6, minV));
        const lmax = Math.log10(Math.max(1e-5, maxV));
        return pad.t + (1 - (Math.log10(Math.max(1e-6, v)) - lmin) / Math.max(0.01, lmax - lmin)) * ph;
      }
      return pad.t + (1 - (v - minV) / Math.max(1e-6, maxV - minV)) * ph;
    };

    let inner = "";
    // Y gridlines & ticks
    const yTicks = useLog
      ? [0, 0.25, 0.5, 0.75, 1].map((f) => Math.pow(10, Math.log10(minV) + f * (Math.log10(maxV) - Math.log10(minV))))
      : niceTicks(minV, maxV, 4);
    for (const tv of yTicks) {
      const y = mapY(tv);
      if (y < pad.t - 2 || y > H - pad.b + 2) continue;
      inner += `<line x1="${pad.l}" y1="${y.toFixed(1)}" x2="${W - pad.r}" y2="${y.toFixed(1)}" stroke="#dae3e9" stroke-dasharray="3,3" stroke-width="1"/>`;
      inner += `<text x="${pad.l - 9}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-family="${SVG_FONT}" font-size="${isNarrow ? 11.5 : 12.5}" fill="#60747b">${escapeHtml(formatAxisTick(tv, valueMode))}</text>`;
    }

    // Zero baseline for signed / drawdown charts
    if ((isSigned || isDD) && minV <= 0 && maxV >= 0) {
      const y0 = mapY(0);
      inner += `<line x1="${pad.l}" y1="${y0.toFixed(1)}" x2="${W - pad.r}" y2="${y0.toFixed(1)}" stroke="#9fb0b8" stroke-width="1.2"/>`;
    }

    // X ticks (adaptive count)
    const tickCount = Math.min(nPts, Math.max(2, Math.min(9, Math.floor(pw / 104) + 1)));
    const xIndices = Array.from({ length: tickCount }, (_, i) => Math.round(i * (nPts - 1) / Math.max(1, tickCount - 1)));
    for (const xi of xIndices) {
      const lx = mapX(xi);
      const anchor = nPts === 1 ? "middle" : xi === 0 ? "start" : (xi === nPts - 1 ? "end" : "middle");
      const lbl = labels[xi]?.length === 7 ? formatMonthShort(labels[xi]) : labels[xi];
      inner += `<text x="${lx.toFixed(1)}" y="${H - 8}" text-anchor="${anchor}" font-family="${SVG_FONT}" font-size="${isNarrow ? 11.5 : 12.5}" fill="#60747b">${escapeHtml(lbl || "")}</text>`;
    }

    // Selected measurement band
    if (measureRange && measureRange[0] < measureRange[1]) {
      const x0 = mapX(measureRange[0]);
      const x1 = mapX(measureRange[1]);
      inner += `<rect x="${x0.toFixed(1)}" y="${pad.t}" width="${(x1 - x0).toFixed(1)}" height="${ph}" fill="${escapeHtml(theme.accent)}" fill-opacity="0.10"/>`;
      inner += `<line x1="${x0.toFixed(1)}" y1="${pad.t}" x2="${x0.toFixed(1)}" y2="${H - pad.b}" stroke="${escapeHtml(theme.accent)}" stroke-width="1.4" stroke-dasharray="4,3"/>`;
      inner += `<line x1="${x1.toFixed(1)}" y1="${pad.t}" x2="${x1.toFixed(1)}" y2="${H - pad.b}" stroke="${escapeHtml(theme.accent)}" stroke-width="1.4" stroke-dasharray="4,3"/>`;
    }

    // Series paths (split cleanly at null gaps — never interpolate!)
    for (const s of visible) {
      let d = "";
      let started = false;
      for (let i = 0; i < s.values.length; i++) {
        const v = s.values[i];
        if (typeof v !== "number" || !Number.isFinite(v)) {
          started = false;
          continue;
        }
        const x = mapX(i).toFixed(1), y = mapY(v).toFixed(1);
        if (i === s.values.length - 1 || (!started && !Number.isFinite(s.values[i + 1]))) {
          inner += `<circle cx="${x}" cy="${y}" r="3" fill="${escapeHtml(s.color)}" />`;
        }
        d += `${started ? " L" : "M"}${x},${y}`;
        started = true;
      }
      if (!d) continue;
      const dash = s.dashed ? ' stroke-dasharray="6,4"' : "";
      inner += `<path d="${d}" fill="none" stroke="${escapeHtml(s.color)}" stroke-width="${s.width}"${dash} stroke-linejoin="round" stroke-linecap="round"/>`;
    }

    // Subtle MFIndex watermark inside lower-right plot area
    inner += `<text x="${W - pad.r - 6}" y="${H - pad.b - 8}" text-anchor="end" font-family="${SVG_FONT}" font-size="${isNarrow ? 13 : 15}" font-weight="600" fill="#64748b" opacity="0.5">MFIndex</text>`;

    return { svgInner: inner, mapX, nPts };
  }

  function computeMeasureText(range) {
    if (!range || range[0] >= range[1]) return null;
    const [i0, i1] = range;
    const m0 = labels[i0]?.length === 7 ? formatMonthShort(labels[i0]) : labels[i0];
    const m1 = labels[i1]?.length === 7 ? formatMonthShort(labels[i1]) : labels[i1];
    const days = daysBetweenUtc(dates[i0], dates[i1]);
    const parts = [];
    for (const s of getVisible().slice(0, 4)) {
      const v0 = s.values[i0];
      const v1 = s.values[i1];
      if (typeof v0 !== "number" || typeof v1 !== "number" || !Number.isFinite(v0) || !Number.isFinite(v1)) continue;
      if (isDD || valueMode === "rate" || valueMode === "percent") {
        const pp = v1 - v0;
        parts.push(`${s.label.slice(0, 18)}: ${pp >= 0 ? "+" : "−"}${Math.abs(pp).toFixed(2)} pp`);
      } else if (v0 > 0) {
        const chg = ((v1 / v0) - 1) * 100;
        let extra = "";
        if (!config.isSipBalance && days >= 365) {
          const cagr = (Math.pow(v1 / v0, 365 / days) - 1) * 100;
          extra = ` (${cagr >= 0 ? "+" : "−"}${Math.abs(cagr).toFixed(2)}% p.a.)`;
        }
        parts.push(`${s.label.slice(0, 18)}: ${chg >= 0 ? "+" : "−"}${Math.abs(chg).toFixed(2)}%${extra}`);
      }
    }
    return `${m0} → ${m1} (${i1 - i0} mo)${parts.length ? " · " + parts.join(" · ") : ""}`;
  }

  function draw() {
    const visible = getVisible();
    const { svgInner, mapX, nPts } = buildPlotInner(visible);
    const measureTxt = computeMeasureText(measureRange);

    container.innerHTML = `
      <div class="chart-card">
        <div class="chart-head">
          <div>
            <div class="chart-title">${escapeHtml(config.title || "")}</div>
            ${config.subtitle ? `<div class="chart-subtitle">${escapeHtml(config.subtitle)}</div>` : ""}
          </div>
          <div class="chart-actions">
            ${config.headerControlsHtml || ""}
            <button type="button" class="chart-copy" aria-label="Copy image" title="Copy chart image" data-copy-png="${uid}">${COPY_ICON}</button>
          </div>
        </div>
        <div class="chart-legend" role="group" aria-label="Toggle plotted series">
          ${colored.map((s) => {
            const isOn = !hiddenIds.has(s.id);
            const endV = lastValidVal(s);
            return `
              <button type="button" class="legend-item" data-toggle-series="${escapeHtml(s.id)}" aria-pressed="${isOn}">
                <span class="legend-swatch${s.dashed ? " legend-swatch--dashed" : ""}" style="${s.dashed ? `border-color:${escapeHtml(s.color)}` : `background:${escapeHtml(s.color)}`};"></span>
                <span>${escapeHtml(s.label)}</span>
                <span class="legend-val">${escapeHtml(formatCompactEnd(endV, valueMode))}</span>
              </button>
            `;
          }).join("")}
        </div>
        <div class="chart-stage" id="${uid}_stage">
          <svg id="${uid}_svg" role="img" aria-label="${escapeHtml(config.title || "Interactive chart")}" viewBox="0 0 ${W} ${H}" tabindex="0">
            ${svgInner}
            <line id="${uid}_cross" x1="0" y1="${pad.t}" x2="0" y2="${H - pad.b}" stroke="#1a2a43" stroke-width="1" stroke-dasharray="3,3" style="display:none;"/>
            <rect x="${pad.l}" y="${pad.t}" width="${pw}" height="${ph}" fill="transparent" style="cursor:crosshair;"/>
          </svg>
          <div class="chart-hover-tip" id="${uid}_tip"></div>
        </div>
        <div class="chart-measure-bar${measureTxt ? " open" : ""}" id="${uid}_measure">
          <span class="tabular"><strong>Selected interval:</strong> ${escapeHtml(measureTxt || "")}</span>
          <button type="button" class="btn btn-sm" data-clear-measure="${uid}">Clear</button>
        </div>
        <div class="chart-foot">
          <span>${escapeHtml(config.sourceLine || "Drag across plot to measure any date interval.")}</span>
          <span>${config.isSipBalance ? "Balance change excludes CAGR (cash-flow weighted)" : "Completed calendar months · Click legend to toggle"}</span>
        </div>
      </div>
    `;

    container.querySelector(".chart-card").addEventListener("chart-refresh", () => {
      renderLineChart(container, { ...config, hiddenIds, measureRange });
    });
    const svg = container.querySelector(`#${uid}_svg`);
    const cross = container.querySelector(`#${uid}_cross`);
    const tip = container.querySelector(`#${uid}_tip`);

    function idxFromClientX(clientX) {
      const rect = svg.getBoundingClientRect();
      if (!rect.width) return 0;
      const mx = ((clientX - rect.left) / rect.width) * W;
      return Math.max(0, Math.min(nPts - 1, Math.round(((mx - pad.l) / pw) * (nPts - 1))));
    }

    function showCrossAt(idx, clientX = null) {
      if (idx === null || idx < 0 || idx >= nPts) {
        cross.style.display = "none";
        tip.style.display = "none";
        return;
      }
      const cx = mapX(idx);
      cross.setAttribute("x1", cx);
      cross.setAttribute("x2", cx);
      cross.style.display = "block";
      const lbl = labels[idx]?.length === 7 ? formatMonthShort(labels[idx]) : labels[idx];
      const rows = visible.map((s) => `
        <div class="chart-hover-row">
          <span class="chart-hover-name">
            <span style="display:inline-block;width:9px;height:9px;border-radius:99px;background:${escapeHtml(s.color)};flex-shrink:0;"></span>
            <span>${escapeHtml(s.label)}</span>
          </span>
          <strong class="num">${escapeHtml(formatFullVal(s.values[idx], valueMode))}</strong>
        </div>
      `).join("");
      tip.innerHTML = `<div class="chart-hover-date">${escapeHtml(lbl || "")}</div>${rows}`;
      tip.style.display = "block";
      const rect = svg.getBoundingClientRect();
      const relX = clientX !== null ? (clientX - rect.left) : ((cx / W) * rect.width);
      const tx = relX + 14 + 220 > rect.width ? relX - 230 : relX + 14;
      tip.style.left = `${Math.max(8, tx)}px`;
    }

    // Legend toggles
    container.querySelectorAll("[data-toggle-series]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const id = btn.getAttribute("data-toggle-series");
        if (hiddenIds.has(id)) hiddenIds.delete(id);
        else hiddenIds.add(id);
        if (typeof config.onToggleSeries === "function") config.onToggleSeries(id, !hiddenIds.has(id));
        draw();
      });
    });

    // Clear measure
    const clearM = container.querySelector(`[data-clear-measure="${uid}"]`);
    if (clearM) {
      clearM.addEventListener("click", () => { measureRange = null; draw(); });
    }

    // Copy PNG export
    const copyBtn = container.querySelector(`[data-copy-png="${uid}"]`);
    copyBtn.addEventListener("click", async () => {
      copyBtn.disabled = true;
      copyBtn.setAttribute("aria-busy", "true");
      try {
        const visLegend = visible.map((s) => ({
          label: s.label,
          color: s.color,
          dashed: s.dashed,
          endValue: formatCompactEnd(lastValidVal(s), valueMode)
        }));
        const res = await copyOrDownloadChartPng({
          title: config.title || "MFIndex Chart",
          subtitle: config.subtitle || "",
          unitsLabel: config.unitsLabel || "",
          sourceLine: config.sourceLine || "MFIndex · Historical research only",
          plotSvgInner: svgInner,
          plotWidth: W,
          plotHeight: H,
          legendItems: visLegend,
          measureSummary: computeMeasureText(measureRange)
        }, config.exportName || config.title || "mfindex-chart");
        showToast(res.method === "clipboard"
          ? `Chart image copied (${res.width}×${res.height} px PNG).`
          : `Clipboard unavailable; downloaded ${res.filename}.`);
      } catch (err) {
        showToast(`Export failed: ${err.message}`, { error: true });
      } finally {
        copyBtn.disabled = false;
        copyBtn.removeAttribute("aria-busy");
      }
    });

    // Drag-to-measure & hover crosshair
    let dragStartIdx = null;
    svg.addEventListener("pointerdown", (e) => {
      if (e.button !== 0 && e.pointerType === "mouse") return;
      dragStartIdx = idxFromClientX(e.clientX);
    });
    svg.addEventListener("pointermove", (e) => {
      const idx = idxFromClientX(e.clientX);
      if (dragStartIdx !== null && Math.abs(idx - dragStartIdx) >= 1) {
        measureRange = [Math.min(dragStartIdx, idx), Math.max(dragStartIdx, idx)];
        const mBar = container.querySelector(`#${uid}_measure`);
        if (mBar) {
          mBar.classList.add("open");
          mBar.querySelector("span").innerHTML = `<strong>Selected interval:</strong> ${escapeHtml(computeMeasureText(measureRange) || "")}`;
        }
      }
      showCrossAt(idx, e.clientX);
      if (config.syncGroup) {
        window.dispatchEvent(new CustomEvent("mfindex:chart-sync", { detail: { group: config.syncGroup, sourceUid: uid, idx } }));
      }
    });
    const endDrag = () => {
      if (dragStartIdx !== null && measureRange) {
        dragStartIdx = null;
        draw();
      } else {
        dragStartIdx = null;
      }
    };
    svg.addEventListener("pointerup", endDrag);
    svg.addEventListener("pointerleave", () => {
      dragStartIdx = null;
      showCrossAt(null);
      if (config.syncGroup) {
        window.dispatchEvent(new CustomEvent("mfindex:chart-sync", { detail: { group: config.syncGroup, sourceUid: uid, idx: null } }));
      }
    });

    // Keyboard navigation on SVG
    let kbIdx = nPts - 1;
    svg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft") {
        e.preventDefault();
        kbIdx = Math.max(0, kbIdx - 1);
        showCrossAt(kbIdx);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        kbIdx = Math.min(nPts - 1, kbIdx + 1);
        showCrossAt(kbIdx);
      } else if (e.key === "Escape") {
        if (measureRange) {
          e.preventDefault();
          measureRange = null;
          draw();
        } else {
          showCrossAt(null);
        }
      }
    });

    // Sync listener
    if (config.syncGroup) {
      const handler = (ev) => {
        if (ev.detail?.group === config.syncGroup && ev.detail?.sourceUid !== uid) {
          if (!document.body.contains(svg)) {
            window.removeEventListener("mfindex:chart-sync", handler);
            return;
          }
          showCrossAt(ev.detail.idx);
        }
      };
      window.addEventListener("mfindex:chart-sync", handler);
    }

    // Expose hook for parent controls (e.g. Time buttons inside headerControlsHtml)
    if (typeof config.onRendered === "function") config.onRendered(container);
  }

  draw();
  return { redraw: draw, clearMeasure: () => { measureRange = null; draw(); } };
}

/**
 * Horizontal whisker + IQR range bars (e.g. Rolling Returns Distribution on Category Explorer & Fund Details).
 * items: [{ label, n, p10, q1, median, q3, p90, color? }]
 */
export function renderDistributionBars(container, { title, subtitle, sourceLine, exportName, items }) {
  if (!container) return;
  const theme = getThemeColors();
  const valid = (items || []).filter((it) => it && Number.isFinite(it.median));
  if (!valid.length) {
    container.innerHTML = `<div class="chart-card"><div class="chart-empty">Insufficient rolling history for distribution chart.</div></div>`;
    return;
  }

  const allV = [];
  valid.forEach((it) => {
    for (const k of ["p10", "q1", "median", "q3", "p90"]) {
      if (Number.isFinite(it[k])) allV.push(it[k]);
    }
  });
  const minV = Math.min(0, Math.min(...allV) - 2);
  const maxV = Math.max(10, Math.max(...allV) + 2);
  const ticks = niceTicks(minV, maxV, 5);

  const W = Math.max(620, Math.round(container.getBoundingClientRect().width - 42));
  const rowH = 44;
  const pad = { l: 104, r: 210, t: 18, b: 32 };
  const H = pad.t + valid.length * rowH + pad.b;
  const pw = W - pad.l - pad.r;
  const mapX = (v) => pad.l + ((v - minV) / Math.max(1, maxV - minV)) * pw;

  let svgInner = "";
  for (const tv of ticks) {
    const x = mapX(tv);
    svgInner += `<line x1="${x.toFixed(1)}" y1="${pad.t - 4}" x2="${x.toFixed(1)}" y2="${H - pad.b}" stroke="${Math.abs(tv) < 1e-6 ? "#9fb0b8" : "#dae3e9"}" stroke-dasharray="${Math.abs(tv) < 1e-6 ? "" : "3,3"}"/>`;
    svgInner += `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-family="${SVG_FONT}" font-size="11" fill="#60747b">${escapeHtml(tv.toFixed(0))}%</text>`;
  }

  valid.forEach((it, idx) => {
    const cy = pad.t + idx * rowH + rowH / 2;
    const color = it.color || theme.accent;
    svgInner += `<text x="${pad.l - 12}" y="${cy + 4}" text-anchor="end" font-family="${SVG_FONT}" font-size="12" font-weight="500" fill="#1a2a43">${escapeHtml(it.label)}</text>`;
    if (Number.isFinite(it.p10) && Number.isFinite(it.p90)) {
      svgInner += `<line x1="${mapX(it.p10).toFixed(1)}" y1="${cy}" x2="${mapX(it.p90).toFixed(1)}" y2="${cy}" stroke="#9eb2ba" stroke-width="2"/>`;
      svgInner += `<line x1="${mapX(it.p10).toFixed(1)}" y1="${cy - 5}" x2="${mapX(it.p10).toFixed(1)}" y2="${cy + 5}" stroke="#9eb2ba" stroke-width="2"/>`;
      svgInner += `<line x1="${mapX(it.p90).toFixed(1)}" y1="${cy - 5}" x2="${mapX(it.p90).toFixed(1)}" y2="${cy + 5}" stroke="#9eb2ba" stroke-width="2"/>`;
    }
    if (Number.isFinite(it.q1) && Number.isFinite(it.q3)) {
      const qx = mapX(it.q1);
      const qw = Math.max(4, mapX(it.q3) - qx);
      svgInner += `<rect x="${qx.toFixed(1)}" y="${cy - 9}" width="${qw.toFixed(1)}" height="18" rx="4" fill="${escapeHtml(color)}" fill-opacity="0.22" stroke="${escapeHtml(color)}" stroke-width="1.5"/>`;
    }
    const mx = mapX(it.median);
    svgInner += `<line x1="${mx.toFixed(1)}" y1="${cy - 11}" x2="${mx.toFixed(1)}" y2="${cy + 11}" stroke="${escapeHtml(color)}" stroke-width="2.8"/>`;
    const iqrTxt = (Number.isFinite(it.q1) && Number.isFinite(it.q3))
      ? `${it.q1.toFixed(1)}–${it.q3.toFixed(1)}%`
      : "—";
    svgInner += `<text x="${W - pad.r + 12}" y="${cy + 4}" font-family="${SVG_FONT}" font-size="12" fill="#1a2a43">
      <tspan font-weight="500">${it.median.toFixed(1)}%</tspan>
      <tspan fill="#64748b"> · ${escapeHtml(iqrTxt)} (n=${it.n ?? 0})</tspan>
    </text>`;
  });
  svgInner += `<text x="${W - 8}" y="${H - 8}" text-anchor="end" font-family="${SVG_FONT}" font-size="14" font-weight="600" fill="#64748b" opacity="0.5">MFIndex</text>`;

  const uid = `db_${Math.random().toString(36).slice(2, 9)}`;
  container.innerHTML = `
    <div class="chart-card">
      <div class="chart-head">
        <div>
          <div class="chart-title">${escapeHtml(title)}</div>
          ${subtitle ? `<div class="chart-subtitle">${escapeHtml(subtitle)}</div>` : ""}
        </div>
        <button type="button" class="chart-copy" aria-label="Copy image" title="Copy chart image" id="${uid}_png">${COPY_ICON}</button>
      </div>
      <div class="chart-stage distribution-stage">
        <svg role="img" aria-label="${escapeHtml(title)}" viewBox="0 0 ${W} ${H}">${svgInner}</svg>
      </div>
      <div class="chart-foot">
        <span>Whiskers: 10th–90th percentile · Shaded bar: Q1–Q3 (IQR) · Vertical tick: median</span>
        <span>${escapeHtml(sourceLine || "")}</span>
      </div>
    </div>
  `;
  container.querySelector(".chart-card").addEventListener("chart-refresh", () => {
    renderDistributionBars(container, { title, subtitle, sourceLine, exportName, items });
  });
  container.querySelector(`#${uid}_png`).addEventListener("click", async () => {
    try {
      const res = await copyOrDownloadChartPng({
        title, subtitle, sourceLine,
        plotSvgInner: svgInner, plotWidth: W, plotHeight: H
      }, exportName || "rolling-distribution");
      showToast(res.method === "clipboard" ? "Distribution chart copied." : `Downloaded ${res.filename}.`);
    } catch (err) {
      showToast(`Export failed: ${err.message}`, { error: true });
    }
  });
}
