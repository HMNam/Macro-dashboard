/* =========================================================
   단위 테스트 · 리스크 계산 엔진
   ---------------------------------------------------------
   ⚠ 테스트 전용 파일입니다.
   - 대시보드(index.html)에서 로드하지 않습니다.
   - 모든 입력은 합성 픽스처이며, UI 에 실제 수치로 쓰지 않습니다.
   - 네트워크 요청 없음. 외부 API 재시도 없음.
   ========================================================= */
(function () {
  'use strict';

  var R = window.MMRisk;
  var results = [];

  function ok(name, cond, extra) {
    results.push({ name: name, pass: !!cond, extra: extra === undefined ? '' : String(extra) });
  }
  function eq(name, a, b) {
    ok(name, a === b, 'got=' + String(a) + ' want=' + String(b));
  }
  function near(name, a, b, tol) {
    tol = tol === undefined ? 1e-9 : tol;
    ok(name, typeof a === 'number' && isFinite(a) && Math.abs(a - b) <= tol,
      'got=' + a + ' want~' + b);
  }

  /* ---------------- 합성 데이터 헬퍼 ---------------- */

  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function fmtD(d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); }

  /** 평일만 n개 날짜 생성 */
  function bdays(y, m, day, n) {
    var d = new Date(y, m - 1, day);
    var out = [];
    var guard = 0;
    while (out.length < n && guard < n * 3 + 10) {
      var w = d.getDay();
      if (w !== 0 && w !== 6) out.push(fmtD(d));
      d.setDate(d.getDate() + 1);
      guard++;
    }
    return out;
  }

  function series(dates, closes) {
    return dates.map(function (d, i) { return { date: d, close: closes[i] }; });
  }

  /** 수익률 배열 → 가격 시계열 (dates.length === rets.length + 1) */
  function priceFromReturns(dates, rets, start) {
    var p = [start || 100];
    for (var i = 0; i < rets.length; i++) p.push(p[i] * (1 + rets[i]));
    return series(dates, p.slice(0, dates.length));
  }

  /** 선형 램프 시계열 (마지막값 > 평균 / < 평균 통제용) */
  function ramp(n, from, to, y, m, day) {
    var ds = bdays(y || 2023, m || 1, day || 2, n);
    var out = [];
    for (var i = 0; i < n; i++) {
      out.push({ date: ds[i], close: from + (to - from) * (i / (n - 1)) });
    }
    return out;
  }

  /* =========================================================
     1. 공통 유틸
     ========================================================= */
  eq('normDate: YYYYMMDD', R.normDate('20240105'), '2024-01-05');
  eq('normDate: YYYY/MM/DD', R.normDate('2024/01/05'), '2024-01-05');
  eq('normDate: 잘못된 월 → 빈 문자열', R.normDate('2024-13-05'), '');
  eq('normDate: 빈 값 → 빈 문자열', R.normDate(null), '');

  var cs = R.cleanSeries([
    { date: '2024-01-03', close: 102 },
    { date: '2024-01-02', close: 100 },
    { date: '2024-01-03', close: 103 },
    { date: '2024-01-04', close: 0 },
    { date: '2024-01-05', close: -5 },
    { date: '', close: 111 }
  ]);
  eq('cleanSeries: 정렬·중복(뒤 값 우선)·비양수 제거', cs.length, 2);
  eq('cleanSeries: 첫 날짜', cs[0].date, '2024-01-02');
  eq('cleanSeries: 중복 날짜 뒤 값 우선', cs[1].close, 103);

  var csA = R.cleanSeries([{ date: '2024-01-02', adjClose: 50 }]);
  eq('cleanSeries: adjClose 키 인식', csA.length === 1 ? csA[0].close : null, 50);

  var csv = R.parseCsv('Date,Close\n2024-01-02,100\n2024-01-03,"101.5"\n');
  eq('parseCsv: 헤더 인식·행 수', csv.length, 2);
  eq('parseCsv: 따옴표 값 처리', csv.length === 2 ? R.normDate(csv[1].date) : '', '2024-01-03');
  eq('parseCsv: 헤더 없음 → 빈 배열', R.parseCsv('a,b\n1,2').length, 0);

  /* =========================================================
     2. 통계 (표본표준편차 n-1 / 연율화 / 중앙값)
     ========================================================= */
  near('mean([1,2,3,4])', R.mean([1, 2, 3, 4]), 2.5);
  near('sampleStd([1,2,3,4]) = sqrt(5/3)', R.sampleStd([1, 2, 3, 4]), Math.sqrt(5 / 3), 1e-12);
  eq('sampleStd: 표본 1개 → null', R.sampleStd([5]), null);
  eq('median: 홀수', R.median([3, 1, 2]), 2);
  near('median: 짝수 → 두 값 평균', R.median([4, 1, 3, 2]), 2.5);
  near('annualizeVol: ×√252', R.annualizeVol(0.01), 0.01 * Math.sqrt(252), 1e-15);
  eq('annualizeVol(null) → null', R.annualizeVol(null), null);
  eq('TRADING_DAYS', R.TRADING_DAYS, 252);

  var dr = R.dailyReturns(series(['2024-01-02', '2024-01-03', '2024-01-04'], [100, 110, 99]));
  eq('dailyReturns: 개수', dr.length, 2);
  near('dailyReturns: +10%', dr[0].r, 0.1, 1e-12);
  near('dailyReturns: -10%', dr[1].r, -0.1, 1e-12);
  eq('dailyReturns: 첫 수익률 날짜는 두 번째 날', dr[0].date, '2024-01-03');

  /* =========================================================
     3. 미국 ① 확정 월말 6개 평균 괴리율
     ========================================================= */
  var MS = ['2024-01-31', '2024-02-29', '2024-03-31', '2024-04-30', '2024-05-31', '2024-06-30', '2024-07-31'];
  var tip = series(MS, [100, 102, 104, 106, 108, 110, 112]);
  var qqqM = series(MS, [100, 101, 102, 103, 104, 105, 106]);

  eq('monthEnds: 월 수', R.monthEnds(tip).length, 7);
  eq('monthEnds: 월별 마지막 일봉', R.monthEnds(tip)[6].date, '2024-07-31');
  eq('confirmedMonthEnds: 진행 중인 마지막 달 제외', R.confirmedMonthEnds(tip).length, 6);
  eq('confirmedMonthEnds: 확정 마지막 달', R.confirmedMonthEnds(tip)[5].date, '2024-06-30');

  var dT = R.divergenceOf(tip);
  eq('divergenceOf(TIP): ok', dT.ok, true);
  eq('divergenceOf(TIP): 사용 월 수 6', dT.monthsUsed, 6);
  near('divergenceOf(TIP): 평균 105', dT.avg, 105, 1e-12);
  near('divergenceOf(TIP): 110/105-1', dT.divergence, 110 / 105 - 1, 1e-12);
  eq('divergenceOf(TIP): 기준 마지막 날짜', dT.lastDate, '2024-06-30');

  var dQ = R.divergenceOf(qqqM);
  near('divergenceOf(QQQ): 105/102.5-1', dQ.divergence, 105 / 102.5 - 1, 1e-12);

  var tip5 = series(MS.slice(0, 6), [100, 101, 102, 103, 104, 105]);
  var d5 = R.divergenceOf(tip5);
  eq('divergenceOf: 확정 5개 → ok false', d5.ok, false);
  eq('divergenceOf: 확정 5개 → divergence null', d5.divergence, null);
  ok('divergenceOf: 부족 사유 문자열', /확정 월말 5개/.test(String(d5.reason)), d5.reason);

  var pT = R.provisionalDivergence(tip);
  eq('provisionalDivergence: ok', pT.ok, true);
  eq('provisionalDivergence: provisional 플래그', pT.provisional, true);
  eq('provisionalDivergence: 사용 월 수 6(직전 5 + 당월)', pT.monthsUsed, 6);
  eq('provisionalDivergence: 당월', pT.currentMonth, '2024-07');
  near('provisionalDivergence: 112/(642/6)-1', pT.divergence, 112 / (642 / 6) - 1, 1e-12);

  var tip4 = series(MS.slice(0, 5), [100, 101, 102, 103, 104]);
  var p5 = R.provisionalDivergence(tip4);
  eq('provisionalDivergence: 직전 확정 4개 → ok false', p5.ok, false);
  var p6 = R.provisionalDivergence(tip5);
  eq('provisionalDivergence: 직전 확정 5개 → ok true', p6.ok, true);
  eq('provisionalDivergence: 6개 평균 사용', p6.monthsUsed, 6);
  near('provisionalDivergence: 105 / mean(100..105) - 1', p6.divergence, 105 / 102.5 - 1, 1e-12);
  eq('provisionalDivergence: avg = 6개 단순평균', Math.round(p6.avg * 100) / 100, 102.5);

  /* =========================================================
     4. 미국 신호 분기 (보수적 기본값)
     ========================================================= */
  eq('usSignal: 둘 다 >0 → 공격', R.usSignal(0.01, 0.02).code, 'aggressive');
  eq('usSignal: TIP<0 → 방어', R.usSignal(-0.01, 0.02).code, 'defensive');
  eq('usSignal: QQQ<0 → 방어', R.usSignal(0.01, -0.02).code, 'defensive');
  eq('usSignal: TIP=0·QQQ>0 → 경계', R.usSignal(0, 0.02).code, 'caution');
  eq('usSignal: QQQ=0·TIP>0 → 경계', R.usSignal(0.02, 0).code, 'caution');
  eq('usSignal: 둘 다 0 → 경계', R.usSignal(0, 0).code, 'caution');
  eq('usSignal: 0/-0.02 → 방어(음수 우선)', R.usSignal(0, -0.02).code, 'defensive');
  eq('usSignal: null 입력 → 자료 부족', R.usSignal(null, 0.02).code, 'insufficient');
  eq('usSignal: 경계 라벨', R.usSignal(0, 0.02).label, '경계');

  /* =========================================================
     5. QQQ 변동성 경보 (20거래일 · √252 · 3년 중앙값 · 당일 제외)
     ========================================================= */
  var vRets = [];
  var k;
  for (k = 0; k < 70; k++) vRets.push(k % 2 === 0 ? 0.01 : -0.01);      // 저변동 70개
  for (k = 0; k < 20; k++) vRets.push(k % 2 === 0 ? 0.03 : -0.03);      // 고변동 20개(마지막 창 전체)
  var vDates = bdays(2024, 1, 2, vRets.length + 1);
  var vSeries = priceFromReturns(vDates, vRets);

  var vol = R.volatilityAlert(vSeries);
  eq('volatilityAlert: ok', vol.ok, true);
  eq('volatilityAlert: 창 20일 기본값', R.CFG.us.volWindow, 20);
  ok('volatilityAlert: 기준선 표본 ≥ 60', vol.baselineCount >= 60, 'count=' + vol.baselineCount);
  near('volatilityAlert: 배율 ≈ 3 (±3%/±1%)', vol.ratio, 3, 1e-6);
  eq('volatilityAlert: 배율 3 > 2 → 경보', vol.alert, true);
  eq('volatilityAlert: 임계값 2', vol.threshold, 2);
  eq('volatilityAlert: 현재값 날짜 = 마지막 날', vol.currentDate, vDates[vDates.length - 1]);

  // 경계 비교 연산 확인: 임계값을 계산된 배율 위/아래로 이동
  var volHi = R.volatilityAlert(vSeries, {
    volWindow: 20, baselineYears: 3, volAlertRatio: 3.5, minBaseline: 60, minReturns: 21
  });
  eq('volatilityAlert: 배율 3 < 3.5 → 경보 없음', volHi.alert, false);
  var volLo = R.volatilityAlert(vSeries, {
    volWindow: 20, baselineYears: 3, volAlertRatio: 2.5, minBaseline: 60, minReturns: 21
  });
  eq('volatilityAlert: 배율 3 > 2.5 → 경보', volLo.alert, true);

  // 미래 데이터 혼입 금지: 기준선을 수동 재계산해 비교
  var vRetCalc = R.dailyReturns(R.cleanSeries(vSeries));
  var vRoll = R.rollingVol(vRetCalc, 20);
  var vToday = vRoll[vRoll.length - 1];
  var vCut = (function () {
    var m = vToday.date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return (Number(m[1]) - 3) + '-' + m[2] + '-' + m[3];
  })();
  var vManual = vRoll.slice(0, vRoll.length - 1).filter(function (p) {
    return p.value !== null && p.date >= vCut && p.date < vToday.date;
  }).map(function (p) { return p.value; });
  eq('변동성 기준선: 당일 제외·3년 이내 표본 수 일치', vol.baselineCount, vManual.length);
  near('변동성 기준선: 중앙값 수동 재계산 일치', vol.baselineMedian, R.median(vManual), 1e-12);
  ok('변동성 기준선: 당일 값 미포함', vManual.indexOf(vToday.value) === -1 || vManual.length === 0);

  var cRets = [];
  for (k = 0; k < 80; k++) cRets.push(0.01);
  var cSeries2 = priceFromReturns(bdays(2024, 1, 2, 81), cRets);
  var zDiv = R.volatilityAlert(cSeries2);
  eq('변동성: 상수 수익률 → ok false', zDiv.ok, false);
  ok('변동성: 중앙값 0 → 분모 없음 사유', /중앙값 0/.test(String(zDiv.reason)), zDiv.reason);

  var insVol = R.volatilityAlert(series(['2024-01-31', '2024-02-29'], [100, 101]));
  eq('변동성: 수익률 부족 → ok false', insVol.ok, false);

  /* =========================================================
     6. 참고 규칙 문구 (권장 비중·자동 주문 아님)
     ========================================================= */
  var ruleA = R.usRule({ code: 'aggressive' }, { alert: true });
  ok('usRule: 공격+변동성 → 레버리지 금지', ruleA.some(function (s) { return /레버리지 금지/.test(s); }));
  ok('usRule: 공격+변동성 → 절반 축소 검토', ruleA.some(function (s) { return /절반/.test(s); }));
  ok('usRule: SPMO/PSQ 는 별도 전략 예시 고지', ruleA.some(function (s) { return /SPMO\/PSQ/.test(s); }));
  ok('usRule: 권장 비중·자동 주문 아님 고지', ruleA.some(function (s) { return /자동 주문이 아닙니다/.test(s); }));
  var ruleB = R.usRule({ code: 'defensive' }, { alert: false });
  ok('usRule: 방어 → 우선 유지', ruleB.some(function (s) { return /방어 → 우선 유지/.test(s); }));
  var ruleC = R.usRule({ code: 'caution' }, null);
  ok('usRule: 경계 → 보수적 기본값', ruleC.some(function (s) { return /보수적 기본값/.test(s); }));

  /* =========================================================
     7. usRisk 통합
     ========================================================= */
  var us = R.usRisk({ TIP: tip, QQQ: qqqM });
  eq('usRisk: ok', us.ok, true);
  eq('usRisk: 확정 신호 사용', us.effectiveMode, 'confirmed');
  eq('usRisk: 확정 신호 = 공격', us.effectiveSignal.code, 'aggressive');
  eq('usRisk: 확정 적용 시작 = 다음 거래일', us.confirmed.appliesFrom, '2024-07-31');
  eq('usRisk: 확정 월말 기준일', us.confirmed.lastMonthEnd, '2024-06-30');
  eq('usRisk: 잠정값 별도 존재', us.provisional.provisional, true);
  near('usRisk: 잠정 TIP 괴리율', us.provisional.TIP.divergence, 112 / 107 - 1, 1e-12);
  eq('usRisk: 변동성 표본 부족(월별 7개)', us.volatility.ok, false);
  ok('usRisk: 규칙 문구 존재', us.rule.length > 0, 'n=' + us.rule.length);
  eq('usRisk: TIP 최신일', us.lastDate.TIP, '2024-07-31');

  var usEmpty = R.usRisk({});
  eq('usRisk: 입력 없음 → ok false', usEmpty.ok, false);
  eq('usRisk: 누락 목록', usEmpty.missing.join(','), 'TIP,QQQ');
  eq('usRisk: 입력 없음 → 확정 신호 자료 부족', usEmpty.confirmed, null);

  /* =========================================================
     8. 한국 — 국면 경계 (4구간)
     ========================================================= */
  eq('levelOf(70) → 추세 시장', R.levelOf(70).label, '추세 시장');
  eq('levelOf(100) → 추세 시장', R.levelOf(100).label, '추세 시장');
  eq('levelOf(69.9) → 추세 초기', R.levelOf(69.9).label, '추세 초기');
  eq('levelOf(50) → 추세 초기', R.levelOf(50).label, '추세 초기');
  eq('levelOf(49.9) → 비추세·약세', R.levelOf(49.9).label, '비추세·약세');
  eq('levelOf(30) → 비추세·약세', R.levelOf(30).label, '비추세·약세');
  eq('levelOf(29.9) → 회복·역추세', R.levelOf(29.9).label, '회복·역추세');
  eq('levelOf(0) → 회복·역추세', R.levelOf(0).label, '회복·역추세');
  eq('levelOf(null) → 판정 보류', R.levelOf(null).label, '판정 보류');

  /* 4구간 정의·대응이 모두 정의되어 있는가 */
  eq('regimes: 4구간', R.regimes().length, 4);
  eq('regimes: 순서 = 추세 시장 > 추세 초기 > 비추세·약세 > 회복·역추세',
    R.regimes().map(function (r) { return r.label; }).join(' > '),
    '추세 시장 > 추세 초기 > 비추세·약세 > 회복·역추세');
  ok('regimes: 모든 구간에 정의·대응 문구 존재',
    R.regimes().every(function (r) { return r.definition && r.response && r.range; }), true);
  eq('levelOf(80): definition 전달', R.levelOf(80).definition,
    R.regimes()[0].definition);

  /* regimeAction — 회복·역추세 구간의 조건부 분기 */
  var actReversalCrash = R.regimeAction(R.levelOf(10),
    { ok: true, drawdown: 26 },
    { triggered: true, volatility: { ok: true, ratio: 2.4 } });
  eq('regimeAction: 역추세+급락 → 현금 우선', actReversalCrash.code, 'reversal-hold');
  eq('regimeAction: 역추세+급락 톤 red', actReversalCrash.tone, 'red');

  var actReversalCalm = R.regimeAction(R.levelOf(10),
    { ok: true, drawdown: 18 },
    { triggered: false, volatility: { ok: true, ratio: 1.05 } });
  eq('regimeAction: 역추세+변동성 진정 → 분할 대응', actReversalCalm.code, 'reversal-enter');
  eq('regimeAction: 역추세+변동성 진정 톤 teal', actReversalCalm.tone, 'teal');

  var actReversalWait = R.regimeAction(R.levelOf(10),
    { ok: true, drawdown: 12 },
    { triggered: false, volatility: { ok: true, ratio: 1.6 } });
  eq('regimeAction: 역추세+변동성 높음 → 관망', actReversalWait.code, 'reversal-wait');

  eq('regimeAction: 비추세·약세 → 현금 확보',
    R.regimeAction(R.levelOf(40), null, null).code, 'weak');
  eq('regimeAction: 추세 초기 → 분할 접근',
    R.regimeAction(R.levelOf(60), null, null).code, 'early');
  eq('regimeAction: 추세 시장 → 추세 추종',
    R.regimeAction(R.levelOf(80), null, null).code, 'trend');
  eq('regimeAction: 판정 보류', R.regimeAction(R.levelOf(null), null, null).code, 'held');

  /* =========================================================
     8b. 월봉 6개월선 위/아래 판독
     ========================================================= */
  /** n개월 월말 종가를 선형으로 만드는 헬퍼 (마지막 값 조정용) */
  function monthlySeries(closes) {
    var out = [];
    for (var i = 0; i < closes.length; i++) {
      var y = 2020 + Math.floor(i / 12);
      var m = (i % 12) + 1;
      var pad = function (v) { return v < 10 ? '0' + v : String(v); };
      out.push({ date: y + '-' + pad(m) + '-28', close: closes[i] });
    }
    return out;
  }

  var maUp = R.monthlyMa(monthlySeries([100, 101, 102, 103, 104, 110]), 6);
  eq('monthlyMa: ok', maUp.ok, true);
  eq('monthlyMa: 6개월', maUp.months, 6);
  eq('monthlyMa: 6개월선 위', maUp.above, true);
  near('monthlyMa: 평균 = 6개 단순평균', maUp.ma, (100 + 101 + 102 + 103 + 104 + 110) / 6, 1e-9);
  near('monthlyMa: 괴리 %', maUp.diffPct, (110 / ((100 + 101 + 102 + 103 + 104 + 110) / 6) - 1) * 100, 1e-9);

  var maDown = R.monthlyMa(monthlySeries([110, 108, 106, 104, 102, 90]), 6);
  eq('monthlyMa: 6개월선 아래', maDown.above, false);

  var maShort = R.monthlyMa(monthlySeries([100, 101]), 6);
  eq('monthlyMa: 6개월 미만 → ok false', maShort.ok, false);

  /* 두 자산 조합 판독 */
  var readBoth = R.usMaReading(
    monthlySeries([100, 101, 102, 103, 104, 110]),
    monthlySeries([100, 101, 102, 103, 104, 111]));
  eq('usMaReading: 둘 다 위 → stance above', readBoth.stance.code, 'above');
  eq('usMaReading: 둘 다 위 → 현금 확보 아님', readBoth.stance.cash, false);

  var readMixed = R.usMaReading(
    monthlySeries([100, 101, 102, 103, 104, 110]),
    monthlySeries([110, 108, 106, 104, 102, 90]));
  eq('usMaReading: 한쪽만 아래 → stance mixed', readMixed.stance.code, 'mixed');
  eq('usMaReading: 한쪽만 아래 → 현금 확보', readMixed.stance.cash, true);
  eq('usMaReading: 아래 개수 1', readMixed.below, 1);

  var readBothDown = R.usMaReading(
    monthlySeries([110, 108, 106, 104, 102, 90]),
    monthlySeries([110, 108, 106, 104, 102, 91]));
  eq('usMaReading: 둘 다 아래 → stance below', readBothDown.stance.code, 'below');
  eq('usMaReading: 둘 다 아래 → 현금 확보', readBothDown.stance.cash, true);
  eq('usMaReading: 아래 개수 2', readBothDown.below, 2);

  var readShort = R.usMaReading(monthlySeries([100]), monthlySeries([100]));
  eq('usMaReading: 자료 부족', readShort.stance.code, 'insufficient');

  /* =========================================================
     9. 코스피 낙폭 (252거래일 창 · 양수)
     ========================================================= */
  function flatDrop(n, pct) {
    var ds = bdays(2023, 1, 2, n);
    var out = [];
    for (var i = 0; i < n; i++) out.push({ date: ds[i], close: 1000 });
    out[n - 1] = { date: ds[n - 1], close: 1000 * (1 - pct / 100) };
    return out;
  }
  var dd10 = R.drawdownOf(flatDrop(252, 10), 252);
  eq('drawdownOf: ok', dd10.ok, true);
  near('drawdownOf: 10% (양수)', dd10.drawdown, 10, 1e-9);
  eq('drawdownOf: 사용 창 252', dd10.window, 252);
  eq('drawdownOf: 표본 252', dd10.samples, 252);

  var ddShort = R.drawdownOf(flatDrop(50, 10), 252);
  eq('drawdownOf: 표본 < 60 → ok false', ddShort.ok, false);
  eq('drawdownOf: 자료 없음 → ok false', R.drawdownOf([], 252).ok, false);
  near('drawdownOf: 창 밖 고점은 무시', R.drawdownOf(flatDrop(252, 0), 252).drawdown, 0, 1e-12);

  /* =========================================================
     10. Breadth (120거래일 · 커버리지 80% 게이트)
     ========================================================= */
  var upS = ramp(120, 100, 200);    // 마지막 200 > 평균 150 → 상회
  var dnS = ramp(120, 200, 100);    // 마지막 100 < 평균 150 → 이하
  var shortS = ramp(100, 100, 200); // 100거래일 → 자료 부족

  function mkUniverse(nUp, nDown, nShort, tag) {
    var u = [];
    var i;
    for (i = 0; i < nUp; i++) u.push({ ticker: tag + 'U' + i, name: '상회' + i, series: upS });
    for (i = 0; i < nDown; i++) u.push({ ticker: tag + 'D' + i, name: '이하' + i, series: dnS });
    for (i = 0; i < nShort; i++) u.push({ ticker: tag + 'S' + i, name: '부족' + i, series: shortS });
    return u;
  }

  var bUnset = R.breadth([]);
  eq('breadth: 목록 없음 → unset', bUnset.unset, true);
  eq('breadth: 목록 없음 → score null', bUnset.score, null);
  eq('breadth: 목록 없음 → 레벨 판정 보류', bUnset.level.label, '판정 보류');
  ok('breadth: 미설정 사유', /미설정/.test(String(bUnset.reason)), bUnset.reason);

  var uA = mkUniverse(5, 3, 2, 'A');   // 유효 8 / 목표 10 = 0.80
  var bA = R.breadth(uA);
  eq('breadth: 목표 종목 수 10', bA.target, 10);
  eq('breadth: 유효 8', bA.valid, 8);
  eq('breadth: 상회 5', bA.up, 5);
  eq('breadth: 이하 3 (결측을 하락으로 세지 않음)', bA.down, 3);
  near('breadth: 커버리지 0.80', bA.coverage, 0.8, 1e-12);
  eq('breadth: 커버리지 0.80 → 판정 보류 아님', bA.held, false);
  near('breadth: 점수 62.5', bA.score, 62.5, 1e-12);
  near('breadth: 공개 점수 62.5', bA.scorePublic, 62.5, 1e-12);
  eq('breadth: 레벨 추세 초기 (62.5%)', bA.level.label, '추세 초기');
  eq('breadth: details 길이 = 목표', bA.details.length, 10);
  eq('breadth: 자료 부족 종목 judgement null',
    bA.details.filter(function (d) { return d.status === '자료 부족'; }).every(function (d) { return d.judgement === null; }), true);

  var uB = mkUniverse(5, 2, 3, 'B');   // 유효 7 / 10 = 0.70 → 보류
  var bB = R.breadth(uB);
  eq('breadth: 커버리지 0.70 → held', bB.held, true);
  eq('breadth: held → 레벨 판정 보류', bB.level.label, '판정 보류');
  eq('breadth: held → 공개 점수 null', bB.scorePublic, null);
  ok('breadth: 보류 사유에 커버리지', /커버리지/.test(String(bB.holdReason)), bB.holdReason);

  eq('breadth: 유효 0 → held', R.breadth(mkUniverse(0, 0, 4, 'C')).held, true);

  var bSeries2 = R.breadthSeries(mkUniverse(3, 2, 0, 'D'));
  ok('breadthSeries: 시계열 생성', bSeries2.length > 0, 'n=' + bSeries2.length);
  eq('breadthSeries: 마지막 날짜 = 데이터 마지막 날', bSeries2[bSeries2.length - 1].date, upS[upS.length - 1].date);
  eq('breadthChange: 표본 부족 → null', R.breadthChange(bSeries2), null);

  /* =========================================================
     11. 집중 경보 (breadth < 30% AND 낙폭 < 10%)
     ========================================================= */
  var uLow = mkUniverse(1, 4, 0, 'E');   // 점수 20%
  var bLow = R.breadth(uLow);
  near('집중: breadth 20%', bLow.score, 20, 1e-12);

  var concHit = R.concentrationAlert(bLow, R.drawdownOf(flatDrop(252, 5), 252));
  eq('집중: 20% & 낙폭 5% → 경보', concHit.triggered, true);
  ok('집중: 경보 사유 문구', concHit.note && /집중 경보/.test(concHit.note), concHit.note);

  var concNoDD = R.concentrationAlert(bLow, R.drawdownOf(flatDrop(252, 10), 252));
  eq('집중: 낙폭 10% 경계 → 경보 없음', concNoDD.triggered, false);
  eq('집중: 경계 판정에도 ok', concNoDD.ok, true);

  eq('집중: breadth 미설정 → ok false', R.concentrationAlert(bUnset, dd10).ok, false);
  eq('집중: breadth 보류 → ok false', R.concentrationAlert(bB, dd10).ok, false);
  eq('집중: 낙폭 없음 → ok false', R.concentrationAlert(bLow, ddShort).ok, false);

  /* =========================================================
     12. 급락·고변동성 경보 (낙폭 > 24% AND 60일 변동성 > 2×3년 중앙값)
     ========================================================= */
  function crashSeries(mode) {
    var n = 800;
    var ds = bdays(2021, 1, 4, n);
    var prices = [1000];
    var p = 1000;
    for (var i = 0; i < n - 1; i++) {
      var r;
      if (i < 700) {
        r = (i % 2 === 0) ? 0.001 : -0.001;      // 저변동 구간
      } else if (mode === 'jagged') {
        r = (i % 2 === 0) ? -0.08 : 0.03;        // 급락 + 고변동
      } else {
        r = -0.00585;                            // 급락이지만 변동성 낮음
      }
      p = p * (1 + r);
      prices.push(p);
    }
    return series(ds, prices.slice(0, n));
  }

  var crashJ = R.kospiCrash(crashSeries('jagged'));
  eq('급락: 낙폭 계산 ok', crashJ.drawdown.ok, true);
  ok('급락: 낙폭 > 24%', crashJ.drawdown.drawdown > 24, 'dd=' + crashJ.drawdown.drawdown);
  eq('급락: 변동성 경보', crashJ.volatility.alert, true);
  eq('급락: 두 조건 동시 → triggered', crashJ.triggered, true);
  ok('급락: 반등 추격 주의 문구', /반등 추격 주의/.test(String(crashJ.note)), crashJ.note);
  eq('급락: 운영 가정 3개 고지', crashJ.assumptions.length, 3);
  ok('급락: 252일 창 가정 고지', /252거래일/.test(crashJ.assumptions.join(' ')));
  ok('급락: 60거래일 준비기간 고지', /60거래일/.test(crashJ.assumptions.join(' ')));

  var crashS = R.kospiCrash(crashSeries('steady'));
  ok('급락: 낙폭은 24% 초과', crashS.drawdown.drawdown > 24, 'dd=' + crashS.drawdown.drawdown);
  eq('급락: 변동성 낮음 → 경보 없음', crashS.volatility.alert, false);
  eq('급락: 한 조건만 → triggered false', crashS.triggered, false);

  /* =========================================================
     13. krRisk 통합 (섹터 목록 미설정 정직 표시)
     ========================================================= */
  var krEmpty = R.krRisk({});
  eq('krRisk: 섹터 목록 미설정', krEmpty.universeConfigured, false);
  eq('krRisk: breadth unset', krEmpty.breadth.unset, true);
  eq('krRisk: 낙폭 계산 불가', krEmpty.drawdown.ok, false);
  eq('krRisk: 집중 경보 ok false', krEmpty.concentration.ok, false);
  eq('krRisk: 고지 3건', krEmpty.disclaimer.length, 3);
  ok('krRisk: 백테스트 성과 주장 없음 고지',
    krEmpty.disclaimer.some(function (s) { return /백테스트 성과를 주장하지 않습니다/.test(s); }));
  ok('krRisk: CNN 공포탐욕 대용 금지 고지',
    krEmpty.disclaimer.some(function (s) { return /CNN 공포·탐욕/.test(s); }));
  ok('krRisk: 운영 가정 고지',
    krEmpty.disclaimer.some(function (s) { return /운영 가정/.test(s); }));
  eq('krRisk: 낙폭 창 252 별도 설정', krEmpty.config.ddWindow, 252);
  eq('krRisk: 변동성 창 60 별도 설정', krEmpty.config.volWindow, 60);
  eq('krRisk: 3년 중앙값 준비기간 60거래일', krEmpty.config.volPrepDays, 60);

  var krFull = R.krRisk({ universe: mkUniverse(3, 2, 0, 'F'), kospi: flatDrop(300, 12) });
  eq('krRisk: 섹터 목록 설정됨', krFull.universeConfigured, true);
  near('krRisk: breadth 60%', krFull.breadth.score, 60, 1e-12);
  near('krRisk: 낙폭 12%', krFull.drawdown.drawdown, 12, 1e-9);
  eq('krRisk: 집중 경보 미충족', krFull.concentration.triggered, false);
  eq('krRisk: 코스피 최신일', krFull.lastDate.kospi, flatDrop(300, 12)[299].date);

  /* =========================================================
     결과 집계
     ========================================================= */
  var pass = 0;
  var fails = [];
  results.forEach(function (r) {
    if (r.pass) pass++;
    else fails.push(r);
  });

  var out = document.getElementById('out');
  var lines = [];
  fails.forEach(function (f) {
    lines.push('✗ ' + f.name + (f.extra ? '  (' + f.extra + ')' : ''));
  });
  lines.push('');
  lines.push(results.map(function (r) { return (r.pass ? '· ' : '× ') + r.name; }).join('\n'));
  out.textContent = lines.join('\n');

  var sum = document.getElementById('summary');
  sum.textContent = 'TOTAL ' + results.length + ' · PASS ' + pass + ' · FAIL ' + fails.length;
  sum.className = fails.length ? 'bad' : 'ok';

  fails.forEach(function (f) { console.error('FAIL: ' + f.name + ' :: ' + f.extra); });
  console.log('RISK-TEST ' + (fails.length ? 'FAIL' : 'OK') +
    ' total=' + results.length + ' pass=' + pass + ' fail=' + fails.length);

  var done = document.getElementById('done');
  done.setAttribute('data-done', '1');
  done.textContent = 'DONE';
})();
