/* UTC calendar date arithmetic, completed-month axis checks, and horizon resolution. */

export const MS_PER_DAY = 86400000;
export const MONTH_SHORT = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"
];

export function isValidIsoDate(iso) {
  if (typeof iso !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return false;
  const [y, m, d] = iso.split("-").map(Number);
  if (m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

export function isValidMonthIso(ym) {
  if (typeof ym !== "string" || !/^\d{4}-\d{2}$/.test(ym)) return false;
  const [y, m] = ym.split("-").map(Number);
  return y >= 1990 && y <= 2100 && m >= 1 && m <= 12;
}

export function parseIsoDateUtc(iso) {
  if (!iso || typeof iso !== "string") return NaN;
  const parts = iso.split("-");
  const y = parseInt(parts[0], 10);
  const m = parseInt(parts[1], 10) - 1;
  const d = parseInt(parts[2] || "1", 10);
  return Date.UTC(y, m, d);
}

export function daysBetweenUtc(startIso, endIso) {
  const s = parseIsoDateUtc(startIso);
  const e = parseIsoDateUtc(endIso);
  if (!Number.isFinite(s) || !Number.isFinite(e)) return NaN;
  return Math.round((e - s) / MS_PER_DAY);
}

export function nextMonthIso(ym) {
  const [y, m] = ym.split("-").map(Number);
  if (m === 12) return `${y + 1}-01`;
  return `${y}-${String(m + 1).padStart(2, "0")}`;
}

export function monthDiff(startYm, endYm) {
  const [y1, m1] = startYm.split("-").map(Number);
  const [y2, m2] = endYm.split("-").map(Number);
  return (y2 - y1) * 12 + (m2 - m1);
}

export function lastDayOfMonthIso(ym) {
  const [y, m] = ym.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m, 0));
  return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}-${String(dt.getUTCDate()).padStart(2, "0")}`;
}

/**
 * Date-only display formatter avoiding timezone shifts (e.g. "23 Dec 2026").
 */
export function formatDateShort(iso) {
  if (!iso || !isValidIsoDate(iso)) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTH_SHORT[m - 1]} ${y}`;
}

/**
 * Month label formatter (e.g. "Nov 2026").
 */
export function formatMonthShort(ym) {
  if (!ym || !isValidMonthIso(ym)) return "—";
  const [y, m] = ym.split("-").map(Number);
  return `${MONTH_SHORT[m - 1]} ${y}`;
}

export function formatMonthSpanShort(startYm, endYm) {
  return `${formatMonthShort(startYm)} – ${formatMonthShort(endYm)}`;
}

export function formatDurationMonths(n) {
  if (n === null || n === undefined || !Number.isFinite(n)) return "—";
  const rounded = Math.max(0, Math.round(n));
  if (rounded === 0) return "0 mo";
  const yrs = Math.floor(rounded / 12);
  const mos = rounded % 12;
  if (yrs > 0 && mos > 0) return `${yrs}y ${mos}m`;
  if (yrs > 0) return `${yrs}y`;
  return `${mos} mo`;
}

export function validateMonthMeta(meta) {
  if (!meta || typeof meta !== "object") throw new Error("nav_monthly_meta.json missing");
  const { months, month_end_dates: endDates, rf_annual_pct: rf, num_shards: numShards } = meta;
  if (!Array.isArray(months) || !months.length) throw new Error("meta.months must be non-empty");
  if (!Array.isArray(endDates) || endDates.length !== months.length) {
    throw new Error("meta.month_end_dates length mismatch");
  }
  if (!Array.isArray(rf) || rf.length !== months.length) {
    throw new Error("meta.rf_annual_pct length mismatch");
  }
  if (!Number.isInteger(numShards) || numShards <= 0) {
    throw new Error(`Invalid meta.num_shards: ${numShards}`);
  }
  for (let i = 0; i < months.length; i++) {
    if (!isValidMonthIso(months[i])) throw new Error(`Invalid month at ${i}: ${months[i]}`);
    if (!isValidIsoDate(endDates[i])) throw new Error(`Invalid month_end_date at ${i}: ${endDates[i]}`);
    if (i > 0 && months[i] !== nextMonthIso(months[i - 1])) {
      throw new Error(`Non-consecutive months at ${i}: ${months[i - 1]} -> ${months[i]}`);
    }
  }
  return true;
}

export function resolveEndIndex(meta, endMonthOpt) {
  const maxIdx = meta.months.length - 1;
  if (!endMonthOpt) return maxIdx;
  const idx = meta.months.indexOf(endMonthOpt);
  return idx >= 0 ? idx : maxIdx;
}

export const HORIZON_KEYS = ["1y", "3y", "5y", "7y", "10y", "15y", "20y"];
export const HORIZON_MONTHS = {
  "1y": 12,
  "3y": 36,
  "5y": 60,
  "7y": 84,
  "10y": 120,
  "15y": 180,
  "20y": 240
};

export function rangeMonthsFromKey(key) {
  const low = String(key || "").toLowerCase();
  return HORIZON_MONTHS[low] ?? null;
}

/**
 * Resolve [startIdx, endIdx] for a fixed horizon or custom YYYY-MM bounds on completed axis.
 * Does NOT silently shorten when start < 0; returns outOfAxis: true so callers report the gap.
 */
export function resolveRangeIndices(meta, rangeKey, endIdx, customFrom, customTo) {
  const E = Number.isInteger(endIdx) ? endIdx : meta.months.length - 1;
  const low = String(rangeKey || "5y").toLowerCase();
  if (low === "custom") {
    const s = meta.months.indexOf(customFrom);
    const e = meta.months.indexOf(customTo);
    if (s < 0 || e < 0 || s >= e) {
      return { valid: false, reason: "invalid_input", startIdx: null, endIdx: null };
    }
    return { valid: true, startIdx: s, endIdx: e, months: e - s, key: "custom" };
  }
  const win = HORIZON_MONTHS[low];
  if (win) {
    const s = E - win;
    if (s < 0) {
      return {
        valid: false,
        reason: "short_history",
        detail: `Axis begins ${meta.months[0]}`,
        startIdx: s,
        endIdx: E,
        months: win,
        key: low
      };
    }
    return { valid: true, startIdx: s, endIdx: E, months: win, key: low };
  }
  return { valid: false, reason: "invalid_input", startIdx: null, endIdx: E, key: low };
}

/**
 * Build calendar-year ranges from preceding Dec to target Dec (or partial current year to endIdx).
 */
export function buildCalendarYearPeriods(months, endIdx = months.length - 1) {
  const monthToIdx = new Map();
  for (let i = 0; i <= endIdx; i++) monthToIdx.set(months[i], i);
  const firstYear = Number(months[0].slice(0, 4));
  const endMonth = months[endIdx];
  const lastYear = Number(endMonth.slice(0, 4));
  const endMonNum = Number(endMonth.slice(5, 7));

  const out = [];
  for (let yr = firstYear + 1; yr <= lastYear; yr++) {
    const prevDec = `${yr - 1}-12`;
    const isPartial = yr === lastYear && endMonNum < 12;
    const endTarget = isPartial ? endMonth : `${yr}-12`;
    const sIdx = monthToIdx.get(prevDec);
    const eIdx = monthToIdx.get(endTarget);
    if (sIdx === undefined || eIdx === undefined || eIdx <= sIdx) continue;
    out.push({
      key: isPartial ? `${yr}ytd` : String(yr),
      year: yr,
      label: isPartial ? `${yr} (Jan–${MONTH_SHORT[endMonNum - 1]})` : String(yr),
      shortLabel: isPartial ? `${yr} YTD` : String(yr),
      startMonth: prevDec,
      endMonth: endTarget,
      startIdx: sIdx,
      endIdx: eIdx,
      isPartial
    });
  }
  return out;
}
