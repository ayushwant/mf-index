import { readPref, writePref } from "../state/prefs.mjs";

function wirePanel(lab) {
  const layout = document.querySelector(lab ? ".lab-layout" : ".screener-layout");
  const panel = document.getElementById(lab ? "labRail" : "desktopFilterRail");
  const toggle = document.getElementById("railToggle");
  const grip = document.getElementById("railResize");
  const initial = lab ? 178 : 280, min = lab ? 150 : 240;
  const key = lab ? "labPanel" : "filterPanel";
  const name = lab ? "sections" : "filters";
  const saved = readPref(key, null);
  let width = Number.isFinite(saved?.width) ? saved.width : initial;
  let collapsed = saved?.collapsed === true;
  let drag = null;
  let pendingClick;
  const save = () => writePref(key, { width, collapsed });
  const max = () => Math.min(lab ? 350 : 520, Math.max(min, Math.floor(layout.parentElement.clientWidth * 0.42)));
  const clamp = value => Math.round(Math.max(min, Math.min(max(), value)));

  function update() {
    const actual = clamp(width);
    layout.style.setProperty("--rail-width", actual + "px");
    layout.classList.toggle("rail-closed", collapsed);
    panel.hidden = grip.hidden = collapsed;
    const label = (collapsed ? "Show " : "Hide ") + name;
    toggle.setAttribute("aria-expanded", String(!collapsed));
    toggle.title = label;
    toggle.setAttribute("aria-label", label);
    const span = toggle.querySelector("span");
    if (span) span.textContent = label;
    grip.setAttribute("aria-valuemin", min);
    grip.setAttribute("aria-valuemax", max());
    grip.setAttribute("aria-valuenow", actual);
    grip.setAttribute("aria-valuetext", actual + " pixels");
  }
  function commit() {
    update();
    save();
    window.dispatchEvent(new Event("mfindex:layout-change"));
  }
  toggle.onclick = () => { collapsed = !collapsed; commit(); };
  grip.onpointerup = e => {
    if (drag?.id !== e.pointerId || drag.moved) return;
    // Keep the grip under the pointer until the double-click interval ends.
    if (pendingClick) {
      clearTimeout(pendingClick);
      pendingClick = null;
      width = initial;
    } else {
      pendingClick = setTimeout(() => {
        pendingClick = null;
        width = clamp(width) >= max() ? initial : clamp(width + 60);
        commit();
      }, 260);
    }
  };
  grip.onpointerdown = e => {
    if (e.button !== 0 || drag) return;
    drag = { id: e.pointerId, x: e.clientX, start: clamp(width) };
    grip.setPointerCapture(e.pointerId);
    grip.classList.add("dragging");
  };
  grip.onpointermove = e => {
    if (drag?.id !== e.pointerId) return;
    if (Math.abs(e.clientX - drag.x) < 3 && !drag.moved) return;
    clearTimeout(pendingClick);
    pendingClick = null;
    drag.moved = true;
    width = clamp(drag.start + e.clientX - drag.x);
    update();
  };
  grip.onlostpointercapture = () => {
    drag = null;
    grip.classList.remove("dragging");
    commit();
  };
  grip.ondblclick = () => {
    clearTimeout(pendingClick);
    pendingClick = null;
    width = initial;
    commit();
  };
  grip.onkeydown = e => {
    const current = clamp(width);
    const target = { ArrowLeft: current - 16, ArrowRight: current + 16, Home: min, End: max() }[e.key];
    if (!Number.isFinite(target)) return;
    e.preventDefault();
    width = clamp(target);
    commit();
  };
  window.addEventListener("resize", update);
  update();
}

wirePanel(!!document.getElementById("labShell"));
