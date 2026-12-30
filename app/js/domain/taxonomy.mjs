/* Shared canonical taxonomy, Riskometer cleanup, theme/strategy tagger,
 * tracked index extraction, and benchmark-name -> local proxy matcher.
 * Pure ES module shared by scripts/build_web_snapshot.mjs and browser UI.
 * Raw source labels (fund.grp / fund.cat) are always preserved untouched.
 */

export const RISK_LEVELS = [
  "Low",
  "Low to Moderate",
  "Moderate",
  "Moderately High",
  "High",
  "Very High"
];

export const THEME_DEFS = [
  // What it invests in
  { id: "international", group: "invests", label: "International / overseas", desc: "Global, US, Nasdaq, China, Europe, or overseas FoF funds." },
  { id: "gold", group: "invests", label: "Gold", desc: "Physical Gold ETFs, Gold FoFs, or Gold/Silver funds." },
  { id: "silver", group: "invests", label: "Silver", desc: "Physical Silver ETFs, Silver FoFs, or Gold/Silver funds." },
  { id: "metals", group: "invests", label: "Metal & mining stocks", desc: "Equity funds focused on metals, mining, or natural resources." },
  { id: "sector_theme", group: "invests", label: "One sector or theme", desc: "Sectoral, thematic, or single-sector debt/equity schemes." },
  // Strategy
  { id: "factor", group: "strategy", label: "Strategy / factor index", desc: "Alpha, momentum, quality, low-vol, value, or equal-weight indices." },
  { id: "momentum", group: "strategy", label: "Momentum", desc: "Momentum-tilted active or index strategies." },
  { id: "quality", group: "strategy", label: "Quality", desc: "Quality-tilted active or index strategies." },
  { id: "value_strat", group: "strategy", label: "Value (any category)", desc: "Value or contra category or value-tilted funds." },
  { id: "dynamic_mix", group: "strategy", label: "Shifts equity/debt mix", desc: "Balanced advantage, dynamic asset allocation, or multi-asset funds." },
  { id: "credit_risk", group: "strategy", label: "Takes credit risk", desc: "Credit risk debt schemes." }
];

export const TREE_GROUPS = [
  { id: "equity", label: "Equity" },
  { id: "debt", label: "Debt" },
  { id: "hybrid", label: "Hybrid" },
  { id: "fof", label: "Fund of funds" },
  { id: "commodities", label: "Commodities" },
  { id: "solution", label: "Solution (5-yr lock-in)" }
];

/**
 * Map every raw (grp, cat) pair into one deterministic canonical (treeGroup, treeCat, isIndex, isLocked).
 * Merges AMFI duplicate labels (Sectoral + Thematic + Sectoral/ Thematic, ELSS variants, etc.).
 */
export function mapFundType(fund) {
  const grp = String(fund?.grp || "");
  const cat = String(fund?.cat || "");
  const name = String(fund?.name || "");
  const nl = name.toLowerCase();

  let treeGroup = "equity";
  let treeCat = "Other equity";
  let isIndex = false;
  let isLocked = false;

  if (grp === "Equity") {
    treeGroup = "equity";
    if (cat === "Large Cap") treeCat = "Large cap";
    else if (cat === "Large & Mid Cap") treeCat = "Large & mid cap";
    else if (cat === "Mid Cap") treeCat = "Mid cap";
    else if (cat === "Small Cap") treeCat = "Small cap";
    else if (cat === "Flexi Cap") treeCat = "Flexi cap";
    else if (cat === "Multi Cap") treeCat = "Multi cap";
    else if (cat === "Focused") treeCat = "Focused";
    else if (cat === "Value") treeCat = "Value";
    else if (cat === "Contra") treeCat = "Contra";
    else if (cat === "Dividend Yield") treeCat = "Dividend yield";
    else if (cat === "ELSS" || cat === "ELSS- Tax Saver") {
      treeCat = "ELSS (tax saver, 3-yr lock-in)";
      isLocked = true;
    } else if (cat === "Sectoral" || cat === "Thematic" || cat === "Sectoral/ Thematic") {
      treeCat = "Sectoral & thematic";
    } else {
      treeCat = cat || "Other equity";
    }
  } else if (grp === "Debt") {
    treeGroup = "debt";
    if (cat === "Overnight") treeCat = "Overnight";
    else if (cat === "Liquid") treeCat = "Liquid";
    else if (cat === "Money Market") treeCat = "Money market";
    else if (cat === "Ultra Short Term" || cat === "Ultra Short Duration") treeCat = "Ultra short duration";
    else if (cat === "Short Term" || cat === "Short Duration") treeCat = "Short duration";
    else if (cat === "Ultra Short to Short Term") treeCat = "Ultra-short / short (older label)";
    else if (cat === "Medium Term" || cat === "Medium Duration") treeCat = "Medium duration";
    else if (cat === "Medium to Long Term") treeCat = "Medium to long duration";
    else if (cat === "Long Term") treeCat = "Long duration";
    else if (cat === "Dynamic Term" || cat === "Dynamic Bond") treeCat = "Dynamic bond";
    else if (cat === "Corporate Bond") treeCat = "Corporate bond";
    else if (cat === "Banking and PSU Debt" || cat === "Banking and PSU") treeCat = "Banking & PSU";
    else if (cat === "Credit Risk") treeCat = "Credit risk";
    else if (cat === "Gilt") treeCat = "Gilt";
    else if (cat === "10-year Constant Maturity Gilt") treeCat = "Gilt (10-year constant)";
    else if (cat === "Floating Interest Rates") treeCat = "Floater";
    else if (cat === "Sectoral") treeCat = "Sector debt";
    else if (cat === "Income") treeCat = "Income";
    else if (cat === "Fixed Term Plan") treeCat = "Fixed term plan";
    else treeCat = cat || "Other debt";
  } else if (grp === "Hybrid") {
    treeGroup = "hybrid";
    if (cat === "Conservative Hybrid") treeCat = "Conservative hybrid";
    else if (cat === "Balanced Hybrid") treeCat = "Balanced hybrid";
    else if (cat === "Aggressive Hybrid") treeCat = "Aggressive hybrid";
    else if (/balanced advantage|dynamic asset/i.test(cat)) treeCat = "Balanced advantage / dynamic";
    else if (cat === "Multi Asset Allocation") treeCat = "Multi-asset";
    else if (cat === "Equity Savings") treeCat = "Equity savings";
    else if (cat === "Arbitrage") treeCat = "Arbitrage";
    else treeCat = cat || "Other hybrid";
  } else if (grp === "Fund of Funds") {
    treeGroup = "fof";
    if (/overseas/i.test(cat)) treeCat = "Invests in overseas funds";
    else treeCat = "Invests in Indian funds";
  } else if (grp === "Commodities") {
    treeGroup = "commodities";
    if (cat === "Gold ETF") treeCat = "Gold ETF";
    else if (cat === "Silver ETF") treeCat = "Silver ETF";
    else if (cat === "Gold / Silver") treeCat = "Gold & Silver ETF";
    else treeCat = cat || "Commodities";
  } else if (grp === "Solution Oriented" || grp === "Other") {
    treeGroup = "solution";
    isLocked = true;
    if (/retirement/i.test(cat)) treeCat = "Retirement";
    else if (/child/i.test(cat)) treeCat = "Children's";
    else if (/life cycle/i.test(cat) || /life cycle/i.test(nl)) treeCat = "Life-cycle (target year)";
    else treeCat = cat || "Solution";
  } else if (grp === "Index / ETF") {
    isIndex = true;
    if (cat === "ELSS") {
      treeGroup = "equity";
      treeCat = "ELSS (tax saver, 3-yr lock-in)";
      isLocked = true;
    } else if (cat === "Debt Funds" || /gilt|bharat bond|sdl|constant maturity|liquid|overnight|1d rate|maturity|bond etf|debt/i.test(nl)) {
      if (cat === "Hybrid") {
        treeGroup = "hybrid";
        treeCat = "Index funds (hybrid)";
      } else {
        treeGroup = "debt";
        treeCat = "Index funds (debt / target maturity)";
      }
    } else if (cat === "Hybrid") {
      treeGroup = "hybrid";
      treeCat = "Index funds (hybrid)";
    } else if (/overseas/i.test(cat)) {
      treeGroup = "fof";
      treeCat = "Invests in overseas funds";
    } else if (/fof|fund of funds/i.test(cat)) {
      treeGroup = "fof";
      treeCat = "Invests in Indian funds";
    } else {
      treeGroup = "equity";
      treeCat = "Index funds (equity)";
    }
  }

  // Fallback passive detection in case name clearly says Index Fund / ETF
  if (!isIndex && (grp === "Index / ETF" || /\bindex fund\b|\betf\b/i.test(nl)) && treeGroup !== "fof") {
    if (grp === "Index / ETF") isIndex = true;
  }

  const treeKey = `${treeGroup}::${treeCat}`;
  return { treeGroup, treeCat, treeKey, isIndex, isLocked };
}

/**
 * Clean 30+ dirty AMC/SSD risk labels into the 6 canonical SEBI Riskometer levels (or null).
 */
export function normalizeRiskometer(raw) {
  if (!raw || typeof raw !== "string") return null;
  const s = raw
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/investors understand.*/g, "")
    .replace(/note:.*$/g, "")
    .replace(/\brisk\b/g, "")
    .replace(/[.:]+$/g, "")
    .trim();
  if (!s || s === "na" || s === "n/a") return null;
  if (s === "very high") return "Very High";
  if (s === "moderately high") return "Moderately High";
  if (s === "low to moderate") return "Low to Moderate";
  if (s === "high") return "High";
  if (s === "moderate" || s === "moderately") return "Moderate";
  if (s === "low") return "Low";
  return null;
}

/**
 * Clean display name for Fund House (AMC) filter list.
 */
export function cleanAmcName(amc) {
  return String(amc || "")
    .replace(/\s+Mutual Fund$/i, "")
    .replace(/\s+Asset Management.*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Normalize raw benchmark disclosure string for consistent matching & grouping.
 */
export function normalizeBenchmarkName(raw) {
  if (!raw || typeof raw !== "string") return "";
  return raw
    .replace(/\s+/g, " ")
    .replace(/[-–—]/g, " ")
    .replace(/\bTRI\b/gi, "TRI")
    .replace(/\bPRI\b/gi, "PRI")
    .replace(/\bNifty\b/gi, "Nifty")
    .replace(/\bNIFTY\b/g, "Nifty")
    .replace(/\bS&P\s+BSE\b/gi, "BSE")
    .replace(/\bCrisil\b/gi, "CRISIL")
    .replace(/\s*\+\s*/g, " + ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extract clean tracked index name for index funds & ETFs ("Tracks which index?" search).
 */
export function extractTrackedIndex(fund, benchNorm = "") {
  if (benchNorm) {
    const cleaned = benchNorm
      .replace(/\s+(TRI|PRI|Total Return Index)$/i, "")
      .replace(/^The\s+/i, "")
      .trim();
    if (cleaned.length >= 4 && cleaned.length <= 64) return cleaned;
  }
  const nm = String(fund?.name || "");
  const m = nm.match(/\b((?:Nifty|BSE|S&P|Nasdaq|MSCI|Hang Seng|FANG\+|Crisil|CRISIL|BHARAT Bond|FTSE)[^-–()]*?)(?:\s+(?:Index|ETF|Fund|FoF|Direct|Regular|Plan|Growth|IDCW)|$)/i);
  if (m && m[1]) {
    return m[1].replace(/\s+/g, " ").trim().slice(0, 60);
  }
  return "";
}

/**
 * Strictly match a normalized declared benchmark name to a real local proxy series ID
 * (from benchmark_standins.json / known unflagged local codes). Returns null when no
 * honest exact-family proxy exists — never silently assigns Nifty 50 to Debt/Sector funds!
 */
export function matchBenchmarkProxy(benchNorm, grp = "") {
  if (!benchNorm) return null;
  const b = benchNorm.toLowerCase();

  // Exact broad-index family matches only (never match Nifty 50 Arbitrage/Hybrid/IT/Bank as Nifty 50!)
  if (/\bnifty\s*50\b/.test(b) && !/next|midcap|smallcap|arbitrage|hybrid|equal|value|momentum|quality|alpha|low\s*vol|bank|it|pharma|fmcg|auto|metal|realt|energy|infra|psu|mnc|consum|div|growth\s*sec|india|200|500|100/.test(b)) {
    return { id: "nifty50_spliced", label: "UTI Nifty 50 · proxy" };
  }
  if (/\bnifty\s*next\s*50\b/.test(b)) {
    return { id: "next50_direct", label: "ICICI Pru Next 50 · proxy" };
  }
  if (/\bnifty\s*midcap\s*150\b/.test(b) && !/momentum|quality|alpha|value/.test(b)) {
    return { id: "midcap150_direct", label: "MO Midcap 150 · proxy" };
  }
  if (/\bnifty\s*smallcap\s*250\b/.test(b) && !/momentum|quality|alpha|value/.test(b)) {
    return { id: "smallcap250_direct", label: "MO Smallcap 250 · proxy" };
  }
  if (/\bnifty\s*500\b/.test(b) && !/momentum|quality|alpha|value|multicap|equal|low\s*vol|50:25:25/.test(b)) {
    return { id: "nifty500_direct", label: "MO Nifty 500 · proxy" };
  }

  // Fallback for plain core equity categories ONLY when declared benchmark is absent
  void grp;
  return null;
}

/**
 * Derive explicit, inspectable cross-cutting theme & strategy tags.
 * Careful with false positives: "Goldman" != gold, "Banking & PSU" != equity sector.
 */
export function deriveThemeTags(fund, mapped, benchNorm = "") {
  const tags = [];
  const nl = String(fund?.name || "").toLowerCase();
  const cl = String(fund?.cat || "").toLowerCase();
  const bl = String(benchNorm || "").toLowerCase();
  const grp = String(fund?.grp || "");

  // International / overseas
  if (
    /overseas|international|global|world|nasdaq|s&p\s*500|us\s+equity|u\.s\.|china|japan|europe|asean|taiwan|brazil|hang\s*seng|fang\+|msci\s+(world|usa|china|europe|acwi|em|japan|india\s+ex)/i.test(nl)
    || /overseas/i.test(cl)
  ) {
    tags.push("international");
  }

  // Gold (exclude Goldman!)
  if (
    /\bgold\b/i.test(nl) && !/\bgoldman\b/i.test(nl)
    || grp === "Commodities" && /gold/i.test(cl)
  ) {
    tags.push("gold");
  }

  // Silver
  if (/\bsilver\b/i.test(nl) || (grp === "Commodities" && /silver/i.test(cl))) {
    tags.push("silver");
  }

  // Metals / mining / natural resources equities (exclude pure physical Gold/Silver ETFs)
  if (
    /\b(metal|metals|mining|miners|natural resource|commodities fund|resources & energy)\b/i.test(nl)
    && grp !== "Commodities"
  ) {
    tags.push("metals");
  }

  // One sector or theme
  if (
    mapped.treeCat === "Sectoral & thematic"
    || mapped.treeCat === "Sector debt"
    || (mapped.isIndex && /\b(bank|psu\s*bank|private\s*bank|financial|it\b|tech|pharma|healthcare|fmcg|auto|metal|realty|energy|oil|gas|infra|defence|defense|consum|manufacturing|housing|tourism|capital market|ev\b|electric|digital|internet|mnc|media|rural)\b/i.test(nl))
  ) {
    tags.push("sector_theme");
  }

  // Strategy / factor index
  if (
    /\b(alpha|momentum|quality|low\s*vol|low\s*volatility|equal\s*weight|smart\s*beta|multifactor|multi-factor|value\s*\d+|factor)\b/i.test(nl)
    || (mapped.isIndex && /\b(alpha|momentum|quality|low\s*vol|equal\s*weight|value)\b/i.test(bl))
  ) {
    tags.push("factor");
  }

  // Momentum
  if (/\bmomentum\b/i.test(nl) || /\bmomentum\b/i.test(bl)) {
    tags.push("momentum");
  }

  // Quality
  if (/\bquality\b/i.test(nl) || /\bquality\b/i.test(bl)) {
    tags.push("quality");
  }

  // Value (any category)
  if (mapped.treeCat === "Value" || mapped.treeCat === "Contra" || /\bvalue\b/i.test(nl)) {
    tags.push("value_strat");
  }

  // Shifts equity/debt mix
  if (mapped.treeCat === "Balanced advantage / dynamic" || /\b(balanced advantage|dynamic asset|asset allocator|equity savings)\b/i.test(nl)) {
    tags.push("dynamic_mix");
  }

  // Takes credit risk
  if (mapped.treeCat === "Credit risk" || /\bcredit risk\b/i.test(nl)) {
    tags.push("credit_risk");
  }

  return tags;
}

/**
 * Compute annualized 3Y Information Ratio vs an aligned benchmark series:
 * IR = (12 * mean(excessMonthly)) / (sqrt(12) * sampleStd(excessMonthly))
 * Returns null if fewer than 24 valid overlapping returns or tracking error is zero.
 */
export function computeInformationRatio(fundMonthlyRets, benchMonthlyRets) {
  if (!Array.isArray(fundMonthlyRets) || !Array.isArray(benchMonthlyRets)) return null;
  const n = Math.min(fundMonthlyRets.length, benchMonthlyRets.length);
  const diff = [];
  for (let i = 0; i < n; i++) {
    const f = fundMonthlyRets[i];
    const b = benchMonthlyRets[i];
    if (typeof f === "number" && Number.isFinite(f) && typeof b === "number" && Number.isFinite(b)) {
      diff.push(f - b);
    }
  }
  if (diff.length < 24) return null;
  const mean = diff.reduce((a, b) => a + b, 0) / diff.length;
  const variance = diff.reduce((s, d) => s + (d - mean) * (d - mean), 0) / (diff.length - 1);
  const te = Math.sqrt(variance) * Math.sqrt(12);
  if (!Number.isFinite(te) || te <= 1e-8) return null;
  const ir = (mean * 12) / te;
  return Number.isFinite(ir) ? ir : null;
}
