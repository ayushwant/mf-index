/* Saved hub (Stitch D8): Saved screens, custom column views, bookmarks, saved comparisons,
 * Portfolio Lab mixes, recently viewed funds, and single-file JSON backup/restore.
 */

import { mountShell, updateFooterAndPin, showToast, renderFatalLoadError } from "../ui/shell.mjs";
import { confirmDialog } from "../ui/dialog.mjs";
import { loadCore, getPinnedReleaseFromUrl } from "../data_client.js";
import { escapeHtml } from "../ui/formats.mjs";
import {
  getBookmarks, toggleBookmark, getRecentFunds,
  getScreenerViews, saveScreenerViews,
  getColumnViews, saveColumnViews,
  getSavedComparisons, saveSavedComparisons,
  readPref, exportAllLocalData, importAllLocalData, stageLabTransfer
} from "../state/prefs.mjs";

const pinnedRelease = getPinnedReleaseFromUrl();
const pinSuffix = pinnedRelease ? `&release=${encodeURIComponent(pinnedRelease)}` : "";
const pinFirst = pinnedRelease ? `?release=${encodeURIComponent(pinnedRelease)}` : "";

mountShell({ activePage: "saved", title: "Saved", pinnedReleaseId: pinnedRelease });

const root = document.getElementById("savedRoot");
let core = null;

function copyShareUrl(relUrl, label) {
  const full = new URL(relUrl, window.location.href).toString();
  navigator.clipboard?.writeText(full).then(
    () => showToast(`Copied share link for "${label}".`),
    () => showToast(full)
  );
}

function render() {
  const screens = getScreenerViews();
  const colScopes = [
    ["screener", "Screener"],
    ["compare", "Compare"],
    ["lab", "Portfolio Lab"]
  ];
  const allColViews = colScopes.flatMap(([scope, label]) => getColumnViews(scope).map((v) => ({ ...v, scope, scopeLabel: label })));
  const bookmarks = Array.from(getBookmarks()).map((c) => core?.byCode?.[c]).filter(Boolean);
  const comparisons = getSavedComparisons();
  const recent = getRecentFunds();
  const labWs = readPref("labWorkspace", null);
  const labPorts = labWs && Array.isArray(labWs.order)
    ? labWs.order.map((id) => ({ id, ...labWs.portfolios?.[id] })).filter((p) => p && p.name)
    : [];

  root.innerHTML = `
    <h1>Saved on this browser</h1>
    <p class="subtle" style="text-align:center;max-width:62ch;margin:-8px auto 22px;">
      Everything stays privately in this browser's local storage — no login required. Export a single backup JSON to move your workspace to another device.
    </p>

    <div class="saved-backup-bar">
      <div>
        <strong style="font-size:14px;">Portable backup</strong>
        <div class="subtle">Includes portfolios, saved screens, custom column views, bookmarks, comparisons, and theme.</div>
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="btn btn-sm" id="btnExportAll">Export all (JSON)</button>
        <label class="btn btn-sm" style="cursor:pointer;">
          Import backup
          <input type="file" id="inpImportAll" accept="application/json,.json" hidden />
        </label>
      </div>
    </div>

    <div class="two-col-grid" style="margin-top:20px;">
      <!-- Saved Screens -->
      <section class="panel panel-pad">
        <div class="section-head" style="margin-bottom:10px;">
          <h2>Saved screens (${screens.length})</h2>
          <a class="btn btn-sm" href="screener.html${pinFirst}">Open Screener →</a>
        </div>
        ${screens.length ? `
          <div class="saved-list">
            ${screens.map((v, i) => {
              const qs = new URLSearchParams();
              if (v.q) qs.set("q", v.q);
              if (v.tab) qs.set("tab", v.tab);
              if (v.cols?.length) qs.set("cols", v.cols.join(","));
              if (v.sort?.length) qs.set("sort", v.sort.map((s) => `${s.field}:${s.dir}`).join(","));
              if (pinnedRelease) qs.set("release", pinnedRelease);
              const href = `screener.html?${qs.toString()}`;
              return `
                <div class="saved-row">
                  <div style="min-width:0;flex:1;">
                    <a href="${escapeHtml(href)}" class="saved-row-title">${escapeHtml(v.name)}</a>
                    <div class="subtle mono" style="font-size:11.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${escapeHtml(v.q || "Default scope")}</div>
                  </div>
                  <div style="display:flex;gap:4px;flex-shrink:0;">
                    <button type="button" class="btn btn-sm btn-ghost" data-sv-ren="${i}" title="Rename">Rename</button>
                    <button type="button" class="btn btn-sm btn-ghost" data-sv-copy="${escapeHtml(href)}" data-sv-lbl="${escapeHtml(v.name)}" title="Copy link">Copy</button>
                    <button type="button" class="pill-x" data-sv-del="${i}" aria-label="Delete ${escapeHtml(v.name)}">×</button>
                  </div>
                </div>
              `;
            }).join("")}
          </div>
        ` : `<p class="subtle" style="margin:0;">No saved screens yet. Open Screener and click <strong>Save view</strong> to bookmark filters, sort order, and columns.</p>`}
      </section>

      <!-- Custom Column Views -->
      <section class="panel panel-pad">
        <div class="section-head" style="margin-bottom:10px;">
          <h2>Custom column views (${allColViews.length})</h2>
        </div>
        ${allColViews.length ? `
          <div class="saved-list">
            ${allColViews.map((v) => `
              <div class="saved-row">
                <div style="min-width:0;flex:1;">
                  <div class="saved-row-title">${escapeHtml(v.name)} <span class="pill">${escapeHtml(v.scopeLabel)}</span></div>
                  <div class="subtle" style="font-size:12px;">${v.cols?.length || 0} columns · saved ${escapeHtml(v.ts || "—")}</div>
                </div>
                <div style="display:flex;gap:4px;flex-shrink:0;">
                  <button type="button" class="btn btn-sm btn-ghost" data-cv-ren="${escapeHtml(v.scope)}:${escapeHtml(v.id)}">Rename</button>
                  <button type="button" class="pill-x" data-cv-del="${escapeHtml(v.scope)}:${escapeHtml(v.id)}" aria-label="Delete ${escapeHtml(v.name)}">×</button>
                </div>
              </div>
            `).join("")}
          </div>
        ` : `<p class="subtle" style="margin:0;">No custom column views yet. Open <strong>Columns</strong> in Screener, Compare, or Portfolio Lab and click <strong>+ Save view</strong>.</p>`}
      </section>
    </div>

    <!-- Bookmarks -->
    <section class="panel panel-pad" style="margin-top:16px;">
      <div class="section-head" style="margin-bottom:10px;">
        <h2>Bookmarked funds (${bookmarks.length})</h2>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          ${bookmarks.length >= 2 && bookmarks.length <= 5 ? `<a class="btn btn-sm" href="compare.html?funds=${encodeURIComponent(bookmarks.map((f) => f.code).join(","))}${pinSuffix}">Compare all</a>` : ""}
          ${bookmarks.length >= 1 && bookmarks.length <= 15 ? `<button type="button" class="btn btn-sm btn-soft" id="btnBmToLab">Send to Lab</button>` : ""}
        </div>
      </div>
      ${bookmarks.length ? `
        <div class="saved-list">
          ${bookmarks.map((f) => `
            <div class="saved-row">
              <div style="min-width:0;flex:1;">
                <a href="fund.html?code=${encodeURIComponent(f.code)}${pinSuffix}" class="saved-row-title">${escapeHtml(f.name)}</a>
                <div class="subtle" style="font-size:12px;">${escapeHtml(f.cat)} · ${escapeHtml(f.plan)} · ${escapeHtml(f.opt)} · <span class="mono">${escapeHtml(f.code)}</span></div>
              </div>
              <button type="button" class="pill-x" data-bm-rm="${escapeHtml(f.code)}" aria-label="Remove bookmark ${escapeHtml(f.name)}">×</button>
            </div>
          `).join("")}
        </div>
      ` : `<p class="subtle" style="margin:0;">No bookmarks yet. Click <strong>☆ Bookmark</strong> on any Fund Details page to build a shortlist.</p>`}
    </section>

    <div class="two-col-grid" style="margin-top:16px;">
      <!-- Saved Comparisons -->
      <section class="panel panel-pad">
        <div class="section-head" style="margin-bottom:10px;">
          <h2>Saved comparisons (${comparisons.length})</h2>
          <a class="btn btn-sm" href="compare.html${pinFirst}">Open Compare →</a>
        </div>
        ${comparisons.length ? `
          <div class="saved-list">
            ${comparisons.map((c, i) => `
              <div class="saved-row">
                <div style="min-width:0;flex:1;">
                  <a href="compare.html?funds=${encodeURIComponent((c.codes || []).join(","))}${pinSuffix}" class="saved-row-title">${escapeHtml(c.name || `Comparison ${i + 1}`)}</a>
                  <div class="subtle" style="font-size:12px;">${(c.codes || []).length} funds · ${escapeHtml(c.mode || "lumpsum")} · ${escapeHtml(c.range || "5y")}</div>
                </div>
                <button type="button" class="pill-x" data-cmp-del="${i}" aria-label="Delete comparison">×</button>
              </div>
            `).join("")}
          </div>
        ` : `<p class="subtle" style="margin:0;">No saved comparisons yet.</p>`}
      </section>

      <!-- Portfolio Lab -->
      <section class="panel panel-pad">
        <div class="section-head" style="margin-bottom:10px;">
          <h2>Portfolio Lab mixes (${labPorts.length})</h2>
          <a class="btn btn-sm" href="backtest.html${pinFirst}">Open Lab →</a>
        </div>
        ${labPorts.length ? `
          <div class="saved-list">
            ${labPorts.map((p) => `
              <div class="saved-row">
                <div style="min-width:0;flex:1;">
                  <a href="backtest.html${pinFirst}" class="saved-row-title">${escapeHtml(p.name)}</a>
                  <div class="subtle" style="font-size:12px;">${(p.holdings || []).length} funds</div>
                </div>
              </div>
            `).join("")}
          </div>
        ` : `<p class="subtle" style="margin:0;">No portfolios created yet.</p>`}
      </section>
    </div>

    ${recent.length ? `
      <section class="panel panel-pad" style="margin-top:16px;">
        <h2 style="margin-bottom:10px;">Recently viewed funds</h2>
        <div class="recent-strip" style="margin-top:0;">
          ${recent.map((r) => `
            <a class="recent-chip" href="fund.html?code=${encodeURIComponent(r.code)}${pinSuffix}">
              <span style="font-weight:500;">${escapeHtml(r.name)}</span>
              <span class="subtle">${escapeHtml(r.plan)} · ${escapeHtml(r.code)}</span>
            </a>
          `).join("")}
        </div>
      </section>
    ` : ""}
  `;

  root.querySelector("#btnExportAll")?.addEventListener("click", () => {
    const bundle = exportAllLocalData();
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: "application/json" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `mfindex-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    showToast("Exported local workspace backup JSON.");
  });

  root.querySelector("#inpImportAll")?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const parsed = JSON.parse(await file.text());
      const res = importAllLocalData(parsed);
      if (!res.ok) showToast(res.error, { error: true });
      else {
        showToast(`Restored ${res.restored} saved items.`);
        render();
      }
    } catch {
      showToast("Could not parse backup JSON file.", { error: true });
    }
    e.target.value = "";
  });

  root.querySelector("#btnBmToLab")?.addEventListener("click", () => {
    stageLabTransfer({ codes: bookmarks.slice(0, 15).map((f) => f.code), source: "saved" });
    window.location.href = `backtest.html${pinFirst}`;
  });

  root.querySelectorAll("[data-bm-rm]").forEach((btn) => {
    btn.addEventListener("click", () => { toggleBookmark(btn.dataset.bmRm); render(); });
  });

  root.querySelectorAll("[data-sv-copy]").forEach((btn) => {
    btn.addEventListener("click", () => copyShareUrl(btn.dataset.svCopy, btn.dataset.svLbl));
  });

  root.querySelectorAll("[data-sv-ren]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const list = getScreenerViews();
      const idx = Number(btn.dataset.svRen);
      if (!list[idx]) return;
      const next = window.prompt("Rename saved screen:", list[idx].name);
      if (!next || !next.trim()) return;
      list[idx].name = next.trim().slice(0, 48);
      saveScreenerViews(list);
      render();
    });
  });

  root.querySelectorAll("[data-sv-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const list = getScreenerViews();
      const idx = Number(btn.dataset.svDel);
      if (!list[idx]) return;
      const ok = await confirmDialog({ title: "Delete saved screen?", body: `Remove "${list[idx].name}"?`, confirmLabel: "Delete", danger: true, opener: btn });
      if (!ok) return;
      list.splice(idx, 1);
      saveScreenerViews(list);
      render();
    });
  });

  root.querySelectorAll("[data-cv-ren]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const [scope, id] = btn.dataset.cvRen.split(":");
      const list = getColumnViews(scope);
      const item = list.find((x) => x.id === id);
      if (!item) return;
      const next = window.prompt("Rename column view:", item.name);
      if (!next || !next.trim()) return;
      item.name = next.trim().slice(0, 48);
      saveColumnViews(scope, list);
      render();
    });
  });

  root.querySelectorAll("[data-cv-del]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const [scope, id] = btn.dataset.cvDel.split(":");
      const list = getColumnViews(scope);
      const idx = list.findIndex((x) => x.id === id);
      if (idx < 0) return;
      const ok = await confirmDialog({ title: "Delete column view?", body: `Remove "${list[idx].name}"?`, confirmLabel: "Delete", danger: true, opener: btn });
      if (!ok) return;
      list.splice(idx, 1);
      saveColumnViews(scope, list);
      render();
    });
  });

  root.querySelectorAll("[data-cmp-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const list = getSavedComparisons();
      list.splice(Number(btn.dataset.cmpDel), 1);
      saveSavedComparisons(list);
      render();
    });
  });
}

async function boot() {
  try {
    core = await loadCore();
    updateFooterAndPin({
      releaseId: core.releaseId,
      dataAsOf: core.dataAsOf,
      completedEndDate: core.completedEndDate
    }, core.pinnedByUrl ? core.releaseId : null);
    render();
  } catch (err) {
    renderFatalLoadError(root, err, () => boot());
  }
}

boot();
