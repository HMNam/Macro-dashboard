/* =========================================================
   정채진 멘토 매크로·사이클 신호등 엔진 (순수 함수)
   ---------------------------------------------------------
   1) 과열 트리거: KOSPI 1년(252거래일) 저점 대비 상승률 (50%/100%)
   2) 김영익 모델: OECD 경기선행지수(100~102 정점 꺾임) + 수출 YoY + 버핏 지수
   3) 이은택 모델: CPI YoY ≥ 3.0% AND 재고율(재고÷출하) 상승 중첩 경보
   4) 외국인 수급: 자금순환 비거주자 주식·펀드 순취득/순처분 방향
   ========================================================= */
(function (global) {
  'use strict';

  function last(arr) { return arr && arr.length ? arr[arr.length - 1] : null; }
  function atBack(arr, idx) { return arr && arr.length > idx ? arr[arr.length - 1 - idx] : null; }

  function yoySeries(pts) {
    if (!pts || pts.length < 13) return [];
    var byT = {};
    pts.forEach(function (p) { byT[p.t] = p.v; });
    var out = [];
    pts.forEach(function (p) {
      if (!/^\d{6}$/.test(p.t)) return;
      var prevT = (Number(p.t.slice(0, 4)) - 1) + p.t.slice(4, 6);
      var pv = byT[prevT];
      if (pv !== undefined && pv > 0) {
        out.push({ t: p.t, v: ((p.v / pv) - 1) * 100 });
      }
    });
    return out;
  }

  /* 1. 과열 트리거 (KOSPI 252거래일 저점 대비 & 1년 전 대비) */
  function evalOverheat(kospiSeries) {
    if (!kospiSeries || kospiSeries.length < 20) {
      return {
        status: 'na', label: '자료 부족', tone: 'gray',
        fromLowPct: null, yoyPct: null, latest: null, low252: null,
        summary: 'KOSPI 일별 시계열이 연결되지 않았습니다.'
      };
    }
    var win = kospiSeries.slice(-252);
    var cur = win[win.length - 1];
    var prev1y = win[0];
    var low = win[0];
    var high = win[0];
    for (var i = 1; i < win.length; i++) {
      if (win[i].close < low.close) low = win[i];
      if (win[i].close > high.close) high = win[i];
    }
    var fromLow = low.close > 0 ? ((cur.close / low.close) - 1) * 100 : null;
    var yoy = prev1y.close > 0 ? ((cur.close / prev1y.close) - 1) * 100 : null;

    var status = 'ok', label = '평상시 · 바텀업 집중', tone = 'teal';
    if (fromLow !== null && fromLow >= 100) {
      status = 'alert'; label = '과열 · 매크로 적극 가동'; tone = 'red';
    } else if (fromLow !== null && fromLow >= 50) {
      status = 'warn'; label = '경계 · 상승폭 확대'; tone = 'amber';
    }

    var msg = '최근 1년 저점(' + low.date + ', ' + low.close.toFixed(0) + ') 대비 ' +
      (fromLow >= 0 ? '+' : '') + fromLow.toFixed(1) + '% · 1년 전 대비 ' +
      (yoy >= 0 ? '+' : '') + yoy.toFixed(1) + '%.';
    if (status === 'ok') msg += ' 단기 100% 급등 과열 구간이 아니므로 개별 기업 펀더멘털에 집중하는 구간입니다.';
    else if (status === 'warn') msg += ' 저점 대비 50% 이상 상승해 매크로·수급 시그널을 병행 점검할 시점입니다.';
    else msg += ' 1년 내 100% 급등 과열권으로 하방 방어·현금 비중 조절을 적극 가동합니다.';

    return {
      status: status, label: label, tone: tone,
      fromLowPct: fromLow, yoyPct: yoy,
      latest: cur, low252: low, high252: high,
      summary: msg
    };
  }

  /* 2. 김영익 교수 모델 (OECD CLI + 수출 YoY + 버핏 지수) */
  function evalKimModel(econSeries, buffettPct) {
    var cli = (econSeries && econSeries.cliKOR) || [];
    var ex = (econSeries && econSeries.exports) || [];
    var exYoy = yoySeries(ex);

    var c0 = last(cli), c1 = atBack(cli, 1), c3 = atBack(cli, 3);
    var e0 = last(exYoy), e3 = atBack(exYoy, 3);

    var cliTurningDown = false;
    var cliState = '미연결';
    if (c0 && c1) {
      var maxRecent = Math.max(c0.v, c1.v, c3 ? c3.v : c1.v);
      cliTurningDown = (c0.v < c1.v) || (c3 && c0.v < c3.v && c0.v <= 102);
      if (c0.v >= 100 && cliTurningDown) cliState = '정점(100~102) 부근 꺾임';
      else if (c0.v >= 100) cliState = '100 상회 · 확장';
      else if (c0.v < 100 && c0.v >= c1.v) cliState = '100 하회 · 반등 시도';
      else cliState = '100 하회 · 둔화';
    }

    var exSlowing = false;
    if (e0 && e3) {
      exSlowing = e0.v < 0 || (e0.v < e3.v - 3);
    }

    var bufVal = (buffettPct !== null && buffettPct !== undefined && isFinite(Number(buffettPct)) && Number(buffettPct) > 0)
      ? Number(buffettPct) : null;
    var bufHigh = bufVal !== null && bufVal >= 110;

    var flags = 0;
    if (cliTurningDown) flags++;
    if (exSlowing) flags++;
    if (bufHigh) flags++;

    var status = 'ok', label = '매도 시그널 없음', tone = 'teal';
    if (!c0 && !e0) {
      status = 'na'; label = '자료 부족'; tone = 'gray';
    } else if (flags >= 2) {
      status = 'alert'; label = '고점 경계 (' + flags + '개 충족)'; tone = 'red';
    } else if (flags === 1) {
      status = 'warn'; label = '주의 (' + flags + '개 충족)'; tone = 'amber';
    }

    return {
      status: status, label: label, tone: tone,
      cli: c0 ? { t: c0.t, v: c0.v, prev: c1 ? c1.v : null, state: cliState, turningDown: cliTurningDown } : null,
      exportsYoy: e0 ? { t: e0.t, v: e0.v, prev3: e3 ? e3.v : null, slowing: exSlowing } : null,
      buffett: bufVal,
      buffettHigh: bufHigh,
      flags: flags
    };
  }

  /* 3. 이은택 애널리스트 모델 (CPI YoY ≥ 3% AND 재고율 상승) */
  function evalLeeModel(econSeries) {
    var cpi = (econSeries && econSeries.cpiYoY) || [];
    var inv = (econSeries && econSeries.inv) || [];
    var shp = (econSeries && econSeries.shp) || [];

    var c0 = last(cpi);
    var cpiOver3 = c0 ? c0.v >= 3.0 : false;

    // 재고율 = 재고 / 출하 * 100
    var shpMap = {};
    shp.forEach(function (p) { shpMap[p.t] = p.v; });
    var ratio = [];
    inv.forEach(function (p) {
      var sv = shpMap[p.t];
      if (sv && sv > 0) ratio.push({ t: p.t, v: (p.v / sv) * 100 });
    });

    var r0 = last(ratio), r3 = atBack(ratio, 3);
    var invYoy = last(yoySeries(inv));
    var shpYoy = last(yoySeries(shp));
    var invRising = false;
    if (r0 && r3) {
      invRising = (r0.v > r3.v + 0.5) || (invYoy && shpYoy && invYoy.v > shpYoy.v + 1.0);
    }

    var status = 'ok', label = '안정 (중첩 없음)', tone = 'teal';
    if (!c0 && !r0) {
      status = 'na'; label = '자료 부족'; tone = 'gray';
    } else if (cpiOver3 && invRising) {
      status = 'alert'; label = '경고 ON (물가 3%↑ + 재고↑)'; tone = 'red';
    } else if (cpiOver3 || invRising) {
      status = 'warn'; label = cpiOver3 ? '주의 (물가 3%↑)' : '주의 (재고율 상승)'; tone = 'amber';
    }

    return {
      status: status, label: label, tone: tone,
      cpi: c0 ? { t: c0.t, v: c0.v, over3: cpiOver3 } : null,
      invRatio: r0 ? { t: r0.t, v: r0.v, prev3: r3 ? r3.v : null, rising: invRising } : null,
      invYoy: invYoy ? invYoy.v : null,
      shpYoy: shpYoy ? shpYoy.v : null,
      overlap: cpiOver3 && invRising
    };
  }

  /* 4. 외국인 수급 (일별 코스피 외국인 순매수 우선, 없으면 분기 자금순환) */
  function evalForeignFlow(releases, dailyForeign) {
    var dRows = dailyForeign && dailyForeign.rows ? dailyForeign.rows : null;
    if (dRows && dRows.length) {
      var sorted = dRows.slice().sort(function (a, b) { return a.date < b.date ? -1 : 1; });
      var cur = sorted[sorted.length - 1];
      var last5 = sorted.slice(-5);
      var last20 = sorted.slice(-20);
      var sum5 = last5.reduce(function (s, r) { return s + (Number(r.foreign) || 0); }, 0);
      var sum20 = last20.reduce(function (s, r) { return s + (Number(r.foreign) || 0); }, 0);
      var streakSell = 0;
      for (var i = sorted.length - 1; i >= 0; i--) {
        if ((Number(sorted[i].foreign) || 0) < 0) streakSell++;
        else break;
      }

      var status = 'ok', label = '외국인 순매수(일별)', tone = 'teal';
      if ((last20.length >= 5 && sum20 < 0 && sum5 < 0) || streakSell >= 5) {
        status = 'alert'; label = '외국인 지속 순매도'; tone = 'red';
      } else if (sum5 < 0 || cur.foreign < 0) {
        status = 'warn'; label = '외국인 순매도 주의'; tone = 'amber';
      }
      return {
        mode: 'daily',
        status: status, label: label, tone: tone,
        dailyLatest: cur,
        sum5: sum5,
        sum20: sum20,
        daysCount: sorted.length,
        streakSell: streakSell,
        latest: null, prev: null
      };
    }

    var bok = releases && releases.bok;
    var rows = bok && bok.quarters ? bok.quarters : null;
    if (!rows || !rows.length) {
      return { mode: 'none', status: 'na', label: '수급 자료 대기', tone: 'gray', latest: null, prev: null };
    }
    var q0 = rows[rows.length - 1];
    var q1 = rows.length > 1 ? rows[rows.length - 2] : null;
    var f0 = q0 && q0.row ? q0.row.equity : null;
    var f1 = q1 && q1.row ? q1.row.equity : null;

    var status2 = 'ok', label2 = '외국인 순매수(분기)', tone2 = 'teal';
    if (f0 === null || f0 === undefined) {
      status2 = 'na'; label2 = '자료 없음'; tone2 = 'gray';
    } else if (f0 < 0 && f1 !== null && f1 < 0) {
      status2 = 'alert'; label2 = '외국인 연속 순매도(분기)'; tone2 = 'red';
    } else if (f0 < 0) {
      status2 = 'warn'; label2 = '외국인 순매도 전환(분기)'; tone2 = 'amber';
    }
    return {
      mode: 'quarterly',
      status: status2, label: label2, tone: tone2,
      latest: q0 ? { q: q0.quarter, v: f0 } : null,
      prev: q1 ? { q: q1.quarter, v: f1 } : null
    };
  }

  /* 종합 판정 */
  function evaluateAll(opts) {
    var o = opts || {};
    var overheat = evalOverheat(o.kospiSeries);
    var kim = evalKimModel(o.econSeries, o.buffettPct);
    var lee = evalLeeModel(o.econSeries);
    var foreign = evalForeignFlow(o.releases, o.dailyForeign);

    var warnCount = 0;
    [overheat, kim, lee, foreign].forEach(function (x) {
      if (x.status === 'alert' || x.status === 'warn') warnCount++;
    });

    var stance = '평상시 · 바텀업 집중';
    var stanceTone = 'teal';
    var action = '매크로 과열 및 중첩 경고가 적어 개별 기업 실적·밸류에이션에 집중하는 구간입니다.';

    if (warnCount >= 3 || (overheat.status === 'alert' && warnCount >= 2)) {
      stance = '적극 방어 · 오른쪽 어깨 현금화';
      stanceTone = 'red';
      action = '다수 경계 시그널 점등: 반등 구간에서 현금 비중 확대 및 신규 매수 허들 2배 상향(매수 잠금).';
    } else if (warnCount >= 2 || lee.overlap || kim.status === 'alert') {
      stance = '경계 태세 · 10~20% 선제 매도 검토';
      stanceTone = 'amber';
      action = '경고등 2개 이상(또는 핵심 모델 경보): 고점 맞추기 대신 보유 물량 10~20% 선제 현금화 검토.';
    }

    return {
      overheat: overheat,
      kim: kim,
      lee: lee,
      foreign: foreign,
      warnCount: warnCount,
      stance: stance,
      stanceTone: stanceTone,
      action: action
    };
  }

  global.MMJcjSignals = {
    evalOverheat: evalOverheat,
    evalKimModel: evalKimModel,
    evalLeeModel: evalLeeModel,
    evalForeignFlow: evalForeignFlow,
    evaluateAll: evaluateAll
  };
})(window);
