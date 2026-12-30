/* Reusable universal Columns + Unlimited Custom Column Views picker for Screener, Compare, and Portfolio Lab.
 * Clearly distinguishes dynamic window-computed metrics from static disclosures / daily fields.
 */

import { escapeHtml } from "./formats.mjs";
import { getColumnViews, saveColumnViews } from "../state/prefs.mjs";
import { showToast } from "./shell.mjs";
import { confirmDialog } from "./dialog.mjs";

/**
 * Render an inline Columns & Custom Views drawer/panel into `container`.
 * @param {HTMLElement} container
 * @param {Object} opts
 *   scope: "screener" | "compare" | "lab"
 *   allCols: Array<{ id, title, shortTitle, axis?, kind?, tab?, subgroup? }>
 *   visibleIds: string[]
 *   search: string
 *   onChangeIds: (nextIds: string[]) => void
 *   onReset: () => void
 *   onSearchChange?: (q: string) => void
 *   density?: "comfortable" | "compact"
 *   onDensityChange?: (d: "comfortable" | "compact") => void
 *   activeViewId?: string | null
 *   onSelectView?: (viewObj) => void
 */
export function renderColumnPicker(container, opts) {
  if (!container) return;
  const {
    scope,
    allCols,
    visibleIds,
    search = "",
    onChangeIds,
    onReset,
    onSearchChange,
    density = null,
    onDensityChange = null,
    activeViewId = null,
    onSelectView = null
  } = opts;

  const byId = Object.fromEntries(allCols.map((c) => [c.id, c]));
  const ordered = visibleIds.filter((id) => byId[id]);
  const vis = new Set(ordered);
  const views = getColumnViews(scope);

  const badgeFor = (c) => {
    if (c.kind === "dynamic") return `<span class="col-tag col-tag--dyn">window</span>`;
    if (c.kind === "static") return `<span class="col-tag">static</span>`;
    if (c.axis === "daily") return `<span class="col-tag">daily</span>`;
    return "";
  };

  container.innerHTML = `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:10px;flex-wrap:wrap;">
      <strong style="font-size:13.5px;">Choose visible columns (${ordered.length})</strong>
      <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
        ${density && onDensityChange ? `
          <div class="screener-sub-btns">
            <button type="button" class="btn btn-sm${density === "comfortable" ? " btn-soft" : ""}" data-cp-dens="comfortable">Comfortable</button>
            <button type="button" class="btn btn-sm${density === "compact" ? " btn-soft" : ""}" data-cp-dens="compact">Compact</button>
          </div>
        ` : ""}
        <button type="button" class="btn btn-sm btn-soft" data-cp-save-view>+ Save view</button>
        <button type="button" class="btn btn-sm" data-cp-reset>Default</button>
      </div>
    </div>

    ${views.length ? `
      <div class="col-views-strip" aria-label="Saved custom column views">
        <span class="subtle" style="font-size:12px;">Custom views (${views.length}):</span>
        ${views.map((v) => `
          <span class="col-view-chip${activeViewId === v.id ? " active" : ""}">
            <button type="button" class="col-view-load" data-cp-load="${escapeHtml(v.id)}">${escapeHtml(v.name)}</button>
            <button type="button" class="pill-x" data-cp-upd="${escapeHtml(v.id)}" title="Update '${escapeHtml(v.name)}' with current columns" aria-label="Update view ${escapeHtml(v.name)}">↻</button>
            <button type="button" class="pill-x" data-cp-del="${escapeHtml(v.id)}" title="Delete '${escapeHtml(v.name)}'" aria-label="Delete view ${escapeHtml(v.name)}">×</button>
          </span>
        `).join("")}
      </div>
    ` : ""}

    <div class="column-order" aria-label="Visible columns in order">
      ${ordered.map((id, i) => `<span>
        <button type="button" data-shift="-1" data-position="${i}" aria-label="Move ${escapeHtml(byId[id].title || byId[id].label)} left" ${i ? "" : "disabled"}>‹</button>
        ${escapeHtml(byId[id].shortTitle || byId[id].label)}
        <button type="button" data-shift="1" data-position="${i}" aria-label="Move ${escapeHtml(byId[id].title || byId[id].label)} right" ${i === ordered.length - 1 ? "disabled" : ""}>›</button>
      </span>`).join("")}
    </div>

    <input class="input" data-cp-search type="search" placeholder="Find columns by name, period, or tag…" aria-label="Find columns" value="${escapeHtml(search)}" style="margin:10px 0;width:min(100%,340px);">

    <div class="column-options">
      ${allCols.map((c) => `
        <label class="facet-row" style="justify-content:flex-start;gap:6px;font-size:13px;">
          <input type="checkbox" data-cp-chk="${escapeHtml(c.id)}" ${vis.has(c.id) ? "checked" : ""} />
          <span>${escapeHtml(c.title || c.label)}</span>
          ${badgeFor(c)}
        </label>
      `).join("")}
    </div>
  `;

  const searchInp = container.querySelector("[data-cp-search]");
  const applyFilter = () => {
    const q = searchInp.value;
    if (onSearchChange) onSearchChange(q);
    const tokens = q.toLowerCase().trim().split(/\s+/).filter(Boolean);
    for (const inp of container.querySelectorAll("[data-cp-chk]")) {
      const c = byId[inp.dataset.cpChk];
      const hay = [c.title, c.label, c.id, c.tab, c.subgroup, c.shortTitle, c.axis, c.kind].join(" ").toLowerCase();
      inp.parentElement.hidden = tokens.length > 0 && !tokens.every((t) => hay.includes(t));
    }
  };
  searchInp.addEventListener("input", applyFilter);
  applyFilter();

  container.querySelectorAll("[data-shift]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const i = Number(btn.dataset.position);
      const j = i + Number(btn.dataset.shift);
      const next = ordered.slice();
      [next[i], next[j]] = [next[j], next[i]];
      onChangeIds(next);
    });
  });

  container.querySelectorAll("[data-cp-chk]").forEach((chk) => {
    chk.addEventListener("change", (e) => {
      const next = ordered.slice();
      const id = chk.dataset.cpChk;
      if (e.target.checked) {
        if (!next.includes(id)) next.push(id);
      } else if (next.length > 1) {
        const idx = next.indexOf(id);
        if (idx >= 0) next.splice(idx, 1);
      } else {
        e.target.checked = true;
        return;
      }
      onChangeIds(next);
    });
  });

  container.querySelector("[data-cp-reset]")?.addEventListener("click", () => onReset());

  container.querySelectorAll("[data-cp-dens]").forEach((btn) => {
    btn.addEventListener("click", () => onDensityChange?.(btn.dataset.cpDens));
  });

  container.querySelector("[data-cp-save-view]")?.addEventListener("click", () => {
    const name = window.prompt(`Name this custom column view (${ordered.length} columns):`, `My View ${views.length + 1}`);
    if (!name || !name.trim()) return;
    const item = {
      id: `cv_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      name: name.trim().slice(0, 48),
      cols: ordered.slice(),
      pinned: true,
      ts: new Date().toISOString().slice(0, 10)
    };
    const next = [...views, item];
    saveColumnViews(scope, next);
    showToast(`Saved column view "${item.name}".`);
    if (onSelectView) onSelectView(item);
    else renderColumnPicker(container, opts);
  });

  container.querySelectorAll("[data-cp-load]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const v = views.find((x) => x.id === btn.dataset.cpLoad);
      if (!v) return;
      if (onSelectView) onSelectView(v);
      else onChangeIds(v.cols.filter((id) => byId[id]));
    });
  });

  container.querySelectorAll("[data-cp-upd]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const list = getColumnViews(scope);
      const v = list.find((x) => x.id === btn.dataset.cpUpd);
      if (!v) return;
      v.cols = ordered.slice();
      v.ts = new Date().toISOString().slice(0, 10);
      saveColumnViews(scope, list);
      showToast(`Updated "${v.name}" with current ${ordered.length} columns.`);
    });
  });

  container.querySelectorAll("[data-cp-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const list = getColumnViews(scope);
      const idx = list.findIndex((x) => x.id === btn.dataset.cpDel);
      if (idx < 0) return;
      const ok = await confirmDialog({
        title: "Delete column view?",
        body: `Remove "${list[idx].name}" from this browser?`,
        confirmLabel: "Delete",
        danger: true,
        opener: btn
      });
      if (!ok) return;
      list.splice(idx, 1);
      saveColumnViews(scope, list);
      renderColumnPicker(container, opts);
    });
  });
}
