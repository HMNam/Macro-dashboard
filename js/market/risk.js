/* =========================================================
   리스크 지표 계산 엔진 (순수 함수 · 부작용 없음)
   ---------------------------------------------------------
   이 파일은 계산만 담당합니다. 네트워크·DOM 접근 없음.
   → 브라우저(뷰)와 테스트(tests/)가 동일한 코드를 씁니다.

   [미국] 확정 월말 6개 평균 괴리율 + QQQ 변동성 경보
   [한국] 섹터 ETF Breadth + 코스피 낙폭/변동성 경보

   설계 원칙
   - 결측은 '하락'이 아니다. 유효 표본만 분모에 넣는다.
   - 분모 0 / 표본 부족 → null (0으로 대체하지 않는다).
   - 미래 데이터 혼입 금지: 기준선 중앙값은 '당일 이전'만 쓴다.
   - 임계값은 운영 초기 가설. 백테스트 성과 주장 없음.
   ========================================================= */
(function (global) {
  'use strict';

  var TRADING_DAYS = 252;

  var CFG = {
    us: {
      lookbackMonths: 6,        // 당월 포함 6개 확정 월말 단순평균
      volWindow: 20,            // 영상 20/21 혼재 → 기본 20일
      baselineYears: 3,
      volAlertRatio: 2,
      minBaseline: 60,          // 중앙값 신뢰 최소 표본(영업일)
      minReturns: 21            // 20개 수익률 + 여유
    },
    kr: {
      maWindow: 120,            // 당일 포함 120거래일
      minCoverage: 0.8,         // 커버리지 80% 미만 → 판정 보류
      changeWindow: 20,         // breadth 20거래일 변화
      /* Breadth 구간 4개 — 점수 자체보다 '지금 어느 국면이고 무엇을 하는가'가 중요하다.
         경계(70/50/30)는 운영 초기 가설이며 백테스트 성과 주장이 아니다. */
      regimes: [
        {
          code: 'trend', min: 70, label: '추세 시장', tone: 'teal', range: '70 ~ 100',
          definition: '상승 종목이 압도적. 지수가 추세를 타고 오르는 국면',
          response: '추세 추종 유지 · 지수·섹터 ETF 보유, 낙폭 확대 때만 축소'
        },
        {
          code: 'early', min: 50, label: '추세 초기', tone: 'blue', range: '50 ~ 70',
          definition: '과반이 평균 위로 돌아서며 상승 폭이 넓어지는 초기 국면',
          response: '비중 확대 검토 · 70 을 넘기 전까지는 분할 접근'
        },
        {
          code: 'weak', min: 30, label: '비추세·약세', tone: 'amber', range: '30 ~ 50',
          definition: '평균 위 종목이 소수. 지수와 개별 종목이 따로 움직이는 국면',
          response: '신규 매수 자제 · 현금 비중 확보, 종목 선택 난이도 상승'
        },
        {
          code: 'reversal', min: -1e9, label: '회복·역추세', tone: 'red', range: '0 ~ 30',
          definition: '투매로 상승 폭이 무너진 국면. 되돌림 후보이나 추세는 아직 없음',
          response: '낙폭·변동성 크면 보수적(현금) · 변동성 진정 시 지수 ETF 분할 대응'
        }
      ],
      concentrationBreadth: 30, // breadth < 30%
      concentrationDrawdown: 10,// 코스피 고점대비 낙폭 < 10% (양수)
      ddWindow: 252,            // 낙폭 창 (운영 가정)
      crashDrawdown: 24,        // 낙폭 > 24%
      volWindow: 60,            // 60거래일 연율 변동성
      baselineYears: 3,         // 직전 3년 중앙값 (운영 가정)
      volAlertRatio: 2,
      minBaseline: 60,
      volPrepDays: 60           // 3년 중앙값 산출 준비기간
    }
  };

  /* ---------------- 공통 유틸 ---------------- */

  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (v === null || v === undefined) return null;
    var s = String(v).replace(/[,\s]/g, '').replace(/^"|"$/g, '');
    if (s === '' || s === '-' || s === 'N/A' || s === 'null') return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  /** 'YYYY-MM-DD' / 'YYYY/MM/DD' / 'YYYYMMDD' → 'YYYY-MM-DD' */
  function normDate(v) {
    var s = String(v === null || v === undefined ? '' : v).trim();
    var m = s.match(/^(\d{4})[-\/.]?(\d{2})[-\/.]?(\d{2})$/);
    if (!m) return '';
    var mo = Number(m[2]), d = Number(m[3]);
    if (!(mo >= 1 && mo <= 12) || !(d >= 1 && d <= 31)) return '';
    return m[1] + '-' + m[2] + '-' + m[3];
  }

  function monthOf(date) { return String(date || '').slice(0, 7); }

  /** 시계열 정렬·정제. 같은 날짜는 뒤 값 우선. */
  function cleanSeries(rows) {
    if (!Array.isArray(rows)) return [];
    var byDate = {};
    rows.forEach(function (r) {
      if (!r) return;
      var d = normDate(r.date !== undefined ? r.date : r[0]);
      var c = num(r.close !== undefined ? r.close : (r[1] !== undefined ? r[1] : r.adjClose));
      if (!d || c === null || c <= 0) return;
      byDate[d] = c;
    });
    return Object.keys(byDate).sort().map(function (d) {
      return { date: d, close: byDate[d] };
    });
  }

  /** CSV 텍스트 → 시계열. 헤더 자동 인식(date/close 열). */
  function parseCsv(text) {
    if (!text) return [];
    var lines = String(text).replace(/^\uFEFF/, '').trim().split(/\r?\n/);
    if (lines.length < 2) return [];
    var head = lines[0].split(',').map(function (h) { return h.trim().toLowerCase(); });
    var iDate = head.indexOf('date');
    var iClose = head.indexOf('close');
    if (iClose < 0) iClose = head.indexOf('adjclose');
    if (iClose < 0) iClose = head.indexOf('adj_close');
    if (iDate < 0 || iClose < 0) return [];
    var rows = [];
    for (var i = 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      var cols = lines[i].split(',');
      rows.push({ date: cols[iDate], close: cols[iClose] });
    }
    return cleanSeries(rows);
  }

  /* ---------------- 통계 ---------------- */

  function mean(arr) {
    if (!arr || !arr.length) return null;
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i];
    return s / arr.length;
  }

  /** 표본 표준편차 (n-1). 표본 2개 미만이면 null. */
  function sampleStd(arr) {
    if (!arr || arr.length < 2) return null;
    var m = mean(arr);
    var ss = 0;
    for (var i = 0; i < arr.length; i++) {
      var d = arr[i] - m;
      ss += d * d;
    }
    var v = ss / (arr.length - 1);
    return v > 0 ? Math.sqrt(v) : 0;
  }

  function median(arr) {
    if (!arr || !arr.length) return null;
    var s = arr.slice().sort(function (a, b) { return a - b; });
    var mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  function annualizeVol(sd) {
    return sd === null ? null : sd * Math.sqrt(TRADING_DAYS);
  }

  /** 일간 단순수익률 */
  function dailyReturns(series) {
    var out = [];
    for (var i = 1; i < series.length; i++) {
      var prev = series[i - 1].close;
      var cur = series[i].close;
      if (!(prev > 0) || !isFinite(cur)) continue;
      out.push({ date: series[i].date, r: cur / prev - 1 });
    }
    return out;
  }

  /**
   * 일별 롤링 변동성 지표 시계열.
   * 각 시점 t에서 't 이하' 데이터만 사용 → 미래 혼입 없음.
   */
  function rollingVol(returns, window) {
    var out = [];
    if (!returns || returns.length < window) return out;
    for (var i = window - 1; i < returns.length; i++) {
      var slice = returns.slice(i - window + 1, i + 1).map(function (x) { return x.r; });
      out.push({ date: returns[i].date, value: annualizeVol(sampleStd(slice)) });
    }
    return out;
  }

  /** daysAgo(년) 이전 날짜 문자열 */
  function yearsBefore(dateStr, years) {
    var m = String(dateStr).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return '';
    var y = Number(m[1]) - years;
    return y + '-' + m[2] + '-' + m[3];
  }

  /* =========================================================
     미국 ① 확정 월말 괴리율
     ========================================================= */

  /** series → 월별 마지막 확정 일봉 [{month, date, close}] (오름차순) */
  function monthEnds(series) {
    var byMonth = {};
    for (var i = 0; i < series.length; i++) {
      byMonth[monthOf(series[i].date)] = series[i]; // 오름차순이므로 마지막 값이 남음
    }
    return Object.keys(byMonth).sort().map(function (m) {
      return { month: m, date: byMonth[m].date, close: byMonth[m].close };
    });
  }

  /**
   * 월봉 6개월 이동평균 대비 위치.
   * '월봉 차트에서 6개월선 위/아래'를 그대로 판정한다 — 평균에는 진행 중인
   * 이번 달까지 넣는다(월봉 차트의 마지막 봉과 같은 기준).
   * @returns {ok, months, month, close, ma, above, diffPct}
   */
  function monthlyMa(series, months) {
    months = months || CFG.us.lookbackMonths;
    var me = monthEnds(cleanSeries(series || []));
    if (me.length < months) {
      return { ok: false, months: months, above: null, reason: '월봉 ' + me.length + '개 (필요 ' + months + '개)' };
    }
    var win = me.slice(-months);
    var ma = mean(win.map(function (p) { return p.close; }));
    var last = win[win.length - 1];
    if (!(ma > 0)) return { ok: false, months: months, above: null, reason: '6개월 평균 0 (분모 없음)' };
    return {
      ok: true,
      months: months,
      month: last.month,
      lastDate: last.date,
      close: last.close,
      ma: ma,
      above: last.close > ma,
      diffPct: (last.close / ma - 1) * 100
    };
  }

  /**
   * TIP · QQQ 두 자산의 6개월선 위/아래 판독 + 그에 따른 스탠스.
   * 원칙: 하나라도 6개월선 아래면 조정이 깊어질 수 있으므로 방어적 · 현금 확보.
   */
  function usMaReading(tipSeries, qqqSeries) {
    var t = monthlyMa(tipSeries);
    var q = monthlyMa(qqqSeries);

    var out = {
      months: CFG.us.lookbackMonths,
      TIP: t, QQQ: q,
      ok: !!(t.ok && q.ok),
      below: 0, above: 0,
      stance: null
    };

    if (!out.ok) {
      out.stance = {
        code: 'insufficient', tone: 'gray', label: '자료 부족',
        detail: '월봉 ' + CFG.us.lookbackMonths + '개월이 쌓여야 6개월선을 계산합니다.',
        cash: false
      };
      return out;
    }

    if (t.above) out.above++; else out.below++;
    if (q.above) out.above++; else out.below++;

    if (out.below === 0) {
      out.stance = {
        code: 'above', tone: 'teal', label: '둘 다 6개월선 위',
        detail: 'TIP·QQQ 모두 6개월선 위입니다. 추세 유지 구간으로 공격적 접근이 가능합니다.',
        cash: false
      };
    } else if (out.below === 1) {
      out.stance = {
        code: 'mixed', tone: 'amber', label: '한쪽만 6개월선 아래',
        detail: '둘 중 하나가 6개월선 아래입니다. 조정이 깊어질 수 있어 방어적으로 접근하고 현금 비중을 확보합니다.',
        cash: true
      };
    } else {
      out.stance = {
        code: 'below', tone: 'red', label: '둘 다 6개월선 아래',
        detail: 'TIP·QQQ 모두 6개월선 아래입니다. 추세 훼손이 확인되어 방어적으로 접근하고 현금 비중을 확보합니다.',
        cash: true
      };
    }
    return out;
  }

  /**
   * 확정 월말만. 데이터의 마지막 달은 '진행 중'으로 보고 확정에서 제외.
   * (다음 달 데이터가 존재해야 그 달이 끝났음을 알 수 있다)
   */
  function confirmedMonthEnds(series) {
    var me = monthEnds(series);
    return me.length ? me.slice(0, me.length - 1) : [];
  }

  /**
   * 6개 확정 월말 단순평균 대비 괴리율.
   * @returns {avg, base[], divergence, complete, monthsUsed}
   */
  function divergenceOf(series, lookback) {
    lookback = lookback || CFG.us.lookbackMonths;
    var confirmed = confirmedMonthEnds(series);
    if (confirmed.length < lookback) {
      return {
        ok: false,
        reason: '확정 월말 ' + confirmed.length + '개 (필요 ' + lookback + '개)',
        divergence: null, avg: null, base: []
      };
    }
    var base = confirmed.slice(-lookback);
    var closes = base.map(function (m) { return m.close; });
    var avg = mean(closes);
    var lastClose = closes[closes.length - 1];
    if (!(avg > 0)) {
      return { ok: false, reason: '평균 0 (분모 없음)', divergence: null, avg: avg, base: base };
    }
    return {
      ok: true,
      avg: avg,
      base: base,
      lastClose: lastClose,
      lastDate: base[base.length - 1].date,
      divergence: lastClose / avg - 1,
      monthsUsed: base.length
    };
  }

  /**
   * 월중 잠정값: 현재 월 최신 확정 일봉을 '가종가'로 쓰고
   * 직전 5개 확정 월말과 함께 6개 평균을 낸다.
   */
  function provisionalDivergence(series, lookback) {
    lookback = lookback || CFG.us.lookbackMonths;
    var me = monthEnds(series);
    if (!me.length) return { ok: false, reason: '자료 없음', divergence: null };
    var current = me[me.length - 1];
    var prior = me.slice(0, me.length - 1).slice(-(lookback - 1));
    if (prior.length < lookback - 1) {
      return {
        ok: false,
        reason: '직전 확정 월말 ' + prior.length + '개 (필요 ' + (lookback - 1) + '개)',
        divergence: null
      };
    }
    var closes = prior.map(function (m) { return m.close; }).concat([current.close]);
    var avg = mean(closes);
    if (!(avg > 0)) return { ok: false, reason: '평균 0', divergence: null };
    return {
      ok: true,
      avg: avg,
      monthlyBase: prior,
      provisionalClose: current.close,
      provisionalDate: current.date,
      currentMonth: current.month,
      divergence: current.close / avg - 1,
      monthsUsed: closes.length,
      provisional: true
    };
  }

  /**
   * 두 자산 괴리율 → 신호.
   * 둘 다 >0 공격 / 하나라도 <0 방어 / 하나가 0이고 다른 하나가 음수 아님 → 경계
   * (보수적 기본값)
   */
  function usSignal(dTip, dQqq) {
    if (dTip === null || dQqq === null || dTip === undefined || dQqq === undefined) {
      return { code: 'insufficient', label: '자료 부족', tone: 'gray' };
    }
    if (dTip > 0 && dQqq > 0) return { code: 'aggressive', label: '공격', tone: 'teal' };
    if (dTip < 0 || dQqq < 0) return { code: 'defensive', label: '방어', tone: 'blue' };
    // 남은 경우: 둘 다 0, 또는 하나 0 + 다른 하나 >0
    return { code: 'caution', label: '경계', tone: 'amber' };
  }

  /**
   * QQQ 변동성 경보.
   * 최근 20거래일 표본표준편차 × √252
   * vs 당일 제외 직전 3년 동일 롤링 지표 중앙값
   */
  function volatilityAlert(series, cfg) {
    cfg = cfg || CFG.us;
    var returns = dailyReturns(series);
    if (returns.length < cfg.minReturns) {
      return { ok: false, reason: '수익률 표본 ' + returns.length + '개 부족', ratio: null, alert: null };
    }
    var roll = rollingVol(returns, cfg.volWindow);
    if (!roll.length) return { ok: false, reason: '롤링 계산 불가', ratio: null, alert: null };

    var today = roll[roll.length - 1];
    if (today.value === null) return { ok: false, reason: '현재 변동성 계산 불가', ratio: null, alert: null };

    // 기준선: 당일 제외 + 직전 N년
    var cutoff = yearsBefore(today.date, cfg.baselineYears);
    var baselineSeries = roll.slice(0, roll.length - 1).filter(function (p) {
      return p.value !== null && p.date >= cutoff && p.date < today.date;
    });
    var vals = baselineSeries.map(function (p) { return p.value; });

    if (vals.length < cfg.minBaseline) {
      return {
        ok: false,
        reason: '기준선 표본 ' + vals.length + '개 (필요 ' + cfg.minBaseline + '개)',
        current: today.value, ratio: null, alert: null, baselineCount: vals.length
      };
    }
    var med = median(vals);
    if (!(med > 0)) {
      return { ok: false, reason: '기준선 중앙값 0 (분모 없음)', current: today.value, ratio: null, alert: null };
    }
    var ratio = today.value / med;
    return {
      ok: true,
      current: today.value,
      currentDate: today.date,
      baselineMedian: med,
      baselineCount: vals.length,
      ratio: ratio,
      alert: ratio > cfg.volAlertRatio,
      threshold: cfg.volAlertRatio
    };
  }

  /** 참고 규칙 문구 (권장 비중·자동 주문 아님) */
  function usRule(signal, vol) {
    var notes = [];
    if (signal.code === 'aggressive' && vol && vol.alert) {
      notes.push('공격 + 변동성 경보 → 레버리지 금지');
      notes.push('기존 공격 비중의 절반 축소를 검토하는 참고 규칙');
    } else if (signal.code === 'defensive') {
      notes.push('방어 → 우선 유지');
    } else if (signal.code === 'caution') {
      notes.push('경계 → 보수적 기본값 유지, 추가 확대 보류');
    }
    notes.push('SPMO/PSQ 반반은 영상의 별도 전략 예시이며 현금과 같지 않습니다. 권장 비중·자동 주문이 아닙니다.');
    return notes;
  }

  /**
   * 미국 종합. 두 자산 시계열을 받아 확정/잠정 신호를 모두 계산.
   * @param {object} inputs {TIP: series, QQQ: series}
   */
  function usRisk(inputs, asOfRef) {
    inputs = inputs || {};
    var tip = cleanSeries(inputs.TIP || []);
    var qqq = cleanSeries(inputs.QQQ || []);

    var missing = [];
    if (!tip.length) missing.push('TIP');
    if (!qqq.length) missing.push('QQQ');

    var out = {
      ok: missing.length === 0,
      missing: missing,
      config: {
        lookbackMonths: CFG.us.lookbackMonths,
        volWindow: CFG.us.volWindow,
        baselineYears: CFG.us.baselineYears,
        volAlertRatio: CFG.us.volAlertRatio
      },
      confirmed: null,
      provisional: null,
      volatility: null,
      rule: []
    };

    if (tip.length && qqq.length) {
      var dcT = divergenceOf(tip);
      var dcQ = divergenceOf(qqq);
      var confirmedComplete = dcT.ok && dcQ.ok;

      if (confirmedComplete) {
        var sig = usSignal(dcT.divergence, dcQ.divergence);
        // 확정 신호는 다음 거래일부터 적용
        var nextDay = null;
        for (var i = 0; i < qqq.length; i++) {
          if (qqq[i].date > dcQ.lastDate) { nextDay = qqq[i].date; break; }
        }
        out.confirmed = {
          TIP: dcT, QQQ: dcQ,
          signal: sig,
          lastMonthEnd: dcQ.lastDate,
          appliesFrom: nextDay,
          complete: true
        };
      } else {
        out.confirmed = {
          TIP: dcT, QQQ: dcQ,
          signal: usSignal(null, null),
          complete: false,
          reasons: [dcT.reason, dcQ.reason].filter(Boolean)
        };
      }

      // 잠정값 (월중) — 별도 표시 전용
      var pT = provisionalDivergence(tip);
      var pQ = provisionalDivergence(qqq);
      if (pT.ok && pQ.ok) {
        out.provisional = {
          TIP: pT, QQQ: pQ,
          signal: usSignal(pT.divergence, pQ.divergence),
          note: '월중 잠정값 · 최신 확정 일봉을 가종가로 사용',
          provisional: true
        };
      } else {
        out.provisional = {
          TIP: pT, QQQ: pQ,
          signal: usSignal(null, null),
          complete: false,
          reasons: [pT.reason, pQ.reason].filter(Boolean)
        };
      }

      out.volatility = volatilityAlert(qqq);
      /* 월봉 6개월선 위/아래 — '지금 어느 쪽에 있는지'를 문장으로 남긴다 */
      out.ma = usMaReading(tip, qqq);
      var effSignal = (out.confirmed && out.confirmed.complete)
        ? out.confirmed.signal
        : out.provisional.signal;
      out.rule = usRule(effSignal, out.volatility);
      out.effectiveSignal = effSignal;
      out.effectiveMode = (out.confirmed && out.confirmed.complete) ? 'confirmed' : 'provisional';
      /* 6개월선 판독이 '방어'를 말하면 규칙 문구 맨 앞에 근거로 붙인다 */
      if (out.ma && out.ma.stance && out.ma.stance.cash) {
        out.rule = [out.ma.stance.label + ' → ' + out.ma.stance.detail].concat(out.rule);
      }
    }

    out.lastDate = {
      TIP: tip.length ? tip[tip.length - 1].date : null,
      QQQ: qqq.length ? qqq[qqq.length - 1].date : null
    };
    return out;
  }

  /* =========================================================
     한국 ② Breadth · 집중 · 급락
     ========================================================= */

  /** Breadth 점수 → 국면(추세 시장 / 추세 초기 / 비추세·약세 / 회복·역추세) */
  function levelOf(score) {
    if (score === null || score === undefined) return { code: 'held', label: '판정 보류', tone: 'gray' };
    var rg = CFG.kr.regimes;
    for (var i = 0; i < rg.length; i++) {
      if (score >= rg[i].min) {
        return {
          code: rg[i].code, label: rg[i].label, tone: rg[i].tone,
          range: rg[i].range, definition: rg[i].definition, response: rg[i].response
        };
      }
    }
    return { code: 'held', label: '판정 보류', tone: 'gray' };
  }

  /** 구간 정의 목록(화면 표시용 사본) */
  function regimes() {
    return CFG.kr.regimes.map(function (r) {
      return {
        code: r.code, label: r.label, tone: r.tone, range: r.range,
        definition: r.definition, response: r.response
      };
    });
  }

  /**
   * 국면별 '오늘의 대응' — 같은 회복·역추세 구간이라도
   * 낙폭이 크고 변동성이 살아 있으면 보수적으로, 변동성이 진정되면 지수 ETF 분할 대응.
   * 구간 문구를 그대로 읊지 않고 현재 수치로 조건을 판정해 한 줄로 정리한다.
   * @param {object} level levelOf() 결과
   * @param {object} dd     drawdownOf() 결과
   * @param {object} crash  kospiCrash() 결과
   */
  function regimeAction(level, dd, crash) {
    if (!level || level.code === 'held') {
      return { code: 'held', tone: 'gray', headline: '판정 보류', detail: '커버리지가 부족해 국면을 판정하지 않습니다.' };
    }

    var ddOk = !!(dd && dd.ok);
    var drawdown = ddOk ? dd.drawdown : null;
    var volOk = !!(crash && crash.volatility && crash.volatility.ok);
    var volRatio = volOk ? crash.volatility.ratio : null;
    var crashHit = !!(crash && crash.triggered);

    if (level.code === 'reversal') {
      /* 역추세 구간의 핵심 분기: 낙폭·변동성이 크면 현금, 진정되면 지수 ETF */
      if (crashHit) {
        return {
          code: 'reversal-hold', tone: 'red', headline: '보수적 · 현금 우선',
          detail: (drawdown !== null ? '낙폭 ' + drawdown.toFixed(1) + '%' : '낙폭 자료 부족') +
            (volRatio !== null ? ' · 변동성 ' + volRatio.toFixed(2) + '배' : '') +
            ' → 급락·고변동성 조건이 함께 켜졌습니다. 반등 추격보다 현금 확보가 우선입니다.'
        };
      }
      if (volOk && volRatio !== null && volRatio < 1.2) {
        return {
          code: 'reversal-enter', tone: 'teal', headline: '지수 ETF 분할 대응 검토',
          detail: (drawdown !== null ? '낙폭 ' + drawdown.toFixed(1) + '%' : '낙폭 자료 부족') +
            ' · 변동성 ' + volRatio.toFixed(2) + '배(진정) → 추세는 아직 없지만 변동성이 가라앉아 분할 접근 구간입니다.'
        };
      }
      return {
        code: 'reversal-wait', tone: 'amber', headline: '관망 · 변동성 진정 대기',
        detail: (drawdown !== null ? '낙폭 ' + drawdown.toFixed(1) + '%' : '낙폭 자료 부족') +
          (volRatio !== null ? ' · 변동성 ' + volRatio.toFixed(2) + '배' : '') +
          ' → 급락 경보는 아니지만 변동성이 아직 높습니다. 진정 확인 후 지수 ETF 로 대응합니다.'
      };
    }

    if (level.code === 'weak') {
      return {
        code: 'weak', tone: 'amber', headline: '신규 매수 자제 · 현금 확보',
        detail: '상승 종목이 소수입니다. 지수가 버텨도 종목 확산이 없으면 조정이 깊어질 수 있습니다.'
      };
    }

    if (level.code === 'early') {
      return {
        code: 'early', tone: 'blue', headline: '비중 확대 검토 · 분할 접근',
        detail: '과반이 평균 위로 돌아섰습니다. 70 을 넘겨 추세 시장이 확인될 때까지 나눠서 접근합니다.'
      };
    }

    return {
      code: 'trend', tone: 'teal', headline: '추세 추종 유지',
      detail: '상승 폭이 넓은 구간입니다. 낙폭이 확대되기 전까지 보유를 유지합니다.'
    };
  }

  /** 코스피 낙폭(%) — 252거래일 고점 대비, 양수 */
  function drawdownOf(series, window) {
    window = window || CFG.kr.ddWindow;
    if (!series || !series.length) return { ok: false, reason: '코스피 자료 없음', drawdown: null };
    var win = series.slice(-window);
    if (win.length < Math.min(window, 60)) {
      return { ok: false, reason: '낙폭 창 표본 ' + win.length + '개 부족', drawdown: null };
    }
    var peak = -Infinity, peakDate = null;
    win.forEach(function (p) {
      if (p.close > peak) { peak = p.close; peakDate = p.date; }
    });
    var last = win[win.length - 1];
    if (!(peak > 0)) return { ok: false, reason: '고점 0 (분모 없음)', drawdown: null };
    return {
      ok: true,
      window: window,
      samples: win.length,
      peak: peak,
      peakDate: peakDate,
      last: last.close,
      lastDate: last.date,
      drawdown: ((peak - last.close) / peak) * 100
    };
  }

  /**
   * 섹터 ETF Breadth.
   * 당일 수정종가 > 당일 포함 120거래일 평균 → 상회
   * score = 상회 수 / 유효 수 × 100
   * coverage < 80% → 판정 보류
   */
  function breadth(universe, cfg) {
    cfg = cfg || CFG.kr;
    universe = Array.isArray(universe) ? universe : [];
    if (!universe.length) {
      return {
        ok: false, unset: true,
        reason: '섹터 ETF 목록 미설정',
        target: 0, valid: 0, up: 0, coverage: 0,
        score: null, level: levelOf(null), details: []
      };
    }

    var details = [];
    var valid = 0, up = 0;

    universe.forEach(function (etf) {
      var rows = cleanSeries(etf.series || []);
      var base = {
        ticker: etf.ticker || '?',
        name: etf.name || '',
        sector: etf.sector || '',
        samples: rows.length
      };
      if (rows.length < cfg.maWindow) {
        base.status = '자료 부족';
        base.reason = rows.length + '/' + cfg.maWindow + '거래일';
        base.judgement = null;
        details.push(base);
        return;
      }
      var win = rows.slice(-cfg.maWindow);
      var closes = win.map(function (p) { return p.close; });
      var ma = mean(closes);
      if (!(ma > 0)) {
        base.status = '계산 불가';
        base.reason = '평균 0';
        base.judgement = null;
        details.push(base);
        return;
      }
      var last = rows[rows.length - 1];
      var isUp = last.close > ma;
      valid++;
      if (isUp) up++;
      base.status = isUp ? '평균 상회' : '평균 이하';
      base.judgement = isUp ? 'up' : 'down';
      base.close = last.close;
      base.ma = ma;
      base.diffPct = (last.close / ma - 1) * 100;
      base.lastDate = last.date;
      details.push(base);
    });

    var target = universe.length;
    var coverage = target > 0 ? valid / target : 0;
    var score = valid > 0 ? (up / valid) * 100 : null;
    var held = coverage < cfg.minCoverage || valid === 0;

    return {
      ok: valid > 0,
      unset: false,
      target: target,
      valid: valid,
      up: up,
      down: valid - up,
      coverage: coverage,
      coveragePct: coverage * 100,
      score: score,
      // 커버리지 미달이면 점수를 '판정'으로 쓰지 않는다(참고 수치로만 남김)
      scorePublic: held ? null : score,
      held: held,
      holdReason: held
        ? (valid === 0 ? '유효 종목 0개' : '커버리지 ' + (coverage * 100).toFixed(0) + '% < ' + (cfg.minCoverage * 100) + '%')
        : null,
      level: held ? levelOf(null) : levelOf(score),
      details: details
    };
  }

  /** 날짜별 breadth 시계열 (20거래일 변화 계산용) */
  function breadthSeries(universe, cfg) {
    cfg = cfg || CFG.kr;
    universe = Array.isArray(universe) ? universe : [];
    if (!universe.length) return [];

    // ETF별 날짜 → (종가 > 120일 평균) 여부
    var maps = [];
    var allDates = {};
    universe.forEach(function (etf) {
      var rows = cleanSeries(etf.series || []);
      if (rows.length < cfg.maWindow) return;
      var flags = {};
      for (var i = cfg.maWindow - 1; i < rows.length; i++) {
        var win = rows.slice(i - cfg.maWindow + 1, i + 1);
        var ma = mean(win.map(function (p) { return p.close; }));
        if (!(ma > 0)) continue;
        flags[rows[i].date] = rows[i].close > ma ? 1 : 0;
        allDates[rows[i].date] = 1;
      }
      maps.push(flags);
    });
    if (!maps.length) return [];

    var dates = Object.keys(allDates).sort();
    var out = [];
    dates.forEach(function (d) {
      var valid = 0, up = 0;
      maps.forEach(function (flags) {
        if (flags[d] === undefined) return;
        valid++;
        if (flags[d]) up++;
      });
      if (!valid) return;
      var coverage = universe.length ? valid / universe.length : 0;
      out.push({
        date: d,
        valid: valid,
        up: up,
        coverage: coverage,
        score: (up / valid) * 100,
        held: coverage < cfg.minCoverage
      });
    });
    return out;
  }

  /** breadth 변화 (N거래일 전 대비, %p) */
  function breadthChange(series, window) {
    window = window || CFG.kr.changeWindow;
    if (!series || series.length <= window) return null;
    var cur = series[series.length - 1];
    var prev = series[series.length - 1 - window];
    if (!cur || !prev || cur.held || prev.held) return null;
    return {
      window: window,
      from: prev.score,
      to: cur.score,
      delta: cur.score - prev.score,
      fromDate: prev.date,
      toDate: cur.date
    };
  }

  /** 코스피 급락·고변동성 경보 */
  function kospiCrash(kospiSeries, cfg) {
    cfg = cfg || CFG.kr;
    var dd = drawdownOf(kospiSeries, cfg.ddWindow);
    var volRes = volatilityAlert(kospiSeries, {
      volWindow: cfg.volWindow,
      baselineYears: cfg.baselineYears,
      volAlertRatio: cfg.volAlertRatio,
      minBaseline: cfg.minBaseline,
      minReturns: cfg.volWindow + 1
    });

    var ddOk = dd.ok && dd.drawdown > cfg.crashDrawdown;
    var volOk = volRes.ok && volRes.alert;
    var triggered = ddOk && volOk;

    var reasons = [];
    if (!dd.ok) reasons.push('낙폭: ' + dd.reason);
    else if (ddOk) reasons.push('낙폭 ' + dd.drawdown.toFixed(1) + '% > ' + cfg.crashDrawdown + '%');
    else reasons.push('낙폭 ' + dd.drawdown.toFixed(1) + '% ≤ ' + cfg.crashDrawdown + '%');

    if (!volRes.ok) reasons.push('변동성: ' + volRes.reason);
    else if (volOk) reasons.push('변동성 배율 ' + volRes.ratio.toFixed(2) + ' > ' + cfg.volAlertRatio);
    else reasons.push('변동성 배율 ' + volRes.ratio.toFixed(2) + ' ≤ ' + cfg.volAlertRatio);

    return {
      ok: dd.ok && volRes.ok,
      triggered: triggered,
      drawdown: dd,
      volatility: volRes,
      reasons: reasons,
      note: triggered ? '급락·고변동성 경보 · 반등 추격 주의' : null,
      assumptions: [
        '낙폭 창 ' + cfg.ddWindow + '거래일 (운영 가정)',
        '변동성 ' + cfg.volWindow + '거래일 연율화, 직전 ' + cfg.baselineYears + '년 중앙값 대비 (운영 가정)',
        '3년 중앙값 산출 준비기간 ' + cfg.volPrepDays + '거래일'
      ]
    };
  }

  /** 집중 경보: breadth < 30% 이고 코스피 낙폭 < 10% */
  function concentrationAlert(breadthRes, dd, cfg) {
    cfg = cfg || CFG.kr;
    if (!breadthRes || breadthRes.unset) {
      return { ok: false, triggered: false, reason: '섹터 ETF 미설정' };
    }
    if (breadthRes.held || breadthRes.score === null) {
      return { ok: false, triggered: false, reason: 'breadth 판정 보류' };
    }
    if (!dd || !dd.ok) {
      return { ok: false, triggered: false, reason: '코스피 낙폭 계산 불가' };
    }
    var b = breadthRes.score;
    var d = dd.drawdown;
    var bOk = b < cfg.concentrationBreadth;
    var dOk = d < cfg.concentrationDrawdown;
    return {
      ok: true,
      triggered: bOk && dOk,
      breadth: b,
      drawdown: d,
      reasons: [
        'breadth ' + b.toFixed(1) + '% ' + (bOk ? '< ' : '≥ ') + cfg.concentrationBreadth + '%',
        '낙폭 ' + d.toFixed(1) + '% ' + (dOk ? '< ' : '≥ ') + cfg.concentrationDrawdown + '%'
      ],
      note: (bOk && dOk)
        ? '지수는 고점 근처인데 상승 종목이 적음 → 집중 경보'
        : null
    };
  }

  /**
   * 한국 종합.
   * @param {object} inputs {universe:[{ticker,series}], kospi: series}
   */
  function krRisk(inputs) {
    inputs = inputs || {};
    var universe = Array.isArray(inputs.universe) ? inputs.universe : [];
    var kospi = cleanSeries(inputs.kospi || []);

    var b = breadth(universe);
    var dd = drawdownOf(kospi, CFG.kr.ddWindow);
    var bSeries = breadthSeries(universe);
    var bChange = breadthChange(bSeries);
    var conc = concentrationAlert(b, dd);
    var crash = kospiCrash(kospi);

    return {
      ok: b.ok || dd.ok,
      universeConfigured: universe.length > 0,
      breadth: b,
      breadthSeries: bSeries,
      breadthChange: bChange,
      drawdown: dd,
      concentration: conc,
      crash: crash,
      lastDate: {
        kospi: kospi.length ? kospi[kospi.length - 1].date : null
      },
      config: {
        maWindow: CFG.kr.maWindow,
        minCoverage: CFG.kr.minCoverage,
        regimes: CFG.kr.regimes,
        concentrationBreadth: CFG.kr.concentrationBreadth,
        concentrationDrawdown: CFG.kr.concentrationDrawdown,
        ddWindow: CFG.kr.ddWindow,
        crashDrawdown: CFG.kr.crashDrawdown,
        volWindow: CFG.kr.volWindow,
        volBaselineYears: CFG.kr.baselineYears,
        volPrepDays: CFG.kr.volPrepDays,
        baselineYears: CFG.kr.baselineYears
      },
      disclaimer: [
        '이 임계값은 운영 초기 가설입니다. 백테스트 성과를 주장하지 않습니다.',
        'CNN 공포·탐욕을 한국 시장 폭 대용으로 쓰지 않으며, 시장 공통 합산 점수를 만들지 않습니다.',
        252 + '일 창과 한국 비교기간 3년은 영상에서 확정되지 않은 운영 가정입니다.'
      ]
    };
  }

  global.MMRisk = {
    CFG: CFG,
    TRADING_DAYS: TRADING_DAYS,
    // 공통
    normDate: normDate,
    cleanSeries: cleanSeries,
    parseCsv: parseCsv,
    mean: mean,
    sampleStd: sampleStd,
    median: median,
    annualizeVol: annualizeVol,
    dailyReturns: dailyReturns,
    rollingVol: rollingVol,
    // 미국
    monthEnds: monthEnds,
    monthlyMa: monthlyMa,
    usMaReading: usMaReading,
    confirmedMonthEnds: confirmedMonthEnds,
    divergenceOf: divergenceOf,
    provisionalDivergence: provisionalDivergence,
    usSignal: usSignal,
    usRule: usRule,
    volatilityAlert: volatilityAlert,
    usRisk: usRisk,
    // 한국
    levelOf: levelOf,
    regimes: regimes,
    regimeAction: regimeAction,
    drawdownOf: drawdownOf,
    breadth: breadth,
    breadthSeries: breadthSeries,
    breadthChange: breadthChange,
    kospiCrash: kospiCrash,
    concentrationAlert: concentrationAlert,
    krRisk: krRisk
  };
})(window);
