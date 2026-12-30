/* Private browser-only preferences, theme manager, bookmarks, recent funds, saved views, and legacy migration. */

export const THEMES = [
  { id: "atlas", label: "Atlas", color: "#2854cd" },
  { id: "grove", label: "Grove", color: "#286951" },
  { id: "iris", label: "Iris", color: "#5750bd" },
  { id: "rose", label: "Rose", color: "#9f3959" },
  { id: "copper", label: "Copper", color: "#a44837" }
];

const VALID_THEME_IDS = new Set(THEMES.map((t) => t.id));
const memFallback = new Map();
let storageWarning = false;

export function hasStorageWarning() {
  return storageWarning;
}

export function readPref(key, fallback) {
  const fullKey = `mfindex.v1.${key}`;
  try {
    const raw = window.localStorage.getItem(fullKey);
    if (raw === null) return fallback;
    return JSON.parse(raw);
  } catch {
    storageWarning = true;
    return memFallback.has(fullKey) ? memFallback.get(fullKey) : fallback;
  }
}

export function writePref(key, value) {
  const fullKey = `mfindex.v1.${key}`;
  memFallback.set(fullKey, value);
  try {
    window.localStorage.setItem(fullKey, JSON.stringify(value));
    return true;
  } catch {
    storageWarning = true;
    return false;
  }
}

export function removePref(key) {
  const fullKey = `mfindex.v1.${key}`;
  memFallback.delete(fullKey);
  try {
    window.localStorage.removeItem(fullKey);
    return true;
  } catch {
    storageWarning = true;
    return false;
  }
}

export function getTheme() {
  const raw = readPref("theme", "atlas");
  return VALID_THEME_IDS.has(raw) ? raw : "atlas";
}

export function applyTheme(themeId) {
  const safe = VALID_THEME_IDS.has(themeId) ? themeId : "atlas";
  document.documentElement.setAttribute("data-theme", safe);
  return safe;
}

export function setTheme(themeId) {
  const safe = applyTheme(themeId);
  const ok = writePref("theme", safe);
  window.dispatchEvent(new CustomEvent("mfindex:theme-change", { detail: { theme: safe } }));
  return ok;
}

export function getDensity() {
  const d = readPref("density", "comfortable");
  return d === "compact" ? "compact" : "comfortable";
}

export function setDensity(d) {
  const safe = d === "compact" ? "compact" : "comfortable";
  return writePref("density", safe);
}

/* Bookmarks (private, kept inside Fund/Screener) */
export function getBookmarks() {
  const arr = readPref("bookmarks", []);
  return new Set(Array.isArray(arr) ? arr.filter((x) => typeof x === "string" && /^\d+$/.test(x)) : []);
}

export function toggleBookmark(code) {
  const set = getBookmarks();
  const c = String(code);
  const added = !set.has(c);
  if (added) set.add(c);
  else set.delete(c);
  const ok = writePref("bookmarks", Array.from(set));
  return { added, ok, count: set.size };
}

/* Recent viewed funds */
export function getRecentFunds() {
  const arr = readPref("recent", []);
  return Array.isArray(arr) ? arr.slice(0, 8) : [];
}

export function recordRecentFund(fund) {
  if (!fund || !fund.code) return;
  const cur = getRecentFunds().filter((x) => x.code !== fund.code);
  cur.unshift({
    code: fund.code,
    name: fund.name,
    plan: fund.plan,
    opt: fund.opt,
    cat: fund.cat,
    ts: new Date().toISOString().slice(0, 10)
  });
  writePref("recent", cur.slice(0, 8));
}

/* Saved Screener views (unlimited; bounded only by browser localStorage quota) */
export function getScreenerViews() {
  const arr = readPref("screenerViews", []);
  return Array.isArray(arr) ? arr : [];
}
export function saveScreenerViews(views) {
  return writePref("screenerViews", Array.isArray(views) ? views : []);
}

/* Custom Column Views (unlimited, scoped to "screener" | "compare" | "lab") */
export function getColumnViews(scope = "screener") {
  const all = readPref("columnViews", {});
  const arr = all && typeof all === "object" ? all[scope] : [];
  return Array.isArray(arr) ? arr : [];
}
export function saveColumnViews(scope, views) {
  const prev = readPref("columnViews", {});
  const next = prev && typeof prev === "object" ? { ...prev } : {};
  next[scope] = Array.isArray(views) ? views : [];
  return writePref("columnViews", next);
}

/* Last active comparison auto-restore */
export function getLastCompare() {
  const v = readPref("lastCompare", null);
  return v && Array.isArray(v.codes) && v.codes.length ? v : null;
}
export function saveLastCompare(payload) {
  if (!payload || !Array.isArray(payload.codes) || !payload.codes.length) {
    return removePref("lastCompare");
  }
  return writePref("lastCompare", {
    codes: payload.codes.slice(0, 5),
    mode: payload.mode || "lumpsum",
    amount: payload.amount || 100000,
    monthly: payload.monthly || 10000,
    step: payload.step ?? 10,
    range: payload.range || "5y",
    from: payload.from || "",
    to: payload.to || "",
    ref: payload.ref || "nifty50_spliced",
    ts: new Date().toISOString().slice(0, 10)
  });
}

/* Saved Comparisons (unlimited) */
export function getSavedComparisons() {
  const arr = readPref("comparisons", []);
  return Array.isArray(arr) ? arr : [];
}
export function saveSavedComparisons(list) {
  return writePref("comparisons", Array.isArray(list) ? list : []);
}

/* Portable JSON backup of all local mfindex.v1.* preferences & workspaces */
const EXPORT_KEYS = [
  "theme", "density", "bookmarks", "recent", "screenerViews", "columnViews",
  "comparisons", "lastCompare", "labWorkspace", "filterPanel", "labPanel", "legacyPortfolios"
];

export function exportAllLocalData() {
  const data = {};
  for (const k of EXPORT_KEYS) {
    const val = readPref(k, undefined);
    if (val !== undefined) data[k] = val;
  }
  return {
    app: "MFIndex",
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    data
  };
}

export function importAllLocalData(payload) {
  if (!payload || typeof payload !== "object" || payload.app !== "MFIndex" || !payload.data || typeof payload.data !== "object") {
    return { ok: false, error: "File is not a valid MFIndex local backup JSON." };
  }
  const allowed = new Set(EXPORT_KEYS);
  let restored = 0;
  for (const [k, v] of Object.entries(payload.data)) {
    if (!allowed.has(k)) continue;
    if (k === "theme" && !VALID_THEME_IDS.has(v)) continue;
    if (k === "bookmarks" && !Array.isArray(v)) continue;
    if (k === "screenerViews" && !Array.isArray(v)) continue;
    if (k === "comparisons" && !Array.isArray(v)) continue;
    if (k === "columnViews" && (typeof v !== "object" || v === null)) continue;
    if (k === "labWorkspace" && (typeof v !== "object" || v === null || !Array.isArray(v.order))) continue;
    writePref(k, v);
    restored++;
  }
  if (payload.data.theme && VALID_THEME_IDS.has(payload.data.theme)) {
    applyTheme(payload.data.theme);
    window.dispatchEvent(new CustomEvent("mfindex:theme-change", { detail: { theme: payload.data.theme } }));
  }
  return { ok: true, restored };
}

/* One-shot transfer queue (Compare/Screener/Fund -> Lab) using sessionStorage so reload never duplicates */
const TRANSFER_KEY = "mfindex.v1.pendingTransfer";
export function stageLabTransfer(payload) {
  try {
    window.sessionStorage.setItem(TRANSFER_KEY, JSON.stringify({
      ...payload,
      createdAt: Date.now()
    }));
    return true;
  } catch {
    return false;
  }
}

export function peekLabTransfer() {
  try {
    const raw = window.sessionStorage.getItem(TRANSFER_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw);
    if (!obj || !Array.isArray(obj.codes) || !obj.codes.length) return null;
    return obj;
  } catch {
    return null;
  }
}

export function consumeLabTransfer() {
  const obj = peekLabTransfer();
  try {
    window.sessionStorage.removeItem(TRANSFER_KEY);
  } catch {
    // ignore
  }
  return obj;
}

/* Legacy MF Compass migration (reads old keys once, leaves originals intact) */
export function runLegacyMigrationOnce() {
  if (readPref("legacyMigrated", false)) return null;
  let importedBookmarks = 0;
  let importedPortfolios = 0;
  try {
    const oldWatch = window.localStorage.getItem("mf_compass_v1_watchlist");
    if (oldWatch) {
      const parsed = JSON.parse(oldWatch);
      if (Array.isArray(parsed)) {
        const bm = getBookmarks();
        for (const c of parsed) {
          if (typeof c === "string" && /^\d{3,10}$/.test(c)) {
            if (!bm.has(c)) { bm.add(c); importedBookmarks++; }
          }
        }
        writePref("bookmarks", Array.from(bm));
      }
    }
    const oldPorts = window.localStorage.getItem("mf_compass_v1_saved_portfolios");
    if (oldPorts) {
      const parsed = JSON.parse(oldPorts);
      if (Array.isArray(parsed) && parsed.length) {
        const valid = [];
        for (const row of parsed) {
          if (!row || !Array.isArray(row.portfolios)) continue;
          valid.push({
            id: `legacy_${importedPortfolios++}`,
            label: String(row.label || "Legacy Snapshot").slice(0, 60),
            ts: String(row.ts || ""),
            legacy: true,
            portfolios: row.portfolios
          });
        }
        if (valid.length) {
          writePref("legacyPortfolios", valid.slice(0, 20));
        }
      }
    }
  } catch {
    // Ignore storage access errors
  }
  writePref("legacyMigrated", true);
  return { importedBookmarks, importedPortfolios };
}
