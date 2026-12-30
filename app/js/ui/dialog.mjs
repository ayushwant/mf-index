/* Accessible confirmation / input dialog helper (Escape restores focus to opener). */

import { escapeHtml } from "./formats.mjs";

export function confirmDialog({ title, body, confirmLabel = "Confirm", danger = false, opener = document.activeElement }) {
  return new Promise((resolve) => {
    const backdrop = document.createElement("div");
    backdrop.className = "dialog-backdrop open";
    backdrop.setAttribute("role", "alertdialog");
    backdrop.setAttribute("aria-modal", "true");
    backdrop.setAttribute("aria-labelledby", "cdlgTitle");
    backdrop.innerHTML = `
      <div class="dialog-panel dialog-panel--sm">
        <div class="dialog-head">
          <h3 id="cdlgTitle">${escapeHtml(title)}</h3>
        </div>
        <div class="dialog-body" style="color:var(--ink-secondary);font-size:14.5px;line-height:21px;">
          ${escapeHtml(body)}
        </div>
        <div class="dialog-foot">
          <button type="button" class="btn btn-sm" data-cancel>Cancel</button>
          <button type="button" class="btn btn-sm ${danger ? "btn-danger" : "btn-primary"}" data-ok>${escapeHtml(confirmLabel)}</button>
        </div>
      </div>
    `;
    document.body.appendChild(backdrop);

    const done = (val) => {
      backdrop.remove();
      document.removeEventListener("keydown", onKey);
      if (opener && typeof opener.focus === "function") opener.focus();
      resolve(val);
    };
    const onKey = (e) => {
      if (e.key === "Escape") { e.preventDefault(); done(false); }
    };
    document.addEventListener("keydown", onKey);
    backdrop.querySelector("[data-cancel]").addEventListener("click", () => done(false));
    backdrop.querySelector("[data-ok]").addEventListener("click", () => done(true));
    backdrop.addEventListener("click", (e) => { if (e.target === backdrop) done(false); });
    backdrop.querySelector("[data-cancel]").focus();
  });
}
