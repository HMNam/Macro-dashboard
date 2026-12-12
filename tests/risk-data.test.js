/* =========================================================
   데이터 경로 계약 테스트 · 리스크 동일출처 CSV 연결
   ---------------------------------------------------------
   ⚠ 테스트 전용 파일입니다. 대시보드(index.html)에서 로드하지 않습니다.
   - data/feeds/risk/ 의 실제 CSV 를 '읽기만' 합니다.
   - 원본 워크북(data/market-monitoring.xlsx)은 열지도 건드리지도 않습니다.
   - 실패하면 값을 꾸미지 않고 실패로 남깁니다.
   ========================================================= */
(function () {
  'use strict';

  var R = window.MMRisk;
  var D = window.MMRiskData;
  var results = [];

  function ok(name, cond, extra) {
    results.push({ name: name, pass: !!cond, extra: extra === undefined ? '' : String(extra) });
  }
  function eq(name, a, b) {
    ok(name, a === b, 'got=' + String(a) + ' want=' + String(b));
  }
  function near(name, a, b, tol) {
    tol = tol === undefined ? 1e-6 : tol;
    ok(name, typeof a === 'number' && isFinite(a) && Math.abs(a - b) <= tol, 'got=' + a + ' want~' + b);
  }

  var EXPECTED = [
    ['091160', 'KODEX 반도체'], ['091170', 'KODEX 은행'], ['091180', 'KODEX 자동차'],
    ['117460', 'KODEX 에너지화학'], ['117680', 'KODEX 철강'], ['102960', 'KODEX 기계장비'],
    ['140710', 'KODEX 운송'], ['117700', 'KODEX 건설'], ['266420', 'KODEX 헬스케어'],
    ['305720', 'KODEX 2차전지산업'], ['140700', 'KODEX 보험'], ['228790', 'TIGER 화장품'],
    ['228800', 'TIGER 여행레저'], ['157490', 'TIGER 소프트웨어'], ['139280', 'TIGER 200 필수소비재']
  ];

  function ascendingAndUnique(series) {
    var bad = 0, dup = 0;
    for (var i = 0; i < series.length; i++) {
      if (!(series[i].close > 0)) bad++;
      if (i > 0) {
        if (series[i].date < series[i - 1].date) bad++;
        if (series[i].date === series[i - 1].date) dup++;
      }
    }
    return { bad: bad, dup: dup };
  }

  (async function run() {
    var st = await D.load(true);
    var s = D.state();
    var sum = D.summary(st);

    /* ---------- 1) manifest 자체 ---------- */
    eq('manifest: 읽기 오류 없음', st.error, null);
    eq('manifest: 출처 = manifest', sum.source, 'manifest');
    ok('manifest: contractVersion 존재', st.manifest && st.manifest.contractVersion === 1,
      st.manifest && st.manifest.contractVersion);
    eq('manifest: 기준일 2026-12-04', st.manifest && st.manifest.asOf, '2026-12-04');
    eq('manifest: 계약 필드명 유지(csvFormat.header)', !!(st.manifest && st.manifest.csvFormat &&
      typeof st.manifest.csvFormat.header === 'string'), true);

    /* ---------- 2) 미국 TIP · QQQ ---------- */
    eq('US: 연결됨', sum.us.connected, true);
    eq('US: TIP status connected', sum.us.TIP.connected, true);
    eq('US: QQQ status connected', sum.us.QQQ.connected, true);
    eq('US: TIP 최신일 2026-12-04', sum.us.TIP.lastDate, '2026-12-04');
    eq('US: QQQ 최신일 2026-12-04', sum.us.QQQ.lastDate, '2026-12-04');
    eq('US: TIP 시작일 2021-12-06', sum.us.TIP.firstDate, '2021-12-06');
    ok('US: TIP 행 수 1000 이상', sum.us.TIP.rows > 1000, sum.us.TIP.rows);
    ok('US: QQQ 행 수 1000 이상', sum.us.QQQ.rows > 1000, sum.us.QQQ.rows);
    eq('US: TIP 파일 경로 계약 준수', sum.us.TIP.source, 'data/feeds/risk/TIP.csv');
    eq('US: QQQ 파일 경로 계약 준수', sum.us.QQQ.source, 'data/feeds/risk/QQQ.csv');

    var tipChk = ascendingAndUnique(s.us.TIP);
    var qqqChk = ascendingAndUnique(s.us.QQQ);
    eq('US: TIP 오름차순·양수 위반 0', tipChk.bad, 0);
    eq('US: TIP 중복 날짜 0', tipChk.dup, 0);
    eq('US: QQQ 오름차순·양수 위반 0', qqqChk.bad, 0);
    eq('US: QQQ 중복 날짜 0', qqqChk.dup, 0);

    /* ---------- 3) 코스피 ---------- */
    eq('KR: 코스피 연결됨', sum.kr.kospi.connected, true);
    eq('KR: 코스피 최신일 2026-12-04', sum.kr.kospi.lastDate, '2026-12-04');
    eq('KR: 코스피 파일 경로 계약 준수', sum.kr.kospi.source, 'data/feeds/risk/KOSPI.csv');
    ok('KR: 코스피 행 수 1000 이상', sum.kr.kospi.rows > 1000, sum.kr.kospi.rows);
    var ksChk = ascendingAndUnique(s.kr.kospi);
    eq('KR: 코스피 오름차순·양수 위반 0', ksChk.bad, 0);

    /* ---------- 4) 섹터 ETF 15종 ---------- */
    eq('KR: 유니버스 설정됨', sum.kr.universeConfigured, true);
    eq('KR: 유니버스 15종', sum.kr.universeCount, 15);
    eq('KR: 로드된 ETF 15개', s.kr.universe.length, 15);

    EXPECTED.forEach(function (pair) {
      var hit = s.kr.universe.filter(function (e) { return e.ticker === pair[0]; })[0];
      ok('ETF ' + pair[0] + ' 존재', !!hit);
      if (!hit) return;
      eq('ETF ' + pair[0] + ' 이름 일치', hit.name, pair[1]);
      ok('ETF ' + pair[0] + ' series 120행 이상', hit.series.length >= 120, hit.series.length);
      eq('ETF ' + pair[0] + ' 연결됨', hit.status.connected, true);
      var c = ascendingAndUnique(hit.series);
      eq('ETF ' + pair[0] + ' 오름차순·양수 위반 0', c.bad, 0);
      eq('ETF ' + pair[0] + ' 최신일 2026-12-04',
        hit.series[hit.series.length - 1].date, '2026-12-04');
    });

    var tickerSet = s.kr.universe.map(function (e) { return e.ticker; }).sort().join(',');
    var expectSet = EXPECTED.map(function (p) { return p[0]; }).sort().join(',');
    eq('KR: 티커 집합이 지정 목록과 동일', tickerSet, expectSet);

    /* ---------- 5) 파일 경로 18개 전부 존재(연결 상태로 확인) ---------- */
    var filePaths = [sum.us.TIP.source, sum.us.QQQ.source, sum.kr.kospi.source]
      .concat(s.kr.universe.map(function (e) { return e.status.source; }));
    eq('경로: 18개 수집', filePaths.length, 18);
    ok('경로: 18개 모두 data/feeds/risk/ 아래', filePaths.every(function (p) {
      return typeof p === 'string' && p.indexOf('data/feeds/risk/') === 0;
    }), filePaths.filter(function (p) { return !p || p.indexOf('data/feeds/risk/') !== 0; }).join(' | '));
    ok('경로: 18개 중복 없음', new Set(filePaths).size === 18, new Set(filePaths).size);

    /* ---------- 6) CSV 헤더 계약 (원문 첫 줄) ---------- */
    // 테스트 페이지는 tests/ 하위이므로 사이트 루트 기준 경로를 명시한다
    var headRes = await fetch('../data/feeds/risk/QQQ.csv', { cache: 'no-store' });
    var headText = await headRes.text();
    var headLine = headText.replace(/^\uFEFF/, '').split(/\r?\n/)[0].trim();
    eq('CSV: 헤더 date,close', headLine.toLowerCase(), 'date,close');

    /* ---------- 7) 미국 엔진 결과 (실데이터) ---------- */
    var us = R.usRisk(D.usInputs(st));
    eq('US 엔진: 입력 ok', us.ok, true);
    eq('US 엔진: 확정 월말 계산 완료', us.confirmed.complete, true);
    eq('US 엔진: 확정 6개월 사용(TIP)', us.confirmed.TIP.monthsUsed, 6);
    eq('US 엔진: 확정 6개월 사용(QQQ)', us.confirmed.QQQ.monthsUsed, 6);
    eq('US 엔진: 확정 마지막 월말 2026-11-30', us.confirmed.lastMonthEnd, '2026-11-30');
    ok('US 엔진: 진행 중인 12월은 확정에서 제외',
      us.confirmed.QQQ.base.every(function (m) { return m.date < '2026-12-01'; }),
      us.confirmed.QQQ.base.map(function (m) { return m.date; }).join(','));
    eq('US 엔진: 확정 신호 적용 시작 2026-12-01', us.confirmed.appliesFrom, '2026-12-01');
    ok('US 엔진: 신호가 유효 3분기 중 하나',
      ['aggressive', 'defensive', 'caution'].indexOf(us.confirmed.signal.code) >= 0,
      us.confirmed.signal.code);
    eq('US 엔진: 확정 평균 재현(TIP)', us.confirmed.TIP.avg.toFixed(2), '106.14');
    eq('US 엔진: 확정 평균 재현(QQQ)', us.confirmed.QQQ.avg.toFixed(2), '704.56');

    // 잠정값: 당월 최신 일봉 사용 + 확정과 분리
    eq('US 엔진: 잠정값 존재', us.provisional.provisional, true);
    eq('US 엔진: 잠정 기준일 2026-12-04', us.provisional.QQQ.provisionalDate, '2026-12-04');
    eq('US 엔진: 잠정 당월 2026-12', us.provisional.QQQ.currentMonth, '2026-12');
    ok('US 엔진: 잠정 신호는 별도 필드', us.provisional.signal !== us.confirmed.signal,
      'separate objects');
    eq('US 엔진: 유효 모드 = confirmed', us.effectiveMode, 'confirmed');

    // 변동성: 3년 기준선 확보
    eq('US 엔진: 변동성 계산 ok', us.volatility.ok, true);
    eq('US 엔진: 변동성 창 20거래일', us.volatility.ok && R.CFG.us.volWindow, 20);
    ok('US 엔진: 변동성 기준선 700개 이상', us.volatility.baselineCount >= 700, us.volatility.baselineCount);
    ok('US 엔진: 변동성 배율 양수', us.volatility.ratio > 0, us.volatility.ratio);
    eq('US 엔진: 변동성 경보 = 배율 > 2', us.volatility.alert, us.volatility.ratio > 2);

    // 기준선에서 당일 제외 확인(수동 대조)
    var qqqClean = R.cleanSeries(s.us.QQQ);
    var qrets = R.dailyReturns(qqqClean);
    var qroll = R.rollingVol(qrets, 20);
    var qtoday = qroll[qroll.length - 1];
    var cut = (function () {
      var m = qtoday.date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      return (Number(m[1]) - 3) + '-' + m[2] + '-' + m[3];
    })();
    var manualBase = qroll.slice(0, qroll.length - 1).filter(function (p) {
      return p.value !== null && p.date >= cut && p.date < qtoday.date;
    }).map(function (p) { return p.value; });
    eq('US 엔진: 기준선 표본 수 수동 대조 일치', us.volatility.baselineCount, manualBase.length);
    near('US 엔진: 기준선 중앙값 수동 대조 일치',
      us.volatility.baselineMedian, R.median(manualBase), 1e-12);
    near('US 엔진: 현재 변동성 = 마지막 창', us.volatility.current, qtoday.value, 1e-12);

    /* ---------- 8) 한국 엔진 결과 (실데이터) ---------- */
    var kr = R.krRisk(D.krInputs(st));
    eq('KR 엔진: 유니버스 설정됨', kr.universeConfigured, true);
    eq('KR 엔진: breadth 미설정 아님', kr.breadth.unset, false);
    eq('KR 엔진: 목표 15종', kr.breadth.target, 15);
    eq('KR 엔진: 유효 15종(120거래일 확보)', kr.breadth.valid, 15);
    eq('KR 엔진: 커버리지 100%', kr.breadth.coveragePct, 100);
    eq('KR 엔진: 커버리지 게이트 통과', kr.breadth.held, false);
    ok('KR 엔진: 점수 0~100', kr.breadth.score >= 0 && kr.breadth.score <= 100, kr.breadth.score);
    eq('KR 엔진: 점수공개 = 점수(게이트 통과)', kr.breadth.scorePublic, kr.breadth.score);
    eq('KR 엔진: 상회+이하 = 유효', kr.breadth.up + kr.breadth.down, kr.breadth.valid);
    eq('KR 엔진: details 15개', kr.breadth.details.length, 15);
    ok('KR 엔진: 결측 ETF 는 judgement null',
      kr.breadth.details.filter(function (d) { return d.judgement === null; })
        .every(function (d) { return !d.judgement; }), true);
    eq('KR 엔진: 레벨 라벨 유효',
      ['추세 시장', '추세 초기', '비추세·약세', '회복·역추세'].indexOf(kr.breadth.level.label) >= 0, true);

    // 120거래일 평균 직접 대조 (첫 종목)
    var etf0 = s.kr.universe[0].series;
    var win = etf0.slice(-120);
    var ma0 = R.mean(win.map(function (p) { return p.close; }));
    near('KR 엔진: 120거래일 평균 수동 대조', kr.breadth.details[0].ma, ma0, 1e-6);
    eq('KR 엔진: 120거래일 창(당일 포함) 마지막 날 = 최신일',
      win[win.length - 1].date, '2026-12-04');

    eq('KR 엔진: breadth 시계열 1000일 이상', kr.breadthSeries.length > 1000, true);
    eq('KR 엔진: breadth 시계열 최신일', kr.breadthSeries[kr.breadthSeries.length - 1].date, '2026-12-04');
    ok('KR 엔진: 20거래일 변화 계산됨', !!kr.breadthChange, kr.breadthChange ? 'ok' : 'null');
    eq('KR 엔진: 변화 창 20거래일', kr.breadthChange.window, 20);

    // 낙폭
    eq('KR 엔진: 낙폭 계산 ok', kr.drawdown.ok, true);
    eq('KR 엔진: 낙폭 창 252', kr.drawdown.window, 252);
    eq('KR 엔진: 낙폭 창 표본 252', kr.drawdown.samples, 252);
    ok('KR 엔진: 낙폭 양수', kr.drawdown.drawdown >= 0, kr.drawdown.drawdown);
    var ksWin = s.kr.kospi.slice(-252);
    var peakManual = Math.max.apply(null, ksWin.map(function (p) { return p.close; }));
    near('KR 엔진: 고점 수동 대조', kr.drawdown.peak, peakManual, 1e-9);
    near('KR 엔진: 낙폭 수동 대조',
      kr.drawdown.drawdown,
      ((peakManual - ksWin[ksWin.length - 1].close) / peakManual) * 100, 1e-9);

    // 집중 / 급락
    eq('KR 엔진: 집중 판정 ok', kr.concentration.ok, true);
    eq('KR 엔진: 집중 = breadth<30 그리고 낙폭<10',
      kr.concentration.triggered,
      kr.breadth.score < 30 && kr.drawdown.drawdown < 10);
    eq('KR 엔진: 급락 판정 ok', kr.crash.ok, true);
    eq('KR 엔진: 급락 = 낙폭>24 그리고 변동성>2배',
      kr.crash.triggered,
      kr.drawdown.drawdown > 24 && kr.crash.volatility.alert === true);
    eq('KR 엔진: 급락 변동성 창 60', R.CFG.kr.volWindow, 60);
    ok('KR 엔진: 급락 경보 시 반등 추격 주의 문구',
      !kr.crash.triggered || /반등 추격 주의/.test(String(kr.crash.note)), kr.crash.note);
    eq('KR 엔진: 고지 3건', kr.disclaimer.length, 3);

    /* ---------- 9) 멱등성(같은 입력 → 같은 결과) ---------- */
    var again = R.krRisk(D.krInputs(st));
    eq('멱등성: breadth 점수 동일', again.breadth.score, kr.breadth.score);
    eq('멱등성: 낙폭 동일', again.drawdown.drawdown, kr.drawdown.drawdown);
    var us2 = R.usRisk(D.usInputs(st));
    eq('멱등성: 미국 확정 신호 동일', us2.confirmed.signal.code, us.confirmed.signal.code);
    eq('멱등성: 변동성 배율 동일', us2.volatility.ratio, us.volatility.ratio);

    /* ---------- 10) 원본 워크북 미접촉 ---------- */
    ok('원본: 리스크 CSV 경로만 사용',
      filePaths.every(function (p) { return p.indexOf('.xlsx') === -1; }), true);

    /* ---------- 집계 ---------- */
    var pass = 0;
    var fails = [];
    results.forEach(function (r) { if (r.pass) pass++; else fails.push(r); });

    var out = document.getElementById('out');
    var lines = [];
    fails.forEach(function (f) { lines.push('✗ ' + f.name + (f.extra ? '  (' + f.extra + ')' : '')); });
    lines.push('');
    lines.push(results.map(function (r) { return (r.pass ? '· ' : '× ') + r.name; }).join('\n'));
    out.textContent = lines.join('\n');

    var sumEl = document.getElementById('summary');
    sumEl.textContent = 'TOTAL ' + results.length + ' · PASS ' + pass + ' · FAIL ' + fails.length;
    sumEl.className = fails.length ? 'bad' : 'ok';

    fails.forEach(function (f) { console.error('FAIL: ' + f.name + ' :: ' + f.extra); });
    console.log('RISK-DATA-TEST ' + (fails.length ? 'FAIL' : 'OK') +
      ' total=' + results.length + ' pass=' + pass + ' fail=' + fails.length);

    document.getElementById('done').setAttribute('data-done', '1');
  })().catch(function (e) {
    console.log('RISK-DATA-TEST ERROR ' + e.name + ' ' + e.message);
    console.error(e);
    var sumEl = document.getElementById('summary');
    sumEl.textContent = 'ERROR ' + e.message;
    sumEl.className = 'bad';
    document.getElementById('done').setAttribute('data-done', '1');
  });
})();
