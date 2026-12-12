/* =========================================================
   리스크 지표 뷰 헬퍼 (개요 배지 / 포지셔닝 상세 / 업데이트 품질)
   ---------------------------------------------------------
   - 계산은 js/market/risk.js (순수 함수) 가 담당합니다.
   - 데이터는 js/market/risk-data.js 가 '동일출처'에서만 읽습니다.
   - 실데이터가 없으면 숫자를 꾸미지 않고 '미연결 / 미설정 / 자료 부족'으로
     정직하게 표시합니다. 자동 갱신은 켜지 않으며, 그렇게 주장하지 않습니다.
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var R = global.MMRisk;
  var D = global.MMRiskData;

  var state = { loaded: false, error: null, summary: null, usR: null, krR: null };
  var listeners = [];
  var promise = null;

  function compute(src) {
    var s = src || D.state();
    state.summary = D.summary(s);
    state.usR = R.usRisk(D.usInputs(s));
    state.krR = R.krRisk(D.krInputs(s));
    state.error = s.error || null;
    state.loaded = true;
    return state;
  }

  /**
   * 최초 1회만 읽는다. 데이터가 도착하면 등록된 콜백을 호출해 화면을 다시 그린다.
   * (뷰가 이미 캐시로 렌더한 뒤이므로 즉시 호출하지 않는다 → 무한 재귀 없음)
   */
  function ensure(cb) {
    if (typeof cb === 'function') listeners.push(cb);
    if (state.loaded) return Promise.resolve(state);
    if (promise) return promise;
    promise = D.load().then(function (s) {
      compute(s);
      var ls = listeners.slice();
      listeners.length = 0;
      ls.forEach(function (fn) {
        try { fn(state); } catch (e) { console.warn('[risk-view] 재렌더 실패', e); }
      });
      return state;
    }, function (e) {
      state.error = String((e && e.message) || e);
      state.loaded = true;
      return state;
    });
    return promise;
  }

  /** 화면 진입 시점 갱신(사용자가 '다시 읽기'를 누를 때) */
  function reload() {
    promise = null;
    state.loaded = false;
    return D.load(true).then(function (s) {
      compute(s);
      return state;
    });
  }

  function userFiles(picked) {
    promise = null;
    state.loaded = false;
    return D.fromFiles(picked).then(function (s) {
      compute(s);
      return state;
    });
  }

  function get() { return state; }

  /* ---------------- 표시 헬퍼 ---------------- */

  function tagCls(tone) {
    return tone && tone !== 'gray' ? 'tag ' + tone : 'tag';
  }

  function pct(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    var d = digits === undefined ? 2 : digits;
    return (v > 0 ? '+' : '') + (v * 100).toFixed(d) + '%';
  }

  function pctRaw(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    var d = digits === undefined ? 1 : digits;
    return (v > 0 ? '+' : '') + Number(v).toFixed(d) + '%';
  }

  function num(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    return U.fmtNum(v, digits);
  }

  function dateText(d) {
    return d ? U.fmtAsOf(d) : '-';
  }

  function collectionText(s) {
    if (!s || !s.fetchedAt) return '-';
    return U.fmtDateTime(s.fetchedAt);
  }

  /* =========================================================
     1) 개요 배지
     ---------------------------------------------------------
     배지마다 '가능한 상태 전체'를 한 줄로 늘어놓고 현재 상태만 강조한다.
     (예: 미국 신호 → 공격 · 경계 · 방어 중 지금 '방어')
     이렇게 해야 '방어'가 어느 쪽 끝인지, 한 단계 남았는지가 눈에 들어온다.
     ========================================================= */

  /**
   * 상태 사다리. 가능한 상태를 모두 보여주고 현재 것만 밝게 만든다.
   * @param {Array} items [{code,label,tone,hint,na}]
   * @param {string} currentCode 현재 상태 code
   * @param {object} [opts] {aria, note}
   */
  function scaleHtml(items, currentCode, opts) {
    opts = opts || {};
    var found = false;
    var chips = items.map(function (it) {
      var now = it.code === currentCode;
      if (now) found = true;
      return '<span class="risk-scale-item tone-' + (it.tone || 'gray') +
        (now ? ' is-now' : '') + (it.na ? ' is-na' : '') + '"' +
        (it.hint ? ' title="' + U.esc(it.hint) + '"' : '') + '>' +
        '<span class="dot" aria-hidden="true"></span>' + U.esc(it.label) + '</span>';
    }).join('<span class="risk-scale-sep" aria-hidden="true">›</span>');

    return '<div class="risk-scale' + (found ? '' : ' is-unknown') + '"' +
      ' role="list" aria-label="' + U.esc(opts.aria || '가능한 상태') + '">' + chips + '</div>' +
      (opts.note ? '<p class="risk-scale-note">' + U.esc(opts.note) + '</p>' : '');
  }

  /** 불리언 경보 2단 사다리 (없음 → 발생) */
  function alertScale(ok, triggered, labelNow, labelHit) {
    if (!ok) {
      return '<span class="risk-scale is-unknown" role="list">' +
        '<span class="risk-scale-item tone-gray is-now"><span class="dot"></span>판정 불가</span>' +
        '</span>';
    }
    return scaleHtml([
      { code: 'off', label: labelNow || '없음', tone: 'teal' },
      { code: 'on', label: labelHit || '경보', tone: 'red' }
    ], triggered ? 'on' : 'off');
  }

  /** 유효 신호의 괴리율 두 줄 */
  function usDivergenceText(usR) {
    if (!usR || !usR.ok) return '';
    var src = (usR.confirmed && usR.confirmed.complete) ? usR.confirmed : usR.provisional;
    if (!src || !src.TIP || !src.QQQ) return '';
    var t = src.TIP.divergence, q = src.QQQ.divergence;
    if (!isFinite(t) || !isFinite(q)) return '';
    return 'TIP ' + pct(t) + ' · QQQ ' + pct(q);
  }

  /* 한국 수급 폭 사다리 — 4구간 (risk.js 의 regimes 와 같은 순서·이름) */
  function breadthLadder() {
    return [
      { code: '추세 시장', label: '추세 시장', tone: 'teal', hint: 'Breadth 70% 이상 · 추세 추종 유지' },
      { code: '추세 초기', label: '추세 초기', tone: 'blue', hint: 'Breadth 50~70% · 비중 확대 검토' },
      { code: '비추세·약세', label: '비추세·약세', tone: 'amber', hint: 'Breadth 30~50% · 현금 비중 확보' },
      { code: '회복·역추세', label: '회복·역추세', tone: 'red', hint: 'Breadth 30% 미만 · 변동성 진정 시 분할 대응' },
      { code: 'held', label: '판정 보류', tone: 'gray', na: true, hint: '커버리지 80% 미만' }
    ];
  }

  /** Breadth 0~100% 위치 막대 — 숫자 하나보다 '어디쯤인지'가 먼저 보이게 */
  function breadthBar(score) {
    if (score === null || score === undefined || !isFinite(score)) return '';
    var v = Math.max(0, Math.min(100, score));
    return '' +
      '<div class="risk-gauge" aria-hidden="true">' +
        '<div class="risk-gauge-track">' +
          '<span class="risk-gauge-zone z-red" style="width:30%"></span>' +
          '<span class="risk-gauge-zone z-amber" style="width:20%"></span>' +
          '<span class="risk-gauge-zone z-blue" style="width:20%"></span>' +
          '<span class="risk-gauge-zone z-teal" style="width:30%"></span>' +
          '<span class="risk-gauge-mark" style="left:' + v + '%"></span>' +
        '</div>' +
        '<div class="risk-gauge-legend"><span>0</span><span>30</span><span>50</span><span>70</span><span>100</span></div>' +
      '</div>';
  }

  /* 미국 신호 사다리 — 공격 / 경계 / 방어 (+ 자료 부족) */
  function usLadder() {
    return [
      { code: 'aggressive', label: '공격', tone: 'teal', hint: 'TIP·QQQ 괴리율이 둘 다 0보다 큼' },
      { code: 'caution', label: '경계', tone: 'amber', hint: '한쪽이 0이고 다른 쪽이 음수가 아님' },
      { code: 'defensive', label: '방어', tone: 'blue', hint: '둘 중 하나라도 0보다 작음' },
      { code: 'insufficient', label: '자료 부족', tone: 'gray', na: true, hint: 'TIP·QQQ 확정 월말이 6개월 미만' }
    ];
  }

  /**
   * 월봉 6개월선 위/아래 — 사용자가 확인하려는 그 기준을 그대로 적는다.
   * '위'/'아래' 단어를 먼저 보여주고, 얼마나 떨어져 있는지를 뒤에 붙인다.
   */
  function maRow(name, m) {
    if (!m || !m.ok) {
      return '<div class="risk-ma-row is-na">' +
        '<span class="risk-ma-k">' + U.esc(name) + '</span>' +
        '<span class="risk-ma-state">판정 불가</span>' +
        '<span class="risk-ma-n">' + U.esc((m && m.reason) || '월봉 자료 부족') + '</span>' +
      '</div>';
    }
    var up = m.above;
    return '<div class="risk-ma-row ' + (up ? 'is-above' : 'is-below') + '">' +
      '<span class="risk-ma-k">' + U.esc(name) + '</span>' +
      '<span class="risk-ma-state">6개월선 ' + (up ? '위' : '아래') + '</span>' +
      '<span class="risk-ma-n mono">' +
        num(m.close, 2) + ' vs ' + num(m.ma, 2) +
        ' <span class="' + (up ? 'up' : 'down') + '">' + pctRaw(m.diffPct, 2) + '</span>' +
        '<span class="cell-sub"> ' + U.esc(m.month) + ' 월봉</span>' +
      '</span>' +
    '</div>';
  }

  function usMaBlock(usR) {
    var ma = usR && usR.ma;
    if (!ma) return '';
    var st = ma.stance || { tone: 'gray', label: '자료 부족', detail: '' };
    return '' +
      '<div class="risk-ma">' +
        '<div class="risk-ma-head">' +
          '<span class="risk-ma-title">월봉 6개월선 위치</span>' +
          '<span class="' + tagCls(st.tone) + '">' + U.esc(st.label) + '</span>' +
        '</div>' +
        maRow('TIP', ma.TIP) +
        maRow('QQQ', ma.QQQ) +
        '<p class="risk-ma-detail">' + U.esc(st.detail) + '</p>' +
      '</div>';
  }

  /* 구간별 '지금 무엇을 하는가' — 같은 구간이라도 낙폭·변동성으로 분기한다 */
  function regimeActionHtml(krR) {
    var R = global.MMRisk;
    if (!R || typeof R.regimeAction !== 'function') return '';
    var b = krR && krR.breadth;
    if (!b || !b.level) return '';
    var act = R.regimeAction(b.level, krR.drawdown, krR.crash);
    if (!act) return '';
    return '' +
      '<div class="risk-action tone-' + U.esc(act.tone) + '">' +
        '<span class="risk-action-k">지금 대응</span>' +
        '<span class="risk-action-h">' + U.esc(act.headline) + '</span>' +
        '<span class="risk-action-d">' + U.esc(act.detail) + '</span>' +
      '</div>';
  }

  function usBadge(usR, summary) {
    var connected = summary && summary.us && summary.us.connected;
    var label, tone, note, foot;

    var curCode = 'insufficient';
    var note = '실데이터 미연결';
    var extra = '';

    if (!usR || !usR.ok) {
      label = '자료 부족'; tone = 'gray';
      foot = '<span class="tag">TIP 6개 확정 월말 필요</span><span class="muted small">연결 전에는 신호를 만들지 않습니다</span>';
    } else {
      var sig = usR.effectiveSignal || { label: '자료 부족', tone: 'gray', code: 'insufficient' };
      label = sig.label; tone = sig.tone; curCode = sig.code || 'insufficient';
      var mode = usR.effectiveMode === 'confirmed' ? '확정 월말 기준' : '월중 잠정 기준';
      note = mode + (usR.confirmed && usR.confirmed.lastMonthEnd
        ? ' · ' + dateText(usR.confirmed.lastMonthEnd) : '');
      var vol = usR.volatility;
      var volTag = !vol || !vol.ok
        ? '<span class="tag">변동성 계산 불가</span>'
        : (vol.alert
          ? '<span class="tag red">변동성 경보 ' + num(vol.ratio, 2) + '배</span>'
          : '<span class="tag teal">변동성 정상 ' + num(vol.ratio, 2) + '배</span>');
      foot = volTag + '<span class="muted small">' +
        (usR.effectiveMode === 'confirmed' ? '확정 신호' : '잠정값 · 다음 확정 전까지 참고용') + '</span>';
      extra = usDivergenceText(usR);
    }

    return '' +
      '<article class="card card-tight risk-badge">' +
        '<div class="kpi-label">미국 신호 · TIP / QQQ</div>' +
        '<div class="risk-signal"><span class="' + tagCls(tone) + '">' + U.esc(label) + '</span>' +
          '<span class="risk-sig-note">' + U.esc(note) + '</span></div>' +
        scaleHtml(usLadder(), curCode, {
          aria: '미국 신호 가능한 상태',
          note: '공격 = 둘 다 +, 경계 = 한쪽 0, 방어 = 하나라도 −'
        }) +
        usMaBlock(usR) +
        '<div class="kpi-foot">' + (extra ? '<span class="tag">' + U.esc(extra) + '</span>' : '') + foot + '</div>' +
        (connected ? '' : '<div class="risk-foot-note">미국 시세는 아직 연결되지 않았습니다.</div>') +
      '</article>';
  }

  function krBreadthBadge(krR, summary) {
    var b = krR && krR.breadth;
    var label, tone, note, foot;

    var curCode = 'held';
    var bar = '';

    if (!b || b.unset) {
      label = '미설정'; tone = 'gray';
      note = '섹터 ETF 목록 미설정';
      foot = '<span class="tag">확인된 고정 목록 없음</span><span class="muted small">영상의 45종목 목록은 확인되지 않음</span>';
    } else if (b.held) {
      label = '판정 보류'; tone = 'gray';
      note = b.holdReason || '커버리지 부족';
      foot = '<span class="tag">유효 ' + b.valid + ' / 목표 ' + b.target + '</span>' +
        '<span class="muted small">결측을 하락으로 세지 않습니다</span>';
      curCode = 'held';
    } else {
      label = b.level.label; tone = b.level.tone;
      note = 'Breadth ' + num(b.scorePublic, 1) + '% · 120거래일 평균 상회';
      foot = '<span class="tag">유효 ' + b.valid + ' / ' + b.target + '</span>' +
        '<span class="tag">커버리지 ' + num(b.coveragePct, 0) + '%</span>';
      curCode = b.level.label;
      bar = breadthBar(b.scorePublic);
    }

    return '' +
      '<article class="card card-tight risk-badge">' +
        '<div class="kpi-label">한국 수급 폭 · 섹터 Breadth</div>' +
        '<div class="risk-signal"><span class="' + tagCls(tone) + '">' + U.esc(label) + '</span>' +
          '<span class="risk-sig-note">' + U.esc(note) + '</span></div>' +
        scaleHtml(breadthLadder(), curCode, {
          aria: '한국 수급 폭 가능한 상태',
          note: '0~30 회복·역추세 / 30~50 비추세·약세 / 50~70 추세 초기 / 70+ 추세 시장'
        }) +
        bar +
        regimeActionHtml(krR) +
        '<div class="kpi-foot">' + foot + '</div>' +
      '</article>';
  }

  /* 구간별 정의·대응 안내 — 점수 하나로는 '왜 이 대응인지'가 안 보인다.
     4구간을 표로 펼치고 현재 구간만 강조한다. */
  function breadthGuideHtml(krR) {
    var R = global.MMRisk;
    if (!R || typeof R.regimes !== 'function') return '';
    var b = krR && krR.breadth;
    var curCode = (b && b.level && !b.held) ? b.level.code : null;
    var curLabel = (b && b.level && !b.held) ? b.level.label : '판정 보류';
    var score = (b && b.scorePublic !== null && b.scorePublic !== undefined) ? b.scorePublic : null;

    var rows = R.regimes().map(function (r) {
      var now = r.code === curCode;
      return '<div class="risk-guide-row tone-' + U.esc(r.tone) + (now ? ' is-now' : '') + '">' +
        '<span class="rg-name"><span class="dot" aria-hidden="true"></span>' + U.esc(r.label) +
          (now ? '<span class="rg-now-tag">현재</span>' : '') + '</span>' +
        '<span class="rg-range mono">' + U.esc(r.range) + '</span>' +
        '<span class="rg-def">' + U.esc(r.definition) + '</span>' +
        '<span class="rg-act">' + U.esc(r.response) + '</span>' +
      '</div>';
    }).join('');

    /* 역추세 구간의 두 갈래 — 임계값을 숫자로 노출해 로직을 그대로 보여준다 */
    var cfg = (krR && krR.config) || {};
    var ddT = cfg.crashDrawdown === undefined ? 24 : cfg.crashDrawdown;
    var volT = cfg.volAlertRatio === undefined ? 2 : cfg.volAlertRatio;
    var act = (b && b.level && R.regimeAction)
      ? R.regimeAction(b.level, krR.drawdown, krR.crash) : null;

    var split = '' +
      '<div class="risk-guide-split">' +
        '<span class="rg-split-k">회복·역추세 구간의 분기</span>' +
        '<span class="rg-split-i"><b>낙폭 &gt; ' + ddT + '%</b> 이고 <b>변동성 &gt; ' + volT + '배</b>' +
          ' → 보수적 · 현금 비중 확보</span>' +
        '<span class="rg-split-i"><b>변동성 진정</b>(&lt; 1.2배)' +
          ' → 지수 ETF 분할 대응 검토</span>' +
      '</div>';

    return '' +
      '<details class="risk-guide" open>' +
        '<summary class="risk-guide-sum">' +
          '<span class="rg-title">브레스 스코어 구간별 정의 · 대응</span>' +
          '<span class="rg-sub">' +
            (score === null ? '판정 보류' : '현재 ' + U.esc(curLabel) + ' · Breadth ' + num(score, 1) + '%') +
          '</span>' +
        '</summary>' +
        '<div class="risk-guide-table">' + rows + '</div>' +
        split +
        (act ? '<p class="risk-guide-note"><b>지금</b> · ' + U.esc(act.headline) + ' — ' + U.esc(act.detail) + '</p>' : '') +
        '<p class="risk-guide-note muted">경계 70 / 50 / 30 은 운영 초기 가설입니다. 백테스트 성과를 주장하지 않습니다.</p>' +
      '</details>';
  }

  function krAlertBadge(krR) {
    var conc = krR && krR.concentration;
    var crash = krR && krR.crash;
    var notes = [];

    /* 두 경보 중 몇 개가 켜졌는지 — '집중 경보 없음'만 보면 모수를 알 수 없다 */
    var total = 0, hit = 0, hitTone = 'teal';
    if (conc && conc.ok) { total++; if (conc.triggered) { hit++; hitTone = 'amber'; } }
    if (crash && crash.ok) { total++; if (crash.triggered) { hit++; hitTone = 'red'; } }

    var headLabel, headTone;
    if (!total) {
      headLabel = '판정 불가'; headTone = 'gray';
    } else if (!hit) {
      headLabel = '경보 ' + hit + ' / ' + total; headTone = 'teal';
    } else {
      headLabel = '경보 ' + hit + ' / ' + total; headTone = hitTone;
    }

    var headNote = total
      ? (hit ? '발동 조건을 만족한 경보가 있습니다' : '두 경보 조건 모두 미충족') +
        ' · 검사 ' + total + '개 중 ' + hit + '개 발동'
      : '코스피·Breadth 자료가 부족합니다';

    if (conc && conc.ok) {
      notes.push(conc.triggered ? (conc.note || '') : 'breadth·낙폭 조건 미충족');
    } else {
      notes.push((conc && conc.reason) || '집중 판정 자료 부족');
    }

    var rows = '' +
      '<div class="risk-alert-row">' +
        '<span class="risk-alert-k">집중</span>' +
        alertScale(conc && conc.ok, conc && conc.triggered, '없음', '경보') +
      '</div>' +
      '<div class="risk-alert-row">' +
        '<span class="risk-alert-k">급락</span>' +
        alertScale(crash && crash.ok, crash && crash.triggered, '없음', '경보') +
      '</div>';

    var foot = '<span class="muted small">' + U.esc(notes.filter(Boolean).join(' · ') || '자료 부족') + '</span>';

    return '' +
      '<article class="card card-tight risk-badge">' +
        '<div class="kpi-label">한국 위험 경보</div>' +
        '<div class="risk-signal"><span class="' + tagCls(headTone) + '">' + U.esc(headLabel) + '</span>' +
          '<span class="risk-sig-note">' + U.esc(headNote) + '</span></div>' +
        '<div class="risk-alert-list">' + rows + '</div>' +
        '<div class="kpi-foot">' + foot + '</div>' +
        '<div class="risk-foot-note">임계값은 운영 초기 가설이며 백테스트 성과 주장이 아닙니다.</div>' +
      '</article>';
  }

  /** 개요: 배지 3개 */
  function renderOverviewBadges() {
    var host = document.getElementById('riskBadges');
    if (!host) return;
    var s = state;

    var sub = document.getElementById('riskBadgesSub');
    if (sub) {
      if (!s.loaded) {
        sub.textContent = '계산 대기';
      } else if (s.summary && s.summary.us && s.summary.us.connected) {
        sub.textContent = '기준일 ' + dateText(s.summary.us.latestDate) +
          ' · 미국 확정 월말 괴리율 · 한국 섹터 Breadth · 위험 경보';
      } else {
        sub.textContent = '미국 확정 월말 괴리율 · 한국 섹터 Breadth · 위험 경보';
      }
    }

    if (!s.loaded) {
      host.innerHTML = '<div class="card"><div class="empty">리스크 지표를 계산하는 중…</div></div>';
      return;
    }

    var cards = [
      usBadge(s.usR, s.summary),
      krBreadthBadge(s.krR, s.summary),
      krAlertBadge(s.krR)
    ];
    host.innerHTML = cards.join('');

    var ghost = document.getElementById('riskGuide');
    if (ghost) ghost.innerHTML = breadthGuideHtml(s.krR);
  }

  /* =========================================================
     2) 포지셔닝 상세
     ========================================================= */

  function usDetailTable(usR) {
    if (!usR || !usR.ok) {
      return '<div class="empty">미국 TIP·QQQ 시세가 연결되지 않아 괴리율을 계산하지 않았습니다.</div>';
    }
    var rows = [];
    function addRow(name, obj, note) {
      rows.push('' +
        '<tr>' +
          '<td class="name">' + U.esc(name) + '</td>' +
          '<td>' + U.esc(note) + '</td>' +
          '<td class="num">' + num(obj && obj.avg, 2) + '</td>' +
          '<td class="num">' + num(obj && obj.lastClose, 2) + '</td>' +
          '<td class="num">' + (obj && obj.ok ? pct(obj.divergence) : '-') + '</td>' +
          '<td>' + U.esc(obj && obj.lastDate ? dateText(obj.lastDate) : '-') + '</td>' +
        '</tr>');
    }

    var c = usR.confirmed || {};
    var p = usR.provisional || {};

    addRow('TIP', c.TIP, c.complete ? '확정 월말 ' + (c.TIP.monthsUsed || 0) + '개' : '확정 부족');
    addRow('QQQ', c.QQQ, c.complete ? '확정 월말 ' + (c.QQQ.monthsUsed || 0) + '개' : '확정 부족');
    addRow('TIP (잠정)', p.TIP, p.TIP && p.TIP.ok ? '당월 ' + p.TIP.currentMonth + ' 최신 일봉' : '잠정 불가');
    addRow('QQQ (잠정)', p.QQQ, p.QQQ && p.QQQ.ok ? '당월 ' + p.QQQ.currentMonth + ' 최신 일봉' : '잠정 불가');

    return '' +
      '<div class="table-scroll">' +
        '<table class="mm-table">' +
          '<thead><tr>' +
            '<th scope="col">자산</th><th scope="col">기준</th>' +
            '<th scope="col" style="text-align:right">6개 평균</th>' +
            '<th scope="col" style="text-align:right">종가</th>' +
            '<th scope="col" style="text-align:right">괴리율</th>' +
            '<th scope="col">기준일</th>' +
          '</tr></thead>' +
          '<tbody>' + rows.join('') + '</tbody>' +
        '</table>' +
      '</div>';
  }

  function usDetailBlock(usR) {
    var html = '';
    html += '<h3 class="risk-h3">미국 ① 확정 월말 괴리율</h3>';
    html += '<p class="small muted" style="margin:0 0 10px">' +
      '당월 포함 <b>6개 확정 월말 수정종가 단순평균</b> 대비 괴리율 = 종가/평균 − 1. ' +
      '월중에는 최신 확정 일봉을 가종가로 쓰는 <b>잠정값을 별도 표기</b>하며 확정 신호로 쓰지 않습니다.</p>';

    html += usDetailTable(usR);

    if (usR && usR.ok) {
      var sig = usR.effectiveSignal || {};
      var vol = usR.volatility;
      html += '<div class="risk-metric-grid" style="margin-top:12px">';
      html += '<div class="risk-metric"><span class="k">현재 유효 신호</span>' +
        '<span class="v"><span class="' + tagCls(sig.tone) + '">' + U.esc(sig.label) + '</span></span>' +
        '<span class="n">' + U.esc(usR.effectiveMode === 'confirmed' ? '확정 월말 기준' : '잠정값 기준') + '</span></div>';
      html += '<div class="risk-metric"><span class="k">확정 신호 적용</span>' +
        '<span class="v mono">' + U.esc(usR.confirmed && usR.confirmed.appliesFrom ? dateText(usR.confirmed.appliesFrom) : '-') + '</span>' +
        '<span class="n">확정 신호는 다음 거래일부터 적용</span></div>';
      html += '<div class="risk-metric"><span class="k">QQQ 변동성 배율</span>' +
        '<span class="v mono">' + (vol && vol.ok ? num(vol.ratio, 2) + '배' : '-') + '</span>' +
        '<span class="n">' + (vol && vol.ok ? num(vol.current * 100, 1) + '% vs 중앙값 ' + num(vol.baselineMedian * 100, 1) + '%' : (vol && vol.reason) || '계산 불가') + '</span></div>';
      html += '</div>';

      if (usR.rule && usR.rule.length) {
        html += '<ul class="risk-rule">' + usR.rule.map(function (t) {
          return '<li>' + U.esc(t) + '</li>';
        }).join('') + '</ul>';
      }
    } else {
      html += '<p class="small muted" style="margin:10px 0 0">' +
        '연결 상태: ' + U.esc((state.summary && state.summary.us &&
          [state.summary.us.TIP, state.summary.us.QQQ].map(function (x) {
            return x ? x.reason || '연결됨' : '미연결';
          }).join(' · ')) || '미연결') + '</p>';
    }
    return html;
  }

  function krDetailBlock(krR) {
    var html = '';
    html += '<h3 class="risk-h3">한국 ② 섹터 Breadth</h3>';
    html += '<p class="small muted" style="margin:0 0 10px">' +
      '당일 수정종가 &gt; <b>당일 포함 120거래일 평균</b> 인 ETF 수 ÷ 유효 ETF 수. ' +
      '유효 80% 미만이면 점수를 내지 않고 <b>판정 보류</b>합니다. 결측은 하락이 아닙니다.</p>';

    var b = krR && krR.breadth;
    if (!b || b.unset) {
      html += '<div class="risk-empty">' +
        '<strong>섹터 ETF 목록 미설정</strong>' +
        '<p>영상의 45종목 목록은 확인되지 않았고, 프로젝트에 검증된 고정 목록도 없습니다. ' +
        '대표 섹터 1종목씩(중복 테마·레버리지·인버스·광범위 지수 제외, 편입일 명시)으로 확정한 뒤 ' +
        '<code>data/feeds/risk/manifest.json</code> 의 <code>kr.universe.etfs</code> 에 넣으면 계산이 시작됩니다.</p>' +
        '<p class="small muted">' + U.esc((state.summary && state.summary.kr && state.summary.kr.universeReason) || '') + '</p>' +
      '</div>';
    } else {
      html += '<div class="risk-metric-grid">';
      html += '<div class="risk-metric"><span class="k">Breadth 점수</span>' +
        '<span class="v mono">' + (b.scorePublic === null ? '-' : num(b.scorePublic, 1) + '%') + '</span>' +
        '<span class="n">' + U.esc(b.held ? '판정 보류 · ' + (b.holdReason || '') : '유효 ' + b.valid + ' / 목표 ' + b.target) + '</span></div>';
      html += '<div class="risk-metric"><span class="k">레벨</span>' +
        '<span class="v"><span class="' + tagCls(b.level.tone) + '">' + U.esc(b.level.label) + '</span></span>' +
        '<span class="n">70 / 50 / 30 경계 (초기 가설)</span></div>';
      html += '<div class="risk-metric"><span class="k">커버리지</span>' +
        '<span class="v mono">' + num(b.coveragePct, 0) + '%</span>' +
        '<span class="n">기준 80% · 상회 ' + b.up + ' / 이하 ' + b.down + '</span></div>';
      html += '<div class="risk-metric"><span class="k">20거래일 변화</span>' +
        '<span class="v mono">' + (krR.breadthChange ? pctRaw(krR.breadthChange.delta, 1) + 'p' : '-') + '</span>' +
        '<span class="n">' + U.esc(krR.breadthChange
          ? dateText(krR.breadthChange.fromDate) + ' → ' + dateText(krR.breadthChange.toDate)
          : '표본 부족') + '</span></div>';
      html += '</div>';

      // ETF별 판정
      html += '<div class="table-scroll" style="margin-top:12px;max-height:320px;overflow-y:auto">' +
        '<table class="mm-table"><thead><tr>' +
          '<th scope="col">ETF</th><th scope="col">섹터</th>' +
          '<th scope="col" style="text-align:right">종가</th>' +
          '<th scope="col" style="text-align:right">120일 평균</th>' +
          '<th scope="col" style="text-align:right">괴리</th>' +
          '<th scope="col">판정</th><th scope="col">기준일</th>' +
        '</tr></thead><tbody>' +
        b.details.map(function (d) {
          var cls = d.judgement === 'up' ? 'up' : d.judgement === 'down' ? 'down' : 'flat';
          return '<tr>' +
            '<td class="name">' + U.esc(d.ticker) + (d.name ? ' <span class="cell-sub">' + U.esc(d.name) + '</span>' : '') + '</td>' +
            '<td>' + U.esc(d.sector || '-') + '</td>' +
            '<td class="num">' + num(d.close, 0) + '</td>' +
            '<td class="num">' + num(d.ma, 0) + '</td>' +
            '<td class="num ' + cls + '">' + (d.diffPct === undefined ? '-' : pctRaw(d.diffPct, 1)) + '</td>' +
            '<td>' + U.esc(d.status || '-') + '</td>' +
            '<td>' + U.esc(d.lastDate ? dateText(d.lastDate) : (d.reason || '-')) + '</td>' +
          '</tr>';
        }).join('') +
        '</tbody></table></div>';
    }

    // 코스피 낙폭 · 집중 · 급락
    var dd = krR && krR.drawdown;
    html += '<h3 class="risk-h3" style="margin-top:18px">코스피 낙폭 · 집중 · 급락</h3>';
    html += '<div class="risk-metric-grid">';
    html += '<div class="risk-metric"><span class="k">고점 대비 낙폭</span>' +
      '<span class="v mono">' + (dd && dd.ok ? num(dd.drawdown, 1) + '%' : '-') + '</span>' +
      '<span class="n">' + U.esc(dd && dd.ok
        ? '252거래일 고점 ' + num(dd.peak, 2) + ' (' + dateText(dd.peakDate) + ')'
        : (dd && dd.reason) || '코스피 자료 없음') + '</span></div>';
    var conc = krR && krR.concentration;
    html += '<div class="risk-metric"><span class="k">집중 경보</span>' +
      '<span class="v">' + (conc && conc.ok
        ? (conc.triggered ? '<span class="tag amber">경보</span>' : '<span class="tag teal">없음</span>')
        : '<span class="tag">판정 불가</span>') + '</span>' +
      '<span class="n">' + U.esc(conc && conc.ok
        ? conc.reasons.join(' · ')
        : (conc && conc.reason) || '자료 부족') + '</span></div>';
    var crash = krR && krR.crash;
    html += '<div class="risk-metric"><span class="k">급락·고변동성</span>' +
      '<span class="v">' + (crash && crash.ok
        ? (crash.triggered ? '<span class="tag red">경보</span>' : '<span class="tag teal">없음</span>')
        : '<span class="tag">판정 불가</span>') + '</span>' +
      '<span class="n">' + U.esc(crash ? crash.reasons.join(' · ') : '-') + '</span></div>';
    html += '</div>';

    if (crash && crash.assumptions && crash.assumptions.length) {
      html += '<ul class="risk-assume">' + crash.assumptions.map(function (t) {
        return '<li>' + U.esc(t) + '</li>';
      }).join('') + '</ul>';
    }
    return html;
  }

  function renderPositioningDetail() {
    var host = document.getElementById('posRisk');
    if (!host) return;
    if (!state.loaded) {
      host.innerHTML = '<div class="empty">리스크 지표를 불러오는 중…</div>';
      return;
    }
    var html = '<div class="risk-cols">';
    html += '<div>' + usDetailBlock(state.usR) + '</div>';
    html += '<div>' + krDetailBlock(state.krR) + '</div>';
    html += '</div>';

    var disc = (state.krR && state.krR.disclaimer) || [];
    if (disc.length) {
      html += '<div class="risk-disclaimer">' + disc.map(function (t) {
        return '<p>' + U.esc(t) + '</p>';
      }).join('') + '</div>';
    }
    host.innerHTML = html;
  }

  /* =========================================================
     3) 업데이트 · 데이터 품질
     ========================================================= */

  function qualityRows() {
    var s = state.summary;
    var usR = state.usR;
    var krR = state.krR;
    var rows = [];

    function push(group, item, connected, latest, detail, status) {
      rows.push({
        group: group, item: item, connected: connected,
        latest: latest, detail: detail, status: status
      });
    }

    // 미국
    var us = (s && s.us) || {};
    var stTIP = us.TIP || {};
    var stQQQ = us.QQQ || {};
    push('미국 신호', 'TIP 일별 종가', !!(stTIP && stTIP.connected),
      (stTIP && stTIP.lastDate) || null,
      (stTIP && stTIP.connected) ? ('유효 ' + stTIP.rows + '행') : ((stTIP && stTIP.reason) || '미연결'),
      stTIP && stTIP.connected ? 'ok' : 'off');
    push('미국 신호', 'QQQ 일별 종가', !!(stQQQ && stQQQ.connected),
      (stQQQ && stQQQ.lastDate) || null,
      (stQQQ && stQQQ.connected) ? ('유효 ' + stQQQ.rows + '행') : ((stQQQ && stQQQ.reason) || '미연결'),
      stQQQ && stQQQ.connected ? 'ok' : 'off');

    // 확정 / 잠정
    var confirmedOk = !!(usR && usR.confirmed && usR.confirmed.complete);
    push('미국 신호', '확정 월말 6개', confirmedOk,
      confirmedOk ? dateText(usR.confirmed.lastMonthEnd) : null,
      confirmedOk
        ? ('확정 신호 ' + usR.confirmed.signal.label + ' · ' +
          dateText(usR.confirmed.appliesFrom) + '부터 적용')
        : ((usR && usR.confirmed && (usR.confirmed.reasons || []).join(' · ')) || '확정 월말 부족'),
      confirmedOk ? 'ok' : 'warn');

    var provOk = !!(usR && usR.provisional && usR.provisional.provisional);
    push('미국 신호', '월중 잠정값', provOk,
      provOk ? dateText(usR.provisional.QQQ.provisionalDate) : null,
      provOk
        ? ('잠정 신호 ' + usR.provisional.signal.label + ' · 확정 신호와 별도 표기')
        : ((usR && usR.provisional && (usR.provisional.reasons || []).join(' · ')) || '잠정 계산 불가'),
      provOk ? 'warn' : 'off');

    // 변동성 기준선 준비
    var vol = usR && usR.volatility;
    push('미국 신호', 'QQQ 변동성 기준선', !!(vol && vol.ok),
      (vol && vol.ok) ? dateText(vol.currentDate) : null,
      (vol && vol.ok)
        ? ('기준선 표본 ' + vol.baselineCount + '개 · 배율 ' + num(vol.ratio, 2) +
          (vol.alert ? ' → 경보' : ' → 정상'))
        : ((vol && vol.reason) || '계산 불가'),
      (vol && vol.ok) ? 'ok' : 'warn');

    // 한국
    var kr = (s && s.kr) || {};
    push('한국 위험', '섹터 ETF 목록', !!(kr && kr.universeConfigured),
      (kr && kr.universeConfigured) ? null : null,
      (kr && kr.universeConfigured)
        ? (kr.universeCount + '개 종목')
        : (kr.universeReason || '미설정'),
      (kr && kr.universeConfigured) ? 'ok' : 'off');

    var ks = kr.kospi || {};
    push('한국 위험', '코스피 일별 종가', !!(ks && ks.connected),
      (ks && ks.lastDate) || null,
      (ks && ks.connected) ? ('유효 ' + ks.rows + '행') : (ks.reason || '미연결'),
      (ks && ks.connected) ? 'ok' : 'off');

    // 252 낙폭 창 / 60거래일 준비기간 (별도 적용)
    var dd = krR && krR.drawdown;
    push('한국 위험', '낙폭 창 252거래일', !!(dd && dd.ok),
      (dd && dd.ok) ? dateText(dd.lastDate) : null,
      (dd && dd.ok)
        ? ('표본 ' + dd.samples + ' / 252 · 낙폭 ' + num(dd.drawdown, 1) + '%')
        : ((dd && dd.reason) || '자료 없음'),
      (dd && dd.ok) ? 'ok' : 'warn');

    var cvol = krR && krR.crash && krR.crash.volatility;
    push('한국 위험', '60거래일 변동성 (3년 중앙값 비교)', !!(cvol && cvol.ok),
      (cvol && cvol.ok) ? dateText(cvol.currentDate) : null,
      (cvol && cvol.ok)
        ? ('기준선 표본 ' + cvol.baselineCount + '개 · 배율 ' + num(cvol.ratio, 2) +
          (cvol.alert ? ' → 경보' : ' → 정상'))
        : ((cvol && cvol.reason) || '계산 불가') + ' · 준비기간 60거래일 별도',
      (cvol && cvol.ok) ? 'ok' : 'warn');

    var b = krR && krR.breadth;
    push('한국 위험', 'Breadth 커버리지', !!(b && !b.unset),
      null,
      (b && !b.unset)
        ? ('유효 ' + b.valid + ' / 목표 ' + b.target + ' · ' + num(b.coveragePct, 0) + '%' +
          (b.held ? ' → 판정 보류' : ''))
        : '섹터 목록 미설정으로 계산하지 않음',
      (b && !b.unset && !b.held) ? 'ok' : 'off');

    return rows;
  }

  function renderUpdateQuality() {
    var host = document.getElementById('riskQuality');
    var sub = document.getElementById('riskQualitySub');
    if (!host) return;

    var s = state;
    if (sub) {
      sub.textContent = s.loaded
        ? '계약 ' + (s.summary && s.summary.source === 'manifest' ? '동일출처 manifest' :
          s.summary && s.summary.source === 'files' ? '사용자 CSV' : '없음') +
          ' · 읽은 시각 ' + collectionText(s.summary)
        : '계산 대기';
    }

    if (!s.loaded) {
      host.innerHTML = '<div class="empty">리스크 데이터 연결 상태를 확인하는 중…</div>';
      return;
    }

    var rows = qualityRows();
    var okCount = rows.filter(function (r) { return r.status === 'ok'; }).length;
    var warnCount = rows.filter(function (r) { return r.status === 'warn'; }).length;
    var offCount = rows.filter(function (r) { return r.status === 'off'; }).length;

    var html = '';

    html += '<div class="risk-metric-grid" style="margin-bottom:12px">';
    html += '<div class="risk-metric"><span class="k">연결 완료</span><span class="v mono">' + okCount + '</span>' +
      '<span class="n">항목 ' + rows.length + '개 중</span></div>';
    html += '<div class="risk-metric"><span class="k">준비 중 / 표본 부족</span><span class="v mono">' + warnCount + '</span>' +
      '<span class="n">준비기간이 필요한 항목</span></div>';
    html += '<div class="risk-metric"><span class="k">미연결 / 미설정</span><span class="v mono">' + offCount + '</span>' +
      '<span class="n">숫자를 만들지 않은 항목</span></div>';
    html += '<div class="risk-metric"><span class="k">자동 갱신</span><span class="v"><span class="tag">미가동</span></span>' +
      '<span class="n">스케줄을 켜지 않았습니다</span></div>';
    html += '</div>';

    html += '<div class="table-scroll" style="max-height:420px;overflow-y:auto">' +
      '<table class="mm-table"><thead><tr>' +
        '<th scope="col">구분</th><th scope="col">항목</th>' +
        '<th scope="col">상태</th><th scope="col">최신 기준일</th><th scope="col">내용</th>' +
      '</tr></thead><tbody>' +
      rows.map(function (r) {
        var badge = r.status === 'ok'
          ? '<span class="tag teal">연결</span>'
          : r.status === 'warn'
            ? '<span class="tag amber">준비 중</span>'
            : '<span class="tag">미연결</span>';
        return '<tr>' +
          '<td><span class="cell-sub">' + U.esc(r.group) + '</span></td>' +
          '<td class="name">' + U.esc(r.item) + '</td>' +
          '<td>' + badge + '</td>' +
          '<td class="num">' + U.esc(r.latest || '-') + '</td>' +
          '<td style="white-space:normal">' + U.esc(r.detail || '-') + '</td>' +
        '</tr>';
      }).join('') +
      '</tbody></table></div>';

    // 사용자 CSV 연결 인터페이스
    html += '<div class="risk-connect">' +
      '<h3 class="risk-h3">사용자 CSV 연결</h3>' +
      '<p class="small muted" style="margin:0 0 10px">' +
        'CSV 는 <code>date,close</code> 두 열이면 됩니다(수정종가 사용). ' +
        '선택한 파일은 <b>브라우저 안에서만</b> 파싱되고 어디에도 전송되지 않으며, ' +
        '새로고침하면 다시 읽지 않습니다.</p>' +
      '<div class="risk-file-row">' +
        '<label class="mm-btn mm-btn-small">TIP CSV<input type="file" accept=".csv,text/csv" data-risk-file="TIP" hidden></label>' +
        '<label class="mm-btn mm-btn-small">QQQ CSV<input type="file" accept=".csv,text/csv" data-risk-file="QQQ" hidden></label>' +
        '<label class="mm-btn mm-btn-small">코스피 CSV<input type="file" accept=".csv,text/csv" data-risk-file="kospi" hidden></label>' +
        '<button type="button" class="mm-btn mm-btn-small mm-btn-ghost" id="riskReload">계약 다시 읽기</button>' +
      '</div>' +
      '<p class="small muted" style="margin:10px 0 0" id="riskConnectHint">' +
        '계약 파일: <code>data/feeds/risk/manifest.json</code></p>' +
      '</div>';

    if (s.error) {
      html += '<p class="small" style="color:#ffb0b0;margin:10px 0 0">' + U.esc(s.error) + '</p>';
    }
    host.innerHTML = html;
    bindQuality();
  }

  var qualityBound = false;
  function bindQuality() {
    var host = document.getElementById('riskQuality');
    if (!host) return;

    var reloadBtn = host.querySelector('#riskReload');
    if (reloadBtn && !reloadBtn.dataset.bound) {
      reloadBtn.dataset.bound = '1';
      reloadBtn.addEventListener('click', function () {
        var hint = document.getElementById('riskConnectHint');
        if (hint) hint.textContent = '계약을 다시 읽는 중…';
        reload().then(function () {
          refreshAll();
          if (global.MMUtil) global.MMUtil.toast('리스크 계약을 다시 읽었습니다.');
        });
      });
    }

    if (qualityBound) return;
    qualityBound = true;
    host.addEventListener('change', async function (e) {
      var input = e.target.closest('input[data-risk-file]');
      if (!input) return;
      var key = input.getAttribute('data-risk-file');
      var f = input.files && input.files[0];
      if (!f) return;
      var picked = {};
      picked[key] = f;
      var hint = document.getElementById('riskConnectHint');
      if (hint) hint.textContent = f.name + ' 파싱 중…';
      await userFiles(picked);
      refreshAll();
      var st = state.summary;
      if (hint) {
        var info = key === 'kospi' ? st.kr.kospi : st.us[key];
        hint.textContent = (info && info.connected)
          ? (f.name + ' 연결됨 · ' + info.rows + '행 · 최신 ' + dateText(info.lastDate))
          : (f.name + ' 연결 실패 · ' + ((info && info.reason) || '형식 확인 필요'));
      }
      input.value = '';
    });
  }

  /* ---------------- 전체 다시 그리기 ---------------- */

  function refreshAll() {
    renderOverviewBadges();
    renderPositioningDetail();
    renderUpdateQuality();
  }

  /** 앱 부팅 시 1회 호출 */
  function init() {
    ensure(function () { refreshAll(); });
  }

  global.MMRiskView = {
    init: init,
    ensure: ensure,
    reload: reload,
    userFiles: userFiles,
    get: get,
    state: function () { return state; },
    renderOverviewBadges: renderOverviewBadges,
    renderPositioningDetail: renderPositioningDetail,
    renderUpdateQuality: renderUpdateQuality,
    refreshAll: refreshAll
  };
})(window);
