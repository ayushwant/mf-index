/* Stable category ID registry, Home shortcuts, percentiles, quartiles, event windows, and references. */

import { isCohortEligible, isGoldCommodity, isOverseasFoF } from "./eligibility.mjs";

/**
 * Checked-in stable category slug registry keyed by exact "Group::Category" label.
 * Unrecognized new labels get a deterministic slug while preserving their original wording.
 */
const KNOWN_CATEGORY_SLUGS = {
  "Equity::Flexi Cap": "flexi-cap",
  "Equity::Large Cap": "large-cap",
  "Equity::Mid Cap": "mid-cap",
  "Equity::Small Cap": "small-cap",
  "Equity::Large & Mid Cap": "large-mid-cap",
  "Equity::Multi Cap": "multi-cap",
  "Equity::ELSS": "elss",
  "Equity::ELSS- Tax Saver": "elss-tax-saver",
  "Equity::Value": "value",
  "Equity::Contra": "contra",
  "Equity::Focused": "focused",
  "Equity::Dividend Yield": "dividend-yield",
  "Equity::Sectoral": "sectoral",
  "Equity::Thematic": "thematic",
  "Equity::Sectoral/ Thematic": "sectoral-thematic",
  "Debt::Liquid": "liquid",
  "Debt::Overnight": "overnight",
  "Debt::Money Market": "money-market",
  "Debt::Ultra Short Term": "ultra-short-term",
  "Debt::Ultra Short Duration": "ultra-short-duration",
  "Debt::Ultra Short to Short Term": "ultra-short-to-short-term",
  "Debt::Short Term": "short-term",
  "Debt::Short Duration": "short-duration",
  "Debt::Medium Term": "medium-term",
  "Debt::Medium Duration": "medium-duration",
  "Debt::Medium to Long Term": "medium-to-long-term",
  "Debt::Long Term": "long-term",
  "Debt::Corporate Bond": "corporate-bond",
  "Debt::Banking and PSU Debt": "banking-psu-debt",
  "Debt::Banking and PSU": "banking-psu",
  "Debt::Gilt": "gilt",
  "Debt::10-year Constant Maturity Gilt": "gilt-10y-cm",
  "Debt::Dynamic Term": "dynamic-term",
  "Debt::Dynamic Bond": "dynamic-bond",
  "Debt::Floating Interest Rates": "floating-rate",
  "Debt::Credit Risk": "credit-risk",
  "Debt::Income": "income",
  "Debt::Fixed Term Plan": "fixed-term-plan",
  "Debt::Sectoral": "debt-sectoral",
  "Debt::Other Debt Scheme": "other-debt",
  "Hybrid::Aggressive Hybrid": "aggressive-hybrid",
  "Hybrid::Conservative Hybrid": "conservative-hybrid",
  "Hybrid::Balanced Hybrid": "balanced-hybrid",
  "Hybrid::Balanced Advantage Fund/ Dynamic Asset Allocation": "baf-daa",
  "Hybrid::Dynamic Asset Allocation or Balanced Advantage": "daa-baf",
  "Hybrid::Multi Asset Allocation": "multi-asset",
  "Hybrid::Equity Savings": "equity-savings",
  "Hybrid::Arbitrage": "arbitrage",
  "Index / ETF::Index Funds": "index-funds",
  "Index / ETF::Equity Funds": "index-equity",
  "Index / ETF::Debt Funds": "index-debt",
  "Index / ETF::Hybrid": "index-hybrid",
  "Index / ETF::ELSS": "index-elss",
  "Index / ETF::Exchange Traded Funds (ETFs": "etfs",
  "Index / ETF::Other  ETFs": "other-etfs",
  "Index / ETF::FoF Domestic": "index-fof-domestic",
  "Index / ETF::FoF Overseas": "index-fof-overseas",
  "Index / ETF::Fund of Funds Scheme (Domestic": "index-fof-domestic-alt",
  "Index / ETF::Fund of Funds investing overseas": "index-fof-overseas-alt",
  "Commodities::Gold ETF": "gold-etf",
  "Commodities::Silver ETF": "silver-etf",
  "Commodities::Gold / Silver": "gold-silver",
  "Fund of Funds::FoF Domestic": "fof-domestic",
  "Fund of Funds::FoF Overseas": "fof-overseas",
  "Fund of Funds::Fund of Funds Scheme (Domestic": "fof-domestic-alt",
  "Fund of Funds::Fund of Funds investing overseas": "fof-overseas-alt",
  "Solution Oriented::Retirement": "retirement",
  "Solution Oriented::Children’s": "childrens",
  "Solution Oriented::Childrens'": "childrens-alt",
  "Other::Life Cycle Fund with Maturity of": "life-cycle"
};

export const GROUP_SLUGS = {
  "Equity": "equity",
  "Debt": "debt",
  "Hybrid": "hybrid",
  "Index / ETF": "index-etf",
  "Commodities": "commodities",
  "Fund of Funds": "fof",
  "Solution Oriented": "solution-oriented",
  "Other": "other"
};

export const SLUG_TO_GROUP = Object.fromEntries(
  Object.entries(GROUP_SLUGS).map(([g, s]) => [s, g])
);

export const HETEROGENEOUS_GROUPS = new Set([
  "Index / ETF",
  "Fund of Funds",
  "Other",
  "Solution Oriented"
]);

export const HETEROGENEOUS_CAT_KEYS = new Set([
  "Sectoral/ Thematic",
  "Sectoral",
  "Thematic",
  "Index Funds",
  "Equity Funds",
  "Debt Funds",
  "Other  ETFs",
  "Exchange Traded Funds (ETFs"
]);

export function slugify(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "unknown";
}

export function getGroupSlug(grp) {
  return GROUP_SLUGS[grp] || slugify(grp);
}

export function getCategoryId(grp, cat) {
  const key = `${grp}::${cat}`;
  if (KNOWN_CATEGORY_SLUGS[key]) return KNOWN_CATEGORY_SLUGS[key];
  return `${getGroupSlug(grp)}-${slugify(cat)}`;
}

/**
 * Six Grove-style Home shortcuts with single shared predicates.
 */
export const HOME_SHORTCUTS = [
  {
    id: "equity",
    label: "Equity",
    subtitle: "Active equity funds",
    predicate: (f) => f.grp === "Equity",
    screenerQuery: "group:equity"
  },
  {
    id: "debt",
    label: "Debt",
    subtitle: "Fixed income schemes",
    predicate: (f) => f.grp === "Debt",
    screenerQuery: "group:debt"
  },
  {
    id: "hybrid",
    label: "Hybrid",
    subtitle: "Multi-asset & balanced",
    predicate: (f) => f.grp === "Hybrid",
    screenerQuery: "group:hybrid"
  },
  {
    id: "index-etf",
    label: "Index / ETF",
    subtitle: "Passive schemes",
    predicate: (f) => f.grp === "Index / ETF",
    screenerQuery: "group:\"Index / ETF\""
  },
  {
    id: "international",
    label: "International",
    subtitle: "Overseas FoFs",
    predicate: (f) => isOverseasFoF(f),
    screenerQuery: "shortcut:international"
  },
  {
    id: "gold",
    label: "Gold",
    subtitle: "Includes Gold/Silver",
    predicate: (f) => isGoldCommodity(f),
    screenerQuery: "shortcut:gold"
  }
];

/**
 * Product-defined calendar stress windows (shared across Lab, Compare, Fund, Methodology).
 */
export const EVENT_WINDOWS = [
  { id: "gfc-2008", label: "2008", description: "Calendar year 2008 decline", startMonth: "2007-12", endMonth: "2008-12" },
  { id: "dip-2011", label: "2011", description: "Calendar year 2011 decline", startMonth: "2010-12", endMonth: "2011-12" },
  { id: "smid-2018", label: "2018 small-cap period", description: "Calendar year 2018", startMonth: "2017-12", endMonth: "2018-12" },
  { id: "covid-2020", label: "2020 COVID period", description: "Dec 2019 – Mar 2020", startMonth: "2019-12", endMonth: "2020-03" },
  { id: "h1-2022", label: "2022 first half", description: "Dec 2021 – Jun 2022", startMonth: "2021-12", endMonth: "2022-06" }
];

/**
 * Known fund-NAV reference definitions (proxies, NOT official total-return indices).
 */
export const REFERENCE_LABELS = {
  nifty50_spliced: {
    id: "nifty50_spliced",
    label: "UTI Nifty 50 · linked fund proxy",
    shortLabel: "Nifty 50 proxy",
    description: "Regular 100822 through Jan 2013, Direct 120716 returns from Feb 2013",
    isProxy: true,
    isLinked: true
  },
  nifty50_direct: {
    id: "nifty50_direct",
    label: "UTI Nifty 50 Index Fund · Direct proxy",
    shortLabel: "Nifty 50 Direct",
    description: "Actual Direct Growth NAV (code 120716, from Jan 2013)",
    isProxy: true,
    isLinked: false
  },
  nifty50_regular: {
    id: "nifty50_regular",
    label: "UTI Nifty 50 Index Fund · Regular proxy",
    shortLabel: "Nifty 50 Regular",
    description: "Actual Regular Growth NAV (code 100822, from Apr 2006)",
    isProxy: true,
    isLinked: false
  },
  nifty500_direct: {
    id: "nifty500_direct",
    label: "Motilal Oswal Nifty 500 Index · Direct proxy",
    shortLabel: "Nifty 500 proxy",
    description: "Actual Direct Growth NAV (code 147625, from Sep 2019)",
    isProxy: true,
    isLinked: false
  },
  midcap150_direct: {
    id: "midcap150_direct",
    label: "Motilal Oswal Midcap 150 Index · Direct proxy",
    shortLabel: "Midcap 150 proxy",
    description: "Actual Direct Growth NAV (code 147622, from Sep 2019)",
    isProxy: true,
    isLinked: false
  },
  smallcap250_direct: {
    id: "smallcap250_direct",
    label: "Motilal Oswal Smallcap 250 Index · Direct proxy",
    shortLabel: "Smallcap 250 proxy",
    description: "Actual Direct Growth NAV (code 147623, from Sep 2019)",
    isProxy: true,
    isLinked: false
  },
  next50_direct: {
    id: "next50_direct",
    label: "ICICI Pru Nifty Next 50 Index · Direct proxy",
    shortLabel: "Next 50 proxy",
    description: "Actual Direct Growth NAV (code 120684, from Jan 2013)",
    isProxy: true,
    isLinked: false
  }
};

export function isBroadGroupCategory(grp, cat) {
  return HETEROGENEOUS_GROUPS.has(grp) || HETEROGENEOUS_CAT_KEYS.has(cat);
}

/**
 * Default broad equity overlay is only appropriate for Equity / Index Equity / Equity-leaning Hybrid.
 */
export function allowsDefaultEquityReference(grp) {
  return grp === "Equity" || grp === "Hybrid" || grp === "Index / ETF";
}

/**
 * Build deterministic cohorts keyed by `${plan}::${grp}::${cat}`.
 */
export function buildCohorts(funds, plans = ["Direct", "Regular"]) {
  const map = new Map();
  for (const plan of plans) {
    for (const f of funds) {
      if (!isCohortEligible(f, plan)) continue;
      const key = `${plan}::${f.grp}::${f.cat}`;
      if (!map.has(key)) {
        map.set(key, {
          key,
          plan,
          grp: f.grp,
          groupSlug: getGroupSlug(f.grp),
          cat: f.cat,
          categoryId: getCategoryId(f.grp, f.cat),
          isBroadGroup: isBroadGroupCategory(f.grp, f.cat),
          codes: []
        });
      }
      map.get(key).codes.push(f.code);
    }
  }
  const cohorts = Array.from(map.values());
  for (const c of cohorts) {
    c.codes.sort((a, b) => Number(a) - Number(b));
    c.count = c.codes.length;
  }
  cohorts.sort((a, b) =>
    a.plan.localeCompare(b.plan)
    || a.grp.localeCompare(b.grp)
    || a.cat.localeCompare(b.cat)
  );
  return cohorts;
}

/**
 * Linear interpolation percentile at (n - 1) * p on an unsorted or sorted numeric array.
 */
export function quantile(values, p) {
  const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  const n = valid.length;
  if (n === 0) return null;
  if (n === 1) return valid[0];
  const idx = (n - 1) * Math.max(0, Math.min(1, p));
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return valid[lo];
  const frac = idx - lo;
  return valid[lo] * (1 - frac) + valid[hi] * frac;
}

export function median(values) {
  return quantile(values, 0.5);
}

export function distributionSummary(values) {
  const valid = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  const n = valid.length;
  if (n === 0) return { n: 0, min: null, p10: null, q1: null, median: null, q3: null, p90: null, max: null, mean: null };
  const sum = valid.reduce((a, b) => a + b, 0);
  return {
    n,
    min: valid[0],
    p10: quantile(valid, 0.1),
    q1: quantile(valid, 0.25),
    median: quantile(valid, 0.5),
    q3: quantile(valid, 0.75),
    p90: quantile(valid, 0.9),
    max: valid[n - 1],
    mean: sum / n
  };
}

/**
 * Annual quartile labels: descending unrounded returns, average rank for ties,
 * Q = min(4, 1 + floor(4 * (k - 1) / n)). Requires n >= 4.
 * Returns Map<code, { rank, quartile: "Q1"|"Q2"|"Q3"|"Q4", n }>.
 */
export function computeAnnualQuartiles(entries) {
  const valid = entries.filter((e) => typeof e.value === "number" && Number.isFinite(e.value));
  const n = valid.length;
  const out = new Map();
  if (n < 4) return out;
  valid.sort((a, b) => b.value - a.value || String(a.code).localeCompare(String(b.code)));
  let i = 0;
  while (i < n) {
    let j = i;
    while (j + 1 < n && valid[j + 1].value === valid[i].value) j++;
    const avgRank = (i + 1 + (j + 1)) / 2;
    const qNum = Math.min(4, 1 + Math.floor((4 * (avgRank - 1)) / n));
    for (let k = i; k <= j; k++) {
      out.set(valid[k].code, { rank: avgRank, quartile: `Q${qNum}`, n });
    }
    i = j + 1;
  }
  return out;
}
