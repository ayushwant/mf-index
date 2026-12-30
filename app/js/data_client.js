/* Release-aware, pinned, cached, concurrency-limited browser data client for MFIndex v1.
 * Resolves current.json once (or validates explicit ?release= pin), caches per releaseId::path,
 * clears rejected promises on failure so Retry works, and limits parallel shard fetches to 6.
 */

import { decodeFundsIndex, getShardKey, isValidSchemeCode } from "./domain/decode.mjs";
import { validateMonthMeta } from "./domain/dates.mjs";

const RELEASE_ID_RE = /^[A-Za-z0-9_-]{4,64}$/;
const MAX_CONCURRENCY = 6;

const state = {
  releaseId: null,
  pinnedByUrl: false,
  pointerPromise: null,
  manifest: null,
  manifestPromise: null,
  filePromises: new Map(), // `${releaseId}::${rel}` -> Promise<any>
  decodedCore: null,
  decodedCoverage: null,
  activeFetches: 0,
  queue: []
};

function runLimited(fn) {
  return new Promise((resolve, reject) => {
    const start = () => {
      state.activeFetches++;
      Promise.resolve()
        .then(fn)
        .then(resolve, reject)
        .finally(() => {
          state.activeFetches--;
          const next = state.queue.shift();
          if (next) next();
        });
    };
    if (state.activeFetches < MAX_CONCURRENCY) start();
    else state.queue.push(start);
  });
}

async function fetchJsonRaw(url, opts = {}) {
  const resp = await fetch(url, opts);
  if (!resp.ok) {
    const err = new Error(`HTTP ${resp.status} loading ${url}`);
    err.status = resp.status;
    throw err;
  }
  return resp.json();
}

export function isValidReleaseId(id) {
  return typeof id === "string" && RELEASE_ID_RE.test(id);
}

export function getPinnedReleaseFromUrl() {
  try {
    const sp = new URLSearchParams(window.location.search);
    const rel = sp.get("release");
    if (!rel) return null;
    return rel.trim();
  } catch {
    return null;
  }
}

export async function openRelease(requestedReleaseId = null) {
  const urlPin = requestedReleaseId ?? getPinnedReleaseFromUrl();
  if (state.manifest && (!urlPin || urlPin === state.releaseId)) {
    return { releaseId: state.releaseId, manifest: state.manifest, pinnedByUrl: state.pinnedByUrl };
  }

  let targetId = null;
  let pinnedByUrl = false;
  if (urlPin) {
    if (!isValidReleaseId(urlPin)) {
      throw new Error(`Invalid release identifier "${urlPin}".`);
    }
    targetId = urlPin;
    pinnedByUrl = true;
  } else {
    if (!state.pointerPromise) {
      state.pointerPromise = fetchJsonRaw("./current.json", { cache: "no-store" })
        .catch((err) => {
          state.pointerPromise = null;
          throw new Error(`Could not read ./current.json (${err.message}). Run node scripts/build_web_snapshot.mjs --source data/models --publish-local.`);
        });
    }
    const ptr = await state.pointerPromise;
    if (!ptr || ptr.schemaVersion !== 1 || !isValidReleaseId(ptr.releaseId)) {
      state.pointerPromise = null;
      throw new Error("Invalid ./current.json pointer schema.");
    }
    targetId = ptr.releaseId;
  }

  if (!state.manifestPromise || state.releaseId !== targetId) {
    state.releaseId = targetId;
    state.pinnedByUrl = pinnedByUrl;
    state.manifestPromise = fetchJsonRaw(`./releases/${targetId}/manifest.json`, { cache: "no-store" })
      .then((m) => {
        if (!m || m.schemaVersion !== 1 || m.releaseId !== targetId) {
          throw new Error(`Release manifest mismatch for "${targetId}".`);
        }
        state.manifest = m;
        return m;
      })
      .catch((err) => {
        state.manifestPromise = null;
        throw err;
      });
  }

  const manifest = await state.manifestPromise;
  return { releaseId: state.releaseId, manifest, pinnedByUrl: state.pinnedByUrl };
}

export async function fetchReleaseJson(relPath) {
  if (!state.releaseId) await openRelease();
  const key = `${state.releaseId}::${relPath}`;
  if (state.filePromises.has(key)) return state.filePromises.get(key);

  const p = runLimited(() => fetchJsonRaw(`./releases/${state.releaseId}/${relPath}`))
    .catch((err) => {
      // Clear rejected promise so Retry genuinely re-fetches!
      state.filePromises.delete(key);
      throw err;
    });
  state.filePromises.set(key, p);
  return p;
}

export function getActiveReleaseInfo() {
  return {
    releaseId: state.releaseId,
    manifest: state.manifest,
    pinnedByUrl: state.pinnedByUrl
  };
}

export async function loadHome() {
  const { manifest, releaseId, pinnedByUrl } = await openRelease();
  const home = await fetchReleaseJson("derived/home.json");
  return { releaseId, pinnedByUrl, manifest, home };
}

export async function loadCore() {
  const { manifest, releaseId, pinnedByUrl } = await openRelease();
  if (state.decodedCore && state.decodedCore.releaseId === releaseId) {
    return state.decodedCore;
  }
  const [idxObj, meta, quality] = await Promise.all([
    fetchReleaseJson("funds_index.json"),
    fetchReleaseJson("nav_monthly_meta.json"),
    fetchReleaseJson("quality_report.json")
  ]);
  const decoded = decodeFundsIndex(idxObj);
  validateMonthMeta(meta);
  state.decodedCore = {
    releaseId,
    pinnedByUrl,
    manifest,
    meta,
    quality,
    funds: decoded.funds,
    byCode: decoded.byCode,
    validCodes: decoded.validCodes,
    dicts: decoded.dicts,
    dataAsOf: decoded.dataAsOf,
    completedEndDate: meta.completed_end_date
  };
  return state.decodedCore;
}

export async function loadCoverage() {
  const { releaseId } = await openRelease();
  if (state.decodedCoverage && state.decodedCoverage.releaseId === releaseId) {
    return state.decodedCoverage.byCode;
  }
  const raw = await fetchReleaseJson("derived/coverage.json");
  const byCode = Object.create(null);
  if (raw.byCode) {
    Object.assign(byCode, raw.byCode);
  } else if (Array.isArray(raw.rows) && Array.isArray(raw.horizonOrder)) {
    const hOrder = raw.horizonOrder;
    for (const r of raw.rows) {
      const [code, flags, startIdx, endIdx, trailingMonths, gapsRaw, hMask, firstNav, terMonth, aumDate] = r;
      const horizons = {};
      for (let hi = 0; hi < hOrder.length; hi++) {
        horizons[hOrder[hi]] = (hMask & (1 << hi)) !== 0;
      }
      const gaps = Array.isArray(gapsRaw) ? gapsRaw : [];
      byCode[code] = {
        hasSeries: (flags & 1) !== 0,
        hasSsd: (flags & 2) !== 0,
        hasRp: (flags & 4) !== 0,
        hasTe: (flags & 8) !== 0,
        startIdx,
        endIdx,
        trailingMonths,
        gaps,
        horizons,
        firstNav: firstNav || null,
        terMonth: terMonth || null,
        aumDate: aumDate || null
      };
    }
  }
  state.decodedCoverage = { releaseId, byCode };
  return byCode;
}

export async function loadCategories() {
  await openRelease();
  return fetchReleaseJson("derived/categories.json");
}

export async function loadFamily(familyId) {
  const allowed = new Set(["returns_monthly", "sip", "rolling", "risk", "calendar", "reference", "disclosures", "taxonomy", "consistency"]);
  if (!allowed.has(familyId)) throw new Error(`Unknown metric family: ${familyId}`);
  await openRelease();
  // Graceful null for optional v1.2 families when inspecting older pinned releases
  if (familyId === "taxonomy" || familyId === "consistency") {
    return fetchReleaseJson(`derived/metrics/${familyId}.json`).catch((err) => {
      if (err && err.status === 404) return null;
      throw err;
    });
  }
  return fetchReleaseJson(`derived/metrics/${familyId}.json`);
}

export async function loadSeries(codes) {
  const core = await loadCore();
  const numShards = core.meta.num_shards;
  const neededShards = new Set();
  const validCodes = [];

  for (const raw of codes || []) {
    const c = String(raw || "").trim();
    if (!isValidSchemeCode(c) || !core.validCodes.has(c)) continue;
    validCodes.push(c);
    neededShards.add(getShardKey(c, numShards));
  }

  const shardEntries = await Promise.all(
    Array.from(neededShards).map(async (sk) => [sk, await fetchReleaseJson(`nav_shards/shard_${sk}.json`)])
  );
  const shardMap = new Map(shardEntries);
  const out = Object.create(null);
  for (const c of validCodes) {
    const sk = getShardKey(c, numShards);
    const data = shardMap.get(sk);
    if (data && data[c]) out[c] = data[c];
  }
  return out;
}

export async function loadDetails(codes) {
  const core = await loadCore();
  const numShards = core.meta.num_shards;
  const neededShards = new Set();
  const validCodes = [];

  for (const raw of codes || []) {
    const c = String(raw || "").trim();
    if (!isValidSchemeCode(c) || !core.validCodes.has(c)) continue;
    validCodes.push(c);
    neededShards.add(getShardKey(c, numShards));
  }

  const shardEntries = await Promise.all(
    Array.from(neededShards).map(async (sk) => [sk, await fetchReleaseJson(`funds_detail_shards/detail_${sk}.json`)])
  );
  const shardMap = new Map(shardEntries);
  const out = Object.create(null);
  for (const c of validCodes) {
    const sk = getShardKey(c, numShards);
    const data = shardMap.get(sk);
    if (data && data[c]) out[c] = data[c];
  }
  return out;
}

export async function loadPairs() {
  return fetchReleaseJson("direct_regular_pairs.json");
}

export async function loadRiskFree() {
  return fetchReleaseJson("risk_free_rates.json");
}

export async function loadStocks() {
  return fetchReleaseJson("stock_categorisation.json");
}

export async function loadBenchmarkStandins() {
  return fetchReleaseJson("benchmark_standins.json");
}
