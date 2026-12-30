/* Shared shell: sticky white header, Explore menu, 5-theme picker, global search dialog, footer, tooltips, and toast announcer. */

import { THEMES, applyTheme, getTheme, setTheme, runLegacyMigrationOnce, hasStorageWarning } from "../state/prefs.mjs";
import { escapeHtml } from "./formats.mjs";
import { mountGroupedSearch } from "./search.mjs";
import { loadCore } from "../data_client.js";

const BRAND_SVG = `<svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
  <rect x="2" y="9" width="2.6" height="5" rx="1" fill="currentColor" opacity="0.72"/>
  <rect x="6.7" y="5.5" width="2.6" height="8.5" rx="1" fill="currentColor" opacity="0.88"/>
  <rect x="11.4" y="2" width="2.6" height="12" rx="1" fill="currentColor"/>
</svg>`;

let toastRegionEl = null;
let tipEl = null;
let activeTipBtn = null;
let searchDialogEl = null;
let searchDialogOpener = null;
let searchMounted = false;
let shellInitialized = false;

export function showToast(msg, opts = {}) {
  if (!toastRegionEl) {
    toastRegionEl = document.createElement("div");
    toastRegionEl.className = "toast-region";
    toastRegionEl.setAttribute("role", "status");
    toastRegionEl.setAttribute("aria-live", "polite");
    document.body.appendChild(toastRegionEl);
  }
  const el = document.createElement("div");
  el.className = "toast-msg" + (opts.error ? " toast-msg--error" : "");
  el.textContent = msg;
  toastRegionEl.appendChild(el);
  const ms = opts.duration || 3600;
  setTimeout(() => {
    el.remove();
  }, ms);
}

function ensureTipEl() {
  if (tipEl) return tipEl;
  tipEl = document.createElement("div");
  tipEl.className = "tip-popover";
  tipEl.setAttribute("role", "tooltip");
  document.body.appendChild(tipEl);
  return tipEl;
}

function positionTip(target, el) {
  const rect = target.getBoundingClientRect();
  const elRect = el.getBoundingClientRect();
  let top = rect.top - elRect.height - 8;
  if (top < 8) top = rect.bottom + 8;
  let left = rect.left + rect.width / 2 - elRect.width / 2;
  left = Math.max(10, Math.min(window.innerWidth - elRect.width - 10, left));
  el.style.top = `${top}px`;
  el.style.left = `${left}px`;
}

function showTip(target) {
  const text = target.getAttribute("data-tip");
  const anchor = target.getAttribute("data-tip-anchor");
  if (!text) return;
  const el = ensureTipEl();
  el.textContent = "";
  const span = document.createElement("span");
  span.textContent = text;
  el.appendChild(span);
  if (anchor && anchor.startsWith("#")) {
    const sp = document.createTextNode(" ");
    const link = document.createElement("a");
    link.href = `methodology.html${anchor}`;
    link.textContent = "How calculated";
    el.appendChild(sp);
    el.appendChild(link);
  }
  el.classList.add("open");
  activeTipBtn = target;
  positionTip(target, el);
}

function hideTip() {
  if (tipEl) tipEl.classList.remove("open");
  activeTipBtn = null;
}

function bindGlobalTooltips() {
  document.addEventListener("mouseover", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn) showTip(btn);
  });
  document.addEventListener("mouseout", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn && !e.relatedTarget?.closest?.(".tip-popover")) hideTip();
  });
  document.addEventListener("focusin", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn) showTip(btn);
  });
  document.addEventListener("focusout", (e) => {
    if (e.target.closest?.("[data-tip]") && !e.relatedTarget?.closest?.(".tip-popover")) {
      setTimeout(() => {
        if (!document.activeElement?.closest?.(".tip-popover") && !document.activeElement?.closest?.("[data-tip]")) {
          hideTip();
        }
      }, 60);
    }
  });
  document.addEventListener("click", (e) => {
    const btn = e.target.closest?.("[data-tip]");
    if (btn) {
      if (btn.classList.contains("info-btn") || btn.classList.contains("na-cell")) {
        e.preventDefault();
        e.stopPropagation();
        if (activeTipBtn === btn) hideTip();
        else showTip(btn);
      }
    } else if (!e.target.closest?.(".tip-popover")) {
      hideTip();
    }
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") hideTip();
  });
}

export function infoTipBtn(text, anchor = "") {
  return `<button type="button" class="info-btn" aria-label="Explanation" data-tip="${escapeHtml(text)}"${anchor ? ` data-tip-anchor="${escapeHtml(anchor)}"` : ""}>?</button>`;
}

export function getThemeColors() {
  const cs = getComputedStyle(document.documentElement);
  return {
    accent: cs.getPropertyValue("--accent").trim() || "#2854cd",
    accentStrong: cs.getPropertyValue("--accent-strong").trim() || "#1e44ad",
    accentWash: cs.getPropertyValue("--accent-wash").trim() || "#eaf1ff",
    ink: cs.getPropertyValue("--ink").trim() || "#1a2a43",
    inkSecondary: cs.getPropertyValue("--ink-secondary").trim() || "#53647b",
    inkMuted: cs.getPropertyValue("--ink-muted").trim() || "#64748b",
    line: cs.getPropertyValue("--line").trim() || "#dce4ef",
    neg: cs.getPropertyValue("--neg").trim() || "#b42334",
    series: [
      cs.getPropertyValue("--series-0").trim() || "#2854cd",
      cs.getPropertyValue("--series-1").trim() || "#0d7a6f",
      cs.getPropertyValue("--series-2").trim() || "#b45309",
      cs.getPropertyValue("--series-3").trim() || "#6355b8",
      cs.getPropertyValue("--series-4").trim() || "#a63d60"
    ],
    ref: cs.getPropertyValue("--series-ref").trim() || "#53647b",
    invested: cs.getPropertyValue("--series-invested").trim() || "#8b9bb0"
  };
}

function buildSearchDialog() {
  const backdrop = document.createElement("div");
  backdrop.className = "dialog-backdrop";
  backdrop.id = "globalSearchDialog";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "Search mutual funds, categories, and fund houses");
  backdrop.innerHTML = `
    <div class="dialog-panel">
      <div class="dialog-head" style="padding:12px 16px;">
        <div id="globalSearchMount" style="flex:1;min-width:0;"></div>
        <button type="button" class="btn btn-sm btn-ghost" id="globalSearchClose" aria-label="Close search">Esc</button>
      </div>
      <div class="dialog-body" style="padding:8px 16px 12px;font-size:12.5px;color:var(--ink-muted);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <span>Matches scheme code, ISIN, name, former name, or AMC alias (e.g. PPFAS, 122639).</span>
        <span>↑↓ navigate · Enter open</span>
      </div>
    </div>
  `;
  document.body.appendChild(backdrop);

  const close = () => {
    backdrop.classList.remove("open");
    if (searchDialogOpener && typeof searchDialogOpener.focus === "function") {
      searchDialogOpener.focus();
    }
    searchDialogOpener = null;
  };
  backdrop.querySelector("#globalSearchClose").addEventListener("click", close);
  backdrop.addEventListener("click", (e) => {
    if (e.target === backdrop) close();
  });
  backdrop.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { e.preventDefault(); close(); }
  });
  return { backdrop, close };
}

export function openGlobalSearch(opener = document.activeElement) {
  if (!searchDialogEl) {
    searchDialogEl = buildSearchDialog();
  }
  searchDialogOpener = opener;
  searchDialogEl.backdrop.classList.add("open");
  const mount = searchDialogEl.backdrop.querySelector("#globalSearchMount");
  if (!searchMounted) {
    searchMounted = true;
    const ctrl = mountGroupedSearch(mount, {
      placeholder: "Search fund, AMC, code or ISIN…",
      dropdown: false,
      loadData: () => loadCore(),
      onClose: () => searchDialogEl.close()
    });
    setTimeout(() => ctrl.focus(), 20);
  } else {
    const inp = mount.querySelector("input");
    if (inp) {
      inp.focus();
      inp.select();
    }
  }
}

function buildReleasePinSuffix(pinnedReleaseId) {
  return pinnedReleaseId ? `?release=${encodeURIComponent(pinnedReleaseId)}` : "";
}

export function mountShell({ activePage = "home", title = "", pinnedReleaseId = null, releaseInfo = null } = {}) {
  const themeId = getTheme();
  applyTheme(themeId);
  if (!shellInitialized) {
    shellInitialized = true;
    runLegacyMigrationOnce();
    bindGlobalTooltips();
    // Skip link
    if (!document.querySelector(".skip-link")) {
      const skip = document.createElement("a");
      skip.className = "skip-link";
      skip.href = "#mainContent";
      skip.textContent = "Skip to main content";
      document.body.prepend(skip);
    }
  }

  const header = document.getElementById("siteHeader");
  const pinQs = buildReleasePinSuffix(pinnedReleaseId);
  const currentThemeObj = THEMES.find((t) => t.id === themeId) || THEMES[0];

  if (header) {
    const isExplore = activePage === "home" || activePage === "categories";
    header.className = "site-header";
    header.innerHTML = `
      <div class="header-inner">
        <a class="brand-link" href="index.html">
          <span class="brand-mark">${BRAND_SVG}</span>
          <span class="brand-name">MFIndex</span>
        </a>
        <nav class="primary-nav" aria-label="Primary navigation">
          <div class="nav-dropdown">
            <button type="button" class="nav-item${isExplore ? " active" : ""}" id="exploreMenuBtn" aria-expanded="false" aria-haspopup="menu" aria-controls="exploreMenu">
              Explore <span aria-hidden="true" style="font-size:11px;opacity:0.7;">▾</span>
            </button>
            <div class="nav-menu" id="exploreMenu" role="menu">
              <a role="menuitem" href="index.html${pinQs}" class="${activePage === "home" ? "active" : ""}">
                Home
                <small>Search, shortcuts &amp; category returns</small>
              </a>
              <a role="menuitem" href="categories.html${pinQs}" class="${activePage === "categories" ? "active" : ""}">
                Category Explorer
                <small>Return matrix, spreads &amp; constituents</small>
              </a>
            </div>
          </div>
          <a class="nav-item${activePage === "screener" ? " active" : ""}" href="screener.html${pinQs}">Screener</a>
          <a class="nav-item${activePage === "compare" ? " active" : ""}" href="compare.html${pinQs}">Compare</a>
          <a class="nav-item${activePage === "backtest" ? " active" : ""}" href="backtest.html${pinQs}">Portfolio Lab</a>
          <a class="nav-item${activePage === "saved" ? " active" : ""}" href="saved.html${pinQs}">Saved</a>
        </nav>
        <div class="header-spacer"></div>
        <button type="button" class="header-search-btn" id="globalSearchTrigger" aria-label="Open search">
          <svg width="15" height="15" viewBox="0 0 20 20" fill="none" aria-hidden="true">
            <circle cx="9" cy="9" r="6" stroke="currentColor" stroke-width="1.8"/>
            <path d="M13.5 13.5L17.5 17.5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>
          </svg>
          <span class="search-btn-label">Search</span>
          <span class="kbd-hint" aria-hidden="true">/</span>
        </button>
        <div class="theme-wrap">
          <button type="button" class="theme-btn" id="themeBtn" aria-expanded="false" aria-haspopup="menu" aria-controls="themeMenu" aria-label="Accent colour: ${escapeHtml(currentThemeObj.label)}">
            <span class="theme-swatch" id="themeSwatch"></span>
            <span class="theme-label">Accent</span>
            <span aria-hidden="true" style="font-size:11px;opacity:0.7;">▾</span>
          </button>
          <div class="theme-menu" id="themeMenu" role="menu" aria-label="Select light accent theme">
            ${THEMES.map((t) => `
              <button type="button" class="theme-option" role="menuitemradio" data-theme-choice="${t.id}" aria-checked="${t.id === themeId}">
                <span class="dot" style="background:${t.color};"></span>
                <span>${escapeHtml(t.label)}</span>
                <span class="chk" aria-hidden="true">${t.id === themeId ? "✓" : ""}</span>
              </button>
            `).join("")}
          </div>
        </div>
      </div>
    `;

    // Mobile nav strip right after header
    let mobileNav = document.getElementById("mobileNavStrip");
    if (!mobileNav) {
      mobileNav = document.createElement("nav");
      mobileNav.id = "mobileNavStrip";
      mobileNav.className = "mobile-nav-strip";
      mobileNav.setAttribute("aria-label", "Mobile navigation");
      header.after(mobileNav);
    }
    mobileNav.innerHTML = `
      <a href="index.html${pinQs}" class="${activePage === "home" ? "active" : ""}">Home</a>
      <a href="categories.html${pinQs}" class="${activePage === "categories" ? "active" : ""}">Categories</a>
      <a href="screener.html${pinQs}" class="${activePage === "screener" ? "active" : ""}">Screener</a>
      <a href="compare.html${pinQs}" class="${activePage === "compare" ? "active" : ""}">Compare</a>
      <a href="backtest.html${pinQs}" class="${activePage === "backtest" ? "active" : ""}">Lab</a>
      <a href="saved.html${pinQs}" class="${activePage === "saved" ? "active" : ""}">Saved</a>
      <a href="methodology.html${pinQs}" class="${activePage === "methodology" ? "active" : ""}">Methodology</a>
    `;

    // Wire Explore dropdown
    const exploreBtn = header.querySelector("#exploreMenuBtn");
    const exploreMenu = header.querySelector("#exploreMenu");
    const closeExplore = () => {
      exploreMenu.classList.remove("open");
      exploreBtn.setAttribute("aria-expanded", "false");
    };
    exploreBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = !exploreMenu.classList.contains("open");
      closeTheme();
      exploreMenu.classList.toggle("open", willOpen);
      exploreBtn.setAttribute("aria-expanded", String(willOpen));
    });

    // Wire Theme dropdown
    const themeBtn = header.querySelector("#themeBtn");
    const themeMenu = header.querySelector("#themeMenu");
    const closeTheme = () => {
      themeMenu.classList.remove("open");
      themeBtn.setAttribute("aria-expanded", "false");
    };
    themeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = !themeMenu.classList.contains("open");
      closeExplore();
      themeMenu.classList.toggle("open", willOpen);
      themeBtn.setAttribute("aria-expanded", String(willOpen));
      if (willOpen) {
        const current = themeMenu.querySelector('[aria-checked="true"]');
        if (current) current.focus();
      }
    });
    themeMenu.querySelectorAll("[data-theme-choice]").forEach((opt) => {
      opt.addEventListener("click", () => {
        const id = opt.getAttribute("data-theme-choice");
        const ok = setTheme(id);
        const obj = THEMES.find((t) => t.id === id) || THEMES[0];
        themeBtn.setAttribute("aria-label", `Accent colour: ${obj.label}`);
        themeMenu.querySelectorAll("[data-theme-choice]").forEach((b) => {
          const sel = b.getAttribute("data-theme-choice") === id;
          b.setAttribute("aria-checked", String(sel));
          b.querySelector(".chk").textContent = sel ? "✓" : "";
        });
        closeTheme();
        themeBtn.focus();
        if (!ok) showToast("Theme applied for this tab (browser storage unavailable).", { error: true });
      });
    });

    // Keyboard navigation inside theme menu
    themeMenu.addEventListener("keydown", (e) => {
      const items = Array.from(themeMenu.querySelectorAll("[data-theme-choice]"));
      const idx = items.indexOf(document.activeElement);
      if (e.key === "ArrowDown") {
        e.preventDefault();
        items[(idx + 1) % items.length].focus();
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        items[(idx - 1 + items.length) % items.length].focus();
      } else if (e.key === "Escape") {
        e.preventDefault();
        closeTheme();
        themeBtn.focus();
      }
    });

    exploreMenu.addEventListener("keydown", (e) => {
      if (e.key === "Escape") { e.preventDefault(); closeExplore(); exploreBtn.focus(); }
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest?.("#themeMenu") && !e.target.closest?.("#themeBtn")) closeTheme();
      if (!e.target.closest?.("#exploreMenu") && !e.target.closest?.("#exploreMenuBtn")) closeExplore();
    });

    // Global Search trigger & keyboard shortcut (/ or Cmd/Ctrl+K outside text fields)
    const searchBtn = header.querySelector("#globalSearchTrigger");
    searchBtn.addEventListener("click", () => openGlobalSearch(searchBtn));

    if (!window.__mfindexShortcutsBound) {
      window.__mfindexShortcutsBound = true;
      document.addEventListener("keydown", (e) => {
        const tag = (e.target?.tagName || "").toLowerCase();
        const inText = tag === "input" || tag === "textarea" || tag === "select" || e.target?.isContentEditable;
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
          e.preventDefault();
          openGlobalSearch(document.activeElement);
        } else if (e.key === "/" && !inText && !e.metaKey && !e.ctrlKey && !e.altKey) {
          e.preventDefault();
          openGlobalSearch(document.activeElement);
        }
      });
    }
  }

  // Pinned release banner if active
  updateFooterAndPin(releaseInfo, pinnedReleaseId);

  if (title) {
    document.title = `${title} · MFIndex`;
  }
  if (hasStorageWarning()) {
    showToast("Browser storage unavailable; preferences stay in memory for this session.", { error: true });
  }
}

export function updateFooterAndPin(releaseInfo, pinnedReleaseId = null) {
  let pinBar = document.getElementById("releasePinBar");
  if (pinnedReleaseId) {
    if (!pinBar) {
      pinBar = document.createElement("div");
      pinBar.id = "releasePinBar";
      pinBar.className = "release-pin-bar";
      const target = document.getElementById("mobileNavStrip") || document.getElementById("siteHeader");
      if (target) target.after(pinBar);
    }
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete("release");
    pinBar.innerHTML = `
      <span>Viewing pinned snapshot <strong class="mono">${escapeHtml(pinnedReleaseId)}</strong>${releaseInfo?.dataAsOf ? ` (cutoff ${escapeHtml(releaseInfo.dataAsOf)})` : ""}.</span>
      <a href="${escapeHtml(cleanUrl.pathname + cleanUrl.search)}">Switch to latest snapshot</a>
    `;
  } else if (pinBar) {
    pinBar.remove();
  }

  const footer = document.getElementById("siteFooter");
  if (footer) {
    footer.className = "site-footer";
    const metaText = releaseInfo?.dataAsOf
      ? `Daily cutoff ${releaseInfo.dataAsOf} · Completed months through ${releaseInfo.completedEndDate || "—"}`
      : "Local historical dataset";
    const pinQs = buildReleasePinSuffix(pinnedReleaseId);
    footer.innerHTML = `
      <div class="footer-inner">
        <span>Historical research only · No investment recommendations · <a href="methodology.html${pinQs}">Data &amp; methodology</a></span>
        <div class="footer-links">
          <a href="methodology.html${pinQs}#coverage" class="subtle">${escapeHtml(metaText)}</a>
          ${releaseInfo?.releaseId ? `<a href="methodology.html${pinQs}#coverage" class="subtle mono" style="font-size:11.5px;">${escapeHtml(releaseInfo.releaseId)}</a>` : ""}
        </div>
      </div>
    `;
  }
}

export function renderFatalLoadError(container, err, onRetry) {
  if (!container) return;
  container.innerHTML = `
    <div class="banner banner--error" role="alert" style="margin:24px 0;">
      <div>
        <strong>Unable to load snapshot data.</strong>
        <div style="margin-top:4px;">${escapeHtml(err?.message || "Check that the local server is running and ./current.json points to a valid release.")}</div>
      </div>
      <button type="button" class="btn btn-sm" id="fatalRetryBtn">Retry</button>
    </div>
  `;
  const btn = container.querySelector("#fatalRetryBtn");
  if (btn) {
    btn.addEventListener("click", () => {
      if (typeof onRetry === "function") onRetry();
      else window.location.reload();
    });
  }
}
