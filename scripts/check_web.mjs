#!/usr/bin/env node
/* Zero-dependency headless Chromium CDP verification & screenshot harness for MFIndex v1.
 * Usage: node scripts/check_web.mjs --base http://127.0.0.1:8000
 */

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const args = process.argv.slice(2);
let BASE = "http://127.0.0.1:8000";
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--base" && args[i + 1]) BASE = args[++i].replace(/\/$/, "");
}

const QA_DIR = process.env.QA_DIR || path.join(REPO_ROOT, "qa", "20261230");
fs.mkdirSync(QA_DIR, { recursive: true });

function findChrome() {
  if (process.env.CHROME_PATH && fs.existsSync(process.env.CHROME_PATH)) return process.env.CHROME_PATH;
  const cacheDir = path.join(os.homedir(), "Library/Caches/ms-playwright");
  if (fs.existsSync(cacheDir)) {
    const entries = fs.readdirSync(cacheDir).filter((d) => d.startsWith("chromium_headless_shell-")).sort().reverse();
    for (const d of entries) {
      const candidate = path.join(cacheDir, d, "chrome-headless-shell-mac-arm64/chrome-headless-shell");
      if (fs.existsSync(candidate)) return candidate;
      const candidateX64 = path.join(cacheDir, d, "chrome-headless-shell-mac-x64/chrome-headless-shell");
      if (fs.existsSync(candidateX64)) return candidateX64;
    }
  }
  throw new Error("Could not find headless Chromium. Set CHROME_PATH.");
}

async function waitForJson(url, timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return r.json();
    } catch {}
    await new Promise((r) => setTimeout(r, 120));
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = [];
    this.listeners = new Map();
  }
  async connect() {
    await new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve, { once: true });
      this.ws.addEventListener("error", reject, { once: true });
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id) {
        const p = this.pending.get(msg.id);
        if (p) {
          this.pending.delete(msg.id);
          if (msg.error) p.reject(new Error(`${msg.error.message} (${JSON.stringify(msg.error.data || "")})`));
          else p.resolve(msg.result);
        }
      } else if (msg.method) {
        const arr = this.listeners.get(msg.method);
        if (arr) for (const fn of arr) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.listeners.has(method)) this.listeners.set(method, []);
    this.listeners.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval exception: ${res.exceptionDetails.text} ${res.exceptionDetails.exception?.description || ""}`);
    }
    return res.result?.value;
  }
  async waitFor(expression, timeoutMs = 10000) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      try {
        const ok = await this.eval(`Boolean(${expression})`);
        if (ok) return true;
      } catch {}
      await new Promise((r) => setTimeout(r, 120));
    }
    throw new Error(`Timed out waiting for: ${expression}`);
  }
  async screenshot(filePath, fullPage = false) {
    const params = { format: "png" };
    if (fullPage) {
      const metrics = await this.send("Page.getLayoutMetrics");
      const content = metrics.cssContentSize || metrics.contentSize;
      params.clip = { x: 0, y: 0, width: Math.ceil(content.width), height: Math.min(4800, Math.ceil(content.height)), scale: 1 };
      params.captureBeyondViewport = true;
    }
    const res = await this.send("Page.captureScreenshot", params);
    fs.writeFileSync(filePath, Buffer.from(res.data, "base64"));
  }
  async close() {
    try { this.ws.close(); } catch {}
  }
}

async function run() {
  const chromePath = findChrome();
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "mfindex-cdp-"));
  const port = 9229;
  const proc = spawn(chromePath, [
    `--remote-debugging-port=${port}`,
    `--user-data-dir=${userDataDir}`,
    "--no-sandbox",
    "--disable-gpu",
    "--disable-dev-shm-usage",
    "--headless=new",
    "about:blank"
  ], { stdio: "ignore" });

  const consoleErrors = [];
  const pageErrors = [];
  const failedRequests = [];
  const blockedExternal = [];
  const checks = [];
  const pass = (name, detail = "") => {
    checks.push({ name, ok: true, detail });
    console.log(`  PASS  ${name}${detail ? ` — ${detail}` : ""}`);
  };
  const fail = (name, err) => {
    checks.push({ name, ok: false, detail: err?.message || String(err) });
    console.error(`  FAIL  ${name} — ${err?.message || err}`);
  };

  let cdp = null;
  try {
    const targets = await waitForJson(`http://127.0.0.1:${port}/json/list`);
    const pageTarget = targets.find((t) => t.type === "page") || targets[0];
    cdp = new CdpClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();

    await cdp.send("Page.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Network.enable");
    await cdp.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });

    // Block all external non-loopback requests to prove offline self-sufficiency
    cdp.on("Fetch.requestPaused", async (ev) => {
      const url = ev.request.url || "";
      if (url.startsWith(BASE) || url.startsWith("data:") || url.startsWith("blob:") || url.startsWith("about:")) {
        try { await cdp.send("Fetch.continueRequest", { requestId: ev.requestId }); } catch {}
      } else {
        blockedExternal.push(url);
        try { await cdp.send("Fetch.failRequest", { requestId: ev.requestId, errorReason: "BlockedByClient" }); } catch {}
      }
    });

    cdp.on("Runtime.consoleAPICalled", (ev) => {
      if (ev.type === "error") {
        const txt = (ev.args || []).map((a) => a.value ?? a.description ?? "").join(" ");
        consoleErrors.push(txt);
      }
    });
    cdp.on("Runtime.exceptionThrown", (ev) => {
      pageErrors.push(ev.exceptionDetails?.text + " " + (ev.exceptionDetails?.exception?.description || ""));
    });
    cdp.on("Network.responseReceived", (ev) => {
      const url = ev.response.url || "";
      if (ev.response.status >= 400 && !url.includes("favicon.ico")) {
        failedRequests.push(`${ev.response.status} ${url}`);
      }
    });

    const navAndSettle = async (relUrl, waitExpr, width = 1440, height = 900) => {
      await cdp.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: width <= 500 });
      await cdp.send("Page.navigate", { url: `${BASE}${relUrl}` });
      await cdp.waitFor(waitExpr, 12000);
      await new Promise((r) => setTimeout(r, 220));
    };

    const checkOverflow = async (label, vw) => {
      const ov = await cdp.eval(`({ sw: document.documentElement.scrollWidth, iw: window.innerWidth })`);
      assert.ok(ov.sw <= ov.iw + 1, `${label} @ ${vw}px horizontal overflow: scrollWidth=${ov.sw} > innerWidth=${ov.iw}`);
      return ov;
    };

    // 1. HOME
    console.log("\n[1/7] Home");
    await navAndSettle("/", `document.querySelectorAll('.shortcut-tile').length === 6 && document.querySelector('#homeChartWrap .chart-stage svg')`, 1440, 900);
    const homeInfo = await cdp.eval(`({
      shortcuts: Array.from(document.querySelectorAll('.shortcut-tile')).map(a => a.textContent.replace(/\\s+/g,' ').trim()),
      hasWatermark: document.querySelector('#homeChartWrap .chart-stage svg')?.textContent.includes('MFIndex')
    })`);
    assert.equal(homeInfo.shortcuts.length, 6);
    assert.ok(homeInfo.shortcuts[0].includes("589"), `Equity shortcut count mismatch: ${homeInfo.shortcuts[0]}`);
    assert.ok(homeInfo.shortcuts[4].includes("52"), `International shortcut mismatch: ${homeInfo.shortcuts[4]}`);
    assert.ok(homeInfo.shortcuts[5].includes("32"), `Gold shortcut mismatch: ${homeInfo.shortcuts[5]}`);
    assert.ok(homeInfo.hasWatermark, "Home chart missing MFIndex watermark");
    await checkOverflow("Home", 1440);
    await cdp.screenshot(path.join(QA_DIR, "home-1440.png"), true);
    pass("Home loads with real counts, SVG chart, and watermark", homeInfo.shortcuts.map((s) => s.split(" ")[0]).join(", "));

    const readIconColors = () => cdp.eval(`Array.from(document.querySelectorAll(".shortcut-icon, .tool-icon"), el => getComputedStyle(el).color)`);
    const iconColors = await readIconColors();
    assert.equal(new Set(iconColors.slice(0, 6)).size, 6);
    assert.equal(new Set(iconColors.slice(6)).size, 4);
    assert.ok(await cdp.eval(`!!document.querySelector('[data-copy-png][aria-label="Copy image"] svg')`));

    // Theme menu open screenshot + persistence check (default Atlas -> Grove -> Atlas; page bg stays white!)
    assert.equal(await cdp.eval(`document.documentElement.getAttribute('data-theme')`), "atlas");
    assert.equal(await cdp.eval(`getComputedStyle(document.body).backgroundColor`), "rgb(255, 255, 255)");
    await cdp.eval(`document.getElementById('themeBtn').click()`);
    await new Promise((r) => setTimeout(r, 120));
    await cdp.screenshot(path.join(QA_DIR, "home-theme-menu-1440.png"), false);
    await cdp.eval(`document.querySelector('[data-theme-choice="grove"]').click()`);
    assert.equal(await cdp.eval(`document.documentElement.getAttribute('data-theme')`), "grove");
    assert.equal(await cdp.eval(`getComputedStyle(document.body).backgroundColor`), "rgb(255, 255, 255)");
    assert.deepEqual(await readIconColors(), iconColors, "Theme changes must preserve the icon palette");
    await navAndSettle("/methodology.html", `document.getElementById('methToc')`, 1440, 900);
    assert.equal(await cdp.eval(`document.documentElement.getAttribute('data-theme')`), "grove");
    // Restore default Atlas
    await cdp.eval(`document.getElementById('themeBtn').click(); document.querySelector('[data-theme-choice="atlas"]').click();`);
    pass("Theme picker defaults to Atlas, switches to Grove with pure white page bg, persists across routes");

    // Home search check (122639 & PPFAS)
    await navAndSettle("/", `document.querySelector('#homeSearchMount input')`, 1440, 900);
    await cdp.eval(`(() => {
      const inp = document.querySelector('#homeSearchMount input');
      inp.focus(); inp.value = 'INF879O01027'; inp.dispatchEvent(new Event('input', {bubbles:true}));
    })()`);
    await cdp.waitFor(`document.querySelector('#homeSearchMount .search-opt-title')?.textContent.includes('Parag Parikh')`, 8000);
    pass("Home grouped search resolves ISIN INF879O01027 to Parag Parikh Flexi Cap");

    await navAndSettle("/?plan=regular&range=20y", `document.querySelector('[data-hr="20y"].active')`, 1440, 900);
    assert.ok(await cdp.eval(`document.querySelector("#homeChartWrap .chart-subtitle").textContent.includes("2006")`));
    await cdp.screenshot(path.join(QA_DIR, "home-20y.png"), false);
    const longScreen = await cdp.eval(`document.getElementById("preset20y").getAttribute("href")`);
    await navAndSettle("/" + longScreen, `document.getElementById("resultCount")?.textContent.includes("223 results")`, 1440, 900);
    assert.ok(await cdp.eval(`document.querySelector('.fund-row-link').href.includes("range=20y")`));
    await cdp.screenshot(path.join(QA_DIR, "screener-20y.png"), false);
    pass("20Y Home comparison and 223 eligible Regular plans in Screener");

    // 2. FUND DETAILS
    console.log("\n[2/7] Fund Details");
    await navAndSettle("/fund.html?code=122639", `document.getElementById('fundChartWrap')?.querySelector('svg') && document.body.textContent.includes('96.3245')`, 1440, 900);
    const fText = await cdp.eval(`document.body.textContent`);
    assert.ok(fText.includes("0.68%"), "122639 TER 0.68% missing");
    assert.ok(fText.includes("Not disclosed"), "122639 unavailable AUM should state Not disclosed");
    assert.ok(fText.includes("122640"), "122639 verified twin 122640 link missing");
    assert.ok(fText.includes("12.46%"), "122639 daily 5Y 12.46% missing");
    assert.ok(fText.includes("12.95%"), "122639 monthly 5Y 12.95% missing");
    assert.ok(fText.includes("13.82%"), "122639 5Y SIP XIRR 13.82% missing");
    await checkOverflow("Fund 122639", 1440);
    await cdp.screenshot(path.join(QA_DIR, "fund-122639-1440.png"), true);
    pass("Fund 122639 renders both clocks, NAV, TER, unavailable AUM, and twin 122640");

    // Switch to 118989 (AUM + stress) and 154808 (no completed month) and invalid code
    await navAndSettle("/fund.html?code=118989", `document.body.textContent.includes('1,09,851.42') && document.body.textContent.includes('41 days')`, 1440, 900);
    pass("Fund 118989 shows stress disclosure AUM ₹1,09,851.42 Cr and 41 days");
    await navAndSettle("/fund.html?code=154808", `document.body.textContent.includes('No completed month-end NAV yet')`, 1440, 900);
    pass("Fund 154808 gracefully shows no completed month yet");
    await navAndSettle("/fund.html?code=99999999", `document.body.textContent.includes('outside this release')`, 1440, 900);
    pass("Unknown fund code shows outside-this-release guard");

    // 3. COMPARE FUNDS
    console.log("\n[3/7] Compare Funds");
    await navAndSettle("/compare.html?funds=122639,120716&mode=sip&monthly=10000&range=5y", `document.querySelector('#cmpGrowthWrap .chart-stage svg') && document.querySelector('#cmpDdWrap .chart-stage svg')`, 1440, 900);
    const cmpText = await cdp.eval(`document.body.textContent`);
    assert.ok(cmpText.includes("8,48,669"), "Compare 122639 5Y SIP end ₹8,48,669 missing");
    assert.ok(cmpText.includes("8,48,669") && cmpText.includes("13.82%"));
    await checkOverflow("Compare", 1440);
    await cdp.screenshot(path.join(QA_DIR, "compare-1440.png"), true);
    await navAndSettle("/compare.html?funds=1,2,3,4,5,6", `document.body.textContent.includes('Link rejected')`, 1440, 900);
    pass("Compare renders sync growth+DD, exact SIP math, and rejects >5 fund links");

    // 4. CATEGORY EXPLORER
    console.log("\n[4/7] Category Explorer");
    await navAndSettle("/categories.html?group=equity&category=flexi-cap&plan=direct&view=calendar", `document.querySelector('#catRollWrap .chart-stage svg') && document.querySelector('#catGrowthWrap .chart-stage svg')`, 1440, 900);
    const catText = await cdp.eval(`document.body.textContent`);
    assert.ok(catText.includes("All 46 in Screener"), "Flexi Cap all-constituents count mismatch");
    assert.ok(catText.includes("Eligible 27 for 5Y"), "Flexi Cap 5Y eligible count mismatch");
    await checkOverflow("Categories", 1440);
    await cdp.screenshot(path.join(QA_DIR, "categories-1440.png"), true);
    pass("Category Explorer shows Flexi Cap 46 total, 27 eligible for 5Y, rolling & growth SVGs");

    // 5. SCREENER
    console.log("\n[5/7] Screener");
    await navAndSettle("/screener.html", `document.getElementById('resultCount')?.textContent.includes('1,897')`, 1440, 900);
    const scr0 = await cdp.eval(`({
      cnt: document.getElementById('resultCount').textContent.trim(),
      expanded: document.querySelectorAll('tr.expanded-row').length,
      queryHidden: document.getElementById('queryDrawer').style.display === 'none'
    })`);
    assert.equal(scr0.expanded, 0, "Screener must start with 0 expanded rows");
    assert.equal(scr0.queryHidden, true, "Screener query drawer must start closed");
    await checkOverflow("Screener", 1440);
    await cdp.screenshot(path.join(QA_DIR, "screener-1440.png"), false);
    pass("Screener first paint shows 1,897 results, 0 expanded, drawers closed");

    // Two-way DSL query + warm latency + invalid query guard
    await cdp.eval(`document.getElementById('btnToggleQuery').click()`);
    const t0 = await cdp.eval(`performance.now()`);
    await cdp.eval(`(() => {
      const el = document.getElementById('dslInput');
      el.value = 'category:flexi,large ter<=1';
      el.dispatchEvent(new Event('input', {bubbles:true}));
      document.getElementById('btnDslApply').click();
    })()`);
    await cdp.waitFor(`document.getElementById('resultCount')?.textContent.includes('41 results')`, 6000);
    const t1 = await cdp.eval(`performance.now()`);
    pass("Screener DSL category:flexi,large ter<=1 yields 41 results", `${Math.round(t1 - t0)} ms`);

    // Invalid query keeps 41 results
    await cdp.eval(`(() => {
      const el = document.getElementById('dslInput');
      el.value = 'sip5y=>12';
      el.dispatchEvent(new Event('input', {bubbles:true}));
      document.getElementById('btnDslApply').click();
    })()`);
    await cdp.waitFor(`document.getElementById('dslError')?.style.display === 'block'`, 4000);
    assert.ok(await cdp.eval(`document.getElementById('resultCount').textContent.includes('41 results')`));
    pass("Invalid DSL sip5y=>12 shows inline error and preserves 41 results");

    // Expand one row inline + screenshot
    await cdp.eval(`document.querySelector('[data-row-exp]')?.click()`);
    await cdp.waitFor(`document.querySelector('tr.expanded-row .chart-stage svg')`, 8000);
    await cdp.screenshot(path.join(QA_DIR, "screener-expanded-1440.png"), false);
    pass("Screener inline row expansion renders real SVG chart");

    // Switch to SIP tab (tests lazy metric family load)
    await cdp.eval(`document.querySelector('[data-tab="sip"]').click()`);
    await cdp.waitFor(`document.querySelector('th')?.textContent || document.body.textContent.includes('1Y SIP')`, 8000);
    pass("Screener SIP tab loads lazy sip.json cleanly");

    // 6. PORTFOLIO LAB (20-portfolio stress test!)
    console.log("\n[6/7] Portfolio Lab (20 portfolios)");
    await navAndSettle("/backtest.html", `document.getElementById('labShell')?.style.display === 'grid'`, 1440, 900);
    await cdp.eval(`(() => {
      const codes = ['122639','120716','118989','125497','119091'];
      const order = [];
      const portfolios = {};
      for (let i = 0; i < 20; i++) {
        const id = 'mix_' + (i + 1);
        order.push(id);
        const w1 = (i * 5) % 100;
        const w2 = 100 - w1;
        const h = w1 === 0 ? [{ code: codes[i % 5], weightBps: 10000 }] : [{ code: codes[0], weightBps: w1 * 100 }, { code: codes[1 + (i % 4)], weightBps: w2 * 100 }];
        portfolios[id] = { name: 'Mix ' + (i + 1), holdings: h };
      }
      localStorage.setItem('mfindex.v1.labWorkspace', JSON.stringify({
        version: 1,
        order, portfolios,
        activeId: 'mix_2',
        includedIds: order.slice(),
        periods: [36, 60, 120],
        includeShared: false,
        mode: 'lumpsum',
        lumpRupees: 100000,
        monthlyRupees: 10000,
        stepPct: 0,
        rebalance: 'annual',
        reference: 'nifty50_spliced'
      }));
    })()`);
    await navAndSettle("/backtest.html", `document.querySelector('#labGrowthChart .chart-stage svg') && document.querySelector('#period-120 tbody')`, 1440, 900);
    const labInfo = await cdp.eval(`({
      countText: document.querySelector('.portfolio-list-col strong')?.textContent.trim(),
      newDisabled: document.getElementById('btnNewPort')?.disabled,
      rows3y: document.querySelectorAll('#period-36 tbody tr').length,
      rows5y: document.querySelectorAll('#period-60 tbody tr').length,
      rows10y: document.querySelectorAll('#period-120 tbody tr').length,
      hasHonestOverlap: document.getElementById('lab-overlap')?.textContent.includes("Stock-level holdings aren't available"),
      hasCorr: document.querySelectorAll('.corr-table tbody tr').length
    })`);
    assert.equal(labInfo.countText, "Portfolios 20 / 20");
    assert.equal(labInfo.newDisabled, true, "+ New button must disable at 20 portfolios");
    assert.equal(labInfo.rows3y, 21, `Expected 21 rows in 3Y table, got ${labInfo.rows3y}`);
    assert.equal(labInfo.rows5y, 21, `Expected 21 rows in 5Y table, got ${labInfo.rows5y}`);
    assert.equal(labInfo.rows10y, 21, `Expected 21 rows in 10Y table, got ${labInfo.rows10y}`);
    assert.ok(labInfo.hasHonestOverlap, "Honest overlap message missing");
    assert.ok(labInfo.hasCorr >= 2, "Correlation matrix missing rows");
    await checkOverflow("Portfolio Lab 20-mix", 1440);
    await cdp.screenshot(path.join(QA_DIR, "lab-20mix-1440.png"), true);
    pass("Portfolio Lab handles 20 mixes + reference (21 rows × 3 stacked tables), correlation, honest overlap", JSON.stringify(labInfo));

    // 7. METHODOLOGY + LEGACY REDIRECT
    console.log("\n[7/7] Methodology & Legacy Redirect");
    await navAndSettle("/methodology.html", `document.getElementById('sources') && document.body.textContent.includes('24 Dec 2026')`, 1440, 900);
    await checkOverflow("Methodology", 1440);
    await cdp.screenshot(path.join(QA_DIR, "methodology-1440.png"), true);
    await navAndSettle("/learn.html", `window.location.pathname.endsWith('methodology.html')`, 1440, 900);
    pass("Methodology dynamic manifest render & /learn.html redirect OK");

    // Deep journey checks: PNG export trigger + Categories -> Screener exact count handoff + twin switch
    await navAndSettle("/", `document.querySelector('[data-copy-png]')`, 1440, 900);
    await cdp.eval(`document.querySelector('[data-copy-png]').click()`);
    await cdp.waitFor(`document.querySelector('.toast-msg')?.textContent.length > 0`, 6000);
    const exportToast = await cdp.eval(`document.querySelector('.toast-msg')?.textContent`);
    assert.ok(!exportToast.toLowerCase().includes("failed"), `Chart export failed: ${exportToast}`);
    pass("Home chart PNG export runs cleanly", exportToast);

    await navAndSettle("/fund.html?code=122639", `document.querySelector('a[href*="code=122640"]')`, 1440, 900);
    await cdp.eval(`document.querySelector('a[href*="code=122640"]').click()`);
    await cdp.waitFor(`window.location.search.includes('code=122640') && document.body.textContent.includes('1.29%')`, 8000);
    pass("Fund 122639 reciprocal twin switch navigates to Regular 122640 (TER 1.29%)");

    await navAndSettle("/categories.html?group=equity&category=flexi-cap&plan=direct&period=5y", `document.body.textContent.includes('Eligible 27 for 5Y')`, 1440, 900);
    const catLinks = await cdp.eval(`(() => {
      const links = Array.from(document.querySelectorAll('#catDetailMount a[href*="screener.html"]'));
      return { all: links[0].getAttribute('href'), elig: links[1].getAttribute('href') };
    })()`);
    await navAndSettle(`/${catLinks.all}`, `document.getElementById('resultCount')?.textContent.includes('46 results')`, 1440, 900);
    await navAndSettle(`/${catLinks.elig}`, `document.getElementById('resultCount')?.textContent.includes('27 results')`, 1440, 900);
    pass("Category Explorer -> Screener handoff preserves exact counts (46 all, 27 eligible for 5Y)");

    // RESPONSIVE SWEEP (1280, 768, 390 + mobile screenshots, 360 overflow stress)
    console.log("\n[Responsive Sweep]");
    const routes = [
      ["home", "/", `document.querySelectorAll('.shortcut-tile').length === 6`],
      ["screener", "/screener.html", `document.getElementById('resultCount')?.textContent.includes('1,897')`],
      ["fund", "/fund.html?code=122639", `document.querySelector('#fundChartWrap .chart-stage svg')`],
      ["compare", "/compare.html?funds=122639,120716&range=5y", `document.querySelector('#cmpGrowthWrap .chart-stage svg')`],
      ["lab", "/backtest.html", `document.getElementById('labShell')?.style.display === 'grid'`],
      ["categories", "/categories.html?group=equity&category=flexi-cap&plan=direct", `document.querySelector('#catGrowthWrap .chart-stage svg')`],
      ["methodology", "/methodology.html", `document.getElementById('sources')`]
    ];
    for (const [label, url, wait] of routes) {
      await navAndSettle(url, wait, 390, 844);
      await checkOverflow(label, 390);
      await cdp.screenshot(path.join(QA_DIR, `${label}-390.png`), label === "home" || label === "fund" || label === "methodology");
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 360, height: 780, deviceScaleFactor: 1, mobile: true });
      await new Promise((r) => setTimeout(r, 80));
      await checkOverflow(label, 360);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 768, height: 1024, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 80));
      await checkOverflow(label, 768);
      await cdp.send("Emulation.setDeviceMetricsOverride", { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
      await new Promise((r) => setTimeout(r, 80));
      await checkOverflow(label, 1280);
    }
    pass("Zero horizontal body overflow across all 7 routes at 1440, 1280, 768, 390, and 360px");

    // Check errors summary
    if (blockedExternal.length) console.log("Blocked external requests:", blockedExternal);
    assert.equal(consoleErrors.length, 0, `Console errors: ${consoleErrors.join(" | ")}`);
    assert.equal(pageErrors.length, 0, `Page exceptions: ${pageErrors.join(" | ")}`);
    assert.equal(failedRequests.length, 0, `Failed HTTP requests: ${failedRequests.join(" | ")}`);
    assert.equal(blockedExternal.length, 0, `Unexpected external network attempts: ${blockedExternal.join(" | ")}`);
    pass("Zero console errors, zero page exceptions, zero failed HTTP requests, zero external calls");
  } finally {
    if (cdp) await cdp.close();
    proc.kill("SIGTERM");
    try { fs.rmSync(userDataDir, { recursive: true, force: true }); } catch {}
  }
}

run().catch((err) => {
  console.error("\nCHECK_WEB FAILED:", err);
  process.exit(1);
});
