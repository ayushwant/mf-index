/* Grouped ARIA search combobox (Funds, Categories, Fund houses, Pages) with zero performance bias.
 * Searches the full web index (including non-default plans/options), handles stale responses,
 * exact code / ISIN first, aliases (PPFAS, ABSL, SBI), and full keyboard navigation.
 */

import { searchFunds, normalizeSearchKey } from "../domain/decode.mjs";
import { getGroupSlug, getCategoryId } from "../domain/cohorts.mjs";
import { escapeHtml } from "./formats.mjs";

const PAGES_LIST = [
  { label: "Home", desc: "Search, shortcuts & category performance", href: "index.html", keys: "home explore overview" },
  { label: "Screener", desc: "Filter, query, sort & export all indexed plans", href: "screener.html", keys: "screener filter query dsl csv" },
  { label: "Compare Funds", desc: "Side-by-side comparison of 2–5 funds", href: "compare.html", keys: "compare side by side" },
  { label: "Portfolio Lab", desc: "Build and compare up to 20 hypothetical mixes", href: "backtest.html", keys: "lab portfolio backtest sip rebalance" },
  { label: "Category Explorer", desc: "Return matrix, quartile spreads & constituents", href: "categories.html", keys: "category explorer matrix" },
  { label: "Data & Methodology", desc: "Release versions, sources, formulas & limits", href: "methodology.html", keys: "data methodology sources formulas limitations" }
];

export function mountGroupedSearch(container, opts = {}) {
  const placeholder = opts.placeholder || "Search a fund, AMC, category, code or ISIN…";
  const isHero = !!opts.hero;
  const useDropdown = opts.dropdown !== undefined ? !!opts.dropdown : (isHero || opts.inline !== false);
  const listId = `gs_${Math.random().toString(36).slice(2, 9)}`;

  container.innerHTML = `
    <div class="search-box-wrap">
      <div style="position:relative;display:flex;align-items:center;">
        <svg width="${isHero ? 17 : 15}" height="${isHero ? 17 : 15}" viewBox="0 0 20 20" fill="none" aria-hidden="true"
          style="position:absolute;left:${isHero ? 15 : 11}px;color:var(--ink-muted);pointer-events:none;">
          <circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="1.6"/>
          <path d="M13.5 13.5L17.5 17.5" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>
        </svg>
        <input
          type="search"
          class="input ${isHero ? "hero-search-input" : ""}"
          style="width:100%;padding-left:${isHero ? 42 : 34}px;padding-right:${isHero ? 64 : 36}px;"
          placeholder="${escapeHtml(placeholder)}"
          autocomplete="off"
          spellcheck="false"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded="false"
          aria-controls="${listId}"
          aria-label="Search funds, categories, fund houses, and pages"
        />
        <button type="button" class="btn-ghost" data-clear aria-label="Clear search"
          style="display:none;position:absolute;right:${isHero ? 44 : 8}px;border:none;border-radius:6px;width:28px;height:28px;cursor:pointer;font-size:15px;">×</button>
        ${isHero ? `<span class="kbd-hint" aria-hidden="true" style="position:absolute;right:14px;">⌘K</span>` : ""}
      </div>
      <div class="search-results ${useDropdown ? "search-results--dropdown" : ""}" id="${listId}" role="listbox"></div>
    </div>
  `;

  const input = container.querySelector("input");
  const clearBtn = container.querySelector("[data-clear]");
  const listEl = container.querySelector(`#${listId}`);

  let core = null;
  let coreLoading = false;
  let coreError = null;
  let flatOptions = [];
  let activeIdx = -1;
  let reqSeq = 0;
  let debounceTimer = null;

  const pin = opts.pinnedReleaseId || new URLSearchParams(window.location.search).get("release");
  const pinParam = pin ? `&release=${encodeURIComponent(pin)}` : "";
  const pinFirst = pin ? `?release=${encodeURIComponent(pin)}` : "";

  async function ensureCore() {
    if (core) return core;
    if (coreLoading) return null;
    coreLoading = true;
    try {
      core = await opts.loadData();
      coreError = null;
      return core;
    } catch (err) {
      coreError = err;
      return null;
    } finally {
      coreLoading = false;
    }
  }

  function renderGroups(rawQ) {
    const seq = ++reqSeq;
    const q = normalizeSearchKey(rawQ);
    clearBtn.style.display = rawQ ? "inline-flex" : "none";

    if (!core && !coreError) {
      listEl.innerHTML = `<div style="padding:14px;color:var(--ink-secondary);font-size:13.5px;">Loading catalogue…</div>`;
      if (useDropdown) listEl.classList.add("open");
      input.setAttribute("aria-expanded", "true");
      ensureCore().then(() => {
        if (seq === reqSeq) renderGroups(input.value);
      });
      return;
    }

    if (coreError && !core) {
      listEl.innerHTML = `<div style="padding:14px;color:var(--neg);font-size:13.5px;">Search unavailable: ${escapeHtml(coreError.message)}</div>`;
      if (useDropdown) listEl.classList.add("open");
      return;
    }

    const groups = [];
    flatOptions = [];

    // 1. Funds (full web index — including non-default codes!)
    const fRes = searchFunds(core.funds, rawQ, {
      limit: opts.fundsOnly ? 20 : 8,
      filter: opts.fundFilter || null
    });
    if (fRes.items.length) {
      const rows = fRes.items.map((item) => {
        const f = item.fund;
        const metaParts = [f.cat, `${f.plan} · ${f.opt}`];
        if (f.seg) metaParts.push("Segregated");
        if (f.anom) metaParts.push("Anomaly");
        if (item.matchedPrev) metaParts.push(`formerly ${item.matchedPrev}`);
        return {
          type: "fund",
          fund: f,
          title: f.name,
          meta: metaParts.join(" · "),
          right: f.code,
          href: `fund.html?code=${encodeURIComponent(f.code)}${pinParam}`
        };
      });
      if (!opts.fundsOnly && q && fRes.total > fRes.items.length) {
        rows.push({
          type: "link",
          title: `View all ${fRes.total.toLocaleString("en-IN")} matching plans in Screener →`,
          meta: "Searches across all plans and options",
          right: "",
          href: `screener.html?q=${encodeURIComponent(`plan:any option:any status:any seg:any anom:any name:"${rawQ.replace(/"/g, "")}"`)}${pinParam}`
        });
      }
      groups.push({ label: "Funds", items: rows });
    }

    if (!opts.fundsOnly) {
      // 2. Categories
      const catSeen = new Map();
      for (const f of core.funds) {
        if (!catSeen.has(`${f.grp}::${f.cat}`)) {
          catSeen.set(`${f.grp}::${f.cat}`, { grp: f.grp, cat: f.cat, count: 0 });
        }
        if (f.status === "Active" && f.plan === "Direct" && f.opt === "Growth" && !f.seg && !f.anom) {
          catSeen.get(`${f.grp}::${f.cat}`).count++;
        }
      }
      const catMatches = Array.from(catSeen.values())
        .filter((c) => !q || normalizeSearchKey(`${c.grp} ${c.cat}`).includes(q))
        .sort((a, b) => b.count - a.count || a.cat.localeCompare(b.cat))
        .slice(0, q ? 4 : 3);
      if (catMatches.length && q) {
        groups.push({
          label: "Categories",
          items: catMatches.map((c) => ({
            type: "link",
            title: c.cat,
            meta: `${c.grp} · ${c.count} Direct Growth funds`,
            right: "Explore",
            href: `categories.html?group=${encodeURIComponent(getGroupSlug(c.grp))}&category=${encodeURIComponent(getCategoryId(c.grp, c.cat))}&plan=direct${pinParam}`
          }))
        });
      }

      // 3. Fund houses (AMCs + aliases)
      if (q) {
        const amcCounts = new Map();
        for (const f of core.funds) {
          if (!amcCounts.has(f.amc)) {
            amcCounts.set(f.amc, { amc: f.amc, alias: f.amcAliases || "", count: 0 });
          }
          if (f.status === "Active" && f.plan === "Direct" && f.opt === "Growth" && !f.seg && !f.anom) {
            amcCounts.get(f.amc).count++;
          }
        }
        const amcMatches = Array.from(amcCounts.values())
          .filter((a) => normalizeSearchKey(`${a.amc} ${a.alias}`).includes(q))
          .sort((a, b) => b.count - a.count || a.amc.localeCompare(b.amc))
          .slice(0, 4);
        if (amcMatches.length) {
          groups.push({
            label: "Fund houses",
            items: amcMatches.map((a) => ({
              type: "link",
              title: a.amc,
              meta: `${a.count} Direct Growth plans`,
              right: "Screener",
              href: `screener.html?q=${encodeURIComponent(`amc:"${a.amc}"`)}${pinParam}`
            }))
          });
        }
      }

      // 4. Pages
      const pageMatches = PAGES_LIST.filter((p) => !q || normalizeSearchKey(`${p.label} ${p.desc} ${p.keys}`).includes(q));
      if (pageMatches.length && (!q || pageMatches.length <= 4)) {
        groups.push({
          label: "Pages",
          items: pageMatches.slice(0, q ? 4 : 6).map((p) => ({
            type: "link",
            title: p.label,
            meta: p.desc,
            right: "",
            href: `${p.href}${pinFirst}`
          }))
        });
      }
    }

    if (!groups.length) {
      listEl.innerHTML = `<div style="padding:18px 12px;text-align:center;color:var(--ink-secondary);font-size:13.5px;">No matching funds, categories, or fund houses for “${escapeHtml(rawQ)}”.</div>`;
      if (useDropdown) listEl.classList.add("open");
      input.setAttribute("aria-expanded", "true");
      return;
    }

    let html = "";
    for (const g of groups) {
      html += `<div class="search-group-lbl" role="presentation">${escapeHtml(g.label)}</div>`;
      for (const item of g.items) {
        const idx = flatOptions.length;
        flatOptions.push(item);
        html += `
          <button type="button" class="search-opt" role="option" data-opt-idx="${idx}" aria-selected="${idx === 0}">
            <div class="search-opt-main">
              <div class="search-opt-title">${escapeHtml(item.title)}</div>
              <div class="search-opt-meta">${escapeHtml(item.meta)}</div>
            </div>
            ${item.right ? `<span class="search-opt-right">${escapeHtml(item.right)}</span>` : ""}
          </button>
        `;
      }
    }

    listEl.innerHTML = html;
    activeIdx = 0;
    if (useDropdown) listEl.classList.add("open");
    input.setAttribute("aria-expanded", "true");

    listEl.querySelectorAll("[data-opt-idx]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        const item = flatOptions[Number(btn.getAttribute("data-opt-idx"))];
        selectItem(item);
      });
    });
  }

  function selectItem(item) {
    if (!item) return;
    if (item.type === "fund" && typeof opts.onSelectFund === "function") {
      input.value = "";
      clearBtn.style.display = "none";
      closeDropdown();
      opts.onSelectFund(item.fund);
      if (typeof opts.onClose === "function") opts.onClose();
      return;
    }
    if (item.href) {
      if (typeof opts.onClose === "function") opts.onClose();
      window.location.href = item.href;
    }
  }

  function closeDropdown() {
    if (useDropdown) listEl.classList.remove("open");
    input.setAttribute("aria-expanded", "false");
    activeIdx = -1;
  }

  function highlight(nextIdx) {
    if (!flatOptions.length) return;
    activeIdx = (nextIdx + flatOptions.length) % flatOptions.length;
    const btns = listEl.querySelectorAll("[data-opt-idx]");
    btns.forEach((b, i) => {
      b.setAttribute("aria-selected", String(i === activeIdx));
      if (i === activeIdx) b.scrollIntoView({ block: "nearest" });
    });
  }

  input.addEventListener("focus", () => {
    renderGroups(input.value);
  });
  input.addEventListener("input", () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => renderGroups(input.value), 120);
  });
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (useDropdown && !listEl.classList.contains("open")) renderGroups(input.value);
      else highlight(activeIdx + 1);
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      highlight(activeIdx - 1);
    } else if (e.key === "Enter") {
      if (flatOptions.length && activeIdx >= 0) {
        e.preventDefault();
        selectItem(flatOptions[activeIdx]);
      }
    } else if (e.key === "Escape") {
      if (useDropdown && listEl.classList.contains("open")) {
        e.preventDefault();
        closeDropdown();
      }
    }
  });
  input.addEventListener("blur", () => {
    if (useDropdown) setTimeout(closeDropdown, 150);
  });
  clearBtn.addEventListener("click", () => {
    input.value = "";
    clearBtn.style.display = "none";
    input.focus();
    renderGroups("");
  });

  // Render initial empty/default state ONLY for always-open modal search
  if (!useDropdown) {
    renderGroups("");
  }

  return {
    input,
    focus: () => input.focus(),
    refresh: () => renderGroups(input.value),
    setValue: (v) => { input.value = v; renderGroups(v); }
  };
}
