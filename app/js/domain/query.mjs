/* Two-way Screener DSL tokenizer, parser, validator, canonical serializer, and safe evaluator.
 * No eval, no regex execution, strict null semantics (null never satisfies comparisons including negated).
 */

import { isValidIsoDate, isValidMonthIso } from "./dates.mjs";
import { isGoldCommodity, isOverseasFoF } from "./eligibility.mjs";
import { normalizeSearchKey } from "./decode.mjs";

export const MAX_QUERY_LEN = 2048;
export const MAX_CLAUSES = 64;

export const SCOPE_DEFAULTS = {
  plan: "direct",
  option: "growth",
  status: "active",
  seg: "false",
  anom: "false"
};

export const CATEGORY_ALIASES = {
  flexi: "Flexi Cap",
  "flexi cap": "Flexi Cap",
  large: "Large Cap",
  "large cap": "Large Cap",
  mid: "Mid Cap",
  "mid cap": "Mid Cap",
  small: "Small Cap",
  "small cap": "Small Cap",
  elss: "ELSS",
  "large and mid": "Large & Mid Cap",
  "large & mid": "Large & Mid Cap",
  multi: "Multi Cap",
  value: "Value",
  contra: "Contra",
  focused: "Focused",
  liquid: "Liquid",
  overnight: "Overnight",
  gilt: "Gilt",
  "corporate bond": "Corporate Bond",
  "short term": "Short Term",
  "short duration": "Short Duration",
  "money market": "Money Market",
  arbitrage: "Arbitrage",
  "aggressive hybrid": "Aggressive Hybrid",
  "conservative hybrid": "Conservative Hybrid",
  "multi asset": "Multi Asset Allocation",
  "equity savings": "Equity Savings",
  "index funds": "Index Funds"
};

export const GROUP_ALIASES = {
  equity: "Equity",
  debt: "Debt",
  hybrid: "Hybrid",
  index: "Index / ETF",
  "index / etf": "Index / ETF",
  etf: "Index / ETF",
  commodities: "Commodities",
  commodity: "Commodities",
  fof: "Fund of Funds",
  "fund of funds": "Fund of Funds",
  solution: "Solution Oriented",
  "solution oriented": "Solution Oriented",
  other: "Other"
};

export const AMC_ALIASES = {
  ppfas: "PPFAS Mutual Fund",
  "parag parikh": "PPFAS Mutual Fund",
  sbi: "SBI Mutual Fund",
  hdfc: "HDFC Mutual Fund",
  icici: "ICICI Prudential Mutual Fund",
  "icici pru": "ICICI Prudential Mutual Fund",
  uti: "UTI Mutual Fund",
  kotak: "Kotak Mahindra Mutual Fund",
  nippon: "Nippon India Mutual Fund",
  absl: "Aditya Birla Sun Life Mutual Fund",
  birla: "Aditya Birla Sun Life Mutual Fund",
  dsp: "DSP Mutual Fund",
  axis: "Axis Mutual Fund",
  mirae: "Mirae Asset Mutual Fund",
  motilal: "Motilal Oswal Mutual Fund",
  quant: "quant Mutual Fund",
  franklin: "Franklin Templeton Mutual Fund",
  bandhan: "Bandhan Mutual Fund",
  idfc: "Bandhan Mutual Fund",
  hsbc: "HSBC Mutual Fund",
  tata: "Tata Mutual Fund",
  bajaj: "Bajaj Finserv Mutual Fund"
};

export const PLAN_ALIASES = {
  direct: "Direct",
  regular: "Regular",
  unknown: "Unknown",
  any: "any"
};

export const OPTION_ALIASES = {
  growth: "Growth",
  idcw: "IDCW",
  "idcw payout": "IDCW Payout",
  "idcw reinvest": "IDCW Reinvest",
  bonus: "Bonus",
  unknown: "Unknown",
  any: "any"
};

export const STATUS_ALIASES = {
  active: "Active",
  infrequent: "Infrequent/Interval",
  "infrequent/interval": "Infrequent/Interval",
  any: "any"
};

/**
 * Field specification registry for the query DSL.
 */
export const QUERY_FIELDS = {
  // Scope / enums
  plan: { kind: "enum", aliases: PLAN_ALIASES, allowAny: true, label: "Plan" },
  option: { kind: "enum", aliases: OPTION_ALIASES, allowAny: true, label: "Option" },
  status: { kind: "enum", aliases: STATUS_ALIASES, allowAny: true, label: "Status" },
  seg: { kind: "bool", allowAny: true, label: "Segregated flag" },
  anom: { kind: "bool", allowAny: true, label: "Anomaly flag" },
  group: { kind: "enum_multi", aliases: GROUP_ALIASES, label: "Group" },
  category: { kind: "enum_multi", aliases: CATEGORY_ALIASES, label: "Category" },
  amc: { kind: "amc", aliases: AMC_ALIASES, label: "Fund house" },
  shortcut: { kind: "enum_multi", aliases: { international: "international", gold: "gold" }, label: "Shortcut" },
  has: { kind: "presence", label: "Has field" },
  missing: { kind: "presence", label: "Missing field" },
  bookmarked: { kind: "bool", allowAny: true, label: "Bookmarked" },
  hasTwin: { kind: "bool", allowAny: false, label: "Has twin plan" },
  hasGap: { kind: "bool", allowAny: false, label: "Has series gap" },
  hasSsd: { kind: "bool", allowAny: false, deps: ["coverage"], label: "Has SSD document" },
  window: { kind: "window", deps: ["coverage"], label: "Continuous window (YYYY-MM..YYYY-MM)" },

  // Free text / IDs
  name: { kind: "text", label: "Fund name" },
  code: { kind: "exact_list", label: "AMFI code" },
  isin: { kind: "text", label: "ISIN" },
  manager: { kind: "text", deps: ["disclosures"], label: "Manager text" },
  benchmark: { kind: "text", deps: ["disclosures"], label: "Benchmark text" },
  riskLabel: { kind: "text", deps: ["disclosures"], label: "Source risk label" },

  // Dates
  launch: { kind: "date", label: "Scheme launch date" },
  lastDt: { kind: "date", label: "Latest NAV date" },
  firstNav: { kind: "date", deps: ["coverage"], label: "First NAV date" },

  // Numerics
  age: { kind: "number", unit: "yrs", min: 0, max: 100, label: "Scheme age (yrs)" },
  nav: { kind: "number", unit: "₹", min: 0, max: 1e7, label: "Latest NAV" },
  history: { kind: "number", unit: "mo", min: 0, max: 600, deps: ["coverage"], label: "Consecutive completed months" },
  ter: { kind: "number", unit: "%", allowPct: true, min: 0, max: 15, label: "Applicable plan TER (%)" },
  terGap: { kind: "number", unit: "pp", allowPct: true, min: -10, max: 15, label: "TER gap (pp)" },
  aum: { kind: "number", unit: "₹ Cr", min: 0, max: 1e7, label: "Scheme AUM (₹ Cr)" },
  d1: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "1D return (%)" },
  m1: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "1M return (%)" },
  m3: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "3M return (%)" },
  m6: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "6M return (%)" },
  y1: { kind: "number", unit: "%", allowPct: true, min: -100, max: 1000, label: "1Y daily return (%)" },
  y3: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "3Y daily CAGR (%)" },
  y5: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "5Y daily CAGR (%)" },
  y10: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "10Y daily CAGR (%)" },
  y15: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "15Y daily CAGR (%)" },
  y20: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, label: "20Y daily CAGR (%)" },
  si: { kind: "number", unit: "%", allowPct: true, min: -100, max: 1000, label: "Since first NAV (%)" },

  monthly1y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 1000, deps: ["returns_monthly"], label: "1Y monthly return (%)" },
  monthly3y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["returns_monthly"], label: "3Y monthly CAGR (%)" },
  monthly5y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["returns_monthly"], label: "5Y monthly CAGR (%)" },
  monthly7y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["returns_monthly"], label: "7Y monthly CAGR (%)" },
  monthly10y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["returns_monthly"], label: "10Y monthly CAGR (%)" },
  monthly15y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["returns_monthly"], label: "15Y monthly CAGR (%)" },
  monthly20y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["returns_monthly"], label: "20Y monthly CAGR (%)" },

  sip1y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 1000, deps: ["sip"], label: "1Y SIP XIRR (%)" },
  sip3y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["sip"], label: "3Y SIP XIRR (%)" },
  sip5y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["sip"], label: "5Y SIP XIRR (%)" },
  sip7y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["sip"], label: "7Y SIP XIRR (%)" },
  sip10y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["sip"], label: "10Y SIP XIRR (%)" },
  sip15y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["sip"], label: "15Y SIP XIRR (%)" },
  sip20y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["sip"], label: "20Y SIP XIRR (%)" },

  mean3y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "3Y rolling mean (%)" },
  mean5y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "5Y rolling mean (%)" },
  mean15y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "15Y rolling mean (%)" },
  mean20y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "20Y rolling mean (%)" },
  median5y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "5Y rolling median (%)" },
  median15y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "15Y rolling median (%)" },
  median20y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "20Y rolling median (%)" },
  low5y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "5Y rolling min (%)" },
  low15y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "15Y rolling min (%)" },
  low20y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "20Y rolling min (%)" },
  high5y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "5Y rolling max (%)" },
  high15y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "15Y rolling max (%)" },
  high20y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["rolling"], label: "20Y rolling max (%)" },
  positive3y: { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["rolling"], label: "3Y positive share (%)" },
  positive5y: { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["rolling"], label: "5Y positive share (%)" },
  windows3y: { kind: "number", unit: "n", min: 0, max: 400, deps: ["rolling"], label: "3Y rolling window count" },
  windows5y: { kind: "number", unit: "n", min: 0, max: 400, deps: ["rolling"], label: "5Y rolling window count" },
  positive10y: { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["rolling"], label: "10Y positive share (%)" },
  positive15y: { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["rolling"], label: "15Y positive share (%)" },
  positive20y: { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["rolling"], label: "20Y positive share (%)" },
  windows10y: { kind: "number", unit: "n", min: 0, max: 400, deps: ["rolling"], label: "10Y rolling window count" },
  windows15y: { kind: "number", unit: "n", min: 0, max: 400, deps: ["rolling"], label: "15Y rolling window count" },
  windows20y: { kind: "number", unit: "n", min: 0, max: 400, deps: ["rolling"], label: "20Y rolling window count" },

  vol3y: { kind: "number", unit: "%", allowPct: true, min: 0, max: 200, deps: ["risk"], label: "3Y volatility (%)" },
  sharpe3y: { kind: "number", unit: "", min: -20, max: 20, deps: ["risk"], label: "3Y Sharpe" },
  sortino3y: { kind: "number", unit: "", min: -20, max: 50, deps: ["risk"], label: "3Y Sortino" },
  ddm: { kind: "number", unit: "%", allowPct: true, min: -100, max: 0, deps: ["risk"], label: "Max monthly drawdown (%)" },
  ddd: { kind: "number", unit: "%", allowPct: true, min: -100, max: 0, deps: ["disclosures"], label: "Max daily drawdown (%)" },
  maxRecMo: { kind: "number", unit: "mo", min: 0, max: 300, deps: ["risk"], label: "Longest recovery (mo)" },
  ongoingRecMo: { kind: "number", unit: "mo", min: 0, max: 300, deps: ["risk"], label: "Ongoing drawdown (mo)" },
  te: { kind: "number", unit: "%", allowPct: true, min: 0, max: 50, label: "Tracking error (%)" },
  s25: { kind: "number", unit: "d", min: 0, max: 500, deps: ["disclosures"], label: "Stress 25% days" },
  s50: { kind: "number", unit: "d", min: 0, max: 500, label: "Stress 50% days" },
  alpha3y: { kind: "number", unit: "%", allowPct: true, min: -100, max: 100, deps: ["reference"], label: "3Y Alpha (%)" },
  beta3y: { kind: "number", unit: "", min: -5, max: 10, deps: ["reference"], label: "3Y Beta" },
  upCap3y: { kind: "number", unit: "%", allowPct: true, min: -500, max: 1000, deps: ["reference"], label: "3Y Up capture (%)" },
  dnCap3y: { kind: "number", unit: "%", allowPct: true, min: -500, max: 1000, deps: ["reference"], label: "3Y Down capture (%)" },

  // v1.2 Canonical taxonomy, Riskometer, Theme/Strategy tags, Tracked index & Consistency
  treeGroup: { kind: "exact_list", deps: ["taxonomy"], label: "Canonical group" },
  treeCat: { kind: "exact_list", deps: ["taxonomy"], label: "Canonical fund type" },
  riskLevel: { kind: "exact_list", deps: ["taxonomy"], label: "SEBI Riskometer level" },
  tag: { kind: "tag_list", deps: ["taxonomy"], label: "Theme or strategy tag" },
  isIndex: { kind: "bool", allowAny: false, deps: ["taxonomy"], label: "Index fund or ETF" },
  isLocked: { kind: "bool", allowAny: false, deps: ["taxonomy"], label: "Has lock-in (ELSS / Solution)" },
  trackedIndex: { kind: "text", deps: ["taxonomy"], label: "Tracked index name" },
  ir3y: { kind: "number", unit: "", min: -20, max: 20, deps: ["consistency"], label: "3Y Information Ratio" },
  ...[1, 3, 5, 7, 10, 15, 20].reduce((acc, y) => {
    acc[`beatCat${y}y`] = { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["consistency"], label: `${y}Y beat category (%)` };
    acc[`beatBench${y}y`] = { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["consistency"], label: `${y}Y beat benchmark (%)` };
    acc[`topHalf${y}y`] = { kind: "number", unit: "%", allowPct: true, min: 0, max: 100, deps: ["consistency"], label: `${y}Y top-half years (%)` };
    return acc;
  }, {}),
  ...[5, 10, 15, 20].reduce((acc, y) => {
    acc[`spliced${y}y`] = { kind: "number", unit: "%", allowPct: true, min: -100, max: 500, deps: ["taxonomy"], label: `${y}Y CAGR incl. pre-2013 twin (%)` };
    return acc;
  }, {})
};

const FIELD_NAMES_LOWER = Object.fromEntries(
  Object.keys(QUERY_FIELDS).map((k) => [k.toLowerCase(), k])
);

const FIELD_SYNONYMS = {
  cat: "category",
  grp: "group",
  opt: "option",
  house: "amc",
  fundhouse: "amc",
  expense: "ter",
  fee: "ter",
  dd: "ddm",
  vol: "vol3y",
  sharpe: "sharpe3y",
  sortino: "sortino3y",
  months: "history",
  ret1y: "y1",
  ret3y: "y3",
  ret5y: "y5",
  ret10y: "y10",
  ret15y: "y15",
  ret20y: "y20"
};

function levenshtein(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Array(n + 1).fill(0));
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      dp[i][j] = a[i - 1] === b[j - 1]
        ? dp[i - 1][j - 1]
        : 1 + Math.min(dp[i - 1][j], dp[i][j - 1], dp[i - 1][j - 1]);
    }
  }
  return dp[m][n];
}

function suggestField(unknown) {
  const low = unknown.toLowerCase();
  return Object.keys(QUERY_FIELDS)
    .map((f) => ({ f, d: levenshtein(low, f.toLowerCase()) }))
    .sort((a, b) => a.d - b.d)
    .slice(0, 3)
    .map((x) => x.f);
}

/**
 * Tokenize query string into raw clauses while honoring quotes, escapes, and character offsets.
 */
function splitClauses(input) {
  const clauses = [];
  let i = 0;
  const n = input.length;
  while (i < n) {
    while (i < n && /\s/.test(input[i])) i++;
    if (i >= n) break;
    const start = i;
    let inQuote = false;
    let buf = "";
    while (i < n) {
      const ch = input[i];
      if (inQuote) {
        if (ch === "\\" && i + 1 < n) {
          buf += ch + input[i + 1];
          i += 2;
          continue;
        }
        if (ch === '"') inQuote = false;
        buf += ch;
        i++;
      } else {
        if (ch === '"') {
          inQuote = true;
          buf += ch;
          i++;
        } else if (/\s/.test(ch)) {
          break;
        } else {
          buf += ch;
          i++;
        }
      }
    }
    if (inQuote) {
      return { ok: false, error: `Unterminated quote starting at position ${start + 1}`, pos: start };
    }
    clauses.push({ text: buf, pos: start });
  }
  return { ok: true, clauses };
}

/**
 * Parse comma-separated atoms (quoted strings with escapes or unquoted tokens).
 */
function parseAtomList(raw, posOffset) {
  const atoms = [];
  let i = 0;
  const n = raw.length;
  while (i <= n) {
    if (i === n) {
      return { ok: false, error: `Empty value at position ${posOffset + i + 1}`, pos: posOffset + i };
    }
    let val = "";
    let quoted = false;
    if (raw[i] === '"') {
      quoted = true;
      i++;
      while (i < n && raw[i] !== '"') {
        if (raw[i] === "\\" && i + 1 < n) {
          val += raw[i + 1];
          i += 2;
        } else {
          val += raw[i];
          i++;
        }
      }
      if (i >= n || raw[i] !== '"') {
        return { ok: false, error: `Malformed quote at position ${posOffset + i + 1}`, pos: posOffset + i };
      }
      i++;
    } else {
      while (i < n && raw[i] !== ",") {
        val += raw[i];
        i++;
      }
    }
    if (!quoted && val === "") {
      return { ok: false, error: `Empty token at position ${posOffset + i + 1}`, pos: posOffset + i };
    }
    atoms.push({ value: val, quoted });
    if (i === n) break;
    if (raw[i] === ",") {
      i++;
      continue;
    }
    return { ok: false, error: `Unexpected character "${raw[i]}" at position ${posOffset + i + 1}`, pos: posOffset + i };
  }
  return { ok: true, atoms };
}

function resolveCanonical(fieldKey, rawVal) {
  const spec = QUERY_FIELDS[fieldKey];
  const low = normalizeSearchKey(rawVal);
  if (spec.aliases && Object.prototype.hasOwnProperty.call(spec.aliases, low)) {
    return spec.aliases[low];
  }
  return rawVal.trim();
}

export function createDefaultAst() {
  return {
    scope: { ...SCOPE_DEFAULTS },
    clauses: []
  };
}

/**
 * Parse a query string into a validated canonical AST.
 * Missing scope fields inherit default Direct / Growth / Active / unflagged scope.
 */
export function parseQuery(rawInput) {
  const input = String(rawInput ?? "");
  if (input.length > MAX_QUERY_LEN) {
    return { ok: false, errors: [{ message: `Query exceeds ${MAX_QUERY_LEN} characters.`, pos: 0 }], ast: null };
  }
  if (!input.trim()) {
    return { ok: true, errors: [], ast: createDefaultAst() };
  }

  const split = splitClauses(input);
  if (!split.ok) {
    return { ok: false, errors: [{ message: split.error, pos: split.pos }], ast: null };
  }
  if (split.clauses.length > MAX_CLAUSES) {
    return { ok: false, errors: [{ message: `Query exceeds ${MAX_CLAUSES} clauses.`, pos: split.clauses[MAX_CLAUSES].pos }], ast: null };
  }

  const errors = [];
  const scope = { ...SCOPE_DEFAULTS };
  const clauses = [];

  for (const tok of split.clauses) {
    let text = tok.text;
    let negated = false;
    if (text.startsWith("-")) {
      negated = true;
      text = text.slice(1);
    }
    // Find operator strictly: ":", ">=", "<=", ">", "<", "="
    // Reject malformed combos like "=>", "=<", "=="
    const opMatch = /^([A-Za-z][A-Za-z0-9]*)(:|>=|<=|=>|=<|==|!=|>|<|=)(.*)$/.exec(text);
    if (!opMatch) {
      errors.push({
        message: `Could not parse "${tok.text}" at position ${tok.pos + 1}. Expected field:value or field>=number.`,
        pos: tok.pos
      });
      continue;
    }
    const [, rawField, op, rawVal] = opMatch;
    if (op === "=>" || op === "=<" || op === "==" || op === "!=") {
      const fix = op === "=>" ? ">=" : op === "=<" ? "<=" : op === "==" ? "=" : "-field:value";
      errors.push({
        message: `Invalid operator "${op}" in "${tok.text}" at position ${tok.pos + 1}. Did you mean "${fix}"?`,
        pos: tok.pos
      });
      continue;
    }
    const lowerF = rawField.toLowerCase();
    const field = FIELD_NAMES_LOWER[lowerF] || FIELD_SYNONYMS[lowerF] || null;
    if (!field) {
      const hints = suggestField(rawField);
      errors.push({
        message: `Unknown field "${rawField}" at position ${tok.pos + 1}. Closest: ${hints.join(", ")}.`,
        pos: tok.pos
      });
      continue;
    }
    const spec = QUERY_FIELDS[field];
    const parsedAtoms = parseAtomList(rawVal, tok.pos + (negated ? 1 : 0) + rawField.length + op.length);
    if (!parsedAtoms.ok) {
      errors.push({ message: parsedAtoms.error, pos: parsedAtoms.pos });
      continue;
    }
    const atoms = parsedAtoms.atoms;

    // Scope fields
    if (field === "plan" || field === "option" || field === "status" || field === "seg" || field === "anom") {
      if (op !== ":" && op !== "=") {
        errors.push({ message: `Operator "${op}" not supported on "${field}". Use ":".`, pos: tok.pos });
        continue;
      }
      if (atoms.length !== 1) {
        if (field === "plan" || field === "option" || field === "status") {
          clauses.push({ field, op: ":", negated, values: atoms.map((a) => resolveCanonical(field, a.value)) });
          scope[field] = "any";
          continue;
        }
        errors.push({ message: `Field "${field}" accepts a single value.`, pos: tok.pos });
        continue;
      }
      const rawLow = atoms[0].value.toLowerCase();
      if (spec.kind === "bool") {
        if (rawLow !== "true" && rawLow !== "false" && rawLow !== "any") {
          errors.push({ message: `Field "${field}" expects true, false, or any.`, pos: tok.pos });
          continue;
        }
        if (negated) {
          scope[field] = rawLow === "true" ? "false" : rawLow === "false" ? "true" : "any";
        } else {
          scope[field] = rawLow;
        }
      } else {
        const canon = resolveCanonical(field, atoms[0].value);
        const allowed = Object.values(spec.aliases);
        if (!allowed.some((v) => v.toLowerCase() === canon.toLowerCase())) {
          errors.push({ message: `Invalid ${field} value "${atoms[0].value}". Allowed: ${[...new Set(allowed)].join(", ")}.`, pos: tok.pos });
          continue;
        }
        if (negated) {
          scope[field] = "any";
          clauses.push({ field, op: ":", negated: true, values: [canon] });
        } else {
          scope[field] = canon.toLowerCase();
        }
      }
      continue;
    }

    if (spec.kind === "presence") {
      if (op !== ":") {
        errors.push({ message: `Use ":" with ${field} (e.g. ${field}:aum).`, pos: tok.pos });
        continue;
      }
      const bad = atoms.find((a) => {
        const fk = FIELD_NAMES_LOWER[a.value.toLowerCase()] || FIELD_SYNONYMS[a.value.toLowerCase()];
        return !fk;
      });
      if (bad) {
        errors.push({ message: `Unknown target field "${bad.value}" in ${field}: clause.`, pos: tok.pos });
        continue;
      }
      const fields = atoms.map((a) => FIELD_NAMES_LOWER[a.value.toLowerCase()] || FIELD_SYNONYMS[a.value.toLowerCase()]);
      clauses.push({ field, op: ":", negated, values: fields });
      continue;
    }

    if (spec.kind === "window") {
      if (op !== ":") {
        errors.push({ message: `Use window:YYYY-MM..YYYY-MM.`, pos: tok.pos });
        continue;
      }
      const parts = atoms[0].value.split("..");
      if (atoms.length !== 1 || parts.length !== 2 || !isValidMonthIso(parts[0]) || !isValidMonthIso(parts[1]) || parts[0] >= parts[1]) {
        errors.push({ message: `Invalid window "${atoms[0].value}". Use YYYY-MM..YYYY-MM with start < end.`, pos: tok.pos });
        continue;
      }
      clauses.push({ field, op: ":", negated, values: [`${parts[0]}..${parts[1]}`] });
      continue;
    }

    if (spec.kind === "number") {
      if (op === ":" && !negated) {
        // treat field:num as field=num? Actually require explicit comparison operator unless =
        errors.push({ message: `Numeric field "${field}" requires >=, <=, >, <, or =.`, pos: tok.pos });
        continue;
      }
      if (atoms.length !== 1) {
        errors.push({ message: `Numeric field "${field}" expects a single number.`, pos: tok.pos });
        continue;
      }
      let numStr = atoms[0].value.trim();
      if (numStr.endsWith("%")) {
        if (!spec.allowPct) {
          errors.push({ message: `Field "${field}" does not take a "%" suffix.`, pos: tok.pos });
          continue;
        }
        numStr = numStr.slice(0, -1).trim();
      }
      if (!/^-?\d+(\.\d+)?$/.test(numStr)) {
        errors.push({ message: `Invalid number "${atoms[0].value}" for "${field}".`, pos: tok.pos });
        continue;
      }
      const num = Number(numStr);
      if (!Number.isFinite(num) || (spec.min !== undefined && num < spec.min) || (spec.max !== undefined && num > spec.max)) {
        errors.push({ message: `Value ${num} out of range for "${field}" (${spec.min} to ${spec.max}).`, pos: tok.pos });
        continue;
      }
      clauses.push({ field, op, negated, value: num });
      continue;
    }

    if (spec.kind === "date") {
      if (op === ":") {
        errors.push({ message: `Date field "${field}" requires >=, <=, >, <, or = with YYYY-MM-DD.`, pos: tok.pos });
        continue;
      }
      if (atoms.length !== 1 || !isValidIsoDate(atoms[0].value)) {
        errors.push({ message: `Invalid date "${atoms[0]?.value}". Use YYYY-MM-DD.`, pos: tok.pos });
        continue;
      }
      clauses.push({ field, op, negated, value: atoms[0].value });
      continue;
    }

    if (spec.kind === "bool") {
      if (op !== ":" && op !== "=") {
        errors.push({ message: `Boolean field "${field}" expects ":true" or ":false".`, pos: tok.pos });
        continue;
      }
      const v = atoms[0].value.toLowerCase();
      if (v !== "true" && v !== "false" && !(spec.allowAny && v === "any")) {
        errors.push({ message: `Boolean field "${field}" expects true or false.`, pos: tok.pos });
        continue;
      }
      clauses.push({ field, op: ":", negated, value: v });
      continue;
    }

    // Categorical multi / amc / text / exact_list
    if (op !== ":" && op !== "=") {
      errors.push({ message: `Operator "${op}" not supported on "${field}". Use ":".`, pos: tok.pos });
      continue;
    }
    const vals = atoms.map((a) => (spec.kind === "text" || spec.kind === "exact_list") ? a.value.trim() : resolveCanonical(field, a.value));
    clauses.push({ field, op: ":", negated, values: vals });
  }

  if (errors.length) {
    return { ok: false, errors, ast: null };
  }

  return { ok: true, errors: [], ast: canonicalizeAst({ scope, clauses }) };
}

/**
 * Merge repeated positive categorical clauses for the same dimension into one sorted union list.
 */
export function canonicalizeAst(ast) {
  const scope = { ...SCOPE_DEFAULTS, ...(ast?.scope || {}) };
  const catPos = new Map();
  const catNeg = new Map();
  const others = [];

  for (const c of ast?.clauses || []) {
    const spec = QUERY_FIELDS[c.field];
    if (!spec) continue;
    if (spec.kind === "enum_multi" || spec.kind === "amc" || spec.kind === "exact_list" || spec.kind === "presence" || c.field === "plan" || c.field === "option" || c.field === "status") {
      const target = c.negated ? catNeg : catPos;
      if (!target.has(c.field)) target.set(c.field, new Set());
      for (const v of c.values || []) target.get(c.field).add(v);
    } else {
      others.push({ ...c });
    }
  }

  const merged = [];
  for (const [field, set] of catPos.entries()) {
    if (set.size) merged.push({ field, op: ":", negated: false, values: Array.from(set).sort() });
  }
  for (const [field, set] of catNeg.entries()) {
    if (set.size) merged.push({ field, op: ":", negated: true, values: Array.from(set).sort() });
  }
  merged.push(...others);
  return { scope, clauses: merged };
}

function quoteAtomIfNeeded(val) {
  const s = String(val);
  if (/[\s,"]/.test(s) || s === "") {
    return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
  }
  return s;
}

/**
 * Deterministically serialize the ENTIRE effective query (including explicit scope overrides).
 */
export function serializeQuery(ast) {
  const canon = canonicalizeAst(ast);
  const parts = [];
  for (const k of ["plan", "option", "status", "seg", "anom"]) {
    parts.push(`${k}:${quoteAtomIfNeeded(canon.scope[k])}`);
  }
  for (const c of canon.clauses) {
    const prefix = c.negated ? "-" : "";
    if (Array.isArray(c.values)) {
      parts.push(`${prefix}${c.field}:${c.values.map(quoteAtomIfNeeded).join(",")}`);
    } else {
      parts.push(`${prefix}${c.field}${c.op}${quoteAtomIfNeeded(c.value)}`);
    }
  }
  return parts.join(" ");
}

/**
 * Collect required lazy metric families for an AST.
 */
export function collectAstDeps(ast) {
  const deps = new Set();
  for (const c of ast?.clauses || []) {
    const spec = QUERY_FIELDS[c.field];
    if (!spec) continue;
    for (const d of spec.deps || []) deps.add(d);
    if (c.field === "has" || c.field === "missing") {
      for (const target of c.values || []) {
        const ts = QUERY_FIELDS[target];
        for (const d of ts?.deps || []) deps.add(d);
      }
    }
  }
  return Array.from(deps);
}

function compareNumber(actual, op, target) {
  if (typeof actual !== "number" || !Number.isFinite(actual)) return false;
  if (op === ">=") return actual >= target;
  if (op === "<=") return actual <= target;
  if (op === ">") return actual > target;
  if (op === "<") return actual < target;
  if (op === "=") return Math.abs(actual - target) < 1e-9;
  return false;
}

function compareDate(actual, op, target) {
  if (!actual || typeof actual !== "string" || !isValidIsoDate(actual)) return false;
  if (op === ">=") return actual >= target;
  if (op === "<=") return actual <= target;
  if (op === ">") return actual > target;
  if (op === "<") return actual < target;
  if (op === "=") return actual === target;
  return false;
}

/**
 * Check whether fund has a continuous monthly window `YYYY-MM..YYYY-MM`.
 * Uses pre-decoded coverage when available, else falls back to raw series.
 */
export function fundCoversWindow(code, startYm, endYm, ctx) {
  const meta = ctx?.meta;
  if (!meta) return false;
  const sIdx = meta.months.indexOf(startYm);
  const eIdx = meta.months.indexOf(endYm);
  if (sIdx < 0 || eIdx < 0 || sIdx >= eIdx) return false;
  const cov = ctx?.coverage?.[code];
  if (cov) {
    if (!cov.hasSeries || cov.startIdx === null || cov.endIdx === null) return false;
    if (cov.startIdx > sIdx || cov.endIdx < eIdx) return false;
    if (Array.isArray(cov.gaps) && cov.gaps.length) {
      for (const gIdx of cov.gaps) {
        if (gIdx >= sIdx && gIdx <= eIdx) return false;
      }
    }
    return true;
  }
  return false;
}

/**
 * Evaluate a single AST clause against a fund row using getFieldValue(fund, field, ctx).
 * Null NEVER satisfies any comparison, including negated comparisons.
 */
export function matchClause(fund, clause, ctx, getFieldValue) {
  const f = clause.field;
  const spec = QUERY_FIELDS[f];
  if (!spec) return false;

  if (f === "plan") {
    const ok = clause.values.some((v) => v.toLowerCase() === fund.plan.toLowerCase());
    return clause.negated ? !ok : ok;
  }
  if (f === "option") {
    const ok = clause.values.some((v) => v.toLowerCase() === fund.opt.toLowerCase());
    return clause.negated ? !ok : ok;
  }
  if (f === "status") {
    const ok = clause.values.some((v) => v.toLowerCase() === fund.status.toLowerCase());
    return clause.negated ? !ok : ok;
  }
  if (f === "group") {
    const ok = clause.values.some((v) => v.toLowerCase() === fund.grp.toLowerCase());
    return clause.negated ? !ok : ok;
  }
  if (f === "category") {
    const ok = clause.values.some((v) => {
      const vl = v.toLowerCase();
      return vl === fund.cat.toLowerCase() || (fund.catRaw && vl === fund.catRaw.toLowerCase());
    });
    return clause.negated ? !ok : ok;
  }
  if (f === "amc") {
    const ok = clause.values.some((v) => {
      const vl = v.toLowerCase();
      return fund.amcKey === vl || fund.amcKey.includes(vl) || (fund.amcAliases && fund.amcAliases.includes(vl));
    });
    return clause.negated ? !ok : ok;
  }
  if (f === "shortcut") {
    const ok = clause.values.some((v) => {
      if (v === "international") return isOverseasFoF(fund);
      if (v === "gold") return isGoldCommodity(fund);
      return false;
    });
    return clause.negated ? !ok : ok;
  }
  if (f === "exact_list" || f === "code") {
    const ok = clause.values.some((v) => v === fund.code);
    return clause.negated ? !ok : ok;
  }
  if (f === "treeGroup" || f === "treeCat" || f === "riskLevel") {
    const val = getFieldValue(fund, f, ctx);
    if (!val || typeof val !== "string") return false;
    const vl = val.toLowerCase();
    const ok = clause.values.some((v) => v.toLowerCase() === vl);
    return clause.negated ? !ok : ok;
  }
  if (f === "tag") {
    const raw = getFieldValue(fund, "tags", ctx);
    const list = raw && typeof raw === "string" ? raw.split(",").map((s) => s.toLowerCase()) : [];
    const ok = clause.values.some((v) => list.includes(v.toLowerCase()));
    return clause.negated ? !ok : ok;
  }
  if (f === "isIndex" || f === "isLocked") {
    const val = getFieldValue(fund, f, ctx);
    if (val === null || val === undefined) return false;
    const has = Number(val) === 1 || val === true;
    const ok = has === (clause.value === "true");
    return clause.negated ? !ok : ok;
  }
  if (f === "trackedIndex") {
    const val = getFieldValue(fund, "trackedIndex", ctx);
    if (!val || typeof val !== "string") return false;
    const low = val.toLowerCase();
    const ok = clause.values.some((v) => low.includes(v.toLowerCase()));
    return clause.negated ? !ok : ok;
  }
  if (f === "name") {
    const ok = clause.values.some((v) => {
      const q = normalizeSearchKey(v);
      return fund.nameKey.includes(q) || (fund.prevKey && fund.prevKey.includes(q)) || fund.code === q || fund.isinKey === q;
    });
    return clause.negated ? !ok : ok;
  }
  if (f === "isin") {
    const ok = clause.values.some((v) => fund.isinKey.includes(normalizeSearchKey(v)));
    return clause.negated ? !ok : ok;
  }
  if (f === "manager" || f === "benchmark" || f === "riskLabel") {
    const val = getFieldValue(fund, f, ctx);
    if (!val || typeof val !== "string") return false;
    const low = val.toLowerCase();
    const ok = clause.values.some((v) => low.includes(v.toLowerCase()));
    return clause.negated ? !ok : ok;
  }
  if (f === "has" || f === "missing") {
    const checks = clause.values.map((target) => {
      const v = getFieldValue(fund, target, ctx);
      const present = v !== null && v !== undefined && v !== "" && !(typeof v === "number" && !Number.isFinite(v));
      return f === "has" ? present : !present;
    });
    const ok = checks.every(Boolean);
    return clause.negated ? !ok : ok;
  }
  if (f === "window") {
    const [startYm, endYm] = clause.values[0].split("..");
    const ok = fundCoversWindow(fund.code, startYm, endYm, ctx);
    return clause.negated ? !ok : ok;
  }
  if (f === "bookmarked") {
    if (clause.value === "any") return true;
    const want = clause.value === "true";
    const has = !!(ctx?.bookmarks && ctx.bookmarks.has(fund.code));
    const ok = has === want;
    return clause.negated ? !ok : ok;
  }
  if (f === "hasTwin") {
    const has = !!fund.twin;
    const ok = has === (clause.value === "true");
    return clause.negated ? !ok : ok;
  }
  if (f === "hasGap") {
    const cov = ctx?.coverage?.[fund.code];
    if (!cov || !cov.hasSeries) return false;
    const has = Array.isArray(cov.gaps) && cov.gaps.length > 0;
    const ok = has === (clause.value === "true");
    return clause.negated ? !ok : ok;
  }
  if (f === "hasSsd") {
    const cov = ctx?.coverage?.[fund.code];
    const has = !!cov?.hasSsd;
    const ok = has === (clause.value === "true");
    return clause.negated ? !ok : ok;
  }
  if (spec.kind === "number") {
    const val = getFieldValue(fund, f, ctx);
    if (val === null || val === undefined || typeof val !== "number" || !Number.isFinite(val)) {
      return false; // null never satisfies numeric comparison, including negated
    }
    const ok = compareNumber(val, clause.op, clause.value);
    return clause.negated ? !ok : ok;
  }
  if (spec.kind === "date") {
    const val = getFieldValue(fund, f, ctx);
    if (!val || typeof val !== "string") return false;
    const ok = compareDate(val, clause.op, clause.value);
    return clause.negated ? !ok : ok;
  }
  return true;
}

export function matchScope(fund, scope) {
  if (scope.plan && scope.plan !== "any" && fund.plan.toLowerCase() !== scope.plan.toLowerCase()) return false;
  if (scope.option && scope.option !== "any" && fund.opt.toLowerCase() !== scope.option.toLowerCase()) return false;
  if (scope.status && scope.status !== "any" && fund.status.toLowerCase() !== scope.status.toLowerCase()) return false;
  if (scope.seg === "false" && fund.seg) return false;
  if (scope.seg === "true" && !fund.seg) return false;
  if (scope.anom === "false" && fund.anom) return false;
  if (scope.anom === "true" && !fund.anom) return false;
  return true;
}

/**
 * Evaluate full AST against funds array. Optionally ignore one clause dimension
 * (for disjunctive facet counts in the left filter rail).
 */
export function evaluateAst(funds, ast, ctx, getFieldValue, ignoreField = null) {
  const scope = ast.scope || SCOPE_DEFAULTS;
  const clauses = ast.clauses || [];
  const out = [];
  for (let i = 0; i < funds.length; i++) {
    const f = funds[i];
    if (ignoreField !== "plan" && ignoreField !== "option" && ignoreField !== "status"
        && ignoreField !== "seg" && ignoreField !== "anom") {
      if (!matchScope(f, scope)) continue;
    } else {
      const partial = { ...scope, [ignoreField]: "any" };
      if (!matchScope(f, partial)) continue;
    }
    let ok = true;
    for (let j = 0; j < clauses.length; j++) {
      const c = clauses[j];
      if (ignoreField && c.field === ignoreField && !c.negated) continue;
      if (!matchClause(f, c, ctx, getFieldValue)) {
        ok = false;
        break;
      }
    }
    if (ok) out.push(f);
  }
  return out;
}

/**
 * Map legacy screener `?preset=` links into transparent AST rules.
 */
export function legacyPresetToAst(presetId) {
  const base = createDefaultAst();
  switch (presetId) {
    case "index":
      base.clauses.push({ field: "group", op: ":", negated: false, values: ["Index / ETF"] });
      base.clauses.push({ field: "ter", op: "<=", negated: false, value: 0.35 });
      return { ast: canonicalizeAst(base), label: "Low-cost Index / ETF (TER ≤ 0.35%)" };
    case "veterans":
      base.clauses.push({ field: "group", op: ":", negated: false, values: ["Equity"] });
      base.clauses.push({ field: "history", op: ">=", negated: false, value: 120 });
      return { ast: canonicalizeAst(base), label: "Equity with ≥ 10Y monthly history" };
    case "stress":
      base.clauses.push({ field: "category", op: ":", negated: false, values: ["Mid Cap", "Small Cap"] });
      base.clauses.push({ field: "has", op: ":", negated: false, values: ["s50"] });
      return { ast: canonicalizeAst(base), label: "Mid & Small Cap with stress disclosures" };
    case "debt":
      base.clauses.push({ field: "group", op: ":", negated: false, values: ["Debt"] });
      return { ast: canonicalizeAst(base), label: "Active Direct Growth Debt" };
    case "watch":
      base.clauses.push({ field: "bookmarked", op: ":", negated: false, value: "true" });
      return { ast: canonicalizeAst(base), label: "Bookmarked funds" };
    default:
      return { ast: canonicalizeAst(base), label: null };
  }
}
