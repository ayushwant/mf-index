/* Pure field selector combining decoded fund row, coverage, and lazy metric families into typed results. */

import { typedNull, typedValue } from "./eligibility.mjs";

function readFamilyRow(familyObj, code) {
  if (!familyObj || !familyObj.rows) return null;
  const idx = familyObj.index ? familyObj.index[code] : undefined;
  if (idx !== undefined) return familyObj.rows[idx] || null;
  if (!Array.isArray(familyObj.rows)) return familyObj.rows[code] || null;
  return null;
}

function readFamilyVal(familyObj, code, colName) {
  if (!familyObj || !familyObj.cols || !familyObj.rows) return undefined;
  const ci = familyObj._ci || (familyObj._ci = Object.fromEntries(familyObj.cols.map((c, i) => [c, i])));
  const cIdx = ci[colName];
  if (cIdx === undefined) return undefined;
  const row = readFamilyRow(familyObj, code);
  if (!row) return null;
  const v = row[cIdx];
  return v === undefined ? null : v;
}

/**
 * Returns raw value (for filtering/sorting) OR typed { value, reason, detail } when opts.typed = true.
 */
export function selectField(fund, fieldId, ctx = {}, typed = false) {
  const wrap = (val, reason = "not_disclosed", detail = null) => {
    if (!typed) return (val === undefined ? null : val);
    if (val === null || val === undefined || (typeof val === "number" && !Number.isFinite(val))) {
      return typedNull(reason, detail);
    }
    return typedValue(val);
  };

  if (!fund) return wrap(null, "invalid_input");
  const code = fund.code;
  const cov = ctx.coverage?.[code] || null;
  const fam = ctx.families || {};

  switch (fieldId) {
    case "code": return wrap(fund.code);
    case "name": return wrap(fund.name);
    case "amc": return wrap(fund.amc);
    case "cat": return wrap(fund.cat);
    case "grp": return wrap(fund.grp);
    case "plan": return wrap(fund.plan);
    case "opt": return wrap(fund.opt);
    case "isin": return wrap(fund.isin || null);
    case "age": return wrap(fund.age);
    case "launch": return wrap(fund.launch);
    case "lastDt": return wrap(fund.lastDt);
    case "nav": return wrap(fund.nav);
    case "aum": return wrap(fund.aum, "not_disclosed");
    case "ter":
    case "terCosts": return wrap(fund.ter, fund.plan === "Unknown" ? "flagged_series" : "not_disclosed");
    case "counterpartTer": return wrap(fund.counterpartTer, "not_disclosed");
    case "terGap": return wrap(fund.terGap, "not_disclosed");
    case "terMonth": return wrap(cov?.terMonth || null, "not_disclosed");
    case "history": return wrap(cov ? cov.trailingMonths : null, cov && !cov.hasSeries ? "no_completed_month" : "loading");
    case "firstNav": return wrap(cov?.firstNav || null, "not_disclosed");

    // Daily index trailing returns
    case "d1": return wrap(fund.ret?.d1, "not_disclosed");
    case "m1": return wrap(fund.ret?.m1, "short_history");
    case "m3": return wrap(fund.ret?.m3, "short_history");
    case "m6": return wrap(fund.ret?.m6, "short_history");
    case "y1": return wrap(fund.ret?.y1, "short_history");
    case "y3":
    case "y3r": return wrap(fund.ret?.y3, "short_history");
    case "y5":
    case "y5r": return wrap(fund.ret?.y5, "short_history");
    case "y10": return wrap(fund.ret?.y10, "short_history");
    case "y15": return wrap(fund.ret?.y15, "short_history");
    case "y20": return wrap(fund.ret?.y20, "short_history");
    case "si": return wrap(fund.ret?.si, "short_history");
    case "te": return wrap(fund.te, "not_disclosed");
    case "s50": return wrap(fund.s50, "not_disclosed");

    default:
      break;
  }

  // Completed-month returns
  if (fieldId.startsWith("monthly")) {
    if (!fam.returns_monthly) return wrap(null, "loading");
    const v = readFamilyVal(fam.returns_monthly, code, fieldId);
    const reason = cov && !cov.hasSeries ? "no_completed_month" : (cov?.gaps?.length ? "missing_month" : "short_history");
    return wrap(v, reason);
  }

  // SIP XIRR family
  if (fieldId.startsWith("sip")) {
    if (!fam.sip) return wrap(null, "loading");
    const v = readFamilyVal(fam.sip, code, fieldId);
    const reason = cov && !cov.hasSeries ? "no_completed_month" : (cov?.gaps?.length ? "missing_month" : "short_history");
    return wrap(v, reason);
  }

  // Rolling family
  if (/^(mean|median|low|high|positive|windows)(1|3|5|7|10|15|20)y$/.test(fieldId)) {
    if (!fam.rolling) return wrap(null, "loading");
    const v = readFamilyVal(fam.rolling, code, fieldId);
    return wrap(v, cov && !cov.hasSeries ? "no_completed_month" : "short_history");
  }

  // Risk family
  if (["vol3y", "sharpe3y", "sortino3y", "ddm", "maxRecMo", "ongoingRecMo"].includes(fieldId)) {
    if (!fam.risk) return wrap(null, "loading");
    const v = readFamilyVal(fam.risk, code, fieldId);
    const reason = fieldId === "ddm" && cov?.gaps?.length ? "missing_month" : (cov && !cov.hasSeries ? "no_completed_month" : "short_history");
    const detail = fieldId === "ddm" && cov?.gapMonths?.[0] ? cov.gapMonths[0] : null;
    return wrap(v, reason, detail);
  }

  // Reference family
  if (["alpha3y", "beta3y", "upCap3y", "dnCap3y", "beat5y"].includes(fieldId)) {
    if (!fam.reference) return wrap(null, "loading");
    const v = readFamilyVal(fam.reference, code, fieldId);
    return wrap(v, cov && !cov.hasSeries ? "no_completed_month" : "undefined_metric");
  }

  // Disclosures family
  if (["ddd", "riskLabel", "s25", "lc", "mc", "sc", "cash", "manager", "benchmark"].includes(fieldId)) {
    if (!fam.disclosures) return wrap(null, "loading");
    const v = readFamilyVal(fam.disclosures, code, fieldId);
    return wrap(v, "not_disclosed");
  }

  // Canonical taxonomy family (v1.2; graceful null on older pinned releases)
  if (["treeGroup", "treeCat", "riskLevel", "isIndex", "isLocked", "trackedIndex", "tags", "benchNorm", "benchProxyId", "benchProxyLabel", "pre2013TwinCode", "pre2013Months", "spliced5y", "spliced10y", "spliced15y", "spliced20y"].includes(fieldId)) {
    if (!fam.taxonomy) return wrap(null, "not_disclosed");
    const v = readFamilyVal(fam.taxonomy, code, fieldId);
    return wrap(v, "not_disclosed");
  }

  // Consistency & Information Ratio family (v1.2; graceful null on older pinned releases)
  if (fieldId === "ir3y" || fieldId === "benchProxy" || /^(beatCat|beatBench|topHalf)(1|3|5|7|10|15|20)y$/.test(fieldId)) {
    if (!fam.consistency) return wrap(null, "not_disclosed");
    const v = readFamilyVal(fam.consistency, code, fieldId);
    return wrap(v, fieldId === "ir3y" ? "undefined_metric" : "short_history");
  }

  // Calendar year columns (year2026, year2025, ...)
  if (/^year\d{4}$/.test(fieldId)) {
    if (!fam.calendar) return wrap(null, "loading");
    const v = readFamilyVal(fam.calendar, code, fieldId);
    return wrap(v, cov && !cov.hasSeries ? "no_completed_month" : "short_history");
  }

  return wrap(null, "not_disclosed");
}

/**
 * Raw unrounded comparator (null ALWAYS last in both asc and desc directions!).
 * Ties broken by numeric scheme code.
 */
export function sortFunds(funds, sortSpecs, ctx, registry) {
  const specs = Array.isArray(sortSpecs) && sortSpecs.length
    ? sortSpecs
    : [{ field: "name", dir: "asc" }];

  return funds.slice().sort((a, b) => {
    for (const sp of specs) {
      const col = registry?.byId?.[sp.field];
      const va = sp.field === "name" ? a.name : selectField(a, sp.field, ctx, false);
      const vb = sp.field === "name" ? b.name : selectField(b, sp.field, ctx, false);
      const aNull = va === null || va === undefined || va === "" || (typeof va === "number" && !Number.isFinite(va));
      const bNull = vb === null || vb === undefined || vb === "" || (typeof vb === "number" && !Number.isFinite(vb));
      if (aNull && bNull) continue;
      if (aNull) return 1;  // null ALWAYS last
      if (bNull) return -1;
      let cmp = 0;
      if (col?.type === "string" || col?.type === "date" || typeof va === "string") {
        cmp = String(va).localeCompare(String(vb), "en-IN", { sensitivity: "base" });
      } else {
        cmp = Number(va) - Number(vb);
      }
      if (cmp !== 0) return sp.dir === "desc" ? -cmp : cmp;
    }
    return a.codeNum - b.codeNum;
  });
}
