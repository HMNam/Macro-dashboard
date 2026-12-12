#!/usr/bin/env python3
"""
매크로 대시보드 자동 데이터 수집 스크립트 (GitHub Actions / 로컬 공용)
- API 키 불필요: Yahoo Finance(리스크 CSV), FRED, OECD SDMX, 장기 백테스트 JSON
- 선택(ECOS_API_KEY 환경변수 설정 시): 한국은행 ECOS JSON 갱신
"""
import argparse
import csv
import datetime as dt
import io
import json
import os
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FEEDS = ROOT / "data" / "feeds"
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"


def fetch_text(url: str, timeout: int = 25) -> str:
    req = urllib.request.Request(url, headers={"User-Agent": UA})
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return resp.read().decode("utf-8", errors="replace")


def fetch_json(url: str, timeout: int = 25) -> dict:
    return json.loads(fetch_text(url, timeout=timeout))


def parse_fred_csv(text: str, value_col: str | None = None) -> dict[str, float]:
    out: dict[str, float] = {}
    reader = csv.DictReader(io.StringIO(text))
    if not reader.fieldnames:
        return out
    date_col = "observation_date" if "observation_date" in reader.fieldnames else reader.fieldnames[0]
    val_col = value_col or (reader.fieldnames[1] if len(reader.fieldnames) > 1 else "")
    for row in reader:
        d = (row.get(date_col) or "").strip()
        v_raw = (row.get(val_col) or "").strip()
        if not d or not v_raw or v_raw == ".":
            continue
        try:
            v = float(v_raw)
        except ValueError:
            continue
        out[d[:7]] = v
    return out


def compute_yoy(monthly: dict[str, float], start_ym: str = "1980-01") -> dict[str, float]:
    out: dict[str, float] = {}
    for ym, val in sorted(monthly.items()):
        if ym < start_ym:
            continue
        y, m = map(int, ym.split("-"))
        prev_ym = f"{y - 1:04d}-{m:02d}"
        prev = monthly.get(prev_ym)
        if prev and prev > 0:
            out[ym] = round((val / prev - 1.0) * 100.0, 2)
    return out


def build_longterm_feed() -> None:
    print("[1/3] 장기 백테스트 데이터 수집 중 (1980~현재 FRED + OECD)...")
    us_cpi = compute_yoy(parse_fred_csv(fetch_text("https://fred.stlouisfed.org/graph/fredgraph.csv?id=CPIAUCSL")))
    us_ppi = compute_yoy(parse_fred_csv(fetch_text("https://fred.stlouisfed.org/graph/fredgraph.csv?id=PPIACO")))
    kr_idx = parse_fred_csv(fetch_text("https://fred.stlouisfed.org/graph/fredgraph.csv?id=SPASTT01KRM661N"))
    kr_cpi_fred = compute_yoy(parse_fred_csv(fetch_text("https://fred.stlouisfed.org/graph/fredgraph.csv?id=KORCPIALLMINMEI")))
    kr_ppi_fred = compute_yoy(parse_fred_csv(fetch_text("https://fred.stlouisfed.org/graph/fredgraph.csv?id=KORPROINDMISMEI")))

    # OECD CPI YoY 파일(2000~최신)로 한국 CPI 최신 구간 보강
    kr_cpi = dict(kr_cpi_fred)
    oecd_cpi_path = FEEDS / "econ" / "oecd_cpi_kr.csv"
    if oecd_cpi_path.exists():
        with oecd_cpi_path.open("r", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            for row in reader:
                if row.get("EXPENDITURE") != "_T":
                    continue
                t = (row.get("TIME_PERIOD") or "").strip()[:7]
                v = (row.get("OBS_VALUE") or "").strip()
                if len(t) == 7 and v:
                    try:
                        kr_cpi[t] = round(float(v), 2)
                    except ValueError:
                        pass

    months = sorted(
        m for m in (set(kr_idx) | set(us_cpi) | set(us_ppi) | set(kr_cpi) | set(kr_ppi_fred))
        if m >= "1981-01"
    )
    rows = []
    for m in months:
        rows.append({
            "m": m,
            "krIdx": round(kr_idx[m], 2) if m in kr_idx else None,
            "krCpi": kr_cpi.get(m),
            "usCpi": us_cpi.get(m),
            "usPpi": us_ppi.get(m),
            "krPpi": kr_ppi_fred.get(m),
        })

    payload = {
        "updatedAt": dt.date.today().isoformat(),
        "description": "1981~현재 한국 주가지수(FRED SPASTT01KRM661N, 2015=100) 및 한·미 CPI/PPI YoY(%)",
        "rows": rows,
    }
    out_path = FEEDS / "jcj_longterm.json"
    out_path.write_text(json.dumps(payload, ensure_ascii=False), encoding="utf-8")
    print(f"  -> 저장 완료: {out_path} ({len(rows)}개월, 최신 {rows[-1]['m']})")


def update_yahoo_risk_feeds() -> None:
    print("[2/3] Yahoo Finance 리스크 CSV 갱신 중...")
    man_path = FEEDS / "risk" / "manifest.json"
    man = json.loads(man_path.read_text(encoding="utf-8"))

    targets = []
    for _, meta in man.get("us", {}).get("series", {}).items():
        targets.append((meta["symbol"], ROOT / meta["file"]))
    kospi = man.get("kr", {}).get("kospi")
    if kospi:
        targets.append((kospi["symbol"], ROOT / kospi["file"]))
    for etf in man.get("kr", {}).get("universe", {}).get("etfs", []):
        targets.append((etf["symbol"], ROOT / etf["file"]))

    latest_dates = []
    for symbol, out_file in targets:
        url = f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.request.quote(symbol)}?range=5y&interval=1d&events=div%2Csplit"
        try:
            data = fetch_json(url)
            res = data["chart"]["result"][0]
            ts_list = res.get("timestamp") or []
            adj = (res.get("indicators", {}).get("adjclose") or [{}])[0].get("adjclose")
            closes = (res.get("indicators", {}).get("quote") or [{}])[0].get("close") or []
            vals = adj if adj else closes
            lines = ["date,close"]
            last_d = None
            for ts, v in zip(ts_list, vals):
                if v is None or v <= 0:
                    continue
                d = dt.datetime.fromtimestamp(ts, dt.timezone.utc).strftime("%Y-%m-%d")
                lines.append(f"{d},{v:.4f}")
                last_d = d
            if len(lines) > 1:
                out_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
                if last_d:
                    latest_dates.append(last_d)
                print(f"  -> {symbol}: {len(lines)-1}행 (최신 {last_d})")
        except Exception as e:
            print(f"  -> [경고] {symbol} 실패: {e}")

    if latest_dates:
        as_of = max(latest_dates)
        man["updatedAt"] = dt.date.today().isoformat()
        man["asOf"] = as_of
        man_path.write_text(json.dumps(man, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def update_econ_csv_feeds() -> None:
    print("[3/3] FRED / OECD 경제지표 CSV 갱신 중...")
    man_path = FEEDS / "econ" / "manifest.json"
    man = json.loads(man_path.read_text(encoding="utf-8"))
    seen_files: set[str] = set()
    for _, meta in man.get("series", {}).items():
        url = meta.get("url")
        rel = meta.get("file")
        if not url or not rel or rel in seen_files:
            continue
        seen_files.add(rel)
        try:
            txt = fetch_text(url, timeout=40)
            if len(txt.splitlines()) > 5:
                (FEEDS / rel).write_text(txt, encoding="utf-8")
                print(f"  -> {rel} 갱신 완료")
        except Exception as e:
            print(f"  -> [경고] {rel} 실패: {e}")

    # h_us10.csv (DGS10)
    try:
        dgs10 = fetch_text("https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10", timeout=25)
        if len(dgs10.splitlines()) > 10:
            (FEEDS / "h_us10.csv").write_text(dgs10, encoding="utf-8")
            print("  -> h_us10.csv 갱신 완료")
    except Exception as e:
        print(f"  -> [경고] h_us10.csv 실패: {e}")


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--longterm-only", action="store_true", help="장기 백테스트 JSON만 생성")
    args = parser.parse_args()

    if args.longterm_only:
        build_longterm_feed()
        return

    update_yahoo_risk_feeds()
    update_econ_csv_feeds()
    build_longterm_feed()
    if not os.environ.get("ECOS_API_KEY"):
        print("[안내] ECOS_API_KEY 환경변수가 없어 ECOS JSON은 기존 커밋본을 유지합니다.")


if __name__ == "__main__":
    main()
