/* Screener controller (D2 + Atlas C2): two-way visual filters & DSL, lazy metric families,
 * multi-key sort (null last), column registry, cross-page selection, inline chart expansion,
 * saved views, CSV export, mobile filter sheet, and full URL state sync.
 */

import { mountShell, updateFooterAndPin, showToast, renderFatalLoadError } from "../ui/shell.mjs";
import { confirmDialog } from "../ui/dialog.mjs";
import { renderLineChart } from "../ui/chart.mjs";
import { renderColumnPicker } from "../ui/column-picker.mjs";
import { loadCore, loadCoverage, loadFamily, loadSeries, loadDetails, getPinnedReleaseFromUrl } from "../data_client.js";
import {
  buildColumnRegistry, rollingColumns, COLUMN_TABS, MORE_SUBGROUPS, getDefaultColumnsForTab, collectDepsForColumns
} from "../domain/columns.mjs";
import {
  RISK_LEVELS, THEME_DEFS, TREE_GROUPS, cleanAmcName
} from "../domain/taxonomy.mjs";
import {
  createDefaultAst, parseQuery, serializeQuery, canonicalizeAst, evaluateAst,
  collectAstDeps, legacyPresetToAst, QUERY_FIELDS, SCOPE_DEFAULTS
} from "../domain/query.mjs";
import { selectField, sortFunds } from "../domain/metrics.mjs";
import { isPerformanceEligible, inspectSeries, checkContinuousWindow, explainReason } from "../domain/eligibility.mjs";
import { allowsDefaultEquityReference } from "../domain/cohorts.mjs";
import { buildAlignedReferenceSeries } from "../domain/simulate.mjs";
import { formatDateShort, formatMonthShort } from "../domain/dates.mjs";
import { escapeHtml, renderTypedCell, fmtPct, fmtInr, fmtNav, fmtCrore } from "../ui/formats.mjs";
import {
  getBookmarks, getScreenerViews, saveScreenerViews, getColumnViews, getDensity, setDensity, stageLabTransfer
} from "../state/prefs.mjs";

const F = window.MF_FINANCE;
const pinnedRelease = getPinnedReleaseFromUrl();
const pinSuffix = pinnedRelease ? `&release=${encodeURIComponent(pinnedRelease)}` : "";
const pinFirst = pinnedRelease ? `?release=${encodeURIComponent(pinnedRelease)}` : "";

mountShell({ activePage: "screener", title: "Mutual fund screener", pinnedReleaseId: pinnedRelease });

let core = null;
let coverage = null;
let registry = null;
const families = {};
const familyPromises = {};

let state = {
  ast: createDefaultAst(),
  dslDraft: "",
  dslDirty: false,
  dslErrors: [],
  tab: "overview",
  moreSub: "calendar",
  customCols: null, // null -> use tab defaults
  sort: [{ field: "name", dir: "asc" }],
  page: 1,
  size: 50,
  openCode: null,
  selected: new Set(),
  density: getDensity(),
  filterSearch: "",
  amcSearch: "",
  expandedGroups: new Set(["plan", "fundtype", "musthaves"]),
  expandedTreeGroups: new Set(["equity"]),
  perfPeriod: "5y",
  perfMode: "lumpsum", // lumpsum | sip
  countPre2013: false,
  activeColViewId: null,
  savedExpandedBeforeSearch: null,
  addRuleOpen: false,
  queryOpen: false,
  sortOpen: false,
  colsOpen: false,
  columnSearch: "",
  helpOpen: false,
  lastFiltered: [],
  lastSorted: [],
  reqSeq: 0,
  activePresetLabel: null
};

function getVisibleColumnIds() {
  if (state.customCols && state.customCols.length) return state.customCols;
  return getDefaultColumnsForTab(registry, state.tab, state.moreSub);
}

function getEffectiveColumnIds() {
  const raw = getVisibleColumnIds();
  if (!state.countPre2013 || !families.taxonomy) return raw;
  const swap = { monthly5y: "spliced5y", monthly10y: "spliced10y", monthly15y: "spliced15y", monthly20y: "spliced20y" };
  return raw.map((id) => swap[id] || id);
}

function selectedHistoryRange() {
  const full = state.ast.clauses.some(c => c.field === "has" && !c.negated && c.values.includes("monthly20y"));
  return full ? "&range=20y" : "";
}

function getCtx() {
  return {
    meta: core?.meta,
    coverage,
    families,
    bookmarks: getBookmarks()
  };
}

async function ensureFamilies(depList) {
  const needed = Array.from(new Set(depList.filter((d) => d && d !== "coverage" && !families[d])));
  if (!needed.length) return;
  await Promise.all(needed.map(async (famId) => {
    if (!familyPromises[famId]) {
      familyPromises[famId] = loadFamily(famId)
        .then((data) => { families[famId] = data; return data; })
        .catch((err) => {
          delete familyPromises[famId];
          showToast(`Could not load "${famId}" metric pack: ${err.message}`, { error: true });
        });
    }
    return familyPromises[famId];
  }));
}

function collectAllDeps() {
  const colDeps = collectDepsForColumns(registry, getEffectiveColumnIds());
  const sortDeps = collectDepsForColumns(registry, state.sort.map((s) => s.field));
  const astDeps = collectAstDeps(state.ast);
  return Array.from(new Set([...colDeps, ...sortDeps, ...astDeps, "taxonomy", "consistency"]));
}

function parseUrl() {
  const sp = new URLSearchParams(window.location.search);
  const preset = sp.get("preset");
  const qRaw = sp.get("q");
  if (qRaw) {
    const p = parseQuery(qRaw);
    if (p.ok) state.ast = p.ast;
    else {
      state.dslDraft = qRaw;
      state.dslErrors = p.errors;
      state.queryOpen = true;
    }
  } else if (preset) {
    const mapped = legacyPresetToAst(preset);
    state.ast = mapped.ast;
    state.activePresetLabel = mapped.label;
  }
  const tab = sp.get("tab");
  if (tab && COLUMN_TABS.some((t) => t.id === tab)) state.tab = tab;
  const sub = sp.get("sub");
  if (sub && MORE_SUBGROUPS.some((s) => s.id === sub)) state.moreSub = sub;
  const colsRaw = sp.get("cols");
  if (colsRaw) {
    const parsed = colsRaw.split(",").map((s) => s.trim()).filter((id) => registry.byId[id]);
    if (parsed.length) state.customCols = parsed;
  }
  const sortRaw = sp.get("sort");
  if (sortRaw) {
    const list = [];
    for (const part of sortRaw.split(",")) {
      const [field, dir] = part.split(":");
      if (field && (field === "name" || registry.byId[field])) {
        list.push({ field, dir: dir === "desc" ? "desc" : "asc" });
      }
    }
    if (list.length) state.sort = list.slice(0, 2);
  }
  const pg = parseInt(sp.get("page") || "1", 10);
  if (Number.isInteger(pg) && pg >= 1) state.page = pg;
  const sz = parseInt(sp.get("size") || "50", 10);
  if ([25, 50, 100].includes(sz)) state.size = sz;
  const open = sp.get("open");
  if (open && core.validCodes.has(open)) state.openCode = open;
  state.dslDraft = state.dslErrors.length ? state.dslDraft : serializeQuery(state.ast);
}

function syncUrl() {
  const u = new URL(window.location.href);
  u.search = "";
  const ser = serializeQuery(state.ast);
  const defSer = serializeQuery(createDefaultAst());
  if (ser !== defSer) u.searchParams.set("q", ser);
  if (state.tab !== "overview") u.searchParams.set("tab", state.tab);
  if (state.tab === "more" && state.moreSub !== "calendar") u.searchParams.set("sub", state.moreSub);
  if (state.customCols && state.customCols.length) u.searchParams.set("cols", state.customCols.join(","));
  if (!(state.sort.length === 1 && state.sort[0].field === "name" && state.sort[0].dir === "asc")) {
    u.searchParams.set("sort", state.sort.map((s) => `${s.field}:${s.dir}`).join(","));
  }
  if (state.page > 1) u.searchParams.set("page", String(state.page));
  if (state.size !== 50) u.searchParams.set("size", String(state.size));
  if (state.openCode) u.searchParams.set("open", state.openCode);
  if (pinnedRelease) u.searchParams.set("release", pinnedRelease);
  window.history.replaceState({}, "", u.toString());
}

function describeScope(scope) {
  const parts = [];
  if (scope.plan === "any") parts.push("All plans");
  else parts.push(scope.plan === "direct" ? "Direct" : (scope.plan === "regular" ? "Regular" : scope.plan));
  if (scope.option === "any") parts.push("All options");
  else parts.push(scope.option === "growth" ? "Growth" : scope.option.toUpperCase());
  if (scope.status === "any") parts.push("All statuses");
  else if (scope.status !== "active") parts.push(scope.status);
  if (scope.seg === "any" || scope.anom === "any") parts.push("incl. flagged");
  return parts.join(" · ");
}

function setScopeField(field, val) {
  state.ast = canonicalizeAst({ ...state.ast, scope: { ...state.ast.scope, [field]: val } });
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  state.dslErrors = [];
  refresh();
}

function togglePositiveClauseValue(field, val) {
  const next = state.ast.clauses.map((c) => ({ ...c, values: c.values ? c.values.slice() : undefined }));
  const existing = next.find((c) => c.field === field && !c.negated && Array.isArray(c.values));
  if (existing) {
    const idx = existing.values.indexOf(val);
    if (idx >= 0) {
      existing.values.splice(idx, 1);
      if (!existing.values.length) next.splice(next.indexOf(existing), 1);
    } else {
      existing.values.push(val);
    }
  } else {
    next.push({ field, op: ":", negated: false, values: [val] });
  }
  state.ast = canonicalizeAst({ ...state.ast, clauses: next });
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  refresh();
}

function setNumericBound(field, op, rawVal) {
  const next = state.ast.clauses.filter((c) => !(c.field === field && c.op === op && !c.negated));
  const trimmed = String(rawVal ?? "").trim();
  if (trimmed !== "") {
    const num = Number(trimmed);
    if (Number.isFinite(num)) {
      next.push({ field, op, negated: false, value: num });
    }
  }
  state.ast = canonicalizeAst({ ...state.ast, clauses: next });
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  refresh();
}

function getNumericBound(field, op) {
  const c = state.ast.clauses.find((x) => x.field === field && x.op === op && !x.negated);
  return c ? String(c.value) : "";
}

function getPositiveSet(field) {
  const c = state.ast.clauses.find((x) => x.field === field && !x.negated && Array.isArray(x.values));
  return new Set(c ? c.values : []);
}

function getExcludedSet(field) {
  const c = state.ast.clauses.find((x) => x.field === field && x.negated && Array.isArray(x.values));
  return new Set(c ? c.values : []);
}

function resetFiltersToDefault() {
  state.ast = createDefaultAst();
  state.activePresetLabel = null;
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  state.dslErrors = [];
  refresh();
}

function clearToAllIndexed() {
  state.ast = { scope: { plan: "any", option: "any", status: "any", seg: "any", anom: "any" }, clauses: [] };
  state.activePresetLabel = null;
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  state.dslErrors = [];
  refresh();
}

function setTriStateTag(tagId, nextState) {
  // nextState: "off" | "include" | "exclude"
  const next = state.ast.clauses.filter((c) => !(c.field === "tag" && Array.isArray(c.values) && c.values.length === 1 && c.values[0] === tagId));
  // Also handle combined include/exclude tag arrays cleanly
  const cleaned = [];
  for (const c of next) {
    if (c.field === "tag" && Array.isArray(c.values)) {
      const rem = c.values.filter((v) => v !== tagId);
      if (rem.length) cleaned.push({ ...c, values: rem });
    } else {
      cleaned.push(c);
    }
  }
  if (nextState === "include") {
    cleaned.push({ field: "tag", op: ":", negated: false, values: [tagId] });
  } else if (nextState === "exclude") {
    cleaned.push({ field: "tag", op: ":", negated: true, values: [tagId] });
  }
  state.ast = canonicalizeAst({ ...state.ast, clauses: cleaned });
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  refresh();
}

function getTagState(tagId) {
  for (const c of state.ast.clauses) {
    if (c.field === "tag" && Array.isArray(c.values) && c.values.includes(tagId)) {
      return c.negated ? "exclude" : "include";
    }
  }
  return "off";
}

function setClauseValues(field, valuesArr, negated = false) {
  const next = state.ast.clauses.filter((c) => !(c.field === field && Boolean(c.negated) === negated));
  if (valuesArr.length) next.push({ field, op: ":", negated, values: valuesArr });
  state.ast = canonicalizeAst({ ...state.ast, clauses: next });
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  refresh();
}

function setBoolClause(field, boolVal) {
  const next = state.ast.clauses.filter((c) => c.field !== field);
  if (boolVal === true || boolVal === false) {
    next.push({ field, op: ":", negated: false, value: String(boolVal) });
  }
  state.ast = canonicalizeAst({ ...state.ast, clauses: next });
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  refresh();
}

function clearFundTypeFilters() {
  const drop = new Set(["treeGroup", "treeCat", "isIndex", "isLocked", "trackedIndex", "category", "group"]);
  const next = state.ast.clauses.filter((c) => !drop.has(c.field));
  state.ast = canonicalizeAst({ ...state.ast, clauses: next });
  state.page = 1;
  state.dslDraft = serializeQuery(state.ast);
  state.dslDirty = false;
  refresh();
}

function buildFilterRailHtml(targetPrefix) {
  const ctx = getCtx();
  const hasTax = Boolean(families.taxonomy);
  const qSearch = state.filterSearch.trim().toLowerCase();
  const scope = state.ast.scope;

  // Canonical Fund Type tree built dynamically from current scope (excluding treeCat/treeGroup own filters)
  const treeBase = evaluateAst(core.funds, state.ast, ctx, selectField, "treeCat");
  const grpCats = new Map(); // grpId -> Map<catLabel, count>
  const grpTotals = new Map();
  for (const g of TREE_GROUPS) { grpCats.set(g.id, new Map()); grpTotals.set(g.id, 0); }
  let indexCount = 0;
  let unclassifiedRisk = 0;
  const riskCounts = new Map();
  const tagCounts = new Map();

  for (const f of treeBase) {
    const tg = hasTax ? selectField(f, "treeGroup", ctx, false) : null;
    const tc = hasTax ? selectField(f, "treeCat", ctx, false) : null;
    if (tg && tc && grpCats.has(tg)) {
      grpTotals.set(tg, (grpTotals.get(tg) || 0) + 1);
      const cm = grpCats.get(tg);
      cm.set(tc, (cm.get(tc) || 0) + 1);
    }
    if (hasTax && Number(selectField(f, "isIndex", ctx, false)) === 1) indexCount++;
  }

  // Risk & Theme counts over non-self-filtered sets
  const riskBase = evaluateAst(core.funds, state.ast, ctx, selectField, "riskLevel");
  for (const f of riskBase) {
    const rl = hasTax ? selectField(f, "riskLevel", ctx, false) : null;
    if (!rl) unclassifiedRisk++;
    else riskCounts.set(rl, (riskCounts.get(rl) || 0) + 1);
  }
  const tagBase = evaluateAst(core.funds, state.ast, ctx, selectField, "tag");
  for (const f of tagBase) {
    const rawTags = hasTax ? selectField(f, "tags", ctx, false) : null;
    if (rawTags && typeof rawTags === "string") {
      for (const t of rawTags.split(",")) tagCounts.set(t, (tagCounts.get(t) || 0) + 1);
    }
  }

  const selTreeCats = getPositiveSet("treeCat");
  const selTreeGrps = getPositiveSet("treeGroup");
  const selRisks = getPositiveSet("riskLevel");
  const riskSelIndices = selRisks.size
    ? RISK_LEVELS.map((l, i) => selRisks.has(l) ? i : -1).filter((i) => i >= 0)
    : [];
  const riskMinIdx = riskSelIndices.length ? Math.min(...riskSelIndices) : 0;
  const riskMaxIdx = riskSelIndices.length ? Math.max(...riskSelIndices) : RISK_LEVELS.length - 1;
  const riskActive = riskSelIndices.length > 0 && !(riskMinIdx === 0 && riskMaxIdx === RISK_LEVELS.length - 1);
  const riskRangeLbl = !riskActive
    ? "Any (Low → Very High)"
    : (riskMinIdx === riskMaxIdx ? RISK_LEVELS[riskMinIdx] : `${RISK_LEVELS[riskMinIdx]} → ${RISK_LEVELS[riskMaxIdx]}`);
  const riskFillLeft = (riskMinIdx / (RISK_LEVELS.length - 1)) * 100;
  const riskFillWidth = ((riskMaxIdx - riskMinIdx) / (RISK_LEVELS.length - 1)) * 100;

  const terMinRaw = getNumericBound("ter", ">=");
  const terMaxRaw = getNumericBound("ter", "<=");
  const terActive = terMinRaw !== "" || terMaxRaw !== "";
  const terSliderMin = terMinRaw !== "" ? Math.max(0, Math.min(3, Number(terMinRaw))) : 0;
  const terSliderMax = terMaxRaw !== "" ? Math.max(0, Math.min(3, Number(terMaxRaw))) : 3;
  const terFillLeft = (terSliderMin / 3) * 100;
  const terFillWidth = Math.max(0, ((terSliderMax - terSliderMin) / 3) * 100);

  const aumVal = getNumericBound("aum", ">=");
  const histVal = getNumericBound("history", ">=");
  const aumActive = aumVal !== "";
  const histActive = histVal !== "";
  const isIndexClause = state.ast.clauses.find((c) => c.field === "isIndex");
  const isLockedClause = state.ast.clauses.find((c) => c.field === "isLocked");
  const trackedIdxClause = state.ast.clauses.find((c) => c.field === "trackedIndex" && !c.negated);
  const showIndexSearch = (isIndexClause && isIndexClause.value === "true")
    || Array.from(selTreeCats).some((c) => /index funds/i.test(c));

  const amcBase = evaluateAst(core.funds, state.ast, ctx, selectField, "amc");
  const amcCounts = new Map();
  for (const f of amcBase) amcCounts.set(f.amc, (amcCounts.get(f.amc) || 0) + 1);
  const selAmcs = getPositiveSet("amc");
  const exclAmcs = getExcludedSet("amc");
  const amcQ = state.amcSearch.trim().toLowerCase();
  const allAmcs = Array.from(new Set([...core.dicts.amc, ...selAmcs, ...exclAmcs])).sort((a, b) => {
    const as = selAmcs.has(a) || exclAmcs.has(a) ? 0 : 1, bs = selAmcs.has(b) || exclAmcs.has(b) ? 0 : 1;
    if (as !== bs) return as - bs;
    return cleanAmcName(a).localeCompare(cleanAmcName(b));
  });

  const isGroupMatch = (keys) => !qSearch || keys.some((k) => k.toLowerCase().includes(qSearch));
  const isExpanded = (id, keys) => qSearch ? isGroupMatch(keys) : state.expandedGroups.has(id);

  // Performance unified threshold fields
  const pPer = state.perfPeriod;
  const pRetField = state.perfMode === "sip" ? `sip${pPer}` : (state.countPre2013 && ["5y", "10y", "15y", "20y"].includes(pPer) ? `spliced${pPer}` : `monthly${pPer}`);
  const pBeatCatField = `beatCat${pPer}`;
  const pBeatBenField = `beatBench${pPer}`;
  const pTopHalfField = `topHalf${pPer}`;

  const allTreeCatLabels = [];
  const treeCatNamesByGroup = {};
  for (const [gId, cm] of grpCats.entries()) {
    const names = Array.from(cm.keys());
    treeCatNamesByGroup[gId] = names;
    for (const k of names) allTreeCatLabels.push(k);
  }
  state.lastTreeCatsByGroup = treeCatNamesByGroup;

  const fundTypeBody = hasTax ? `
    <div class="tree-shortcuts" role="group" aria-label="Fund type shortcuts">
      <button type="button" class="btn btn-sm${!selTreeCats.size && !selTreeGrps.size && !isIndexClause && !isLockedClause ? " btn-soft" : ""}" data-tree-short="all">Everything</button>
      <button type="button" class="btn btn-sm${isIndexClause?.value === "false" ? " btn-soft" : ""}" data-tree-short="active">Active only</button>
      <button type="button" class="btn btn-sm${isIndexClause?.value === "true" ? " btn-soft" : ""}" data-tree-short="index">Index only (${indexCount})</button>
      <button type="button" class="btn btn-sm${isLockedClause?.value === "false" ? " btn-soft" : ""}" data-tree-short="nolock">No lock-in</button>
      <button type="button" class="btn btn-sm btn-ghost" data-tree-short="clear">Clear</button>
    </div>
    ${showIndexSearch ? `
      <div style="margin-bottom:8px;">
        <label class="subtle" style="font-size:11.5px;display:block;margin-bottom:3px;" for="${targetPrefix}TrackedIdx">Tracks which index?</label>
        <input type="search" class="input" id="${targetPrefix}TrackedIdx" data-tracked-idx placeholder="e.g. Nifty 50, Midcap 150, Momentum" value="${escapeHtml(trackedIdxClause?.values?.[0] || "")}" style="width:100%;height:31px;font-size:12.5px;" />
      </div>
    ` : ""}
    ${TREE_GROUPS.map((g) => {
      const cm = grpCats.get(g.id);
      const cats = Array.from(cm.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
      const grpTotal = grpTotals.get(g.id) || 0;
      if (!grpTotal && !selTreeGrps.has(g.id)) return "";
      const catNames = cats.map(([k]) => k);
      const selInGrp = catNames.filter((k) => selTreeCats.has(k));
      const allChecked = selTreeGrps.has(g.id) || (catNames.length > 0 && selInGrp.length === catNames.length);
      const someChecked = !allChecked && selInGrp.length > 0;
      const open = state.expandedTreeGroups.has(g.id) || someChecked || Boolean(qSearch);
      return `
        <div class="tree-grp">
          <div class="tree-grp-head">
            <button type="button" class="tree-grp-exp" data-tree-exp="${g.id}" aria-expanded="${open}" aria-label="${open ? "Collapse" : "Expand"} ${escapeHtml(g.label)}">${open ? "▾" : "▸"}</button>
            <label>
              <input type="checkbox" data-tree-grp="${g.id}" ${allChecked ? "checked" : ""} data-indet="${someChecked ? "1" : "0"}" />
              <span>${escapeHtml(g.label)}</span>
            </label>
            <span class="facet-count">${grpTotal}</span>
          </div>
          ${open ? `
            <div class="tree-children">
              ${cats.map(([cName, cnt]) => {
                if (qSearch && !cName.toLowerCase().includes(qSearch) && !g.label.toLowerCase().includes(qSearch) && !"fund type category".includes(qSearch)) return "";
                const checked = allChecked || selTreeCats.has(cName);
                return `
                  <div class="facet-row" style="min-height:23px;padding:1px 3px;">
                    <label>
                      <input type="checkbox" data-tree-cat="${escapeHtml(cName)}" data-tree-parent="${g.id}" ${checked ? "checked" : ""} />
                      <span class="facet-lbl" style="font-size:12.5px;" title="${escapeHtml(cName)}">${escapeHtml(cName)}</span>
                    </label>
                    <span class="facet-count" style="font-size:11.5px;">${cnt}</span>
                  </div>
                `;
              }).join("")}
            </div>
          ` : ""}
        </div>
      `;
    }).join("")}
  ` : `<div class="subtle">Canonical taxonomy unavailable on this older pinned release.</div>`;

  const investsThemes = THEME_DEFS.filter((t) => t.group === "invests");
  const stratThemes = THEME_DEFS.filter((t) => t.group === "strategy");
  const activeTagCount = THEME_DEFS.filter((t) => getTagState(t.id) !== "off").length;

  const groups = [
    {
      id: "plan",
      label: "Plan & option",
      keys: ["plan", "direct", "regular", "option", "growth", "idcw", "universe", "all"],
      meta: describeScope(scope).split(" · ").slice(0, 2).join(" · "),
      body: `
        <div class="subtle" style="font-size:12px;">Plan</div>
        <div class="seg-pair" style="grid-template-columns:repeat(3,1fr);">
          ${[["direct", "Direct"], ["regular", "Regular"], ["any", "Any"]].map(([v, l]) => `
            <button type="button" class="seg-choice${scope.plan === v ? " active" : ""}" data-scope="plan:${v}">${l}</button>
          `).join("")}
        </div>
        <div class="subtle" style="font-size:12px;margin-top:4px;">Option</div>
        <div class="seg-pair" style="grid-template-columns:repeat(3,1fr);">
          ${[["growth", "Growth"], ["idcw", "IDCW"], ["any", "Any"]].map(([v, l]) => `
            <button type="button" class="seg-choice${scope.option === v ? " active" : ""}" data-scope="option:${v}">${l}</button>
          `).join("")}
        </div>
        <div style="margin-top:4px;display:flex;justify-content:space-between;">
          <button type="button" class="btn btn-sm btn-ghost" style="padding:0 4px;min-height:26px;" data-all-indexed>All indexed entries</button>
        </div>
      `
    },
    {
      id: "fundtype",
      label: "Fund type",
      keys: ["fund type", "category", "group", "equity", "debt", "hybrid", "index", "etf", "fof", "solution", "commodities", "elss", "sectoral", "thematic", ...allTreeCatLabels],
      meta: selTreeCats.size ? `${selTreeCats.size} types` : (selTreeGrps.size ? `${selTreeGrps.size} grp` : "All"),
      body: fundTypeBody
    },
    {
      id: "themes",
      label: "Themes & strategy",
      keys: ["theme", "strategy", "international", "gold", "silver", "metal", "sector", "factor", "momentum", "quality", "value", "dynamic", "credit"],
      meta: activeTagCount ? `${activeTagCount} active` : "",
      body: hasTax ? `
        <div class="subtle" style="font-size:11.5px;margin-bottom:4px;">Click once to <strong>include</strong>, twice to <strong>exclude</strong>, thrice to clear.</div>
        <div class="subtle" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.04em;margin:3px 0;">What it invests in</div>
        <div class="tri-pills">
          ${investsThemes.map((t) => {
            const st = getTagState(t.id);
            const prefix = st === "include" ? "+ " : (st === "exclude" ? "− " : "");
            return `<button type="button" class="tri-pill" data-tri-tag="${t.id}" data-state="${st}" title="${escapeHtml(t.desc)}">${prefix}${escapeHtml(t.label)} <span class="cnt">${tagCounts.get(t.id) || 0}</span></button>`;
          }).join("")}
        </div>
        <div class="subtle" style="font-size:10.5px;text-transform:uppercase;letter-spacing:0.04em;margin:8px 0 3px;">Strategy</div>
        <div class="tri-pills">
          ${stratThemes.map((t) => {
            const st = getTagState(t.id);
            const prefix = st === "include" ? "+ " : (st === "exclude" ? "− " : "");
            return `<button type="button" class="tri-pill" data-tri-tag="${t.id}" data-state="${st}" title="${escapeHtml(t.desc)}">${prefix}${escapeHtml(t.label)} <span class="cnt">${tagCounts.get(t.id) || 0}</span></button>`;
          }).join("")}
        </div>
      ` : `<div class="subtle">Unavailable on this older pinned release.</div>`
    },
    {
      id: "riskometer",
      label: "Riskometer",
      keys: ["risk", "riskometer", "low", "moderate", "high", "very high"],
      meta: riskActive ? (riskMinIdx === riskMaxIdx ? RISK_LEVELS[riskMinIdx] : `${RISK_LEVELS[riskMinIdx]}–${RISK_LEVELS[riskMaxIdx]}`) : "",
      body: hasTax ? `
        <div class="filter-tog-block">
          <div class="filter-tog-row">
            <label><input type="checkbox" data-ftog="risk" ${riskActive ? "checked" : ""} /> Filter by Riskometer</label>
            <span class="subtle" style="font-size:11px;">${unclassifiedRisk.toLocaleString("en-IN")} n/a</span>
          </div>
          ${riskActive ? `
            <div class="filter-tog-body">
              <div class="risk-range-head">
                <strong style="color:var(--ink);font-weight:500;" data-risk-label>${escapeHtml(riskRangeLbl)}</strong>
              </div>
              <div class="dual-range" data-risk-dual>
                <div class="dual-range-track"></div>
                <div class="dual-range-fill" data-risk-fill style="left:${riskFillLeft}%;width:${riskFillWidth}%;"></div>
                <input type="range" min="0" max="${RISK_LEVELS.length - 1}" step="1" value="${riskMinIdx}" data-risk-min aria-label="Minimum Riskometer level" />
                <input type="range" min="0" max="${RISK_LEVELS.length - 1}" step="1" value="${riskMaxIdx}" data-risk-max aria-label="Maximum Riskometer level" />
              </div>
              <div class="risk-range-ticks" aria-hidden="true">
                <span>Low</span><span>Mod</span><span>Mod High</span><span>V. High</span>
              </div>
              <div class="subtle" style="font-size:11px;margin-top:5px;">
                ${RISK_LEVELS.map((rl, i) => `${i >= riskMinIdx && i <= riskMaxIdx ? `<strong style="color:var(--ink);">${escapeHtml(rl.replace("Low to Moderate", "L-M").replace("Moderately High", "Mod H").replace("Very High", "V.High"))}</strong>` : escapeHtml(rl.replace("Low to Moderate", "L-M").replace("Moderately High", "Mod H").replace("Very High", "V.High"))}: ${riskCounts.get(rl) || 0}`).join(" · ")}
              </div>
            </div>
          ` : `<div class="subtle" style="font-size:11.5px;padding-left:21px;">Tick to set a min–max SEBI risk range.</div>`}
        </div>
      ` : `<div class="subtle">Unavailable on this older pinned release.</div>`
    },
    {
      id: "amc",
      label: "Fund house",
      keys: ["amc", "fund house", "ppfas", "sbi", "hdfc", "icici", "nippon", "axis", ...allAmcs],
      meta: selAmcs.size + exclAmcs.size ? `${selAmcs.size + exclAmcs.size}` : String(core.dicts.amc.length),
      body: `
        <input type="search" class="input" id="${targetPrefix}AmcSearch" placeholder="Search fund houses…" value="${escapeHtml(state.amcSearch)}" style="width:100%;height:30px;font-size:12.5px;margin-bottom:5px;" aria-label="Search fund houses" />
        <div style="max-height:200px;overflow-y:auto;display:flex;flex-direction:column;gap:2px;">
          ${allAmcs.filter((a) => (amcCounts.get(a) || 0) > 0 || selAmcs.has(a) || exclAmcs.has(a))
            .filter((a) => !amcQ || cleanAmcName(a).toLowerCase().includes(amcQ) || a.toLowerCase().includes(amcQ))
            .map((amc) => `
            <div class="facet-row">
              <label>
                <input type="checkbox" data-facet="amc" value="${escapeHtml(amc)}" ${selAmcs.has(amc) ? "checked" : ""} />
                <span class="facet-lbl" title="${escapeHtml(amc)}">${escapeHtml(cleanAmcName(amc))}</span>
              </label>
              <span class="facet-count">${amcCounts.get(amc) || 0}</span>
            </div>
          `).join("")}
        </div>
      `
    },
    {
      id: "musthaves",
      label: "Must-haves",
      keys: ["ter", "expense", "fee", "cost", "aum", "size", "history", "months", "age", "years", "pre-2013", "regular"],
      meta: [terActive ? "TER" : "", aumActive ? "AUM" : "", histActive ? "Hist" : ""].filter(Boolean).join(" · "),
      body: `
        <div class="filter-tog-block">
          <div class="filter-tog-row">
            <label><input type="checkbox" data-ftog="ter" ${terActive ? "checked" : ""} /> Expense ratio (TER %)</label>
            ${terActive ? `<span class="subtle" style="font-size:11.5px;">${terMinRaw || "0"}–${terMaxRaw || "3+"}%</span>` : ""}
          </div>
          ${terActive ? `
            <div class="filter-tog-body">
              <div class="dual-range" data-ter-dual>
                <div class="dual-range-track"></div>
                <div class="dual-range-fill" data-ter-fill style="left:${terFillLeft}%;width:${terFillWidth}%;"></div>
                <input type="range" min="0" max="3" step="0.05" value="${terSliderMin}" data-ter-min aria-label="Minimum TER slider" />
                <input type="range" min="0" max="3" step="0.05" value="${terSliderMax}" data-ter-max aria-label="Maximum TER slider" />
              </div>
              <div style="display:flex;align-items:center;gap:6px;">
                <input type="number" class="input num" data-num="ter:>=" placeholder="Min" step="0.05" min="0" max="10" value="${escapeHtml(terMinRaw)}" style="width:100%;height:30px;" aria-label="Minimum TER percent" />
                <span class="subtle">to</span>
                <input type="number" class="input num" data-num="ter:<=" placeholder="Max" step="0.05" min="0" max="10" value="${escapeHtml(terMaxRaw)}" style="width:100%;height:30px;" aria-label="Maximum TER percent" />
              </div>
            </div>
          ` : ""}
        </div>

        <div class="filter-tog-block">
          <div class="filter-tog-row">
            <label><input type="checkbox" data-ftog="aum:>=" data-ftog-def="1000" ${aumActive ? "checked" : ""} /> Min fund size / AUM (₹ Cr)</label>
            <span class="subtle" style="font-size:11px;opacity:0.8;">~3%</span>
          </div>
          ${aumActive ? `
            <div class="filter-tog-body">
              <div class="slider-field-row">
                <input type="range" class="range-slider" min="0" max="100000" step="500" value="${Math.min(100000, Math.max(0, Number(aumVal)))}" data-sync-slider="aum:>=" aria-label="Minimum AUM slider" />
                <input type="number" class="input num" data-num="aum:>=" placeholder="₹ Cr" step="500" min="0" value="${escapeHtml(aumVal)}" style="width:100%;height:30px;padding:0 6px;" aria-label="Minimum AUM in crore" />
              </div>
            </div>
          ` : ""}
        </div>

        <div class="filter-tog-block">
          <div class="filter-tog-row">
            <label><input type="checkbox" data-ftog="history:>=" data-ftog-def="60" ${histActive ? "checked" : ""} /> Min history (months)</label>
            ${histActive ? `<span class="subtle" style="font-size:11.5px;">${(Number(histVal) / 12).toFixed(Number(histVal) % 12 === 0 ? 0 : 1)} yrs</span>` : ""}
          </div>
          ${histActive ? `
            <div class="filter-tog-body">
              <div class="slider-field-row">
                <input type="range" class="range-slider" min="0" max="240" step="12" value="${Math.min(240, Math.max(0, Number(histVal)))}" data-sync-slider="history:>=" aria-label="Minimum completed months slider" />
                <input type="number" class="input num" data-num="history:>=" placeholder="mo" min="0" max="300" step="12" value="${escapeHtml(histVal)}" style="width:100%;height:30px;padding:0 6px;" aria-label="Minimum history in months" />
              </div>
            </div>
          ` : ""}
        </div>

        <div class="filter-tog-block">
          <div class="filter-tog-row">
            <label><input type="checkbox" data-pre2013 ${state.countPre2013 ? "checked" : ""} ${hasTax ? "" : "disabled"} /> Count Regular-plan history before 2013</label>
          </div>
          ${state.countPre2013 ? `<div class="subtle" style="font-size:11px;color:var(--accent-strong);padding-left:21px;">Showing spliced Reg→Dir returns where a verified twin exists (tagged per row).</div>` : ""}
        </div>
      `
    },
    {
      id: "perf",
      label: "Performance",
      keys: ["return", "cagr", "sip", "beat", "category", "benchmark", "top half", "drawdown", "alpha", "ddm", "rolling"],
      meta: `${pPer.toUpperCase()} · ${state.perfMode === "sip" ? "SIP" : "Lump"}`,
      body: (() => {
        const sliderRow = (label, field, min, max, step, placeholder, defaultOnVal) => {
          const raw = getNumericBound(field, ">=");
          const isOn = raw !== "";
          const cur = isOn ? Math.min(max, Math.max(min, Number(raw))) : defaultOnVal;
          return `
            <div class="filter-tog-block">
              <div class="filter-tog-row">
                <label><input type="checkbox" data-ftog="${field}:>=" data-ftog-def="${defaultOnVal}" ${isOn ? "checked" : ""} /> ${label}</label>
                ${isOn ? `<span class="subtle" style="font-size:11.5px;">≥ ${escapeHtml(raw)}%</span>` : ""}
              </div>
              ${isOn ? `
                <div class="filter-tog-body">
                  <div class="slider-field-row">
                    <input type="range" class="range-slider" min="${min}" max="${max}" step="${step}" value="${cur}" data-sync-slider="${field}:>=" aria-label="${label}" />
                    <input type="number" class="input num" data-num="${field}:>=" placeholder="${placeholder}" step="${step}" min="${min}" max="${max === 100 && field !== "alpha3y" ? 100 : (field === "ddm" ? 0 : "")}" value="${escapeHtml(raw)}" style="width:100%;height:30px;padding:0 6px;" aria-label="${label} value" />
                  </div>
                </div>
              ` : ""}
            </div>
          `;
        };
        return `
          <div style="display:flex;gap:5px;flex-wrap:wrap;margin-bottom:5px;">
            ${["1y", "3y", "5y", "7y", "10y", "15y", "20y"].map((hk) => `
              <button type="button" class="btn btn-sm${pPer === hk ? " btn-soft" : ""}" style="min-height:26px;padding:0 7px;font-size:11.5px;" data-perf-per="${hk}">${hk.toUpperCase()}</button>
            `).join("")}
          </div>
          <div class="seg-pair" style="margin-bottom:6px;">
            <button type="button" class="seg-choice${state.perfMode === "lumpsum" ? " active" : ""}" style="min-height:28px;font-size:12px;" data-perf-mode="lumpsum">Lump sum</button>
            <button type="button" class="seg-choice${state.perfMode === "sip" ? " active" : ""}" style="min-height:28px;font-size:12px;" data-perf-mode="sip">SIP XIRR</button>
          </div>
          ${sliderRow(`Min ${pPer.toUpperCase()} ${state.perfMode === "sip" ? "SIP XIRR" : (state.countPre2013 && ["5y", "10y", "15y", "20y"].includes(pPer) ? "CAGR (pre-13)" : "CAGR")} (%)`, pRetField, -20, 40, 1, "%", 10)}
          ${sliderRow("Beats category ≥ % rolling", pBeatCatField, 0, 100, 5, "%", 50)}
          ${sliderRow("Beats benchmark proxy ≥ %", pBeatBenField, 0, 100, 5, "%", 50)}
          ${sliderRow("Top half of category ≥ % yrs", pTopHalfField, 0, 100, 10, "%", 50)}
          ${sliderRow("Worst fall no deeper than (%)", "ddm", -80, 0, 5, "%", -35)}
          ${sliderRow("Min 3Y Alpha vs N50 proxy (%)", "alpha3y", -10, 15, 0.5, "%", 0)}
        `;
      })()
    },
    {
      id: "advanced",
      label: "Advanced & data quality",
      keys: ["advanced", "status", "active", "segregated", "anomaly", "gap", "flagged", "bookmark", "stress", "s50", "dsl", "query"],
      meta: "",
      body: `
        <div class="facet-row"><label><input type="checkbox" data-scope-chk="seg:any" ${scope.seg === "any" ? "checked" : ""} /> Include segregated plans</label></div>
        <div class="facet-row"><label><input type="checkbox" data-scope-chk="anom:any" ${scope.anom === "any" ? "checked" : ""} /> Include anomaly-flagged plans</label></div>
        <div class="facet-row"><label><input type="checkbox" data-scope-chk="status:any" ${scope.status === "any" ? "checked" : ""} /> Include infrequent/interval</label></div>
        <div class="facet-row"><label><input type="checkbox" data-presence="has:aum" ${state.ast.clauses.some((c) => c.field === "has" && c.values?.includes("aum")) ? "checked" : ""} /> Has disclosed AUM</label><span class="facet-count">${core.funds.filter((f) => f.aum !== null).length}</span></div>
        <div class="facet-row"><label><input type="checkbox" data-presence="has:s50" ${state.ast.clauses.some((c) => c.field === "has" && c.values?.includes("s50")) ? "checked" : ""} /> Has stress disclosure</label></div>
        <div class="facet-row"><label><input type="checkbox" data-presence="bookmarked:true" ${state.ast.clauses.some((c) => c.field === "bookmarked" && c.value === "true") ? "checked" : ""} /> Bookmarked on device</label><span class="facet-count">${ctx.bookmarks.size}</span></div>
        <button type="button" class="btn btn-sm" style="width:100%;margin-top:6px;" data-open-add-rule>Open query rule builder…</button>
      `
    }
  ];

  const views = getScreenerViews();

  return `
    <div class="rail-tools">
    <div class="rail-head">
      <strong>Filters</strong>
      <button type="button" class="btn btn-sm btn-ghost" data-reset-filters style="min-height:28px;padding:0 6px;">Reset</button>
    </div>
    <div class="rail-search">
      <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="m13 13 5 5"/></svg>
      <input type="search" class="input" id="${targetPrefix}FilterSearch" placeholder="Find a filter…" value="${escapeHtml(state.filterSearch)}" aria-label="Search filter groups" />
    </div>
    </div>

    ${groups.map((g) => {
      if (qSearch && !isGroupMatch(g.keys)) return "";
      const open = isExpanded(g.id, g.keys);
      return `
        <div class="rail-group">
          <button type="button" class="rail-group-btn" data-toggle-grp="${g.id}" aria-expanded="${open}">
            <span>${escapeHtml(g.label)}</span>
            <span class="rail-group-meta">${escapeHtml(g.meta)} <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16"><path d="M3 6 8 11 13 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg></span>
          </button>
          ${open ? `<div class="rail-group-body">${g.body}</div>` : ""}
        </div>
      `;
    }).join("")}

    <div style="margin-top:12px;">
      <button type="button" class="btn btn-sm" style="width:100%;" data-open-add-rule>+ Add rule</button>
    </div>

    ${views.length ? `
      <div style="margin-top:18px;padding-top:12px;border-top:1px solid var(--line);">
        <div class="subtle" style="font-weight:600;font-size:12px;margin-bottom:6px;">Saved views</div>
        <div style="display:flex;flex-direction:column;gap:4px;">
          ${views.map((v, idx) => `
            <div style="display:flex;align-items:center;justify-content:space-between;gap:6px;font-size:13px;">
              <button type="button" class="btn btn-sm btn-ghost" style="padding:2px 4px;min-height:28px;text-align:left;overflow:hidden;text-overflow:ellipsis;max-width:190px;" data-load-view="${idx}">${escapeHtml(v.name)}</button>
              <button type="button" class="pill-x" data-del-view="${idx}" aria-label="Delete saved view ${escapeHtml(v.name)}">×</button>
            </div>
          `).join("")}
        </div>
      </div>
    ` : ""}
  `;
}

function bindRailEvents(container, prefix) {
  container.querySelector(`[data-reset-filters]`)?.addEventListener("click", resetFiltersToDefault);
  container.querySelector(`[data-all-indexed]`)?.addEventListener("click", clearToAllIndexed);
  container.querySelector(`#${prefix}FilterSearch`)?.addEventListener("input", (e) => {
    const val = e.target.value;
    if (val && !state.savedExpandedBeforeSearch) {
      state.savedExpandedBeforeSearch = new Set(state.expandedGroups);
    } else if (!val && state.savedExpandedBeforeSearch) {
      state.expandedGroups = state.savedExpandedBeforeSearch;
      state.savedExpandedBeforeSearch = null;
    }
    state.filterSearch = val;
    const caret = e.target.selectionStart;
    renderRail();
    const inp = container.querySelector(`#${prefix}FilterSearch`);
    if (inp) { inp.focus(); inp.setSelectionRange(caret, caret); }
  });

  container.querySelectorAll("[data-toggle-grp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-toggle-grp");
      if (state.expandedGroups.has(id)) state.expandedGroups.delete(id);
      else state.expandedGroups.add(id);
      renderRail();
    });
  });

  container.querySelectorAll("[data-scope]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [k, v] = btn.getAttribute("data-scope").split(":");
      setScopeField(k, v);
    });
  });

  container.querySelectorAll("[data-scope-chk]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const [k, anyVal] = chk.getAttribute("data-scope-chk").split(":");
      const defVal = SCOPE_DEFAULTS[k];
      setScopeField(k, e.target.checked ? anyVal : defVal);
    });
  });

  // Apply indeterminate state on tree parent checkboxes
  container.querySelectorAll("input[data-indet='1']").forEach((el) => { el.indeterminate = true; });

  container.querySelectorAll("[data-tree-exp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.treeExp;
      if (state.expandedTreeGroups.has(id)) state.expandedTreeGroups.delete(id);
      else state.expandedTreeGroups.add(id);
      renderRail();
    });
  });

  container.querySelectorAll("[data-tree-short]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = btn.dataset.treeShort;
      if (act === "all" || act === "clear") { clearFundTypeFilters(); return; }
      if (act === "active") { setBoolClause("isIndex", false); return; }
      if (act === "index") { setBoolClause("isIndex", true); return; }
      if (act === "nolock") { setBoolClause("isLocked", false); return; }
    });
  });

  container.querySelectorAll("[data-tree-grp]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const gId = chk.dataset.treeGrp;
      const children = (state.lastTreeCatsByGroup && state.lastTreeCatsByGroup[gId])
        || Array.from(container.querySelectorAll(`input[data-tree-parent="${gId}"]`)).map((x) => x.dataset.treeCat);
      const next = new Set(getPositiveSet("treeCat"));
      if (e.target.checked) {
        for (const c of children) next.add(c);
      } else {
        for (const c of children) next.delete(c);
      }
      const nextGrps = new Set(getPositiveSet("treeGroup"));
      nextGrps.delete(gId);
      const cleaned = state.ast.clauses.filter((c) => c.field !== "treeCat" && c.field !== "treeGroup");
      if (next.size) cleaned.push({ field: "treeCat", op: ":", negated: false, values: Array.from(next) });
      if (nextGrps.size) cleaned.push({ field: "treeGroup", op: ":", negated: false, values: Array.from(nextGrps) });
      state.ast = canonicalizeAst({ ...state.ast, clauses: cleaned });
      state.page = 1;
      state.dslDraft = serializeQuery(state.ast);
      refresh();
    });
  });

  container.querySelectorAll("[data-tree-cat]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const catName = chk.dataset.treeCat;
      const parentGrp = chk.dataset.treeParent;
      const next = new Set(getPositiveSet("treeCat"));
      if (e.target.checked) next.add(catName);
      else next.delete(catName);
      const cleaned = state.ast.clauses.filter((c) => c.field !== "treeCat" && c.field !== "treeGroup");
      if (next.size) cleaned.push({ field: "treeCat", op: ":", negated: false, values: Array.from(next) });
      if (parentGrp) state.expandedTreeGroups.add(parentGrp);
      state.ast = canonicalizeAst({ ...state.ast, clauses: cleaned });
      state.page = 1;
      state.dslDraft = serializeQuery(state.ast);
      refresh();
    });
  });

  container.querySelector("[data-tracked-idx]")?.addEventListener("change", (e) => {
    const val = e.target.value.trim();
    setClauseValues("trackedIndex", val ? [val] : [], false);
  });

  container.querySelectorAll("[data-tri-tag]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.dataset.triTag;
      const cur = btn.dataset.state;
      const next = cur === "off" ? "include" : (cur === "include" ? "exclude" : "off");
      setTriStateTag(id, next);
    });
  });

  // Per-filter tick/untick checkboxes (enable with sensible default, untick clears clause cleanly!)
  container.querySelectorAll("[data-ftog]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const spec = chk.dataset.ftog;
      if (spec === "risk") {
        if (e.target.checked) setClauseValues("riskLevel", RISK_LEVELS.slice(0, 4), false);
        else setClauseValues("riskLevel", [], false);
        return;
      }
      if (spec === "ter") {
        let next = state.ast.clauses.filter((c) => !(c.field === "ter" && !c.negated && (c.op === ">=" || c.op === "<=")));
        if (e.target.checked) next.push({ field: "ter", op: "<=", negated: false, value: 1 });
        state.ast = canonicalizeAst({ ...state.ast, clauses: next });
        state.page = 1;
        state.dslDraft = serializeQuery(state.ast);
        state.dslDirty = false;
        refresh();
        return;
      }
      const [field, op] = spec.split(":");
      if (e.target.checked) setNumericBound(field, op, chk.dataset.ftogDef ?? "0");
      else setNumericBound(field, op, "");
    });
  });

  // Riskometer dual-thumb range bar
  const rMinInp = container.querySelector("[data-risk-min]");
  const rMaxInp = container.querySelector("[data-risk-max]");
  const rFill = container.querySelector("[data-risk-fill]");
  const rLbl = container.querySelector("[data-risk-label]");
  const syncRiskVisual = (changed) => {
    if (!rMinInp || !rMaxInp) return null;
    let lo = Number(rMinInp.value);
    let hi = Number(rMaxInp.value);
    if (lo > hi) {
      if (changed === "min") { hi = lo; rMaxInp.value = String(hi); }
      else { lo = hi; rMinInp.value = String(lo); }
    }
    if (rFill) {
      rFill.style.left = `${(lo / (RISK_LEVELS.length - 1)) * 100}%`;
      rFill.style.width = `${((hi - lo) / (RISK_LEVELS.length - 1)) * 100}%`;
    }
    if (rLbl) {
      rLbl.textContent = (lo === 0 && hi === RISK_LEVELS.length - 1)
        ? "Any (Low → Very High)"
        : (lo === hi ? RISK_LEVELS[lo] : `${RISK_LEVELS[lo]} → ${RISK_LEVELS[hi]}`);
    }
    return [lo, hi];
  };
  const applyRiskRange = (changed) => {
    const pair = syncRiskVisual(changed);
    if (!pair) return;
    const [lo, hi] = pair;
    if (lo === 0 && hi === RISK_LEVELS.length - 1) setClauseValues("riskLevel", [], false);
    else setClauseValues("riskLevel", RISK_LEVELS.slice(lo, hi + 1), false);
  };
  rMinInp?.addEventListener("input", () => syncRiskVisual("min"));
  rMaxInp?.addEventListener("input", () => syncRiskVisual("max"));
  rMinInp?.addEventListener("change", () => applyRiskRange("min"));
  rMaxInp?.addEventListener("change", () => applyRiskRange("max"));
  container.querySelector("[data-risk-reset]")?.addEventListener("click", () => setClauseValues("riskLevel", [], false));

  // Dual-thumb TER range bar synced with Min/Max number inputs
  const terMinSl = container.querySelector("[data-ter-min]");
  const terMaxSl = container.querySelector("[data-ter-max]");
  const terFillEl = container.querySelector("[data-ter-fill]");
  const terMinNum = container.querySelector(`input[data-num="ter:>="]`);
  const terMaxNum = container.querySelector(`input[data-num="ter:<="]`);
  const syncTerVisual = (changed) => {
    if (!terMinSl || !terMaxSl) return null;
    let lo = Number(terMinSl.value);
    let hi = Number(terMaxSl.value);
    if (lo > hi) {
      if (changed === "min") { hi = lo; terMaxSl.value = String(hi); }
      else { lo = hi; terMinSl.value = String(lo); }
    }
    if (terFillEl) {
      terFillEl.style.left = `${(lo / 3) * 100}%`;
      terFillEl.style.width = `${((hi - lo) / 3) * 100}%`;
    }
    if (terMinNum) terMinNum.value = lo > 0 ? lo.toFixed(2).replace(/\.00$/, "") : "";
    if (terMaxNum) terMaxNum.value = hi < 3 ? hi.toFixed(2).replace(/\.00$/, "") : "";
    return [lo, hi];
  };
  const applyTerRange = (changed) => {
    const pair = syncTerVisual(changed);
    if (!pair) return;
    const [lo, hi] = pair;
    let next = state.ast.clauses.filter((c) => !(c.field === "ter" && !c.negated && (c.op === ">=" || c.op === "<=")));
    if (lo > 0) next.push({ field: "ter", op: ">=", negated: false, value: Number(lo.toFixed(2)) });
    if (hi < 3) next.push({ field: "ter", op: "<=", negated: false, value: Number(hi.toFixed(2)) });
    state.ast = canonicalizeAst({ ...state.ast, clauses: next });
    state.page = 1;
    state.dslDraft = serializeQuery(state.ast);
    state.dslDirty = false;
    refresh();
  };
  terMinSl?.addEventListener("input", () => syncTerVisual("min"));
  terMaxSl?.addEventListener("input", () => syncTerVisual("max"));
  terMinSl?.addEventListener("change", () => applyTerRange("min"));
  terMaxSl?.addEventListener("change", () => applyTerRange("max"));

  // Single-thumb sliders synced bidirectionally with their paired number inputs
  container.querySelectorAll("[data-sync-slider]").forEach((sl) => {
    const spec = sl.dataset.syncSlider;
    const [field, op] = spec.split(":");
    const pairedNum = container.querySelector(`input[data-num="${spec}"]`);
    sl.addEventListener("input", () => {
      if (pairedNum) pairedNum.value = sl.value;
    });
    sl.addEventListener("change", () => {
      const val = Number(sl.value);
      const min = Number(sl.min);
      const isDefaultClear = (val === 0 && (field === "aum" || field === "history" || field.startsWith("beat") || field.startsWith("topHalf")))
        || (val === min && (field === "ddm" || field === "alpha3y"));
      setNumericBound(field, op, isDefaultClear ? "" : sl.value);
    });
    pairedNum?.addEventListener("input", () => {
      if (pairedNum.value !== "" && Number.isFinite(Number(pairedNum.value))) {
        sl.value = String(Math.min(Number(sl.max), Math.max(Number(sl.min), Number(pairedNum.value))));
      }
    });
  });

  container.querySelector(`#${prefix}AmcSearch`)?.addEventListener("input", (e) => {
    state.amcSearch = e.target.value;
    const caret = e.target.selectionStart;
    renderRail();
    const inp = container.querySelector(`#${prefix}AmcSearch`);
    if (inp) { inp.focus(); inp.setSelectionRange(caret, caret); }
  });

  container.querySelector("[data-pre2013]")?.addEventListener("change", (e) => {
    state.countPre2013 = e.target.checked;
    refresh();
  });

  container.querySelectorAll("[data-perf-per]").forEach((btn) => {
    btn.addEventListener("click", () => { state.perfPeriod = btn.dataset.perfPer; renderRail(); });
  });
  container.querySelectorAll("[data-perf-mode]").forEach((btn) => {
    btn.addEventListener("click", () => { state.perfMode = btn.dataset.perfMode; renderRail(); });
  });

  container.querySelectorAll("[data-facet]").forEach((chk) => {
    chk.addEventListener("change", () => {
      togglePositiveClauseValue(chk.getAttribute("data-facet"), chk.value);
    });
  });

  container.querySelectorAll("[data-num]").forEach((inp) => {
    inp.addEventListener("change", () => {
      const [field, op] = inp.getAttribute("data-num").split(":");
      setNumericBound(field, op, inp.value);
    });
  });

  container.querySelectorAll("[data-presence]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const spec = chk.getAttribute("data-presence");
      const [k, v] = spec.split(":");
      const next = state.ast.clauses.filter((c) => !(c.field === k && ((Array.isArray(c.values) && c.values.includes(v)) || c.value === v)));
      if (e.target.checked) {
        if (k === "bookmarked") next.push({ field: "bookmarked", op: ":", negated: false, value: "true" });
        else next.push({ field: k, op: ":", negated: false, values: [v] });
      }
      state.ast = canonicalizeAst({ ...state.ast, clauses: next });
      state.page = 1;
      state.dslDraft = serializeQuery(state.ast);
      refresh();
    });
  });

  container.querySelector("[data-open-add-rule]")?.addEventListener("click", () => {
    state.queryOpen = true;
    renderDrawers();
    document.getElementById("dslInput")?.focus();
  });

  container.querySelectorAll("[data-load-view]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const views = getScreenerViews();
      const v = views[Number(btn.getAttribute("data-load-view"))];
      if (!v) return;
      const p = parseQuery(v.q);
      if (p.ok) state.ast = p.ast;
      if (v.tab) state.tab = v.tab;
      if (v.sort) state.sort = v.sort;
      if (v.cols) state.customCols = v.cols;
      state.page = 1;
      state.dslDraft = serializeQuery(state.ast);
      refresh();
    });
  });

  container.querySelectorAll("[data-del-view]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const idx = Number(btn.getAttribute("data-del-view"));
      const views = getScreenerViews();
      const v = views[idx];
      if (!v) return;
      const ok = await confirmDialog({
        title: "Delete saved view?",
        body: `Remove saved view "${v.name}" from this browser?`,
        confirmLabel: "Delete",
        danger: true,
        opener: btn
      });
      if (!ok) return;
      views.splice(idx, 1);
      saveScreenerViews(views);
      renderRail();
    });
  });
}

function renderRail() {
  const desk = document.getElementById("desktopFilterRail");
  if (desk) {
    desk.innerHTML = buildFilterRailHtml("desk");
    bindRailEvents(desk, "desk");
  }
  const mob = document.getElementById("mobileFilterMount");
  if (mob && document.getElementById("filterSheet").classList.contains("open")) {
    mob.innerHTML = buildFilterRailHtml("mob");
    bindRailEvents(mob, "mob");
  }
  const activeCount = state.ast.clauses.length
    + Object.keys(SCOPE_DEFAULTS).filter((k) => state.ast.scope[k] !== SCOPE_DEFAULTS[k]).length;
  const mobCountEl = document.getElementById("mobFilterCount");
  if (mobCountEl) mobCountEl.textContent = activeCount ? `(${activeCount})` : "";
}

function renderActiveChips() {
  const strip = document.getElementById("activeChips");
  const chips = [];
  for (const k of ["plan", "option", "status", "seg", "anom"]) {
    if (state.ast.scope[k] !== SCOPE_DEFAULTS[k]) {
      chips.push({
        label: `${k}: ${state.ast.scope[k]}`,
        remove: () => setScopeField(k, SCOPE_DEFAULTS[k])
      });
    }
  }
  if (state.activePresetLabel && state.ast.clauses.length) {
    chips.push({ label: state.activePresetLabel, isInfo: true });
  }
  state.ast.clauses.forEach((c, idx) => {
    const lbl = `${c.negated ? "−" : ""}${c.field}${Array.isArray(c.values) ? `:${c.values.join(", ")}` : `${c.op}${c.value}`}`;
    chips.push({
      label: lbl,
      remove: () => {
        const next = state.ast.clauses.slice();
        next.splice(idx, 1);
        state.ast = canonicalizeAst({ ...state.ast, clauses: next });
        state.page = 1;
        state.dslDraft = serializeQuery(state.ast);
        refresh();
      }
    });
  });

  if (!chips.length) {
    strip.style.display = "none";
    return;
  }
  strip.style.display = "flex";
  strip.innerHTML = chips.map((ch, i) => ch.isInfo
    ? `<span class="pill">${escapeHtml(ch.label)}</span>`
    : `<span class="pill pill--accent">${escapeHtml(ch.label)} <button type="button" class="pill-x" data-chip-rm="${i}" aria-label="Remove ${escapeHtml(ch.label)}">×</button></span>`
  ).join("") + ` <button type="button" class="btn btn-sm btn-ghost" id="btnChipsReset" style="min-height:26px;">Reset to default</button>`;

  strip.querySelectorAll("[data-chip-rm]").forEach((btn) => {
    btn.addEventListener("click", () => chips[Number(btn.getAttribute("data-chip-rm"))].remove());
  });
  strip.querySelector("#btnChipsReset")?.addEventListener("click", resetFiltersToDefault);
}

function renderViewsDropdown() {
  const views = getScreenerViews();
  const badge = document.getElementById("viewsCountBadge");
  if (badge) badge.textContent = views.length ? `(${views.length})` : "";
  const menu = document.getElementById("viewsMenuDrop");
  if (!menu) return;
  if (!views.length) {
    menu.innerHTML = `<div class="subtle" style="padding:8px 10px;font-size:12.5px;">No saved views yet. Click <strong>Save view</strong> to bookmark your current filters, sort, and columns.</div>`;
    return;
  }
  menu.innerHTML = views.map((v, i) => `
    <div class="views-menu-row">
      <button type="button" class="load" data-vm-load="${i}" title="${escapeHtml(v.q || "Default scope")}">${escapeHtml(v.name)}</button>
      <button type="button" class="pill-x" data-vm-upd="${i}" title="Overwrite with current state" aria-label="Update ${escapeHtml(v.name)}">↻</button>
      <button type="button" class="pill-x" data-vm-ren="${i}" title="Rename" aria-label="Rename ${escapeHtml(v.name)}">✎</button>
      <button type="button" class="pill-x" data-vm-del="${i}" title="Delete" aria-label="Delete ${escapeHtml(v.name)}">×</button>
    </div>
  `).join("") + `<div style="border-top:1px solid var(--line);margin-top:4px;padding:6px 8px 2px;"><a href="saved.html${pinFirst}" style="font-size:12px;">Manage all in Saved →</a></div>`;

  menu.querySelectorAll("[data-vm-load]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = getScreenerViews()[Number(btn.dataset.vmLoad)];
      if (!v) return;
      const p = parseQuery(v.q);
      if (p.ok) state.ast = p.ast;
      if (v.tab) state.tab = v.tab;
      if (v.sort) state.sort = v.sort;
      if (v.cols) state.customCols = v.cols;
      state.page = 1;
      state.dslDraft = serializeQuery(state.ast);
      menu.classList.remove("open");
      document.getElementById("btnViewsMenu")?.setAttribute("aria-expanded", "false");
      refresh();
    });
  });
  menu.querySelectorAll("[data-vm-upd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const list = getScreenerViews();
      const idx = Number(btn.dataset.vmUpd);
      if (!list[idx]) return;
      list[idx] = { ...list[idx], q: serializeQuery(state.ast), tab: state.tab, cols: state.customCols, sort: state.sort, ts: new Date().toISOString().slice(0, 10) };
      saveScreenerViews(list);
      showToast(`Updated "${list[idx].name}".`);
      renderViewsDropdown();
      renderRail();
    });
  });
  menu.querySelectorAll("[data-vm-ren]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const list = getScreenerViews();
      const idx = Number(btn.dataset.vmRen);
      if (!list[idx]) return;
      const next = window.prompt("Rename saved view:", list[idx].name);
      if (!next || !next.trim()) return;
      list[idx].name = next.trim().slice(0, 48);
      saveScreenerViews(list);
      renderViewsDropdown();
      renderRail();
    });
  });
  menu.querySelectorAll("[data-vm-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const list = getScreenerViews();
      const idx = Number(btn.dataset.vmDel);
      if (!list[idx]) return;
      const ok = await confirmDialog({ title: "Delete saved view?", body: `Remove "${list[idx].name}"?`, confirmLabel: "Delete", danger: true, opener: btn });
      if (!ok) return;
      list.splice(idx, 1);
      saveScreenerViews(list);
      renderViewsDropdown();
      renderRail();
    });
  });
}

function renderTabs() {
  const bar = document.getElementById("metricTabs");
  const customColViews = getColumnViews("screener");
  bar.innerHTML = COLUMN_TABS.map((t) => `
    <button type="button" class="btn btn-sm${!state.activeColViewId && state.tab === t.id ? " btn-soft" : ""}" role="tab" aria-selected="${!state.activeColViewId && state.tab === t.id}" data-tab="${t.id}">${escapeHtml(t.label)}</button>
  `).join("") + customColViews.slice(0, 3).map((cv) => `
    <button type="button" class="btn btn-sm${state.activeColViewId === cv.id ? " btn-soft" : ""}" data-cv-tab="${escapeHtml(cv.id)}">${escapeHtml(cv.name)}</button>
  `).join("") + `<button type="button" class="btn btn-sm btn-ghost" id="btnQuickAddColView" title="Save or manage custom column views">+ View</button>`;
  bar.querySelectorAll("[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      state.tab = btn.getAttribute("data-tab");
      state.activeColViewId = null;
      state.customCols = null;
      refresh();
    });
  });
  bar.querySelectorAll("[data-cv-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = getColumnViews("screener").find((x) => x.id === btn.dataset.cvTab);
      if (!v) return;
      state.activeColViewId = v.id;
      state.customCols = v.cols.filter((id) => registry.byId[id]);
      refresh();
    });
  });
  bar.querySelector("#btnQuickAddColView")?.addEventListener("click", () => {
    state.colsOpen = true;
    state.queryOpen = false;
    state.sortOpen = false;
    renderDrawers();
    document.getElementById("colsDrawer")?.scrollIntoView({ block: "nearest" });
  });
  const activeTab = COLUMN_TABS.find((t) => t.id === state.tab);
  const axes = new Set(getEffectiveColumnIds().map(id => registry.byId[id]?.axis));
  const notes = [];
  if (axes.has("monthly")) notes.push(`Month-end · ${formatMonthShort(core.meta.completed_end_month)}`);
  if (state.countPre2013) notes.push("Incl. verified Regular pre-2013");
  if (axes.has("daily")) notes.push(`Daily NAV · ${formatDateShort(core.dataAsOf)}`);
  document.getElementById("tabClockNote").textContent = notes.join(" · ") || activeTab?.clock || "";

  const subBar = document.getElementById("moreSubBar");
  if (state.tab === "rolling" || state.tab === "returns") {
    const rolling = state.tab === "rolling";
    const options = rolling
      ? [1, 3, 5, 7, 10, 15, 20].map(y => [y + "Y", rollingColumns(y)])
      : [
          ["Month-end", getDefaultColumnsForTab(registry, "returns")],
          ["20Y first", ["monthly20y", "monthly15y", "monthly10y", "monthly5y", "monthly3y", "monthly1y"]],
          ["Latest NAV (daily)", ["y1", "y3r", "y5r", "y10", "y15", "y20"]]
        ];
    const selected = getVisibleColumnIds().join(",");
    const title = rolling ? "Rolling window" : "Return view";
    const longCols = rolling ? rollingColumns(20) : ["monthly20y", "monthly15y", "monthly10y", "monthly5y"];
    const help = rolling ? "" : `<div class="subtle" style="font-size:12px;">Default uses completed month-end dates (${formatMonthShort(core.meta.completed_end_month)}) for every fund. Switch to Latest NAV (daily) or add daily columns from Columns.</div>`;
    subBar.style.display = "flex";
    subBar.innerHTML = `<div class="screener-periods">
      <strong style="font-size:12.5px;color:var(--ink-secondary);">${title}</strong>
      <div class="screener-sub-btns" role="group" aria-label="${title}">
        ${options.map(([label, ids], i) => {
          const on = ids.join(",") === selected;
          return `<button type="button" class="btn btn-sm${on ? " btn-soft" : ""}" data-period-choice="${i}" aria-pressed="${on}">${label}</button>`;
        }).join("")}
      </div>
      <a href="screener.html?tab=${state.tab}&q=plan%3Aregular+has%3Amonthly20y&cols=${longCols.join(",")}${pinSuffix}">Screen Regular Growth with 20Y history →</a>
    </div>${help}`;
    subBar.querySelectorAll("[data-period-choice]").forEach(btn => {
      btn.onclick = () => {
        state.customCols = options[Number(btn.dataset.periodChoice)][1];
        document.getElementById("screenerTableScroll").scrollLeft = 0;
        refresh();
      };
    });
    return;
  }
  if (state.tab === "more") {
    subBar.style.display = "flex";
    subBar.innerHTML = `<div class="screener-periods">
      <strong style="font-size:12.5px;color:var(--ink-secondary);">More columns</strong>
      <div class="screener-sub-btns" role="group" aria-label="More columns">
        ${MORE_SUBGROUPS.map((sg) => `
          <button type="button" class="btn btn-sm${state.moreSub === sg.id ? " btn-soft" : ""}" data-sub="${sg.id}" aria-pressed="${state.moreSub === sg.id}">${escapeHtml(sg.label)}</button>
        `).join("")}
      </div>
    </div>`;
    subBar.querySelectorAll("[data-sub]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.moreSub = btn.getAttribute("data-sub");
        state.customCols = null;
        refresh();
      });
    });
  } else {
    subBar.style.display = "none";
  }
}

function renderDrawers() {
  // Query drawer
  const qd = document.getElementById("queryDrawer");
  qd.style.display = state.queryOpen ? "block" : "none";
  const qBtn = document.getElementById("btnToggleQuery");
  qBtn.setAttribute("aria-expanded", String(state.queryOpen));
  qBtn.classList.toggle("btn-soft", state.queryOpen);
  const inp = document.getElementById("dslInput");
  if (state.queryOpen && document.activeElement !== inp) {
    inp.value = state.dslDirty || state.dslErrors.length ? state.dslDraft : serializeQuery(state.ast);
  }
  const errEl = document.getElementById("dslError");
  if (state.dslErrors.length) {
    errEl.style.display = "block";
    errEl.textContent = state.dslErrors.map((e) => e.message).join(" ");
  } else {
    errEl.style.display = "none";
  }
  const helpEl = document.getElementById("dslHelpPanel");
  helpEl.style.display = state.helpOpen ? "block" : "none";
  if (state.helpOpen) {
    helpEl.innerHTML = `
      <div><strong>Examples:</strong> <span class="mono">category:flexi,large ter&lt;=1</span> · <span class="mono">name:"Parag Parikh" has:ter</span> · <span class="mono">category:mid,small -amc:sbi</span> · <span class="mono">plan:regular group:equity has:monthly20y</span> · <span class="mono">window:2021-11..2026-11 missing:aum</span></div>
      <div style="margin-top:4px;"><strong>Rules:</strong> Space = AND, comma = OR, leading <span class="mono">-</span> = exclude. Missing (null) values never satisfy comparisons including negated. Scope defaults inherit unless overridden (<span class="mono">plan:any</span>, <span class="mono">option:any</span>).</div>
      <div style="margin-top:4px;"><strong>Fields:</strong> ${Object.keys(QUERY_FIELDS).map((k) => `<span class="mono">${escapeHtml(k)}</span>`).join(", ")}</div>
    `;
  }

  // Sort drawer
  const sd = document.getElementById("sortDrawer");
  sd.style.display = state.sortOpen ? "block" : "none";
  const sBtn = document.getElementById("btnToggleSort");
  sBtn.setAttribute("aria-expanded", String(state.sortOpen));
  sBtn.classList.toggle("btn-soft", state.sortOpen);
  if (state.sortOpen) {
    const optsHtml = `<option value="name">Fund name</option>` + registry.cols
      .filter((c) => c.sortable)
      .map((c) => `<option value="${escapeHtml(c.id)}">${escapeHtml(c.title)}</option>`)
      .join("");
    const pf = document.getElementById("sortPrimaryField");
    const sf = document.getElementById("sortSecondaryField");
    pf.innerHTML = optsHtml;
    sf.innerHTML = `<option value="">None</option>${optsHtml}`;
    pf.value = state.sort[0]?.field || "name";
    document.getElementById("sortPrimaryDir").value = state.sort[0]?.dir || "asc";
    sf.value = state.sort[1]?.field || "";
    document.getElementById("sortSecondaryDir").value = state.sort[1]?.dir || "asc";
  }

  // Columns drawer (shared universal Column Picker + unlimited custom views)
  const cd = document.getElementById("colsDrawer");
  cd.style.display = state.colsOpen ? "block" : "none";
  const cBtn = document.getElementById("btnToggleCols");
  cBtn.setAttribute("aria-expanded", String(state.colsOpen));
  cBtn.classList.toggle("btn-soft", state.colsOpen);
  if (state.colsOpen) {
    renderColumnPicker(cd, {
      scope: "screener",
      allCols: registry.cols,
      visibleIds: getVisibleColumnIds(),
      search: state.columnSearch,
      density: state.density,
      activeViewId: state.activeColViewId,
      onSearchChange: (q) => { state.columnSearch = q; },
      onDensityChange: (d) => {
        state.density = d;
        setDensity(d);
        renderTable();
        renderDrawers();
      },
      onChangeIds: (nextIds) => {
        state.customCols = nextIds;
        state.activeColViewId = null;
        refresh();
      },
      onReset: () => {
        state.customCols = null;
        state.activeColViewId = null;
        state.columnSearch = "";
        refresh();
      },
      onSelectView: (v) => {
        state.activeColViewId = v.id;
        state.customCols = v.cols.filter((id) => registry.byId[id]);
        refresh();
      }
    });
  }
}

function renderSelectionBar() {
  const bar = document.getElementById("selectionBar");
  const n = state.selected.size;
  if (!n) {
    bar.style.display = "none";
    return;
  }
  const visibleCodes = new Set(state.lastSorted.map((f) => f.code));
  const hiddenCount = Array.from(state.selected).filter((c) => !visibleCodes.has(c)).length;
  const selArr = Array.from(state.selected).filter((c) => core.validCodes.has(c));
  const eligibleSel = selArr.filter((c) => isPerformanceEligible(core.byCode[c]).ok);

  bar.style.display = "flex";
  bar.innerHTML = `
    <div>
      <strong>${n} selected</strong>
      ${hiddenCount ? `<span class="subtle"> (${hiddenCount} outside current filter)</span>` : ""}
    </div>
    <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
      <button type="button" class="btn btn-sm" id="btnSelExport">Export selected CSV</button>
      <button type="button" class="btn btn-sm" id="btnSelCompare" ${eligibleSel.length >= 2 && eligibleSel.length <= 5 ? "" : `disabled title="Select 2 to 5 eligible Growth plans to compare"`}>Compare (${eligibleSel.length})</button>
      <button type="button" class="btn btn-sm btn-primary" id="btnSelLab" ${eligibleSel.length >= 1 && eligibleSel.length <= 15 ? "" : `disabled title="Select 1 to 15 eligible Growth plans"`}>Add to Lab</button>
      <button type="button" class="btn btn-sm btn-ghost" id="btnSelClear">Clear</button>
    </div>
  `;
  bar.querySelector("#btnSelClear").addEventListener("click", () => {
    state.selected.clear();
    renderSelectionBar();
    renderTable();
  });
  bar.querySelector("#btnSelExport").addEventListener("click", () => {
    const rows = selArr.map((c) => core.byCode[c]);
    exportCsv(rows, "selected");
  });
  bar.querySelector("#btnSelCompare").addEventListener("click", () => {
    window.location.href = `compare.html?funds=${encodeURIComponent(eligibleSel.slice(0, 5).join(","))}${selectedHistoryRange()}${pinSuffix}`;
  });
  bar.querySelector("#btnSelLab").addEventListener("click", () => {
    stageLabTransfer({ codes: eligibleSel.slice(0, 15), source: "screener" });
    window.location.href = `backtest.html${pinFirst}`;
  });
}

function renderTable() {
  const scroll = document.getElementById("screenerTableScroll");
  const pag = document.getElementById("paginationBar");
  const ctx = getCtx();
  const cols = getEffectiveColumnIds().map((id) => registry.byId[id]).filter(Boolean);
  const total = state.lastSorted.length;
  const maxPage = Math.max(1, Math.ceil(total / state.size));
  if (state.page > maxPage) state.page = maxPage;
  const start = (state.page - 1) * state.size;
  const slice = state.lastSorted.slice(start, start + state.size);

  // Determine whether results mix plans/options so subline appears ONLY when meaningful
  const plansPresent = new Set(slice.map((f) => f.plan));
  const optsPresent = new Set(slice.map((f) => f.opt));
  const showVariantSubline = plansPresent.size > 1 || optsPresent.size > 1 || state.ast.scope.plan === "any" || state.ast.scope.option === "any";

  if (!total) {
    scroll.innerHTML = `
      <div style="padding:44px 20px;text-align:center;">
        <h3>No matching funds</h3>
        <p class="muted" style="margin:6px 0 16px;">No indexed plans satisfy all active filters.</p>
        <button type="button" class="btn btn-sm btn-primary" id="btnEmptyClear">Clear filters</button>
      </div>
    `;
    scroll.querySelector("#btnEmptyClear").addEventListener("click", resetFiltersToDefault);
    pag.innerHTML = "";
    return;
  }

  const pageSelectedCount = slice.filter((f) => state.selected.has(f.code)).length;
  const allPageChecked = slice.length > 0 && pageSelectedCount === slice.length;
  const sortInfo = (field) => {
    const idx = state.sort.findIndex((s) => s.field === field);
    if (idx < 0) return { active: false, ind: "", aria: "none" };
    const dir = state.sort[idx].dir;
    return { active: true, ind: `${dir === "desc" ? "↓" : "↑"}${state.sort.length > 1 ? idx + 1 : ""}`, aria: dir === "desc" ? "descending" : "ascending" };
  };
  const nameSort = sortInfo("name");

  scroll.className = `table-scroll density-${state.density}`;
  const monthOnly = cols.some(c => c.id.startsWith("monthly")) && !cols.some(c => c.axis === "daily");
  const heading = c => monthOnly && c.id.startsWith("monthly")
    ? c.id.slice(7).toUpperCase() + (c.id === "monthly1y" ? "" : " CAGR")
    : c.shortTitle || c.title;
  const widths = cols.map(c => c.align === "right"
    ? Math.max(94, heading(c).length * 8 + 48)
    : c.type === "date" ? 134 : 164);
  const metricsWidth = widths.reduce((total, w) => total + w, 0);
  scroll.innerHTML = `
    <table class="data-table screener-results" style="min-width:calc(var(--name-width) + ${metricsWidth}px)">
      <caption class="sr-only">Filtered mutual fund screener results (${total} matches)</caption>
      <colgroup><col class="name-width">${widths.map(w => `<col style="width:${w}px">`).join("")}</colgroup>
      <thead>
        <tr>
          <th class="sticky-col" scope="col" aria-sort="${nameSort.aria}">
            <div style="display:flex;align-items:center;gap:10px;">
              <input type="checkbox" id="chkSelectPage" aria-label="Select all funds on this page" ${allPageChecked ? "checked" : ""} style="accent-color:var(--accent);width:15px;height:15px;" />
              <button type="button" class="th-sort-btn" data-sort-col="name" data-active="${nameSort.active}">
                Fund name <span class="sort-ind">${nameSort.ind}</span>
              </button>
            </div>
          </th>
          ${cols.map((c) => {
            const si = sortInfo(c.id);
            return `
              <th scope="col" class="${c.align === "right" ? "num" : ""}" aria-sort="${si.aria}">
                <button type="button" class="th-sort-btn" data-sort-col="${escapeHtml(c.id)}" data-active="${si.active}" data-tip="${escapeHtml(c.explanation)}" data-tip-anchor="${escapeHtml(c.anchor || "")}">
                  ${escapeHtml(heading(c))} <span class="sort-ind">${si.ind}</span>
                </button>
              </th>
            `;
          }).join("")}
        </tr>
      </thead>
      <tbody>
        ${slice.map((f) => {
          const isExp = state.openCode === f.code;
          const isChk = state.selected.has(f.code);
          const subParts = [];
          if (showVariantSubline) subParts.push(`${f.plan} · ${f.opt}`);
          if (state.countPre2013 && families.taxonomy && Number(selectField(f, "pre2013Months", ctx, false)) > 0) subParts.push("Reg→Dir pre-2013");
          if (f.plan === "Direct" && core.meta.months[coverage[f.code]?.startIdx] < "2013-01") subParts.push("Includes pre-2013 NAVs");
          if (f.seg) subParts.push("Segregated");
          if (f.anom) subParts.push("Anomaly");
          if (f.status !== "Active") subParts.push(f.status);
          return `
            <tr data-code="${escapeHtml(f.code)}">
              <td class="sticky-col">
                <div class="fund-cell-inner">
                  <input type="checkbox" data-row-chk="${escapeHtml(f.code)}" aria-label="Select ${escapeHtml(f.name)}" ${isChk ? "checked" : ""} style="accent-color:var(--accent);width:15px;height:15px;margin-top:2px;flex-shrink:0;" />
                  <button type="button" class="row-exp-btn" data-row-exp="${escapeHtml(f.code)}" aria-expanded="${isExp}" aria-label="${isExp ? "Collapse" : "Expand"} preview for ${escapeHtml(f.name)}"><svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="M6 3l5 5-5 5" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/></svg></button>
                  <div style="min-width:0;">
                    <a class="fund-row-link" href="fund.html?code=${encodeURIComponent(f.code)}${selectedHistoryRange()}${pinSuffix}">${escapeHtml(f.name)}</a>
                    ${subParts.length ? `<div class="fund-row-sub">${escapeHtml(subParts.join(" · "))}</div>` : ""}
                  </div>
                </div>
              </td>
              ${cols.map((c) => {
                const typed = selectField(f, c.aliasOf || c.id, ctx, true);
                return `<td class="${c.align === "right" ? "num" : ""}">${renderTypedCell(c, typed, escapeHtml)}</td>`;
              }).join("")}
            </tr>
            ${isExp ? `
              <tr class="expanded-row">
                <td colspan="${cols.length + 1}">
                  <div id="preview_${escapeHtml(f.code)}"><div class="skel" style="height:220px;"></div></div>
                </td>
              </tr>
            ` : ""}
          `;
        }).join("")}
      </tbody>
    </table>
  `;

  const chkAll = scroll.querySelector("#chkSelectPage");
  if (chkAll) {
    chkAll.indeterminate = pageSelectedCount > 0 && pageSelectedCount < slice.length;
    chkAll.addEventListener("change", (e) => {
      for (const f of slice) {
        if (e.target.checked) state.selected.add(f.code);
        else state.selected.delete(f.code);
      }
      renderSelectionBar();
      renderTable();
    });
  }

  scroll.querySelectorAll("[data-row-chk]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const c = chk.getAttribute("data-row-chk");
      if (e.target.checked) state.selected.add(c);
      else state.selected.delete(c);
      renderSelectionBar();
      renderTable();
    });
  });

  scroll.querySelectorAll("[data-row-exp]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const c = btn.getAttribute("data-row-exp");
      state.openCode = state.openCode === c ? null : c;
      syncUrl();
      renderTable();
    });
  });

  scroll.querySelectorAll("[data-sort-col]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const field = btn.getAttribute("data-sort-col");
      const cur = state.sort[0];
      if (cur && cur.field === field && state.sort.length === 1) {
        if (cur.dir === "desc") state.sort = [{ field, dir: "asc" }];
        else state.sort = [{ field: "name", dir: "asc" }];
      } else {
        state.sort = [{ field, dir: field === "name" ? "asc" : "desc" }];
      }
      state.page = 1;
      refresh();
    });
  });

  // Pagination bar
  pag.innerHTML = `
    <span class="tabular">Rows ${(start + 1).toLocaleString("en-IN")}–${Math.min(start + state.size, total).toLocaleString("en-IN")} of ${total.toLocaleString("en-IN")}</span>
    <div style="display:flex;align-items:center;gap:8px;">
      <label class="subtle" style="display:inline-flex;align-items:center;gap:5px;">
        Per page
        <select class="select" id="selPageSize" style="height:30px;font-size:13px;">
          ${[25, 50, 100].map((n) => `<option value="${n}"${state.size === n ? " selected" : ""}>${n}</option>`).join("")}
        </select>
      </label>
      <button type="button" class="btn btn-sm" id="btnPrevPg" ${state.page <= 1 ? "disabled" : ""}>‹</button>
      <span class="tabular">Page ${state.page} / ${maxPage}</span>
      <button type="button" class="btn btn-sm" id="btnNextPg" ${state.page >= maxPage ? "disabled" : ""}>›</button>
    </div>
  `;
  pag.querySelector("#selPageSize")?.addEventListener("change", (e) => {
    state.size = Number(e.target.value);
    state.page = 1;
    syncUrl();
    renderTable();
  });
  pag.querySelector("#btnPrevPg")?.addEventListener("click", () => { if (state.page > 1) { state.page--; syncUrl(); renderTable(); } });
  pag.querySelector("#btnNextPg")?.addEventListener("click", () => { if (state.page < maxPage) { state.page++; syncUrl(); renderTable(); } });

  if (state.openCode && slice.some((f) => f.code === state.openCode)) {
    loadAndRenderRowPreview(state.openCode);
  }
}

async function loadAndRenderRowPreview(code) {
  const host = document.getElementById(`preview_${code}`);
  if (!host) return;
  const f = core.byCode[code];
  try {
    const [sMap, dMap] = await Promise.all([loadSeries([code]), loadDetails([code])]);
    if (state.openCode !== code || !document.body.contains(host)) return;
    const ser = sMap[code];
    const det = dMap[code];
    const info = inspectSeries(ser, core.meta.months);
    const aumDt = det?.aum_as_of || det?.rp?.as_of || null;

    host.innerHTML = `
      <div class="expanded-preview-grid">
        <div id="pvChart_${escapeHtml(code)}"></div>
        <div>
          <div style="font-weight:500;font-size:14px;margin-bottom:3px;">${escapeHtml(f.name)}</div>
          <div class="subtle" style="margin-bottom:10px;">${escapeHtml(f.cat)} · ${escapeHtml(f.plan)} · ${escapeHtml(f.opt)} · <span class="mono">${escapeHtml(f.code)}</span></div>
          <div class="fact-row"><span class="fact-lbl">NAV (${f.lastDt ? formatDateShort(f.lastDt) : "—"})</span><span class="fact-val">${fmtNav(f.nav)}</span></div>
          <div class="fact-row"><span class="fact-lbl">TER (${escapeHtml(f.plan)})</span><span class="fact-val">${f.ter !== null ? fmtPct(f.ter) : "—"}</span></div>
          <div class="fact-row"><span class="fact-lbl">Scheme AUM</span><span class="fact-val">${f.aum !== null ? fmtCrore(f.aum, 0) : "Not disclosed"}${aumDt ? `<small>${escapeHtml(aumDt)}</small>` : ""}</span></div>
          <div class="fact-row"><span class="fact-lbl">Completed history</span><span class="fact-val">${info.hasSeries ? `${formatMonthShort(info.startMonth)} – ${formatMonthShort(info.endMonth)}` : "None yet"}</span></div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:12px;">
            <a class="btn btn-sm btn-primary" href="fund.html?code=${encodeURIComponent(f.code)}${selectedHistoryRange()}${pinSuffix}">Full details →</a>
            <button type="button" class="btn btn-sm" id="pvLab_${escapeHtml(code)}" ${isPerformanceEligible(f).ok ? "" : "disabled"}>Add to Lab</button>
          </div>
        </div>
      </div>
    `;
    host.querySelector(`#pvLab_${code}`)?.addEventListener("click", () => {
      stageLabTransfer({ codes: [code], source: "screener" });
      window.location.href = `backtest.html${pinFirst}`;
    });

    const chartHost = host.querySelector(`#pvChart_${code}`);
    if (!info.hasSeries) {
      chartHost.innerHTML = `<div class="chart-card"><div class="chart-empty">No completed month-end NAV yet for ${escapeHtml(f.code)}.</div></div>`;
      return;
    }
    // Show the latest uninterrupted history, up to twenty years.
    const startIdx = Math.max(info.startIdx, info.endIdx - 240);
    let cleanStart = info.endIdx;
    for (let g = info.endIdx; g >= startIdx; g--) {
      if (checkContinuousWindow(ser, g, info.endIdx, core.meta.months).ok) cleanStart = g;
      else break;
    }
    if (cleanStart >= info.endIdx) {
      chartHost.innerHTML = `<div class="chart-card"><div class="chart-empty">Fewer than 2 continuous completed months available.</div></div>`;
      return;
    }
    const labels = core.meta.months.slice(cleanStart, info.endIdx + 1);
    const dates = core.meta.month_end_dates.slice(cleanStart, info.endIdx + 1);
    const baseNav = ser.v[cleanStart - ser.s];
    const values = [];
    for (let g = cleanStart; g <= info.endIdx; g++) values.push((100000 * ser.v[g - ser.s]) / baseNav);
    const series = [{ id: f.code, label: f.name, values }];
    if (allowsDefaultEquityReference(f.grp) && !["100822", "120716"].includes(f.code)) {
      const ref = buildAlignedReferenceSeries("nifty50_spliced", core.meta, sMap);
      const segment = ref?.values.slice(cleanStart, info.endIdx + 1);
      if (segment?.length === values.length && segment.every(v => Number.isFinite(v) && v > 0)) {
        series.push({ id: "ref", label: "UTI Nifty 50 · linked proxy", dashed: true, isRef: true,
          values: segment.map(v => 100000 * v / segment[0]) });
      }
    }
    renderLineChart(chartHost, {
      title: `Growth of ₹1,00,000 (${formatMonthShort(labels[0])} – ${formatMonthShort(labels[labels.length - 1])})`,
      subtitle: `${f.plan} · ${f.opt} · Month-end NAVs`,
      valueMode: "currency",
      height: 220,
      labels, dates,
      series,
      exportName: `mfindex-preview-${f.code}`,
      sourceLine: `AMFI ${f.code}${f.plan === "Direct" && labels[0] < "2013-01" ? " · Includes pre-2013 NAVs" : ""}`
    });
  } catch (err) {
    host.innerHTML = `<div class="banner banner--error">Could not load preview: ${escapeHtml(err.message)}</div>`;
  }
}

async function exportCsv(rowsToExport, scopeLabel = "filtered") {
  const deps = collectDepsForColumns(registry, getVisibleColumnIds());
  await ensureFamilies(deps);
  const cols = getEffectiveColumnIds().map((id) => registry.byId[id]).filter(Boolean);
  const ctx = getCtx();
  const sec = window.MF_SECURITY;
  const csv = (v) => sec ? sec.csvCell(v) : (v === null || v === undefined ? "" : String(v));

  const header = [
    "Code", "Name", "AMC", "ISIN", "Plan", "Option", "Status", "LastNAVDate", "CompletedEndDate", "ReleaseId",
    ...cols.map((c) => c.unit ? `${c.title} (${c.unit})` : c.title)
  ];
  const lines = [header.map(csv).join(",")];
  for (const f of rowsToExport) {
    const r = [f.code, f.name, f.amc, f.isin, f.plan, f.opt, f.status, f.lastDt || "", core.completedEndDate, core.releaseId];
    for (const c of cols) {
      const val = selectField(f, c.aliasOf || c.id, ctx, false);
      r.push(val === null || val === undefined ? "" : val);
    }
    lines.push(r.map(csv).join(","));
  }
  const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = `mfindex-screener-${scopeLabel}-${core.releaseId}.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  showToast(`Exported ${rowsToExport.length.toLocaleString("en-IN")} ${scopeLabel} rows to CSV.`);
}

async function refresh() {
  const seq = ++state.reqSeq;
  const deps = collectAllDeps();
  if (deps.some((d) => d !== "coverage" && !families[d])) {
    document.getElementById("resultCount").textContent = "Loading metrics…";
    await ensureFamilies(deps);
  }
  if (seq !== state.reqSeq) return; // stale async guard

  const ctx = getCtx();
  state.lastFiltered = evaluateAst(core.funds, state.ast, ctx, selectField);
  state.lastSorted = sortFunds(state.lastFiltered, state.sort, ctx, registry);

  document.getElementById("resultCount").textContent = `${state.lastSorted.length.toLocaleString("en-IN")} ${state.lastSorted.length === 1 ? "result" : "results"}`;
  document.getElementById("scopeSummary").textContent = describeScope(state.ast.scope);
  document.getElementById("btnSheetApply").textContent = `Apply (${state.lastSorted.length.toLocaleString("en-IN")})`;

  renderRail();
  renderViewsDropdown();
  renderActiveChips();
  renderTabs();
  renderDrawers();
  renderSelectionBar();
  renderTable();
  syncUrl();
}

function wireStaticControls() {
  document.getElementById("btnToggleQuery").addEventListener("click", () => {
    state.queryOpen = !state.queryOpen;
    if (state.queryOpen) { state.sortOpen = false; state.colsOpen = false; }
    renderDrawers();
    if (state.queryOpen) document.getElementById("dslInput").focus();
  });
  document.getElementById("btnToggleSort").addEventListener("click", () => {
    state.sortOpen = !state.sortOpen;
    if (state.sortOpen) { state.queryOpen = false; state.colsOpen = false; }
    renderDrawers();
  });
  document.getElementById("btnToggleCols").addEventListener("click", () => {
    state.colsOpen = !state.colsOpen;
    if (state.colsOpen) { state.queryOpen = false; state.sortOpen = false; }
    renderDrawers();
  });

  const dslInp = document.getElementById("dslInput");
  dslInp.addEventListener("input", () => {
    state.dslDraft = dslInp.value;
    state.dslDirty = true;
  });
  const applyDsl = () => {
    const raw = dslInp.value;
    const p = parseQuery(raw);
    if (!p.ok) {
      state.dslErrors = p.errors;
      state.dslDraft = raw;
      renderDrawers();
      return;
    }
    state.ast = p.ast;
    state.dslErrors = [];
    state.dslDirty = false;
    state.dslDraft = serializeQuery(state.ast);
    state.activePresetLabel = null;
    state.page = 1;
    refresh();
  };
  document.getElementById("btnDslApply").addEventListener("click", applyDsl);
  document.getElementById("btnDslCancel").addEventListener("click", () => {
    state.dslErrors = [];
    state.dslDirty = false;
    state.dslDraft = serializeQuery(state.ast);
    state.queryOpen = false;
    renderDrawers();
  });
  dslInp.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); applyDsl(); }
    else if (e.key === "Escape") { e.preventDefault(); state.queryOpen = false; state.dslErrors = []; renderDrawers(); }
  });
  document.getElementById("btnDslHelp").addEventListener("click", () => {
    state.helpOpen = !state.helpOpen;
    renderDrawers();
  });

  document.getElementById("btnApplySort").addEventListener("click", () => {
    const pField = document.getElementById("sortPrimaryField").value;
    const pDir = document.getElementById("sortPrimaryDir").value;
    const sField = document.getElementById("sortSecondaryField").value;
    const sDir = document.getElementById("sortSecondaryDir").value;
    state.sort = [{ field: pField, dir: pDir }];
    if (sField && sField !== pField) state.sort.push({ field: sField, dir: sDir });
    state.page = 1;
    refresh();
  });
  document.getElementById("btnClearSort").addEventListener("click", () => {
    state.sort = [{ field: "name", dir: "asc" }];
    state.page = 1;
    refresh();
  });

  document.getElementById("btnExportCsv").addEventListener("click", () => exportCsv(state.lastSorted, "filtered"));

  const viewsBtn = document.getElementById("btnViewsMenu");
  const viewsMenu = document.getElementById("viewsMenuDrop");
  viewsBtn?.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = !viewsMenu.classList.contains("open");
    viewsMenu.classList.toggle("open", open);
    viewsBtn.setAttribute("aria-expanded", String(open));
    if (open) renderViewsDropdown();
  });
  document.addEventListener("click", (e) => {
    if (viewsMenu && !e.target.closest?.("#viewsMenuDrop") && !e.target.closest?.("#btnViewsMenu")) {
      viewsMenu.classList.remove("open");
      viewsBtn?.setAttribute("aria-expanded", "false");
    }
  });

  document.getElementById("btnSaveView").addEventListener("click", () => {
    const name = window.prompt("Name for this saved screener view:", state.activePresetLabel || `Screen (${state.lastSorted.length})`);
    if (!name || !name.trim()) return;
    const views = getScreenerViews();
    views.unshift({
      id: `sv_${Date.now()}`,
      name: name.trim().slice(0, 48),
      q: serializeQuery(state.ast),
      tab: state.tab,
      cols: state.customCols,
      sort: state.sort,
      ts: new Date().toISOString().slice(0, 10)
    });
    const ok = saveScreenerViews(views);
    showToast(ok ? `Saved view "${name.trim()}".` : "Saved in memory only (storage unavailable).", { error: !ok });
    renderViewsDropdown();
    renderRail();
  });

  // Mobile filter sheet
  const openSheet = () => {
    document.getElementById("filterSheetBackdrop").classList.add("open");
    document.getElementById("filterSheet").classList.add("open");
    renderRail();
  };
  const closeSheet = () => {
    document.getElementById("filterSheetBackdrop").classList.remove("open");
    document.getElementById("filterSheet").classList.remove("open");
  };
  document.getElementById("btnOpenMobileFilters").addEventListener("click", openSheet);
  document.getElementById("btnCloseSheet").addEventListener("click", closeSheet);
  document.getElementById("filterSheetBackdrop").addEventListener("click", closeSheet);
  document.getElementById("btnSheetApply").addEventListener("click", closeSheet);
  document.getElementById("btnSheetReset").addEventListener("click", () => { resetFiltersToDefault(); });
}

async function boot() {
  try {
    core = await loadCore();
    coverage = await loadCoverage();
    registry = buildColumnRegistry(core.meta.completed_end_month, core.meta.months[0]);
    updateFooterAndPin({
      releaseId: core.releaseId,
      dataAsOf: core.dataAsOf,
      completedEndDate: core.completedEndDate
    }, core.pinnedByUrl ? core.releaseId : null);
    parseUrl();
    wireStaticControls();
    await refresh();
  } catch (err) {
    renderFatalLoadError(document.getElementById("screenerFatal"), err, () => boot());
  }
}

boot();
