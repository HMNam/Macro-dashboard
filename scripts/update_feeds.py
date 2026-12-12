#!/usr/bin/env python3
"""
매크로 대시보드 자동 데이터 수집 스크립트 (GitHub Actions / 로컬 공용)
- API 키 불필요: Yahoo Finance(리스크 CSV), FRED, OECD SDMX, 장기 백테스트 JSON
- 환경변수(GitHub Secrets) 설정 시 자동 갱신:
  * ECOS_API_KEY : 한국은행 ECOS 전체 시계열 (금리·물가·통화·재고/출하·BSI/CCSI·KB부동산)
  * KRX_API_KEY  : KRX100 PER/PBR/배당수익률 (접속 가능 시)
"""
import argparse
import csv
import datetime as dt
import io
import json
import os
import re
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
FEEDS = ROOT / "data" / "feeds"
UA = "Mozilla/5.0 (compatible; Google-Agent; +https://developers.google.com/crawling/docs/crawlers-fetchers/google-agent)"


def fetch_text(url: str, timeout: int = 25, headers: dict | None = None, retries: int = 3) -> str:
    hdrs = {"User-Agent": UA}
    if headers:
        hdrs.update(headers)
    last_err = None
    for attempt in range(retries):
        try:
            req = urllib.request.Request(url, headers=hdrs)
            with urllib.request.urlopen(req, timeout=timeout) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except Exception as e:
            last_err = e
            if attempt < retries - 1:
                time.sleep(1.5 * (attempt + 1))
    raise last_err


def fetch_json(url: str, timeout: int = 25, headers: dict | None = None) -> dict:
    return json.loads(fetch_text(url, timeout=timeout, headers=headers))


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


def safe_fred(series_id: str) -> dict[str, float]:
    try:
        return parse_fred_csv(fetch_text(f"https://fred.stlouisfed.org/graph/fredgraph.csv?id={series_id}", timeout=30))
    except Exception as e:
        print(f"  -> [경고] FRED {series_id} 실패: {e}")
        return {}


def build_longterm_feed() -> None:
    print("[1/4] 장기 백테스트 데이터 수집 중 (1980~현재 FRED + OECD)...")
    us_cpi = compute_yoy(safe_fred("CPIAUCSL"))
    us_ppi = compute_yoy(safe_fred("PPIACO"))
    kr_idx = safe_fred("SPASTT01KRM661N")
    kr_cpi_fred = compute_yoy(safe_fred("KORCPIALLMINMEI"))
    kr_ppi_fred = compute_yoy(safe_fred("KORPROINDMISMEI"))

    if not kr_idx and not us_cpi:
        print("  -> [안내] 장기 데이터 수집 결과 없음 — 기존 커밋본 유지")
        return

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
    if not months:
        return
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
    print("[2/4] Yahoo Finance 리스크 CSV 갱신 중...")
    man_path = FEEDS / "risk" / "manifest.json"
    if not man_path.exists():
        print("  -> [안내] risk/manifest.json 없음 — 건너뜀")
        return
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
        man["updatedAt"] = dt.date.today().isoformat()
        man["asOf"] = max(latest_dates)
        man_path.write_text(json.dumps(man, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def update_econ_csv_feeds() -> None:
    print("[3/4] FRED / OECD 경제지표 CSV 갱신 중...")
    man_path = FEEDS / "econ" / "manifest.json"
    if not man_path.exists():
        print("  -> [안내] econ/manifest.json 없음 — 건너뜀")
        return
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

    try:
        dgs10 = fetch_text("https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10", timeout=25)
        if len(dgs10.splitlines()) > 10:
            (FEEDS / "h_us10.csv").write_text(dgs10, encoding="utf-8")
            print("  -> h_us10.csv 갱신 완료")
    except Exception as e:
        print(f"  -> [경고] h_us10.csv 실패: {e}")


def update_ecos_feeds(api_key: str) -> None:
    print("[4/4] 한국은행 ECOS 자동 수집 실행 중...")
    ym_now = dt.date.today().strftime("%Y%m")

    def call_ecos(stat_code: str, start_ym: str, end_ym: str, items: list[str]) -> dict:
        item_path = "/".join(x for x in items if x)
        url = f"https://ecos.bok.or.kr/api/StatisticSearch/{api_key}/json/kr/1/1000/{stat_code}/M/{start_ym}/{end_ym}/{item_path}"
        return fetch_json(url, timeout=20)

    man_path = FEEDS / "ecos-manifest.json"
    if man_path.exists():
        man = json.loads(man_path.read_text(encoding="utf-8"))
        for s in man.get("series", []):
            wins = s.get("windows") or []
            if not wins:
                continue
            last_w = wins[-1]
            m = re.search(r"/M/(\d{6})/(\d{6})/(.+)$", last_w["url"])
            if not m:
                continue
            start_ym, _, tail = m.groups()
            url = f"https://ecos.bok.or.kr/api/StatisticSearch/{api_key}/json/kr/1/1000/{s['statCode']}/M/{start_ym}/{ym_now}/{tail}"
            try:
                data = fetch_json(url, timeout=20)
                if data.get("StatisticSearch", {}).get("row"):
                    (FEEDS / last_w["file"]).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
                    print(f"  -> ECOS {s['id']} ({last_w['file']}) 갱신 완료")
            except Exception as e:
                print(f"  -> [경고] ECOS {s['id']} 실패: {e}")

    extra_targets = [
        ("econ/inv_6.json", "901Y032", "202510", ["I11A", "6"]),
        ("econ/shp_6.json", "901Y032", "202510", ["I11A", "4"]),
        ("econ/ca_6.json",  "301Y013", "202510", ["000000"]),
        ("econ/bsi_6.json", "512Y013", "202510", ["99988", "AA"]),
        ("econ/csi_6.json", "511Y002", "202510", ["FME", "99988"]),
        ("q_le7.json",      "901Y067", "202510", ["I16E"]),
        ("q_ce7.json",      "901Y067", "202510", ["I16D"]),
        ("pos/dep_6.json",  "121Y002", "202510", ["BEABAA2"]),
        ("pos/kb_s_seoul_3.json", "901Y062", "202510", ["P63ACA"]),
        ("pos/kb_s_all_3.json",   "901Y062", "202510", ["P63AC"]),
        ("pos/kb_j_seoul_3.json", "901Y063", "202510", ["P64ACA"]),
        ("pos/kb_j_all_3.json",   "901Y063", "202510", ["P64AC"]),
    ]
    for rel, stat, start_ym, items in extra_targets:
        try:
            data = call_ecos(stat, start_ym, ym_now, items)
            if data.get("StatisticSearch", {}).get("row"):
                (FEEDS / rel).write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
                print(f"  -> ECOS {rel} 갱신 완료")
        except Exception as e:
            print(f"  -> [경고] ECOS {rel} 실패: {e}")


def update_krx_per(api_key: str) -> None:
    print("[선택] KRX100 PER 갱신 시도 중...")
    per_path = FEEDS / "pos" / "krx100_per.json"
    if not per_path.exists():
        return
    # KRX 정보데이터시스템 지수 PER/PBR/배당수익률 JSON (MDCSTAT00701)
    for delta in range(0, 5):
        d_obj = dt.date.today() - dt.timedelta(days=delta)
        d_str = d_obj.strftime("%Y%m%d")
        d_iso = d_obj.strftime("%Y-%m-%d")
        try:
            body = urllib.parse.urlencode({
                "bld": "dbms/MDC/STAT/standard/MDCSTAT00701",
                "locale": "ko_KR",
                "idxIndMidclssCd": "01",
                "trdDd": d_str,
                "share": "1",
                "money": "1",
                "csvxls_isNo": "false",
            }).encode("utf-8")
            req = urllib.request.Request(
                "https://data.krx.co.kr/comm/bldAttendant/getJsonData.cmd",
                data=body,
                headers={
                    "User-Agent": UA,
                    "Referer": "https://data.krx.co.kr/contents/MDC/MDI/mdiLoader/index.cmd?menuId=MDC0201010106",
                    "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                },
            )
            with urllib.request.urlopen(req, timeout=10) as resp:
                data = json.loads(resp.read().decode("utf-8", errors="replace"))
            rows = data.get("output") or []
            hit = next((x for x in rows if "KRX 100" in str(x.get("IDX_NM", ""))), None)
            if hit and hit.get("PER"):
                per_v = float(str(hit["PER"]).replace(",", ""))
                pbr_v = float(str(hit.get("PBR") or 0).replace(",", ""))
                dy_v = float(str(hit.get("DVD_YLD") or 0).replace(",", ""))
                cur = json.loads(per_path.read_text(encoding="utf-8"))
                existing = {r["date"]: r for r in cur.get("rows", []) if r.get("date")}
                existing[d_iso] = {"date": d_iso, "per": per_v, "pbr": pbr_v, "dy": dy_v}
                cur["rows"] = [existing[k] for k in sorted(existing.keys())[-30:]]
                cur["updatedAt"] = dt.date.today().isoformat()
                per_path.write_text(json.dumps(cur, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
                print(f"  -> KRX 100 PER 갱신 완료 ({d_iso}: PER={per_v})")
                return
        except Exception:
            continue
    print("  -> [안내] KRX 정보데이터시스템 접근 제한으로 기존 파일을 유지합니다.")



def update_naver_foreign_flow() -> None:
    print("[추가] 네이버 증권 코스피 일별 외국인 순매수 갱신 중...")
    out_path = FEEDS / "jcj_foreign_daily.json"
    url = "https://m.stock.naver.com/api/index/KOSPI/trend"
    data = fetch_json(url, timeout=15)
    biz = str(data.get("bizdate") or "").strip()
    if len(biz) != 8 or not biz.isdigit():
        print("  -> [경고] 네이버 응답 날짜 형식 오류:", biz)
        return
    d_iso = f"{biz[:4]}-{biz[4:6]}-{biz[6:8]}"
    def pnum(v):
        return int(str(v or "0").replace(",", "").replace("+", "").strip() or "0")
    row = {
        "date": d_iso,
        "foreign": pnum(data.get("foreignValue")),
        "personal": pnum(data.get("personalValue")),
        "institutional": pnum(data.get("institutionalValue")),
    }
    cur = {"updatedAt": dt.date.today().isoformat(), "unit": "억원", "source": "네이버 증권 KOSPI 투자자별 매매동향", "rows": []}
    if out_path.exists():
        try:
            cur = json.loads(out_path.read_text(encoding="utf-8"))
        except Exception:
            pass
    by_date = {r["date"]: r for r in cur.get("rows", []) if r.get("date")}
    by_date[d_iso] = row
    cur["rows"] = [by_date[k] for k in sorted(by_date.keys())[-60:]]
    cur["updatedAt"] = dt.date.today().isoformat()
    out_path.write_text(json.dumps(cur, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"  -> 코스피 외국인({d_iso}): {row['foreign']:+,}억원")

def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--longterm-only", action="store_true", help="장기 백테스트 JSON만 생성")
    args = parser.parse_args()

    if args.longterm_only:
        build_longterm_feed()
        return

    for fn in (update_yahoo_risk_feeds, update_econ_csv_feeds, build_longterm_feed, update_naver_foreign_flow):
        try:
            fn()
        except Exception as e:
            print(f"[경고] {fn.__name__} 예외 무시하고 계속 진행: {e}")

    ecos_key = os.environ.get("ECOS_API_KEY", "").strip()
    if ecos_key:
        try:
            update_ecos_feeds(ecos_key)
        except Exception as e:
            print(f"[경고] update_ecos_feeds 예외: {e}")
    else:
        print("[안내] ECOS_API_KEY 미설정 — ECOS JSON은 기존 커밋본을 유지합니다.")

    krx_key = os.environ.get("KRX_API_KEY", "").strip()
    try:
        update_krx_per(krx_key)
    except Exception as e:
        print(f"[경고] update_krx_per 예외: {e}")


if __name__ == "__main__":
    main()
