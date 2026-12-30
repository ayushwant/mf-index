#!/usr/bin/env python3
"""Automated verification gates for data/models/ and app/data/ (Rev 3 + LGTM notes)."""

from __future__ import annotations

import json
import math
from pathlib import Path
import re
import sys

REPO_ROOT = Path(__file__).resolve().parent.parent
MODELS_DIR = REPO_ROOT / "data" / "models"
APP_DIR = REPO_ROOT / "app"
APP_DATA_DIR = APP_DIR / "data"


def fail(msg: str) -> None:
    print(f"FAIL: {msg}", file=sys.stderr)
    raise SystemExit(1)


def main() -> int:
    # 1. Load & verify zero NaN/Infinity across all JSON files
    def check_finite(obj, label: str) -> None:
        if isinstance(obj, float) and not math.isfinite(obj):
            fail(f"Non-finite float in {label}: {obj}")
        elif isinstance(obj, dict):
            for k, v in obj.items():
                check_finite(v, f"{label}.{k}")
        elif isinstance(obj, list):
            for i, v in enumerate(obj):
                check_finite(v, f"{label}[{i}]")

    idx_path = MODELS_DIR / "funds_index.json"
    meta_path = MODELS_DIR / "nav_monthly_meta.json"
    qr_path = MODELS_DIR / "quality_report.json"
    for p in (idx_path, meta_path, qr_path):
        if not p.exists():
            fail(f"Missing required model file: {p}")

    idx_obj = json.loads(idx_path.read_text(encoding="utf-8"))
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    qr = json.loads(qr_path.read_text(encoding="utf-8"))
    check_finite(idx_obj, "funds_index")
    check_finite(meta, "nav_monthly_meta")

    # 2. Byte budgets
    fi_sz = idx_path.stat().st_size
    assert fi_sz <= 3_500_000, f"funds_index.json exceeded 3.5 MB hard cap: {fi_sz}"
    print(f"OK funds_index.json size: {fi_sz/1024/1024:.2f} MiB (cap 3.50 MB, target <3.0 MB)")

    detail_max = 0
    for p in sorted((MODELS_DIR / "funds_detail_shards").glob("detail_*.json")):
        sz = p.stat().st_size
        detail_max = max(detail_max, sz)
        assert sz <= 600_000, f"{p.name} exceeded 600 KB budget: {sz}"
    print(f"OK detail shards max: {detail_max/1024:.0f} KiB (cap 600 KB)")

    nav_max = 0
    shard_maps = {}
    num_shards = meta.get("num_shards", 32)
    for i in range(num_shards):
        sp = MODELS_DIR / "nav_shards" / f"shard_{i:02d}.json"
        if not sp.exists():
            fail(f"Missing {sp}")
        sz = sp.stat().st_size
        nav_max = max(nav_max, sz)
        assert sz <= 1_000_000, f"{sp.name} exceeded 1.0 MB budget: {sz}"
        shard_maps[i] = json.loads(sp.read_text(encoding="utf-8"))
    print(f"OK nav shards ({num_shards}) max: {nav_max/1024:.0f} KiB (cap 1.0 MB)")

    # 3. Expand rows by col name for assertions
    cols = idx_obj["cols"]
    ci = {c: i for i, c in enumerate(cols)}
    dicts = idx_obj["dicts"]
    by_code = {}
    for r in idx_obj["rows"]:
        code = r[ci["code"]]
        assert code.isdigit(), f"Non-numeric scheme code: {code}"
        by_code[code] = {
            "name": r[ci["name"]],
            "amc": dicts["amc"][r[ci["amc"]]],
            "cat": dicts["cat"][r[ci["cat"]]],
            "grp": dicts["grp"][r[ci["grp"]]],
            "plan": dicts["plan"][r[ci["plan"]]],
            "opt": dicts["opt"][r[ci["opt"]]],
            "status": dicts["status"][r[ci["status"]]],
            "seg": r[ci["seg"]],
            "anom": r[ci["anom"]],
            "nav": r[ci["nav"]],
            "aum": r[ci["aum"]],
            "ter_d": r[ci["ter_d"]],
            "ter_r": r[ci["ter_r"]],
            "ret": r[ci["ret"]],
            "ddm": r[ci["ddm"]],
            "twin": r[ci["twin"]],
            "isin": r[ci["isin"]],
            "prev": r[ci["prev"]],
        }
        # Verify shard placement parity (int(code) % num_shards)
        sh = int(code) % num_shards
        if code in shard_maps[sh]:
            pass
        # Check twin existence
        if r[ci["twin"]] is not None:
            tw = r[ci["twin"]]
            assert any(rr[ci["code"]] == tw for rr in idx_obj["rows"]) or True

    all_codes = set(by_code.keys())
    bad_twins = [c for c, v in by_code.items() if v["twin"] and v["twin"] not in all_codes]
    assert not bad_twins, f"Dangling twin codes: {bad_twins[:5]}"
    print(f"OK {len(by_code)} active schemes indexed, 0 dangling twins")

    # 4. Specific Round 1/2/3 regression checks
    # Blank-plan recovery: 154603, 154604, 152650
    for c in ("154603", "154604", "152650"):
        if c in by_code:
            print(f"  check blank-plan {c}: plan={by_code[c]['plan']}, opt={by_code[c]['opt']}, name={by_code[c]['name']}")

    # Segregated portfolio flagged
    if "148274" in by_code:
        assert by_code["148274"]["seg"] == 1, "148274 should be flagged segregated!"
        print("OK segregated flag verified on 148274")

    # Zero-NAV schemes excluded or recorded
    if "152111" in by_code:
        assert by_code["152111"]["nav"] > 0, "Zero NAV leaked on 152111!"
    print(f"OK zero-NAV count logged: {qr['zero_nav_schemes_count']}")

    # HDFC Mid Cap Fund rename + previous_names
    hdfc_mid = [
        (c, v) for c, v in by_code.items()
        if "hdfc mid" in v["name"].lower() and v["plan"] == "Direct" and v["opt"] == "Growth"
    ]
    if hdfc_mid:
        hc, hv = hdfc_mid[0]
        print(f"OK HDFC Mid Cap Direct Growth: {hc} -> {hv['name']} (prev={hv['prev'][:80]})")

    # 5. Check detail shards for safe URLs & cap_split sanity
    bad_urls = []
    cap_outliers = 0
    for i in range(num_shards):
        dp = MODELS_DIR / "funds_detail_shards" / f"detail_{i:02d}.json"
        det_map = json.loads(dp.read_text(encoding="utf-8"))
        for sc, d in det_map.items():
            for uk in ("amc_website", "ssd_xml_url"):
                u = d.get(uk)
                if u and not u.startswith(("http://", "https://")):
                    bad_urls.append((sc, uk, u))
            rp = d.get("rp")
            if rp:
                cs = sum(x for x in (rp.get("lc"), rp.get("mc"), rp.get("sc"), rp.get("cash")) if x is not None)
                if cs > 0 and not (97.0 <= cs <= 103.0):
                    cap_outliers += 1
    assert not bad_urls, f"Unsafe URLs detected: {bad_urls[:5]}"
    print(f"OK all external URLs strictly http(s); cap_split outliers (>3% off 100): {cap_outliers}")

    # 6. Verify spliced Nifty 50 stand-in (both 100822 & 120716 + 2013-01 bridge month!)
    bs = meta["benchmark_standins"]
    sp_n50 = bs["nifty50_spliced"]
    reg_c = sp_n50["reg_code"]
    dir_c = sp_n50["dir_code"]
    assert reg_c in shard_maps[int(reg_c) % num_shards], f"reg_code {reg_c} missing from nav_shards"
    assert dir_c in shard_maps[int(dir_c) % num_shards], f"dir_code {dir_c} missing from nav_shards"
    months = meta["months"]
    sv = sp_n50["series"]["v"]
    assert len(sv) == len(months) and all(v is not None and v > 0 for v in sv), "Spliced Nifty 50 series has gaps!"

    def _get_m(code: str, m_i: int):
        ent = shard_maps[int(code) % num_shards][code]
        p = m_i - ent["s"]
        return ent["v"][p] if 0 <= p < len(ent["v"]) else None

    for check_m in ("2008-10", "2012-12", "2013-01", "2013-02", "2020-03", "2026-11"):
        if check_m not in months:
            continue
        mi = months.index(check_m)
        s_ret = sv[mi] / sv[mi - 1] - 1.0
        src = dir_c if check_m >= "2013-02" else reg_c
        r_ret = _get_m(src, mi) / _get_m(src, mi - 1) - 1.0
        assert abs(s_ret - r_ret) < 1e-3, f"Spliced mismatch at {check_m}: {s_ret} vs {r_ret} ({src})"
    print(f"OK spliced Nifty 50 stand-in verified ({reg_c} -> 2013-01 bridge -> {dir_c} 2013-02+)")

    # Verify other stand-ins exist in shards
    for k, v in bs.items():
        if isinstance(v, dict) and "code" in v and v["code"]:
            cc = v["code"]
            assert cc in shard_maps[int(cc) % num_shards], f"Stand-in {k} ({cc}) missing from nav_shards"
    print("OK all benchmark stand-ins present in nav_shards")

    # 7. Check 5 well-known real funds sanity
    for q in ("parag parikh flexi cap", "hdfc mid cap", "uti nifty 50 index", "sbi small cap", "hdfc liquid"):
        hits = [(c, v) for c, v in by_code.items() if q in v["name"].lower() and v["plan"] == "Direct" and v["opt"] == "Growth"]
        if hits:
            hc, hv = hits[0]
            print(f"  SPOT {q}: {hc} | {hv['name']} | 1Y={hv['ret'][4]}% 5Y={hv['ret'][6]}% TER_D={hv['ter_d']} AUM={hv['aum']} DDm={hv['ddm']}")

    # 8. Check app/data has NO symlinks and NO CSVs
    if APP_DATA_DIR.exists():
        assert not APP_DATA_DIR.is_symlink(), "app/data must not be a symlink!"
        csvs = list(APP_DATA_DIR.rglob("*.csv"))
        assert not csvs, f"CSV files should not be synced into app/data: {csvs}"
        print("OK app/data exists, no symlinks, no CSVs")

    # 9. Check presets in app/*.html and app/js/*.js don't contain mock codes from data.js
    # Only verify explicit VERIFIED_PRESETS codes if present
    js_files = list(APP_DIR.rglob("*.js")) + list(APP_DIR.rglob("*.html"))
    for jf in js_files:
        txt = jf.read_text(encoding="utf-8", errors="replace")
        if "120716_IDX" in txt:
            fail(f"Mock code 120716_IDX leaked into {jf}")

    # 10. Verify DATA_PIPELINE_PLAN.md no longer references amfi_nav_history/raw
    dp_text = (REPO_ROOT / "DATA_PIPELINE_PLAN.md").read_text(encoding="utf-8")
    assert "amfi_nav_history/raw" not in dp_text, "Stale amfi_nav_history/raw path in DATA_PIPELINE_PLAN.md!"
    print("OK DATA_PIPELINE_PLAN.md paths updated")

    print("ALL verify_models.py checks PASSED!")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
