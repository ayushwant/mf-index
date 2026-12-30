/* Indian currency, percentage, ratio, and typed-cell formatters. Never parse outputs for math. */

import { explainReason } from "../domain/eligibility.mjs";

const INR_INT = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 });
const INR_2 = new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function fmtInr(num, opts = {}) {
  if (num === null || num === undefined || typeof num !== "number" || !Number.isFinite(num)) {
    return "—";
  }
  const sign = num < 0 ? "−" : (opts.signed && num > 0 ? "+" : "");
  const abs = Math.abs(num);
  if (opts.compact) {
    if (abs >= 1e7) return `${sign}₹${(abs / 1e7).toFixed(opts.decimals ?? 2)} Cr`;
    if (abs >= 1e5) return `${sign}₹${(abs / 1e5).toFixed(opts.decimals ?? 2)} L`;
    if (abs >= 1e3) return `${sign}₹${(abs / 1e3).toFixed(opts.decimals ?? 0)}K`;
    return `${sign}₹${INR_INT.format(Math.round(abs))}`;
  }
  if (opts.paise) return `${sign}₹${INR_2.format(abs)}`;
  return `${sign}₹${INR_INT.format(Math.round(abs))}`;
}

export function fmtCrore(num, decimals = 0) {
  if (num === null || num === undefined || typeof num !== "number" || !Number.isFinite(num)) return "—";
  const fmt = new Intl.NumberFormat("en-IN", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals
  });
  return `₹${fmt.format(num)} Cr`;
}

export function fmtNav(num) {
  if (num === null || num === undefined || typeof num !== "number" || !Number.isFinite(num)) return "—";
  return `₹${num.toFixed(4)}`;
}

export function fmtPct(num, opts = {}) {
  if (num === null || num === undefined || typeof num !== "number" || !Number.isFinite(num)) return "—";
  const dec = opts.decimals ?? 2;
  const sign = num < 0 ? "−" : (opts.signed && num > 0 ? "+" : "");
  return `${sign}${Math.abs(num).toFixed(dec)}%`;
}

export function fmtPp(num, decimals = 2) {
  if (num === null || num === undefined || typeof num !== "number" || !Number.isFinite(num)) return "—";
  const sign = num < 0 ? "−" : (num > 0 ? "+" : "");
  return `${sign}${Math.abs(num).toFixed(decimals)} pp`;
}

export function fmtNum(num, decimals = 2) {
  if (num === null || num === undefined || typeof num !== "number" || !Number.isFinite(num)) return "—";
  const sign = num < 0 ? "−" : "";
  return `${sign}${Math.abs(num).toFixed(decimals)}`;
}

export function fmtColumnValue(col, val) {
  if (val === null || val === undefined || val === "") return "—";
  if (col.type === "string" || col.type === "date") return String(val);
  if (typeof val !== "number" || !Number.isFinite(val)) return "—";
  if (col.unit === "₹") return fmtNav(val);
  if (col.unit === "₹ Cr") return fmtCrore(val, col.precision ?? 0);
  if (col.unit === "%") return fmtPct(val, { decimals: col.precision ?? 2, signed: col.signed });
  if (col.unit === "pp") return fmtPp(val, col.precision ?? 2);
  if (col.unit === "mo") return `${Math.round(val)}`;
  if (col.unit === "d") return `${Math.round(val)} d`;
  if (col.unit === "yrs") return `${val.toFixed(col.precision ?? 1)} yrs`;
  return fmtNum(val, col.precision ?? 2);
}

export function renderTypedCell(col, typed, esc) {
  if (!typed || typed.value === null || typed.value === undefined) {
    const why = explainReason(typed?.reason || "not_disclosed", typed?.detail || null);
    return `<span class="na-cell" tabindex="0" data-tip="${esc(why)}" aria-label="${esc(why)}">—</span>`;
  }
  const text = fmtColumnValue(col, typed.value);
  const isNeg = typeof typed.value === "number" && typed.signed && typed.value < 0;
  return isNeg ? `<span class="neg-val">${esc(text)}</span>` : esc(text);
}

export function shortenName(name, maxLen = 28) {
  const s = String(name || "").trim();
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen - 1).trimEnd() + "…";
}

export function escapeHtml(value) {
  if (value === null || value === undefined) return "";
  return String(value).replace(/[&<>"']/g, (ch) => (
    ch === "&" ? "&amp;" :
    ch === "<" ? "&lt;" :
    ch === ">" ? "&gt;" :
    ch === '"' ? "&quot;" : "&#39;"
  ));
}

export function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) return "—";
  if (bytes >= 1048576) return `${(bytes / 1048576).toFixed(2)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}
