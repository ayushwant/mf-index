/* Single unified metric and column registry shared by Screener, Query DSL, Sort, CSV, Compare, and Methodology. */

export const COLUMN_TABS = [
  { id: "overview", label: "Overview", clock: "Completed months · month-end dates" },
  { id: "returns", label: "Returns", clock: "Completed months (daily in Columns)" },
  { id: "sip", label: "SIP", clock: "Completed months · monthly SIP" },
  { id: "rolling", label: "Rolling", clock: "Completed months · rolling CAGRs" },
  { id: "risk", label: "Risk", clock: "Completed months (daily DD separate)" },
  { id: "costs", label: "Costs", clock: "Latest dated disclosures" },
  { id: "more", label: "More", clock: "Calendar, reference & disclosures" }
];

export const MORE_SUBGROUPS = [
  { id: "calendar", label: "Calendar" },
  { id: "reference", label: "Reference" },
  { id: "disclosures", label: "Disclosures" }
];

function col(def) {
  return {
    type: "number",
    align: "right",
    unit: "%",
    precision: 2,
    signed: false,
    axis: "monthly",
    source: "nav_shards",
    deps: [],
    anchor: "#returns",
    sortable: true,
    defaultInTab: false,
    ...def
  };
}

export const STATIC_COLUMNS = [
  // Identity & Classification
  col({ id: "cat", title: "Category", shortTitle: "Category", tab: "overview", type: "string", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#history", defaultInTab: true, explanation: "Current source category label; does not certify historical category membership." }),
  col({ id: "amc", title: "Fund house", shortTitle: "AMC", tab: "overview", type: "string", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#sources", explanation: "Asset management company name." }),
  col({ id: "grp", title: "Group", shortTitle: "Group", tab: "overview", type: "string", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#sources", explanation: "Top-level group derived from scheme classification." }),
  col({ id: "plan", title: "Plan", shortTitle: "Plan", tab: "overview", type: "string", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#history", explanation: "Direct or Regular plan classification." }),
  col({ id: "opt", title: "Option", shortTitle: "Option", tab: "overview", type: "string", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#history", explanation: "Growth, IDCW, Bonus, or Unknown option." }),
  col({ id: "code", title: "AMFI Code", shortTitle: "Code", tab: "overview", type: "string", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#sources", explanation: "Stable numeric AMFI scheme code." }),
  col({ id: "isin", title: "ISIN", shortTitle: "ISIN", tab: "overview", type: "string", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#sources", explanation: "Primary ISIN identifier where disclosed." }),
  col({ id: "age", title: "Scheme age (yrs)", shortTitle: "Age", tab: "overview", unit: "yrs", precision: 1, axis: "metadata", source: "funds_index", anchor: "#history", explanation: "Years since scheme launch date (may predate Direct plan inception)." }),
  col({ id: "launch", title: "Launch date", shortTitle: "Launch", tab: "overview", type: "date", align: "left", unit: "", axis: "metadata", source: "funds_index", anchor: "#history", explanation: "Reported scheme launch date." }),
  col({ id: "nav", title: "Latest NAV (₹)", shortTitle: "NAV", tab: "overview", unit: "₹", precision: 4, axis: "daily", source: "funds_index", anchor: "#history", explanation: "Latest observed NAV on that plan's last NAV date." }),
  col({ id: "lastDt", title: "NAV date", shortTitle: "NAV date", tab: "overview", type: "date", align: "left", unit: "", axis: "daily", source: "funds_index", anchor: "#coverage", explanation: "Date of the latest observed NAV for this plan code." }),
  col({ id: "history", title: "Complete months", shortTitle: "Months", tab: "overview", unit: "mo", precision: 0, axis: "monthly", source: "coverage", anchor: "#history", explanation: "Consecutive completed calendar months ending at the release completed cutoff." }),
  col({ id: "firstNav", title: "First NAV", shortTitle: "First NAV", tab: "overview", type: "date", align: "left", unit: "", axis: "metadata", source: "coverage", anchor: "#history", explanation: "Earliest observed NAV date for this exact scheme code." }),

  // Costs & Scale
  col({ id: "ter", title: "TER (%)", shortTitle: "TER", tab: "overview", unit: "%", precision: 2, axis: "disclosure", source: "ter", anchor: "#sources", defaultInTab: true, explanation: "Total expense ratio for this plan's matching column (Direct or Regular)." }),
  col({ id: "terCosts", title: "Plan TER (%)", shortTitle: "TER", tab: "costs", unit: "%", precision: 2, axis: "disclosure", source: "ter", anchor: "#sources", defaultInTab: true, explanation: "Applicable TER for this plan; null when plan is unknown." }),
  col({ id: "counterpartTer", title: "Other plan TER (%)", shortTitle: "Other TER", tab: "costs", unit: "%", precision: 2, axis: "disclosure", source: "ter", anchor: "#sources", defaultInTab: true, explanation: "Counterpart Direct/Regular TER from the fee disclosure when matched." }),
  col({ id: "terGap", title: "TER gap (pp)", shortTitle: "TER gap", tab: "costs", unit: "pp", precision: 2, signed: true, axis: "disclosure", source: "ter", anchor: "#sources", defaultInTab: true, explanation: "Regular TER minus Direct TER in percentage points." }),
  col({ id: "terMonth", title: "TER month", shortTitle: "TER month", tab: "costs", type: "string", align: "left", unit: "", axis: "disclosure", source: "coverage", anchor: "#sources", defaultInTab: true, explanation: "Reporting month of the disclosed TER." }),
  col({ id: "aum", title: "Scheme AUM (₹ Cr)", shortTitle: "AUM (Cr)", tab: "overview", unit: "₹ Cr", precision: 0, axis: "disclosure", source: "rp", anchor: "#limitations", explanation: "Scheme-level AUM where disclosed (~3% of web entries; not additive across plans)." }),

  // Daily-derived headline returns (kept available in Columns picker; monthly is default)
  col({ id: "y3", title: "3Y return (daily)", shortTitle: "3Y (daily)", tab: "overview", signed: true, axis: "daily", source: "funds_index", explanation: "3-year trailing CAGR through each plan's latest NAV date (ACT/365)." }),
  col({ id: "y5", title: "5Y return (daily)", shortTitle: "5Y (daily)", tab: "overview", signed: true, axis: "daily", source: "funds_index", explanation: "5-year trailing CAGR through each plan's latest NAV date (ACT/365)." }),
  col({ id: "d1", title: "1D (%)", shortTitle: "1D", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "Change vs previous observed NAV (when gap ≤ 10 days)." }),
  col({ id: "m1", title: "1M (%)", shortTitle: "1M", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "Approximate 30-day absolute return." }),
  col({ id: "m3", title: "3M (%)", shortTitle: "3M", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "Approximate 91-day absolute return." }),
  col({ id: "m6", title: "6M (%)", shortTitle: "6M", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "Approximate 182-day absolute return." }),
  col({ id: "y1", title: "1Y (daily)", shortTitle: "1Y (daily)", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "1-year anniversary return through latest NAV date." }),
  col({ id: "y3r", aliasOf: "y3", title: "3Y (daily)", shortTitle: "3Y (daily)", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "3-year trailing CAGR through latest NAV date." }),
  col({ id: "y5r", aliasOf: "y5", title: "5Y (daily)", shortTitle: "5Y (daily)", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "5-year trailing CAGR through latest NAV date." }),
  col({ id: "y10", title: "10Y (daily)", shortTitle: "10Y (daily)", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "10-year trailing CAGR through latest NAV date." }),
  col({ id: "y15", title: "15Y (daily)", shortTitle: "15Y (daily)", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "15-year trailing CAGR through latest NAV date." }),
  col({ id: "y20", title: "20Y (daily)", shortTitle: "20Y (daily)", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "20-year trailing CAGR through latest NAV date." }),
  col({ id: "si", title: "Since first NAV", shortTitle: "Since 1st", tab: "returns", signed: true, axis: "daily", source: "funds_index", explanation: "Annualized return since first NAV in data (when ≥ 30 days)." }),

  // Completed-month returns (default across UI; include 7Y)
  col({ id: "monthly1y", title: "1Y month-end", shortTitle: "1Y", tab: "returns", signed: true, axis: "monthly", deps: ["returns_monthly"], defaultInTab: true, explanation: "Strict completed-month 1Y return ending at release completed cutoff." }),
  col({ id: "monthly3y", title: "3Y month-end", shortTitle: "3Y CAGR", tab: "returns", signed: true, axis: "monthly", deps: ["returns_monthly"], defaultInTab: true, explanation: "Strict completed-month 3Y CAGR." }),
  col({ id: "monthly5y", title: "5Y month-end", shortTitle: "5Y CAGR", tab: "returns", signed: true, axis: "monthly", deps: ["returns_monthly"], defaultInTab: true, explanation: "Strict completed-month 5Y CAGR." }),
  col({ id: "monthly7y", title: "7Y month-end", shortTitle: "7Y CAGR", tab: "returns", signed: true, axis: "monthly", deps: ["returns_monthly"], defaultInTab: true, explanation: "Strict completed-month 7Y CAGR (85 continuous month-end observations)." }),
  col({ id: "monthly10y", title: "10Y month-end", shortTitle: "10Y CAGR", tab: "returns", signed: true, axis: "monthly", deps: ["returns_monthly"], defaultInTab: true, explanation: "Strict completed-month 10Y CAGR." }),
  col({ id: "monthly15y", title: "15Y month-end", shortTitle: "15Y CAGR", tab: "returns", signed: true, axis: "monthly", deps: ["returns_monthly"], defaultInTab: true, explanation: "Strict completed-month 15Y CAGR." }),
  col({ id: "monthly20y", title: "20Y month-end", shortTitle: "20Y CAGR", tab: "returns", signed: true, axis: "monthly", deps: ["returns_monthly"], defaultInTab: true, explanation: "Strict completed-month 20Y CAGR." }),

  // SIP XIRR (scale-invariant precomputed monthly SIP ending at completed end month)
  col({ id: "sip1y", title: "1Y SIP XIRR", shortTitle: "1Y SIP", tab: "sip", signed: true, deps: ["sip"], defaultInTab: true, explanation: "12 monthly instalments ending at completed month-end." }),
  col({ id: "sip3y", title: "3Y SIP XIRR", shortTitle: "3Y SIP", tab: "sip", signed: true, deps: ["sip"], defaultInTab: true, explanation: "36 monthly instalments ending at completed month-end." }),
  col({ id: "sip5y", title: "5Y SIP XIRR", shortTitle: "5Y SIP", tab: "sip", signed: true, deps: ["sip"], defaultInTab: true, explanation: "60 monthly instalments ending at completed month-end." }),
  col({ id: "sip7y", title: "7Y SIP XIRR", shortTitle: "7Y SIP", tab: "sip", signed: true, deps: ["sip"], defaultInTab: true, explanation: "84 monthly instalments ending at completed month-end." }),
  col({ id: "sip10y", title: "10Y SIP XIRR", shortTitle: "10Y SIP", tab: "sip", signed: true, deps: ["sip"], defaultInTab: true, explanation: "120 monthly instalments ending at completed month-end." }),
  col({ id: "sip15y", defaultInTab: true, title: "15Y SIP XIRR", shortTitle: "15Y SIP", tab: "sip", signed: true, deps: ["sip"], explanation: "180 monthly instalments ending at completed month-end." }),
  col({ id: "sip20y", defaultInTab: true, title: "20Y SIP XIRR", shortTitle: "20Y SIP", tab: "sip", signed: true, deps: ["sip"], explanation: "240 monthly instalments ending at completed month-end." }),

  // Rolling 1/3/5/7/10/15/20Y (default tab shows 5Y + 3Y mean)
  col({ id: "mean3y", title: "3Y roll mean", shortTitle: "3Y mean", tab: "rolling", signed: true, deps: ["rolling"], defaultInTab: true, anchor: "#risk", explanation: "Arithmetic mean of all complete 3Y rolling monthly CAGRs." }),
  col({ id: "median3y", title: "3Y roll med", shortTitle: "3Y med", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Median of complete 3Y rolling monthly CAGRs." }),
  col({ id: "low3y", title: "3Y roll min", shortTitle: "3Y min", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Worst complete 3Y rolling CAGR." }),
  col({ id: "high3y", title: "3Y roll max", shortTitle: "3Y max", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Best complete 3Y rolling CAGR." }),
  col({ id: "positive3y", title: "3Y % positive", shortTitle: "3Y >0%", tab: "rolling", unit: "%", precision: 1, deps: ["rolling"], anchor: "#risk", explanation: "Share of complete 3Y rolling windows strictly above 0%." }),
  col({ id: "windows3y", title: "3Y windows", shortTitle: "3Y n", tab: "rolling", unit: "", precision: 0, deps: ["rolling"], anchor: "#risk", explanation: "Count of complete 3Y rolling windows." }),

  col({ id: "mean5y", title: "5Y roll mean", shortTitle: "5Y mean", tab: "rolling", signed: true, deps: ["rolling"], defaultInTab: true, anchor: "#risk", explanation: "Arithmetic mean of all complete 5Y rolling monthly CAGRs." }),
  col({ id: "median5y", title: "5Y roll med", shortTitle: "5Y med", tab: "rolling", signed: true, deps: ["rolling"], defaultInTab: true, anchor: "#risk", explanation: "Median of complete 5Y rolling monthly CAGRs." }),
  col({ id: "low5y", title: "5Y roll min", shortTitle: "5Y min", tab: "rolling", signed: true, deps: ["rolling"], defaultInTab: true, anchor: "#risk", explanation: "Worst complete 5Y rolling CAGR." }),
  col({ id: "high5y", title: "5Y roll max", shortTitle: "5Y max", tab: "rolling", signed: true, deps: ["rolling"], defaultInTab: true, anchor: "#risk", explanation: "Best complete 5Y rolling CAGR." }),
  col({ id: "positive5y", title: "5Y % positive", shortTitle: "5Y >0%", tab: "rolling", unit: "%", precision: 1, deps: ["rolling"], defaultInTab: true, anchor: "#risk", explanation: "Share of complete 5Y rolling windows strictly above 0%." }),
  col({ id: "windows5y", title: "5Y windows", shortTitle: "5Y n", tab: "rolling", unit: "", precision: 0, deps: ["rolling"], defaultInTab: true, anchor: "#risk", explanation: "Count of complete 5Y rolling windows." }),

  col({ id: "mean1y", title: "1Y roll mean", shortTitle: "1Y mean", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Arithmetic mean of complete 1Y rolling returns." }),
  col({ id: "median1y", title: "1Y roll med", shortTitle: "1Y med", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Median of complete 1Y rolling returns." }),
  col({ id: "low1y", title: "1Y roll min", shortTitle: "1Y min", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Worst complete 1Y rolling return." }),
  col({ id: "high1y", title: "1Y roll max", shortTitle: "1Y max", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Best complete 1Y rolling return." }),
  col({ id: "positive1y", title: "1Y % positive", shortTitle: "1Y >0%", tab: "rolling", unit: "%", precision: 1, deps: ["rolling"], anchor: "#risk", explanation: "Share of complete 1Y rolling windows > 0%." }),
  col({ id: "windows1y", title: "1Y windows", shortTitle: "1Y n", tab: "rolling", unit: "", precision: 0, deps: ["rolling"], anchor: "#risk", explanation: "Count of complete 1Y rolling windows." }),

  col({ id: "mean7y", title: "7Y roll mean", shortTitle: "7Y mean", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Arithmetic mean of complete 7Y rolling CAGRs." }),
  col({ id: "median7y", title: "7Y roll med", shortTitle: "7Y med", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Median of complete 7Y rolling CAGRs." }),
  col({ id: "low7y", title: "7Y roll min", shortTitle: "7Y min", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Worst complete 7Y rolling CAGR." }),
  col({ id: "high7y", title: "7Y roll max", shortTitle: "7Y max", tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: "Best complete 7Y rolling CAGR." }),
  col({ id: "positive7y", title: "7Y % positive", shortTitle: "7Y >0%", tab: "rolling", unit: "%", precision: 1, deps: ["rolling"], anchor: "#risk", explanation: "Share of complete 7Y rolling windows > 0%." }),
  col({ id: "windows7y", title: "7Y windows", shortTitle: "7Y n", tab: "rolling", unit: "", precision: 0, deps: ["rolling"], anchor: "#risk", explanation: "Count of complete 7Y rolling windows." }),

  ...[10, 15, 20].flatMap((years) => [
    col({ id: `mean${years}y`, title: `${years}Y roll mean`, shortTitle: `${years}Y mean`, tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: `Arithmetic mean of complete ${years}Y rolling CAGRs.` }),
    col({ id: `median${years}y`, title: `${years}Y roll med`, shortTitle: `${years}Y med`, defaultInTab: true, tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: `Median of complete ${years}Y rolling CAGRs.` }),
    col({ id: `low${years}y`, title: `${years}Y roll min`, shortTitle: `${years}Y min`, tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: `Worst complete ${years}Y rolling CAGR.` }),
    col({ id: `high${years}y`, title: `${years}Y roll max`, shortTitle: `${years}Y max`, tab: "rolling", signed: true, deps: ["rolling"], anchor: "#risk", explanation: `Best complete ${years}Y rolling CAGR.` }),
    col({ id: `positive${years}y`, title: `${years}Y % positive`, shortTitle: `${years}Y >0%`, tab: "rolling", unit: "%", precision: 1, deps: ["rolling"], anchor: "#risk", explanation: `Share of complete ${years}Y rolling windows > 0%.` }),
    col({ id: `windows${years}y`, title: `${years}Y windows`, shortTitle: `${years}Y n`, tab: "rolling", unit: "", precision: 0, deps: ["rolling"], anchor: "#risk", explanation: `Count of complete ${years}Y rolling windows.` }),
  ]),

  // Risk & recovery
  col({ id: "vol3y", title: "3Y volatility (%)", shortTitle: "3Y vol", tab: "risk", deps: ["risk"], defaultInTab: true, anchor: "#risk", explanation: "Annualized sample std dev of exactly 36 consecutive monthly returns." }),
  col({ id: "sharpe3y", title: "3Y Sharpe", shortTitle: "Sharpe", tab: "risk", unit: "", precision: 2, deps: ["risk"], defaultInTab: true, anchor: "#risk", explanation: "Excess return over liquid-fund proxy rate divided by excess volatility." }),
  col({ id: "sortino3y", title: "3Y Sortino", shortTitle: "Sortino", tab: "risk", unit: "", precision: 2, deps: ["risk"], defaultInTab: true, anchor: "#risk", explanation: "Excess return over liquid-fund proxy rate divided by downside deviation." }),
  col({ id: "ir3y", title: "3Y Information Ratio", shortTitle: "IR (3Y)", tab: "risk", unit: "", precision: 2, signed: true, deps: ["consistency"], defaultInTab: true, anchor: "#risk", explanation: "3Y annualized excess return over matched local benchmark proxy divided by tracking error. Blank when no exact local proxy matches the declared benchmark." }),
  col({ id: "ddm", title: "Max DD (monthly)", shortTitle: "Max DD mo", tab: "risk", signed: true, deps: ["risk"], defaultInTab: true, anchor: "#risk", explanation: "Worst peak-to-trough decline across full gap-free completed monthly history." }),
  col({ id: "ddd", title: "Max DD (daily)", shortTitle: "Max DD d", tab: "risk", signed: true, axis: "daily", deps: ["disclosures"], anchor: "#risk", explanation: "Daily scalar maximum drawdown from historical daily archive." }),
  col({ id: "maxRecMo", title: "Longest recovery (mo)", shortTitle: "Max rec", tab: "risk", unit: "mo", precision: 0, deps: ["risk"], defaultInTab: true, anchor: "#risk", explanation: "Longest completed peak-to-recovery duration in months." }),
  col({ id: "ongoingRecMo", title: "Ongoing DD (mo)", shortTitle: "Current DD mo", tab: "risk", unit: "mo", precision: 0, deps: ["risk"], defaultInTab: true, anchor: "#risk", explanation: "Months since last peak if currently below peak (0 when at high)." }),

  // Taxonomy, benchmark & consistency (v1.2)
  col({ id: "treeCat", title: "Canonical type", shortTitle: "Fund type", tab: "more", subgroup: "disclosures", type: "string", align: "left", unit: "", axis: "metadata", deps: ["taxonomy"], anchor: "#sources", explanation: "Canonical merged fund type (e.g. Sectoral & thematic merges Sectoral, Thematic, and Sectoral/ Thematic)." }),
  col({ id: "riskLevel", title: "Riskometer", shortTitle: "Risk level", tab: "more", subgroup: "disclosures", type: "string", align: "left", unit: "", axis: "disclosure", deps: ["taxonomy"], anchor: "#limitations", explanation: "Normalized 6-level SEBI Riskometer parsed from SSD XML disclosures." }),
  col({ id: "trackedIndex", title: "Tracked index", shortTitle: "Index", tab: "more", subgroup: "disclosures", type: "string", align: "left", unit: "", axis: "metadata", deps: ["taxonomy"], anchor: "#sources", explanation: "Extracted underlying index name for index funds and ETFs." }),
  col({ id: "benchNorm", title: "Benchmark (clean)", shortTitle: "Benchmark*", tab: "more", subgroup: "reference", type: "string", align: "left", unit: "", axis: "disclosure", deps: ["taxonomy"], anchor: "#sources", explanation: "Normalized declared benchmark name from scheme disclosure." }),
  col({ id: "benchProxy", title: "Matched proxy", shortTitle: "Proxy", tab: "more", subgroup: "reference", type: "string", align: "left", unit: "", axis: "monthly", deps: ["consistency"], anchor: "#sources", explanation: "Exact-family local index-fund proxy used for Information Ratio and benchmark beat rate (not official TRI)." }),
  col({ id: "pre2013Months", title: "Pre-2013 twin (mo)", shortTitle: "Reg pre-13", tab: "more", subgroup: "disclosures", unit: "mo", precision: 0, axis: "monthly", deps: ["taxonomy"], anchor: "#history", explanation: "Months of verified Regular-plan history available prior to Direct plan start." }),
  ...[5, 10, 15, 20].map((y) => col({ id: `spliced${y}y`, title: `${y}Y incl. pre-2013`, shortTitle: `${y}Y spl`, tab: "returns", signed: true, axis: "monthly", deps: ["taxonomy"], anchor: "#history", explanation: `Opt-in ${y}Y CAGR stitching verified Regular twin history before Direct plan inception.` })),
  ...[1, 3, 5, 7, 10, 15, 20].flatMap((y) => [
    col({ id: `beatCat${y}y`, title: `${y}Y beat category (%)`, shortTitle: `${y}Y >cat`, tab: "rolling", unit: "%", precision: 1, deps: ["consistency"], anchor: "#risk", explanation: `Share of rolling ${y}Y windows strictly ahead of canonical peer category median.` }),
    col({ id: `beatBench${y}y`, title: `${y}Y beat benchmark (%)`, shortTitle: `${y}Y >bm`, tab: "rolling", unit: "%", precision: 1, deps: ["consistency"], anchor: "#risk", explanation: `Share of rolling ${y}Y windows strictly ahead of matched local benchmark proxy.` }),
    col({ id: `topHalf${y}y`, title: `${y}Y top-half years (%)`, shortTitle: `${y}Y top50%`, tab: "more", subgroup: "calendar", unit: "%", precision: 1, deps: ["consistency"], anchor: "#risk", explanation: `Share of last ${y} completed calendar years at or above canonical category median.` })
  ]),

  // Reference (More -> Reference)
  col({ id: "alpha3y", title: "3Y Alpha (%)", shortTitle: "Alpha", tab: "more", subgroup: "reference", signed: true, deps: ["reference"], defaultInTab: true, anchor: "#risk", explanation: "3Y annualized excess-return alpha vs UTI Nifty 50 linked fund proxy (equity/hybrid only)." }),
  col({ id: "beta3y", title: "3Y Beta", shortTitle: "Beta", tab: "more", subgroup: "reference", unit: "", precision: 2, deps: ["reference"], defaultInTab: true, anchor: "#risk", explanation: "3Y excess-return beta vs UTI Nifty 50 linked fund proxy." }),
  col({ id: "upCap3y", title: "3Y Up capture (%)", shortTitle: "Up cap", tab: "more", subgroup: "reference", deps: ["reference"], defaultInTab: true, anchor: "#risk", explanation: "Geometric monthly return ratio in positive proxy months." }),
  col({ id: "dnCap3y", title: "3Y Down capture (%)", shortTitle: "Dn cap", tab: "more", subgroup: "reference", deps: ["reference"], defaultInTab: true, anchor: "#risk", explanation: "Geometric monthly return ratio in negative proxy months." }),
  col({ id: "beat5y", title: "5Y beat proxy (%)", shortTitle: "5Y beat", tab: "more", subgroup: "reference", precision: 1, deps: ["reference"], anchor: "#risk", explanation: "Share of overlapping complete 5Y rolling windows strictly above UTI Nifty 50 proxy." }),

  // Disclosures (More -> Disclosures)
  col({ id: "riskLabel", title: "Risk label", shortTitle: "Risk", tab: "more", subgroup: "disclosures", type: "string", align: "left", unit: "", axis: "disclosure", deps: ["disclosures"], anchor: "#limitations", explanation: "Current risk label from SSD XML disclosure." }),
  col({ id: "te", title: "Tracking error (%)", shortTitle: "TE", tab: "more", subgroup: "disclosures", axis: "disclosure", source: "funds_index", anchor: "#limitations", explanation: "Reported tracking error from latest disclosure." }),
  col({ id: "s25", title: "Stress 25% (days)", shortTitle: "S25 days", tab: "more", subgroup: "disclosures", unit: "d", precision: 0, axis: "disclosure", deps: ["disclosures"], anchor: "#limitations", explanation: "Reported days to liquidate 25% of portfolio (mid/small-cap disclosures)." }),
  col({ id: "s50", title: "Stress 50% (days)", shortTitle: "S50 days", tab: "more", subgroup: "disclosures", unit: "d", precision: 0, axis: "disclosure", source: "funds_index", anchor: "#limitations", explanation: "Reported days to liquidate 50% of portfolio." }),
  col({ id: "lc", title: "Disclosed LC (%)", shortTitle: "LC %", tab: "more", subgroup: "disclosures", precision: 1, axis: "disclosure", deps: ["disclosures"], anchor: "#limitations", explanation: "Reported large-cap % from stress disclosure (only shown when cap sum validates)." }),
  col({ id: "mc", title: "Disclosed MC (%)", shortTitle: "MC %", tab: "more", subgroup: "disclosures", precision: 1, axis: "disclosure", deps: ["disclosures"], anchor: "#limitations", explanation: "Reported mid-cap % from stress disclosure." }),
  col({ id: "sc", title: "Disclosed SC (%)", shortTitle: "SC %", tab: "more", subgroup: "disclosures", precision: 1, axis: "disclosure", deps: ["disclosures"], anchor: "#limitations", explanation: "Reported small-cap % from stress disclosure." }),
  col({ id: "cash", title: "Disclosed Cash (%)", shortTitle: "Cash %", tab: "more", subgroup: "disclosures", precision: 1, axis: "disclosure", deps: ["disclosures"], anchor: "#limitations", explanation: "Reported cash % from stress disclosure." }),
  col({ id: "manager", title: "Fund manager", shortTitle: "Manager", tab: "more", subgroup: "disclosures", type: "string", align: "left", unit: "", axis: "disclosure", deps: ["disclosures"], anchor: "#limitations", explanation: "Free-text manager excerpt from SSD XML." }),
  col({ id: "benchmark", title: "Stated benchmark", shortTitle: "Benchmark", tab: "more", subgroup: "disclosures", type: "string", align: "left", unit: "", axis: "disclosure", deps: ["disclosures"], anchor: "#sources", explanation: "Benchmark name declared in scheme document (separate from plotted proxy)." })
];

/**
 * Dynamically add calendar year columns from the release's completed-month range.
 */
export function buildColumnRegistry(completedEndMonth = "2026-11", firstMonth = "2006-04") {
  const cols = STATIC_COLUMNS.slice();
  const startYr = Number(firstMonth.slice(0, 4)) + 1;
  const endYr = Number(completedEndMonth.slice(0, 4));
  const endMo = Number(completedEndMonth.slice(5, 7));

  for (let yr = endYr; yr >= startYr; yr--) {
    const isPartial = yr === endYr && endMo < 12;
    const id = `year${yr}`;
    cols.push(col({
      id,
      title: isPartial ? `${yr} YTD` : `${yr} (%)`,
      shortTitle: isPartial ? `${yr} YTD` : String(yr),
      tab: "more",
      subgroup: "calendar",
      signed: true,
      axis: "monthly",
      deps: ["calendar"],
      defaultInTab: yr >= endYr - 4,
      anchor: "#risk",
      explanation: isPartial
        ? `Partial calendar-year return from Dec ${yr - 1} through ${completedEndMonth}.`
        : `Completed calendar-year return from Dec ${yr - 1} through Dec ${yr}.`
    }));
  }

  const byId = Object.create(null);
  for (const c of cols) byId[c.id] = c;
  return { cols, byId };
}

export function getDefaultColumnsForTab(registry, tabId, moreSub = "calendar") {
  if (tabId === "returns") return ["monthly1y", "monthly3y", "monthly5y", "monthly7y", "monthly10y", "monthly15y", "monthly20y"];
  if (tabId === "rolling") return rollingColumns(5);
  if (tabId === "overview") return ["cat", "ter", "ir3y", "monthly1y", "monthly3y", "monthly5y", "monthly10y", "monthly20y"];
  if (tabId === "more") {
    return registry.cols
      .filter((c) => c.tab === "more" && c.subgroup === moreSub && c.defaultInTab)
      .map((c) => c.id);
  }
  return registry.cols
    .filter((c) => c.tab === tabId && c.defaultInTab)
    .map((c) => c.id);
}

export function collectDepsForColumns(registry, colIds) {
  const deps = new Set();
  for (const id of colIds) {
    const c = registry.byId[id];
    if (!c) continue;
    for (const d of c.deps || []) deps.add(d);
  }
  return Array.from(deps);
}

export function rollingColumns(years) {
  return ["median", "mean", "low", "high", "positive", "windows"].map(key => key + years + "y");
}

/* Shared dynamic-vs-static column registries for Compare & Portfolio Lab */
export const COMPARE_COLUMN_DEFS = [
  { id: "endValue", label: "End value (₹)", kind: "dynamic", defaultOn: true },
  { id: "invested", label: "Total invested (₹)", kind: "dynamic", defaultOn: true },
  { id: "returnPct", label: "CAGR / XIRR (%)", kind: "dynamic", defaultOn: true },
  { id: "vol", label: "Volatility (%)", kind: "dynamic", defaultOn: true },
  { id: "sharpe", label: "Sharpe", kind: "dynamic", defaultOn: true },
  { id: "sortino", label: "Sortino", kind: "dynamic", defaultOn: true },
  { id: "ir", label: "Information Ratio", kind: "dynamic", defaultOn: true },
  { id: "maxDd", label: "Max drawdown (%)", kind: "dynamic", defaultOn: true },
  { id: "maxRec", label: "Longest recovery", kind: "dynamic", defaultOn: true },
  { id: "ter", label: "TER (%)", kind: "static", defaultOn: true },
  { id: "aum", label: "AUM (₹ Cr)", kind: "static", defaultOn: false },
  { id: "lastDt", label: "Latest NAV date", kind: "static", defaultOn: false },
  { id: "riskLevel", label: "Riskometer", kind: "static", defaultOn: false },
  { id: "benchmark", label: "Declared benchmark", kind: "static", defaultOn: false }
];

export const LAB_COLUMN_DEFS = [
  { id: "endValue", label: "End value", kind: "dynamic", defaultOn: true },
  { id: "invested", label: "Invested", kind: "dynamic", defaultOn: false },
  { id: "returnPct", label: "CAGR / XIRR", kind: "dynamic", defaultOn: true },
  { id: "vol", label: "Volatility", kind: "dynamic", defaultOn: true },
  { id: "sharpe", label: "Sharpe", kind: "dynamic", defaultOn: false },
  { id: "sortino", label: "Sortino", kind: "dynamic", defaultOn: false },
  { id: "ir", label: "Info Ratio", kind: "dynamic", defaultOn: false },
  { id: "maxDd", label: "Max fall", kind: "dynamic", defaultOn: true },
  { id: "worstMo", label: "Worst month", kind: "dynamic", defaultOn: true },
  { id: "bestMo", label: "Best month", kind: "dynamic", defaultOn: false },
  { id: "recovery", label: "Recovery", kind: "dynamic", defaultOn: true },
  { id: "ter", label: "Weighted TER", kind: "static", defaultOn: false }
];
