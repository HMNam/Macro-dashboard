/* =========================================================
   CNN Fear & Greed 카드 (개요)
   ---------------------------------------------------------
   MMFng 가 DB 에 누적한 일별 시계열을 그대로 그린다.
   - 현재 점수·등급·게이지
   - 전일/전주/전월 대비
   - 일별 추이 차트(기간 선택)
   값이 없으면 '자료 없음'으로 남기고 숫자를 만들지 않는다.
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var CH = global.MMCharts;

  var state = { range: 90, bound: false, watching: false };

  function gradeCls(rating) {
    return String(rating || '').toLowerCase().replace(/\s+/g, '-');
  }

  function fmtScore(v) {
    return (v === null || v === undefined || !isFinite(v)) ? '—' : Number(v).toFixed(1);
  }

  function deltaTag(label, now, before) {
    if (now === null || now === undefined || !isFinite(now)) {
      return '<span class="tag">' + U.esc(label) + ' —</span>';
    }
    if (before === null || before === undefined || !isFinite(before)) {
      return '<span class="tag">' + U.esc(label) + ' —</span>';
    }
    var d = now - before;
    var cls = d > 0.05 ? 'teal' : d < -0.05 ? 'red' : '';
    var sign = d > 0 ? '+' : '';
    return '<span class="tag ' + cls + '">' + U.esc(label) + ' ' + sign + d.toFixed(1) + '</span>';
  }

  function renderNow(sm) {
    var host = document.getElementById('fngNow');
    if (!host) return;

    if (sm.score === null || !isFinite(sm.score)) {
      host.innerHTML = '<div class="fng-now">' +
        '<div class="kpi-label">현재 심리</div>' +
        '<div class="fng-score-row"><span class="fng-score">—<small>/100</small></span></div>' +
        '<p class="small muted" style="margin:0">' +
          (sm.error ? 'CNN 수집 실패: ' + U.esc(sm.error) : '아직 수집된 값이 없습니다.') +
        '</p></div>';
      return;
    }

    var pct = Math.max(0, Math.min(100, sm.score));
    var rating = sm.ratingKo || sm.rating || '-';

    host.innerHTML = '' +
      '<div class="fng-now">' +
        '<div class="kpi-label">현재 심리</div>' +
        '<div class="fng-score-row">' +
          '<span class="fng-score">' + fmtScore(sm.score) + '<small>/100</small></span>' +
        '</div>' +
        '<div class="fng-rating ' + U.esc(gradeCls(sm.rating)) + '">' + U.esc(rating) + '</div>' +
        '<div class="fng-gauge" role="img" aria-label="현재 ' + fmtScore(sm.score) + '점">' +
          '<span class="fng-gauge-mark" style="left:' + pct + '%"></span>' +
        '</div>' +
        '<div class="fng-gauge-legend"><span>공포</span><span>중립</span><span>탐욕</span></div>' +
        '<div class="fng-deltas">' +
          deltaTag('전일', sm.score, sm.previousClose) +
          deltaTag('전주', sm.score, sm.weekAgo) +
          deltaTag('전월', sm.score, sm.monthAgo) +
        '</div>' +
      '</div>';
  }

  function renderChart() {
    if (!CH) return;
    var pts = global.MMFng.recent(state.range ? Number(state.range) : 0);
    if (!pts.length) {
      CH.destroy('fngChart');
      return;
    }
    var labels = pts.map(function (p) { return p.t.slice(5); });
    var values = pts.map(function (p) { return p.v; });
    CH.lineChart('fngChart', labels, [
      { label: 'Fear & Greed', data: values, color: CH.C.teal, tension: 0.25 }
    ]);
  }

  function renderNote(sm) {
    var note = document.getElementById('fngNote');
    if (!note) return;
    var bits = [];
    if (sm.dbDays) bits.push('DB 저장 <b>' + sm.dbDays + '일</b>');
    if (sm.historyDays > sm.dbDays) bits.push('CNN 이력 포함 표시 ' + sm.historyDays + '일');
    if (sm.written) bits.push('이번 방문 +' + sm.written + '건');
    if (sm.savedAt) bits.push('저장 ' + U.fmtDateTime(sm.savedAt));
    if (sm.persistError) bits.push('<span class="down">저장 실패: ' + U.esc(sm.persistError) + '</span>');
    if (sm.error) bits.push('<span style="color:#f5b544">수집 실패: ' + U.esc(sm.error) + '</span>');
    if (!bits.length) bits.push('수집 대기');
    note.innerHTML = 'CNN 상태 페이지 값과 같습니다 · ' + bits.join(' · ');
  }

  function render() {
    var F = global.MMFng;
    if (!F) return;
    var sm = F.summary();

    var sub = document.getElementById('fngSub');
    if (sub) {
      if (sm.loading && !sm.loaded) sub.textContent = '수집 중';
      else if (sm.error) sub.textContent = '수집 실패';
      else if (sm.latestDay) sub.textContent = '최신 ' + sm.latestDay + ' · DB ' + sm.dbDays + '일';
      else sub.textContent = '수집 대기';
    }

    renderNow(sm);
    renderChart();
    renderNote(sm);

    /* 자동 검증용 마커 — '값이 도착했는가'를 DOM 에서 바로 판별한다 */
    var host = document.getElementById('fngNow');
    if (host) {
      var ready = sm.score !== null && sm.score !== undefined && isFinite(sm.score);
      if (ready) host.setAttribute('data-state', 'ready');
      else if (sm.loading) host.setAttribute('data-state', 'loading');
      else host.setAttribute('data-state', sm.error ? 'error' : 'empty');
    }
  }

  function bind() {
    if (state.bound) return;
    state.bound = true;

    var sel = document.getElementById('fngRange');
    if (sel) {
      sel.addEventListener('change', function () {
        state.range = sel.value;
        renderChart();
      });
    }

    var btn = document.getElementById('fngRefresh');
    if (btn) {
      btn.addEventListener('click', function () {
        btn.disabled = true;
        global.MMFng.load(true).then(function () {
          render();
          btn.disabled = false;
          if (U.toast) U.toast('CNN Fear & Greed 를 다시 수집했습니다.');
        }, function (e) {
          btn.disabled = false;
          if (U.toast) U.toast('수집 실패: ' + ((e && e.message) || e));
        });
      });
    }
  }

  /** 개요 렌더 시 호출 — 즉시 그리고, 수집이 끝나면 다시 그린다 */
  function ensure() {
    bind();
    render();
    if (!state.watching) {
      state.watching = true;
      global.MMFng.onUpdate(function () { render(); });
    }
    global.MMFng.load().then(function () { render(); }, function () { render(); });
  }

  global.MMFngView = {
    ensure: ensure,
    render: render
  };
})(window);
