/* Self-contained SVG -> 2x PNG chart export with ClipboardItem write + download fallback.
 * Excludes interactive controls, hover tooltips, and private labels; includes title, units,
 * period, visible legends, active interval readout, axis ticks, source/date, and MFIndex watermark.
 */

import { escapeHtml } from "./formats.mjs";

export function buildExportSvg({
  title,
  subtitle,
  unitsLabel,
  sourceLine,
  watermark = "MFIndex",
  width = 1000,
  plotSvgInner,
  plotWidth,
  plotHeight,
  legendItems = [],
  measureSummary = null,
  fontFamily = "system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif"
}) {
  const padX = 28;
  const headerH = subtitle ? 64 : 44;
  const legendRows = Math.max(1, Math.ceil(legendItems.length / 3));
  const legendH = legendItems.length ? (legendRows * 24 + 12) : 0;
  const measureH = measureSummary ? 28 : 0;
  const footerH = 34;
  const scaleX = (width - padX * 2) / plotWidth;
  const scaledPlotH = Math.round(plotHeight * scaleX);
  const totalH = 22 + headerH + legendH + measureH + scaledPlotH + footerH + 14;

  let legendSvg = "";
  let ly = 22 + headerH + 6;
  const colW = (width - padX * 2) / Math.min(3, Math.max(1, legendItems.length));
  legendItems.forEach((it, idx) => {
    const col = idx % 3;
    const row = Math.floor(idx / 3);
    const lx = padX + col * colW;
    const cy = ly + row * 24;
    const dashAttr = it.dashed ? ' stroke-dasharray="5,3"' : "";
    legendSvg += `
      <line x1="${lx}" y1="${cy + 5}" x2="${lx + 18}" y2="${cy + 5}" stroke="${escapeHtml(it.color)}" stroke-width="2.5"${dashAttr}/>
      <text x="${lx + 25}" y="${cy + 9}" font-family="${escapeHtml(fontFamily)}" font-size="12.5" fill="#1a2a43">
        <tspan>${escapeHtml(it.label.slice(0, 30))}</tspan>
        ${it.endValue ? `<tspan font-weight="500"> ${escapeHtml(it.endValue)}</tspan>` : ""}
      </text>
    `;
  });

  const measureY = 22 + headerH + legendH;
  const measureSvg = measureSummary
    ? `<rect x="${padX}" y="${measureY}" width="${width - padX * 2}" height="22" rx="4" fill="#eaf1ff" stroke="#b3c8eb"/>
       <text x="${padX + 10}" y="${measureY + 15}" font-family="${escapeHtml(fontFamily)}" font-size="11.5" font-weight="500" fill="#1e44ad">${escapeHtml(measureSummary)}</text>`
    : "";

  const plotY = measureY + measureH + 6;
  const footerY = plotY + scaledPlotH + 22;

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${totalH}" viewBox="0 0 ${width} ${totalH}">
  <rect x="0" y="0" width="${width}" height="${totalH}" fill="#ffffff"/>
  <text x="${padX}" y="40" font-family="${escapeHtml(fontFamily)}" font-size="18" font-weight="600" fill="#1a2a43">${escapeHtml(title || "MFIndex Chart")}</text>
  ${subtitle ? `<text x="${padX}" y="61" font-family="${escapeHtml(fontFamily)}" font-size="12.5" fill="#53647b">${escapeHtml(subtitle)}${unitsLabel ? ` · ${escapeHtml(unitsLabel)}` : ""}</text>` : ""}
  ${legendSvg}
  ${measureSvg}
  <g transform="translate(${padX}, ${plotY}) scale(${scaleX.toFixed(4)})">
    ${plotSvgInner}
  </g>
  <line x1="${padX}" y1="${plotY + scaledPlotH + 6}" x2="${width - padX}" y2="${plotY + scaledPlotH + 6}" stroke="#dce4ef" stroke-width="1"/>
  <text x="${padX}" y="${footerY}" font-family="${escapeHtml(fontFamily)}" font-size="11" fill="#64748b">${escapeHtml(sourceLine || "MFIndex · Historical research only")}</text>
  <text x="${width - padX}" y="${footerY}" text-anchor="end" font-family="${escapeHtml(fontFamily)}" font-size="11" font-weight="600" fill="#64748b" opacity="0.72">${escapeHtml(watermark)}</text>
</svg>`;
}

export async function svgStringToPngBlob(svgString, scale = 2) {
  const parser = new DOMParser();
  const doc = parser.parseFromString(svgString, "image/svg+xml");
  const svgEl = doc.documentElement;
  const w = Number(svgEl.getAttribute("width")) || 1000;
  const h = Number(svgEl.getAttribute("height")) || 520;
  const targetW = Math.max(1600, w * scale);
  const ratio = targetW / w;
  const targetH = Math.round(h * ratio);

  const blob = new Blob([svgString], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.decoding = "sync";
    await new Promise((resolve, reject) => {
      img.onload = resolve;
      img.onerror = () => reject(new Error("Could not rasterize SVG chart."));
      img.src = url;
    });
    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const pngBlob = await new Promise((resolve, reject) => {
      canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Canvas PNG encoding failed."))), "image/png");
    });
    return { blob: pngBlob, width: targetW, height: targetH };
  } finally {
    URL.revokeObjectURL(url);
  }
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/**
 * Copy chart PNG to clipboard via ClipboardItem on user gesture; falls back to download cleanly.
 */
export async function copyOrDownloadChartPng(exportOpts, filenameSlug = "mfindex-chart") {
  const svgStr = buildExportSvg(exportOpts);
  const { blob, width, height } = await svgStringToPngBlob(svgStr, 2);
  const safeSlug = String(filenameSlug || "mfindex-chart").toLowerCase().replace(/[^a-z0-9-_]+/g, "-").slice(0, 60);
  const filename = `${safeSlug}.png`;

  if (typeof navigator !== "undefined" && navigator.clipboard && typeof navigator.clipboard.write === "function" && typeof window.ClipboardItem === "function") {
    try {
      await navigator.clipboard.write([new window.ClipboardItem({ "image/png": blob })]);
      return { ok: true, method: "clipboard", filename, width, height, bytes: blob.size };
    } catch {
      // Clipboard blocked/denied -> fall back to download
    }
  }
  triggerDownload(blob, filename);
  return { ok: true, method: "download", filename, width, height, bytes: blob.size };
}
