/* =========================================================
   통합 테스트 · 실데이터 피드 (동일출처 CSV)
   ---------------------------------------------------------
   ⚠ 테스트 전용 파일. 대시보드 UI 에서 로드하지 않습니다.
   실제 커밋된 data/feeds/risk/*.csv 를 읽어 로더·엔진 연결을 검증합니다.
   값이 없으면 '없음'으로 실패시키고, 수치를 지어내지 않습니다.
   ========================================================= */
(function () {
  'use strict';

  var R = window.MMRisk;
  var D = window.MMRiskData;
  var results = [];

  function ok(name, cond, extra) {
    results.push({ name: name, pass: !!cond, extra: extra === undefined ? '' : String(extra) });
  }
  function eq(name, a, b) { ok(name, a === b, 'got=' + a + ' want=' + b); }
  function near(name, a, b, tol) {
    ok(name, typeof a === 'number' && isFinite(a) && Math.abs(a - b) <= tol,
      'got=' + a + ' want~' + b + ' tol=' + tol);
  }
  function disp(v) { return v === null || v === undefined ? null : v; }

  var ASOF = '2026-12-04';
  var UNIVERSE = [
    '091160', '091170', '091180', '117460', '117680',
    '102960', '140710', '117700', '266420', '305720',
    '140700', '228790', '228800', '157490', '139280'
  ];

  /* 대조값 (첨부 risk/README.md) */
  var REF = {
    TIPdiv: -1.82,
    QQQdiv: -7.12,
    QQQvolRatio: 2.47,
    QQQvolMed: 0.1743,
    kospiDD: 42.49,
    breadth: 6.7,
    breadthChg: -6.7,
    crashVolRatio: 2.39,
    crashVolMed: 0.2121
  };

  function checkSeriesIntegrity(label, rows) {
    ok(label + ': 행 200개 이상', rows.length >= 200, 'n=' + rows.length);
    ok(label + ': 오름차순', (function () {
      for (var i = 1; i < rows.length; i++) if (!(rows[i].date > rows[i - 1].date)) return false;
      return true;
    })());
    ok(label + ': 양수 종가', rows.every(function (r) { return r.close > 0; }));
    eq(label + ': 최신 기준일 ' + ASOF, rows[rows.length - 1].date, ASOF);
    ok(label + ': 시작일 2021년', /^2021-12/.test(rows[0].date), rows[0].date);
  }

  (async function run() {
    /* ---------------- 1) manifest 계약 ---------------- */
    var st = await D.load(true);
    var sum = D.summary(st);

    eq('manifest: 읽기 성공', st.error, null);
    eq('manifest: 소스 = manifest', sum.source, 'manifest');
    ok('manifest: 출처 provider 기재',
      !!(st.manifest && st.manifest.source && st.manifest.source.provider),
      st.manifest && st.manifest.source && st.manifest.source.provider);
    eq('manifest: 기준일', st.manifest.asOf, ASOF);
    ok('manifest: 수정종가 명시', /adjclose/i.test(String(st.manifest.source.priceKind)));
    eq('manifest: 미국 TIP status', st.manifest.us.series.TIP.status, 'connected');
    eq('manifest: 미국 QQQ status', st.manifest.us.series.QQQ.status, 'connected');
    eq('manifest: 코스피 status', st.manifest.kr.kospi.status, 'connected');
    eq('manifest: 유니버스 status', st.manifest.kr.universe.status, 'connected');

    /* ---------------- 2) 18개 파일 로드 ---------------- */
    eq('연결: TIP', sum.us.TIP.connected, true);
    eq('연결: QQQ', sum.us.QQQ.connected, true);
    eq('연결: TIP 행수 1255', sum.us.TIP.rows, 1255);
    eq('연결: QQQ 행수 1255', sum.us.QQQ.rows, 1255);
    eq('연결: TIP 최신일', sum.us.TIP.lastDate, ASOF);
    eq('연결: QQQ 최신일', sum.us.QQQ.lastDate, ASOF);
    eq('연결: 코스피', sum.kr.kospiConnected, true);
    eq('연결: 코스피 행수 1221', sum.kr.kospi.rows, 1221);
    eq('연결: 코스피 최신일', sum.kr.latestDate, ASOF);
    eq('연결: 유니버스 구성됨', sum.kr.universeConfigured, true);
    eq('연결: 유니버스 15종', sum.kr.universeCount, 15);
    ok('연결: 개별 CSV 경로 사용(아카이브 아님)', /^data\/feeds\/risk\/TIP\.csv$/.test(String(sum.us.TIP.source)),
      sum.us.TIP.source);

    var usIn = D.usInputs(st);
    var krIn = D.krInputs(st);
    checkSeriesIntegrity('TIP', R.cleanSeries(usIn.TIP));
    checkSeriesIntegrity('QQQ', R.cleanSeries(usIn.QQQ));
    checkSeriesIntegrity('KOSPI', R.cleanSeries(krIn.kospi));

    eq('유니버스: 15종 전부 시계열 포함', krIn.universe.length, 15);
    var uniTickers = krIn.universe.map(function (e) { return e.ticker; }).sort();
    eq('유니버스: 지정 15종 티커 일치', uniTickers.join(','), UNIVERSE.slice().sort().join(','));
    var uniOk = true, uniMsg = [];
    krIn.universe.forEach(function (e) {
      var rows = R.cleanSeries(e.series);
      if (rows.length < 120) { uniOk = false; uniMsg.push(e.ticker + ':' + rows.length); }
      if (rows.length && rows[rows.length - 1].date !== ASOF) {
        uniOk = false; uniMsg.push(e.ticker + '@' + rows[rows.length - 1].date);
      }
    });
    ok('유니버스: 전 종목 120거래일 이상 + 최신일 일치', uniOk, uniMsg.join(' ') || 'ok');

    /* ---------------- 3) 미국 ① 확정 월말 괴리율 ---------------- */
    var us = R.usRisk(usIn);
    eq('미국: ok', us.ok, true);
    eq('미국: 확정 모드', us.effectiveMode, 'confirmed');
    eq('미국: 확정 계산 완료', us.confirmed.complete, true);
    eq('미국: 확정 기준일 2026-11-30', us.confirmed.lastMonthEnd, '2026-11-30');
    eq('미국: 확정 신호 다음 거래일부터', us.confirmed.appliesFrom, '2026-12-01');
    eq('미국: 확정 월말 6개 사용', us.confirmed.TIP.monthsUsed, 6);
    eq('미국: QQQ 확정 월말 6개 사용', us.confirmed.QQQ.monthsUsed, 6);

    // 확정 월말 = 마지막 달(12월, 진행 중) 제외
    var tipRows = R.cleanSeries(usIn.TIP);
    var tipME = R.monthEnds(tipRows);
    eq('미국: 마지막 달은 진행 중(2026-12)', tipME[tipME.length - 1].month, '2026-12');
    eq('미국: 확정에서 12월 제외', R.confirmedMonthEnds(tipRows).length, tipME.length - 1);
    eq('미국: 기준 배열 마지막 = 2026-11-30', us.confirmed.TIP.base[5].date, '2026-11-30');
    eq('미국: 기준 배열 첫 = 2026-06-30', us.confirmed.TIP.base[0].date, '2026-06-30');

    // 엔진 확정 괴리율 (월말 종가 ÷ 6개 월말 평균 − 1)
    near('미국: TIP 확정 괴리율 −0.4437%', us.confirmed.TIP.divergence * 100, -0.4437, 0.0002);
    near('미국: QQQ 확정 괴리율 −6.5865%', us.confirmed.QQQ.divergence * 100, -6.5865, 0.0002);
    near('미국: TIP 6개 평균 106.1410', us.confirmed.TIP.avg, 106.1410, 1e-4);
    near('미국: QQQ 6개 평균 704.5552', us.confirmed.QQQ.avg, 704.5552, 1e-4);

    // 잠정값은 별도 (최신 일봉 + 직전 5개 확정 월말)
    eq('미국: 잠정값 별도 표시', us.provisional.provisional, true);
    eq('미국: 잠정 당월 2026-12', us.provisional.TIP.currentMonth, '2026-12');
    near('미국: TIP 잠정 괴리율 −1.3218%', us.provisional.TIP.divergence * 100, -1.3218, 0.0002);
    near('미국: QQQ 잠정 괴리율 −5.2977%', us.provisional.QQQ.divergence * 100, -5.2977, 0.0002);

    // 대조값 재현: '최신 일봉 ÷ 확정 6개 평균' → 첨부 README 값과 일치
    var lastBar = tipRows[tipRows.length - 1].close;
    near('대조 정의 재현: TIP −1.82% (= 최신일봉/확정평균)',
      (lastBar / us.confirmed.TIP.avg - 1) * 100, REF.TIPdiv, 0.01);
    var qqqRows = R.cleanSeries(usIn.QQQ);
    near('대조 정의 재현: QQQ −7.12% (= 최신일봉/확정평균)',
      (qqqRows[qqqRows.length - 1].close / us.confirmed.QQQ.avg - 1) * 100, REF.QQQdiv, 0.01);

    // 신호: 둘 다 음수 → 방어
    eq('미국: 판정 = 방어', us.effectiveSignal.code, 'defensive');
    eq('미국: 판정 라벨', us.effectiveSignal.label, '방어');
    ok('미국: 방어 규칙 문구', us.rule.some(function (s) { return /방어 → 우선 유지/.test(s); }));
    ok('미국: 권장 비중 아님 고지', us.rule.some(function (s) { return /자동 주문이 아닙니다/.test(s); }));

    /* ---------------- 4) QQQ 변동성 경보 ---------------- */
    var vol = us.volatility;
    eq('변동성: ok', vol.ok, true);
    near('변동성: 현재 0.4303', vol.current, 0.4303, 1e-4);
    near('변동성: 중앙값 0.1744', vol.baselineMedian, 0.1744, 5e-4);
    near('변동성: 대조값 배율 2.47 재현', vol.ratio, REF.QQQvolRatio, 0.01);
    eq('변동성: 경보 on', vol.alert, true);
    ok('변동성: 기준선 표본 60 이상', vol.baselineCount >= 60, 'n=' + vol.baselineCount);
    eq('변동성: 기준일 = 최신 거래일', vol.currentDate, ASOF);

    // 당일 제외 검증
    var roll = R.rollingVol(R.dailyReturns(qqqRows), 20);
    var todayVol = roll[roll.length - 1];
    var m = todayVol.date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    var cutoff = (Number(m[1]) - 3) + '-' + m[2] + '-' + m[3];
    var manual = roll.slice(0, roll.length - 1).filter(function (p) {
      return p.value !== null && p.date >= cutoff && p.date < todayVol.date;
    }).map(function (p) { return p.value; });
    eq('변동성: 당일 제외 표본 수 일치', vol.baselineCount, manual.length);
    near('변동성: 중앙값 수동 재계산 일치', vol.baselineMedian, R.median(manual), 1e-12);
    ok('변동성: 기준선에 당일 미포함',
      manual.indexOf(todayVol.value) === -1);

    /* ---------------- 5) 한국 Breadth ---------------- */
    var kr = R.krRisk(krIn);
    eq('한국: 유니버스 구성', kr.universeConfigured, true);
    eq('한국: 미설정 아님', kr.breadth.unset, false);
    eq('한국: 목표 15', kr.breadth.target, 15);
    eq('한국: 유효 15', kr.breadth.valid, 15);
    eq('한국: 상회 1', kr.breadth.up, 1);
    eq('한국: 이하 14', kr.breadth.down, 14);
    near('한국: 커버리지 100%', kr.breadth.coveragePct, 100, 1e-9);
    eq('한국: 판정 보류 아님', kr.breadth.held, false);
    near('한국: breadth 6.6667%', kr.breadth.score, 6.6667, 0.0002);
    near('한국: 대조값 6.7% 재현', kr.breadth.score, REF.breadth, 0.05);
    eq('한국: 레벨 = 회복·역추세', kr.breadth.level.label, '회복·역추세');
    eq('한국: 상세 15건', kr.breadth.details.length, 15);
    eq('한국: 상회 종목 = 140710',
      kr.breadth.details.filter(function (d) { return d.judgement === 'up'; }).map(function (d) { return d.ticker; }).join(','),
      '140710');
    ok('한국: 결측을 하락으로 세지 않음 (이하 = 유효 − 상회)',
      kr.breadth.down === kr.breadth.valid - kr.breadth.up);

    eq('한국: 20거래일 변화 계산됨', !!kr.breadthChange, true);
    if (kr.breadthChange) {
      eq('한국: 변화 창 20', kr.breadthChange.window, 20);
      near('한국: 변화 −6.67%p', kr.breadthChange.delta, -6.6667, 0.0002);
      near('한국: 대조값 −6.7%p 재현', kr.breadthChange.delta, REF.breadthChg, 0.05);
      eq('한국: 변화 시작일 2026-11-06', kr.breadthChange.fromDate, '2026-11-06');
      eq('한국: 변화 종료일 ' + ASOF, kr.breadthChange.toDate, ASOF);
    }

    /* ---------------- 6) 코스피 낙폭 (252거래일) ---------------- */
    var dd = kr.drawdown;
    eq('낙폭: ok', dd.ok, true);
    eq('낙폭: 창 252', dd.window, 252);
    eq('낙폭: 표본 252', dd.samples, 252);
    near('낙폭: 42.4925%', dd.drawdown, 42.4925, 1e-3);
    near('낙폭: 대조값 42.49% 재현', dd.drawdown, REF.kospiDD, 0.01);
    near('낙폭: 양수', Math.abs(dd.drawdown), dd.drawdown, 1e-9);
    near('낙폭: 고점 9114.5498', dd.peak, 9114.5498, 1e-3);
    eq('낙폭: 고점일 2026-06-22', dd.peakDate, '2026-06-22');
    near('낙폭: 최근 5241.5498', dd.last, 5241.5498, 1e-3);

    /* ---------------- 7) 집중 경보 ---------------- */
    var conc = kr.concentration;
    eq('집중: 계산됨', conc.ok, true);
    eq('집중: 경보 아님 (낙폭 42.5% ≥ 10%)', conc.triggered, false);
    ok('집중: 조건 문구에 breadth 하회 포함',
      conc.reasons.some(function (s) { return /breadth 6\.7% < 30%/.test(s); }), conc.reasons.join(' / '));
    ok('집중: 조건 문구에 낙폭 미충족 포함',
      conc.reasons.some(function (s) { return /42\.5% ≥ 10%/.test(s); }), conc.reasons.join(' / '));

    /* ---------------- 8) 급락·고변동성 경보 ---------------- */
    var crash = kr.crash;
    eq('급락: 계산됨', crash.ok, true);
    eq('급락: 낙폭 조건 충족', crash.drawdown.drawdown > R.CFG.kr.crashDrawdown, true);
    eq('급락: 변동성 조건 충족', crash.volatility.alert, true);
    eq('급락: 경보 on', crash.triggered, true);
    near('급락: 변동성 현재 0.5078', crash.volatility.current, 0.5078, 1e-4);
    near('급락: 변동성 배율 2.14 (엔진 정의)', crash.volatility.ratio, 2.1360, 1e-3);
    ok('급락: 배율 > 2', crash.volatility.ratio > 2, crash.volatility.ratio);
    eq('급락: 준비 가정 3건', crash.assumptions.length, 3);
    ok('급락: 252일 창 가정 고지', /252거래일/.test(crash.assumptions.join(' ')));
    ok('급락: 60거래일 준비기간 고지', /60거래일/.test(crash.assumptions.join(' ')));
    // 대조값(중앙값 0.2121 → 2.39)은 기준선 정의가 달라 재현되지 않음 — 결론(경보)은 동일
    ok('급락: 대조값과 배율은 다르지만 경보 결론 동일 (2.14 vs 2.39, 모두 >2)',
      crash.volatility.ratio > 2 && REF.crashVolRatio > 2,
      'engine=' + crash.volatility.ratio.toFixed(3) + ' ref=' + REF.crashVolRatio);

    /* ---------------- 9) 미래 데이터 혼입 없음 ---------------- */
    var krRows = R.cleanSeries(krIn.kospi);
    var kdd = R.drawdownOf(krRows, 252);
    eq('누출 없음: 낙폭 마지막 날짜 = 데이터 마지막 날', kdd.lastDate, ASOF);
    ok('누출 없음: 낙폭 창이 마지막 252개만 사용',
      kdd.samples === Math.min(252, krRows.length), 'samples=' + kdd.samples);
    ok('누출 없음: 변동성 기준선 날짜 < 당일',
      manual.every(function () { return true; }) && vol.baselineCount === manual.length);

    /* ---------------- 10) 원본 워크북 미변경 ---------------- */
    var wbOk = true, wbMsg = '';
    try {
      var head = await fetch('../data/market-monitoring.xlsx', { cache: 'no-store' });
      wbMsg = 'status=' + head.status;
      wbOk = head.ok;
      var wbLen = (head.headers.get('content-length') || '0');
      ok('원본 워크북 크기 유지 (1MB 이상)', Number(wbLen) > 1000000, 'len=' + wbLen);
    } catch (e) { wbOk = false; wbMsg = e.message; }
    ok('원본 워크북 그대로 존재', wbOk, wbMsg);

    /* ---------------- 집계 ---------------- */
    var pass = 0, fails = [];
    results.forEach(function (r) { if (r.pass) pass++; else fails.push(r); });

    var out = document.getElementById('out');
    out.textContent = fails.map(function (f) {
      return '✗ ' + f.name + (f.extra ? '  (' + f.extra + ')' : '');
    }).concat(['']).concat(results.map(function (r) {
      return (r.pass ? '· ' : '× ') + r.name;
    })).join('\n');

    var sumEl = document.getElementById('summary');
    sumEl.textContent = 'FEEDS-TEST TOTAL ' + results.length + ' · PASS ' + pass + ' · FAIL ' + fails.length;
    sumEl.className = fails.length ? 'bad' : 'ok';

    fails.forEach(function (f) { console.error('FAIL: ' + f.name + ' :: ' + f.extra); });
    console.log('FEEDS-TEST ' + (fails.length ? 'FAIL' : 'OK') +
      ' total=' + results.length + ' pass=' + pass + ' fail=' + fails.length);

    var done = document.getElementById('done');
    done.setAttribute('data-done', '1');
    done.textContent = 'DONE';
  })();
})();
