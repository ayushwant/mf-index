import test from "node:test";
import assert from "node:assert/strict";
import { parseQuery, serializeQuery, evaluateAst, createDefaultAst, legacyPresetToAst } from "../app/js/domain/query.mjs";
import { selectField, sortFunds } from "../app/js/domain/metrics.mjs";
import { buildColumnRegistry } from "../app/js/domain/columns.mjs";

test("DSL: parse/serialize round-trip semantic equivalence and scope defaults", () => {
  const examples = [
    "category:flexi,large ter<=1",
    "category:mid,small ter<=0.8 -amc:sbi",
    'name:"Parag Parikh" has:ter',
    "plan:regular group:equity history>=120 sip5y>=12",
    "category:flexi history>=120 ter<1 positive5y>=90 windows5y>=12 ddm>=-35",
    "window:2021-11..2026-11 missing:aum",
    "plan:any option:any status:any seg:any anom:any"
  ];
  for (const q of examples) {
    const p1 = parseQuery(q);
    assert.equal(p1.ok, true, `Failed to parse: ${q} -> ${JSON.stringify(p1.errors)}`);
    const ser = serializeQuery(p1.ast);
    const p2 = parseQuery(ser);
    assert.equal(p2.ok, true, `Failed round-trip: ${ser}`);
    assert.deepEqual(p2.ast, p1.ast, `Round-trip AST mismatch for ${q}`);
  }
});

test("DSL: syntax errors rejected cleanly with guidance", () => {
  assert.equal(parseQuery("sip5y=>12").ok, false);
  assert.equal(parseQuery('name:"unterminated').ok, false);
  assert.equal(parseQuery("unknownxyz:1").ok, false);
  assert.equal(parseQuery("window:2026-11..2021-11").ok, false);
  assert.equal(parseQuery("launch>=2026-13-01").ok, false);
  assert.equal(parseQuery("ter:abc").ok, false);
  assert.equal(parseQuery("a".repeat(2050)).ok, false);
});

test("DSL: null never satisfies comparisons including negated; sorting keeps nulls last", () => {
  const funds = [
    { code: "100001", codeNum: 100001, name: "Alpha Fund", amc: "HDFC Mutual Fund", amcKey: "hdfc mutual fund", amcAliases: "hdfc", cat: "Flexi Cap", catRaw: "Flexi Cap", grp: "Equity", plan: "Direct", opt: "Growth", status: "Active", seg: false, anom: false, ter: 0.5, aum: 1000, nameKey: "alpha fund", isinKey: "", prevKey: "", ret: { y5: 15 } },
    { code: "100002", codeNum: 100002, name: "Beta Fund", amc: "SBI Mutual Fund", amcKey: "sbi mutual fund", amcAliases: "sbi", cat: "Flexi Cap", catRaw: "Flexi Cap", grp: "Equity", plan: "Direct", opt: "Growth", status: "Active", seg: false, anom: false, ter: null, aum: null, nameKey: "beta fund", isinKey: "", prevKey: "", ret: { y5: null } },
    { code: "100003", codeNum: 100003, name: "Gamma Fund", amc: "PPFAS Mutual Fund", amcKey: "ppfas mutual fund", amcAliases: "parag parikh ppfas", cat: "Large Cap", catRaw: "Large Cap", grp: "Equity", plan: "Direct", opt: "Growth", status: "Active", seg: false, anom: false, ter: 1.2, aum: null, nameKey: "gamma fund", isinKey: "", prevKey: "", ret: { y5: 12 } }
  ];

  const pNeg = parseQuery("-ter<=1");
  assert.equal(pNeg.ok, true);
  const resNeg = evaluateAst(funds, pNeg.ast, {}, selectField);
  // Beta has null ter -> must NOT match even negated comparison
  assert.deepEqual(resNeg.map((f) => f.code), ["100003"]);

  const pMiss = parseQuery("missing:aum");
  assert.deepEqual(evaluateAst(funds, pMiss.ast, {}, selectField).map((f) => f.code), ["100002", "100003"]);

  const pHas = parseQuery("has:ter");
  assert.deepEqual(evaluateAst(funds, pHas.ast, {}, selectField).map((f) => f.code), ["100001", "100003"]);

  const reg = buildColumnRegistry();
  const asc = sortFunds(funds, [{ field: "y5", dir: "asc" }], {}, reg);
  const desc = sortFunds(funds, [{ field: "y5", dir: "desc" }], {}, reg);
  assert.equal(asc[2].code, "100002"); // null last asc
  assert.equal(desc[2].code, "100002"); // null last desc

  // Legacy preset mapping
  const leg = legacyPresetToAst("veterans");
  assert.equal(leg.ast.clauses.length, 2);
  assert.equal(createDefaultAst().scope.plan, "direct");
});
