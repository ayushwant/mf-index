/* Pure row decoder, identity validator, and search engine shared by Node packer and browser. */

export const REQUIRED_INDEX_COLS = [
  "code", "name", "amc", "cat", "grp", "plan", "opt", "status",
  "seg", "anom", "launch", "last_dt", "age", "nav", "aum",
  "ter_d", "ter_r", "ret", "r3m", "r5m", "sh3", "v3", "ddm",
  "te", "s50", "twin", "isin", "prev"
];

export const DICT_COLS = ["amc", "cat", "grp", "plan", "opt", "status"];

export const RET_OFFSETS = [
  "d1", "m1", "m3", "m6", "y1", "y3", "y5", "y10", "y15", "y20", "si"
];

export const AMC_SEARCH_ALIASES = {
  "aditya birla sun life": ["absl", "birla"],
  "nippon india": ["reliance"],
  "hsbc": ["l&t", "lt"],
  "bandhan": ["idfc"],
  "360 one": ["iifl"],
  "ppfas": ["parag parikh", "ppfas"],
  "pgim india": ["dhfl", "pramerica"],
  "groww": ["indiabulls"],
  "navi": ["essel"],
  "sbi": ["state bank"],
  "icici prudential": ["icici pru"],
  "hdfc": ["hdfc"],
  "uti": ["uti"],
  "kotak mahindra": ["kotak"],
  "dsp": ["dsp"],
  "franklin templeton": ["franklin"],
  "mirae asset": ["mirae"],
  "motilal oswal": ["motilal"],
  "quant": ["quant"],
  "bajaj finserv": ["bajaj"]
};

export function normalizeWhitespace(str) {
  return String(str ?? "").replace(/\s+/g, " ").trim();
}

export function normalizeSearchKey(str) {
  return normalizeWhitespace(str).toLowerCase();
}

export function isValidSchemeCode(code) {
  return typeof code === "string" && /^\d{3,10}$/.test(code);
}

export function getShardKey(code, numShards) {
  if (!isValidSchemeCode(String(code))) {
    throw new Error(`Invalid scheme code for shard routing: ${code}`);
  }
  if (!Number.isInteger(numShards) || numShards <= 0) {
    throw new Error(`Invalid numShards: ${numShards}`);
  }
  const n = Number(code) % numShards;
  return String(n).padStart(2, "0");
}

function getAmcAliases(amcName) {
  const low = normalizeSearchKey(amcName);
  const out = [];
  for (const [key, aliases] of Object.entries(AMC_SEARCH_ALIASES)) {
    if (low.includes(key)) {
      for (const a of aliases) {
        if (!out.includes(a)) out.push(a);
      }
    }
  }
  return out;
}

export function buildAliasString(amcName) {
  return getAmcAliases(amcName).join(" ");
}

/**
 * Decode columnar funds_index.json strictly. Rejects duplicate/missing columns,
 * mismatched row lengths, out-of-bounds dictionary indices, and duplicate codes.
 */
export function decodeFundsIndex(idxObj) {
  if (!idxObj || typeof idxObj !== "object") {
    throw new Error("funds_index.json must be an object");
  }
  const { cols, dicts, rows } = idxObj;
  if (!Array.isArray(cols) || !cols.length) {
    throw new Error("funds_index.json missing cols array");
  }
  if (!dicts || typeof dicts !== "object") {
    throw new Error("funds_index.json missing dicts object");
  }
  if (!Array.isArray(rows)) {
    throw new Error("funds_index.json missing rows array");
  }

  const ci = {};
  for (let c = 0; c < cols.length; c++) {
    const col = cols[c];
    if (Object.prototype.hasOwnProperty.call(ci, col)) {
      throw new Error(`Duplicate column in funds_index.json: ${col}`);
    }
    ci[col] = c;
  }
  for (const req of REQUIRED_INDEX_COLS) {
    if (!Object.prototype.hasOwnProperty.call(ci, req)) {
      throw new Error(`Missing required column in funds_index.json: ${req}`);
    }
  }
  for (const dCol of DICT_COLS) {
    if (!Array.isArray(dicts[dCol])) {
      throw new Error(`Missing dictionary array for column: ${dCol}`);
    }
  }

  const funds = new Array(rows.length);
  const byCode = Object.create(null);
  const validCodes = new Set();

  function readDict(col, rawIdx, rowIdx) {
    const arr = dicts[col];
    if (!Number.isInteger(rawIdx) || rawIdx < 0 || rawIdx >= arr.length) {
      throw new Error(`Out-of-bounds dict index for ${col} at row ${rowIdx}: ${rawIdx}`);
    }
    return arr[rawIdx];
  }

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!Array.isArray(r) || r.length !== cols.length) {
      throw new Error(`Row ${i} length ${Array.isArray(r) ? r.length : "non-array"} !== ${cols.length}`);
    }
    const code = String(r[ci.code] ?? "").trim();
    if (!isValidSchemeCode(code)) {
      throw new Error(`Invalid scheme code at row ${i}: ${code}`);
    }
    if (validCodes.has(code)) {
      throw new Error(`Duplicate scheme code in funds_index.json: ${code}`);
    }

    const amc = normalizeWhitespace(readDict("amc", r[ci.amc], i));
    const cat = normalizeWhitespace(readDict("cat", r[ci.cat], i));
    const grp = normalizeWhitespace(readDict("grp", r[ci.grp], i));
    const plan = normalizeWhitespace(readDict("plan", r[ci.plan], i)) || "Unknown";
    const opt = normalizeWhitespace(readDict("opt", r[ci.opt], i)) || "Unknown";
    const status = normalizeWhitespace(readDict("status", r[ci.status], i)) || "Unknown";

    const segRaw = r[ci.seg];
    const anomRaw = r[ci.anom];
    if ((segRaw !== 0 && segRaw !== 1) || (anomRaw !== 0 && anomRaw !== 1)) {
      throw new Error(`Invalid boolean flag for ${code}: seg=${segRaw}, anom=${anomRaw}`);
    }

    const retArr = Array.isArray(r[ci.ret]) ? r[ci.ret] : [];
    const ret = {};
    for (let k = 0; k < RET_OFFSETS.length; k++) {
      const v = retArr[k];
      ret[RET_OFFSETS[k]] = typeof v === "number" && Number.isFinite(v) ? v : null;
    }

    const terD = typeof r[ci.ter_d] === "number" && Number.isFinite(r[ci.ter_d]) ? r[ci.ter_d] : null;
    const terR = typeof r[ci.ter_r] === "number" && Number.isFinite(r[ci.ter_r]) ? r[ci.ter_r] : null;
    // Select only the matching plan column; unknown plan yields null.
    const ter = plan === "Direct" ? terD : (plan === "Regular" ? terR : null);
    const counterpartTer = plan === "Direct" ? terR : (plan === "Regular" ? terD : null);
    const terGap = (terD !== null && terR !== null) ? (terR - terD) : null;

    const prevStr = typeof r[ci.prev] === "string" ? r[ci.prev] : "";
    const prev = prevStr ? prevStr.split("|").map(normalizeWhitespace).filter(Boolean) : [];
    const name = normalizeWhitespace(r[ci.name]);
    const isin = normalizeWhitespace(r[ci.isin]);
    const twin = r[ci.twin] ? String(r[ci.twin]).trim() : null;
    const aliases = buildAliasString(amc);

    const fund = {
      code,
      codeNum: Number(code),
      name,
      amc,
      cat,
      catRaw: readDict("cat", r[ci.cat], i),
      grp,
      plan,
      opt,
      status,
      seg: segRaw === 1,
      anom: anomRaw === 1,
      launch: r[ci.launch] || null,
      lastDt: r[ci.last_dt] || null,
      age: typeof r[ci.age] === "number" && Number.isFinite(r[ci.age]) ? r[ci.age] : null,
      nav: typeof r[ci.nav] === "number" && Number.isFinite(r[ci.nav]) ? r[ci.nav] : null,
      aum: typeof r[ci.aum] === "number" && Number.isFinite(r[ci.aum]) ? r[ci.aum] : null,
      terD,
      terR,
      ter,
      counterpartTer,
      terGap,
      terAnomaly: terD !== null && terR !== null && (terD > terR || (plan === "Regular" && terR === 0) || (terD === 0 && terR > 0)),
      ret,
      r3m: typeof r[ci.r3m] === "number" && Number.isFinite(r[ci.r3m]) ? r[ci.r3m] : null,
      r5m: typeof r[ci.r5m] === "number" && Number.isFinite(r[ci.r5m]) ? r[ci.r5m] : null,
      sh3: typeof r[ci.sh3] === "number" && Number.isFinite(r[ci.sh3]) ? r[ci.sh3] : null,
      v3: typeof r[ci.v3] === "number" && Number.isFinite(r[ci.v3]) ? r[ci.v3] : null,
      ddm: typeof r[ci.ddm] === "number" && Number.isFinite(r[ci.ddm]) ? r[ci.ddm] : null,
      te: typeof r[ci.te] === "number" && Number.isFinite(r[ci.te]) ? r[ci.te] : null,
      s50: typeof r[ci.s50] === "number" && Number.isFinite(r[ci.s50]) ? r[ci.s50] : null,
      twin,
      isin,
      prev,
      amcAliases: aliases,
      nameKey: normalizeSearchKey(name),
      amcKey: normalizeSearchKey(amc),
      catKey: normalizeSearchKey(cat),
      isinKey: normalizeSearchKey(isin),
      prevKey: prev.map(normalizeSearchKey).join(" | "),
      searchBlob: normalizeSearchKey([code, isin, name, amc, cat, grp, plan, opt, prev.join(" "), aliases].join(" "))
    };

    funds[i] = fund;
    byCode[code] = fund;
    validCodes.add(code);
  }

  return {
    funds,
    byCode,
    validCodes,
    dataAsOf: idxObj.data_as_of || null,
    completedEndDate: idxObj.completed_end_date || null,
    dicts
  };
}

/**
 * Verify a Direct <-> Regular twin switch strictly.
 * Requires both in web index, reciprocal pointers, opposite known plans,
 * compatible AMC, option, group/category, and unflagged active status.
 */
export function getVerifiedTwin(fund, byCode) {
  if (!fund || !fund.twin || !byCode) return { twin: null, reason: "no_twin_linked" };
  const twin = byCode[fund.twin];
  if (!twin) return { twin: null, reason: "twin_not_in_release" };
  if (twin.twin !== fund.code) return { twin: null, reason: "non_reciprocal_twin" };
  const knownPlans = (fund.plan === "Direct" && twin.plan === "Regular") || (fund.plan === "Regular" && twin.plan === "Direct");
  if (!knownPlans) return { twin: null, reason: "incompatible_plans" };
  if (twin.amc !== fund.amc) return { twin: null, reason: "amc_mismatch" };
  if (twin.opt !== fund.opt) return { twin: null, reason: "option_mismatch" };
  if (twin.grp !== fund.grp) return { twin: null, reason: "group_mismatch" };
  if (twin.status !== "Active" || twin.seg || twin.anom) {
    return { twin: null, reason: "twin_flagged_or_inactive" };
  }
  return { twin, reason: null };
}

/**
 * Match & rank funds deterministically WITHOUT performance bias:
 * exact code / ISIN -> scheme prefix -> phrase -> former name -> alias -> token match.
 * Tie-break: name, plan (Direct first), option (Growth first), numeric code.
 */
export function searchFunds(funds, rawQuery, opts = {}) {
  const limit = opts.limit || 20;
  const q = normalizeSearchKey(rawQuery);
  if (!q) {
    const out = (opts.filter ? funds.filter(opts.filter) : funds.slice());
    out.sort((a, b) => a.name.localeCompare(b.name) || a.codeNum - b.codeNum);
    return {
      items: out.slice(0, limit).map((f) => ({ fund: f, rank: 0, matchedPrev: null })),
      total: out.length
    };
  }
  const tokens = q.split(" ").filter(Boolean);
  const scored = [];
  for (let i = 0; i < funds.length; i++) {
    const f = funds[i];
    if (opts.filter && !opts.filter(f)) continue;
    let rank = 99;
    let matchedPrev = null;
    if (f.code === q || f.isinKey === q) {
      rank = 0;
    } else if (f.nameKey.startsWith(q)) {
      rank = 1;
    } else if (f.nameKey.includes(q)) {
      rank = 2;
    } else if (f.prevKey && f.prevKey.includes(q)) {
      rank = 3;
      matchedPrev = f.prev.find((p) => normalizeSearchKey(p).includes(q)) || f.prev[0];
    } else if (f.amcAliases && f.amcAliases.includes(q)) {
      rank = 4;
    } else if (f.amcKey.includes(q) || f.catKey.includes(q) || f.isinKey.startsWith(q)) {
      rank = 5;
    } else if (tokens.every((t) => f.searchBlob.includes(t))) {
      rank = 6;
      if (f.prev.length) {
        matchedPrev = f.prev.find((p) => tokens.some((t) => normalizeSearchKey(p).includes(t))) || null;
      }
    } else {
      continue;
    }
    scored.push({ fund: f, rank, matchedPrev });
  }

  const planOrder = (p) => (p === "Direct" ? 0 : p === "Regular" ? 1 : 2);
  const optOrder = (o) => (o === "Growth" ? 0 : o === "IDCW" ? 1 : 2);
  scored.sort((a, b) => {
    if (a.rank !== b.rank) return a.rank - b.rank;
    const nc = a.fund.name.localeCompare(b.fund.name);
    if (nc !== 0) return nc;
    const pc = planOrder(a.fund.plan) - planOrder(b.fund.plan);
    if (pc !== 0) return pc;
    const oc = optOrder(a.fund.opt) - optOrder(b.fund.opt);
    if (oc !== 0) return oc;
    return a.fund.codeNum - b.fund.codeNum;
  });

  return {
    items: scored.slice(0, limit),
    total: scored.length
  };
}
