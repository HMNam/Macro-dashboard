/* =========================================================
   최신 시계열 뷰 (개요 · 시장현황)
   ---------------------------------------------------------
   화면이 신뢰하는 '기준'은 엑셀 기준일이 아니라
   서버(ECOS·FRED)에서 자동 수집한 최신 월이다.
   수집이 없으면 숫자를 꾸미지 않고 그대로 표시한다.
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var X = global.MMExt;

  var charts = { overview: 'gov3', market: 'gov3' };
  var bound = { overview: false, market: false };

  /* ---------------- 표시 헬퍼 ---------------- */

  function digitsFor(unit) {
    var u = String(unit || '');
    if (/%/.test(u) || /배/.test(u)) return 2;
    if (/십억원|원/.test(u)) return 0;
    return 1;
  }

  function fmtVal(unit, v) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    return U.fmtNum(v, digitsFor(unit));
  }

  function fmtPct(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    var d = digits === undefined ? 2 : digits;
    return (v > 0 ? '+' : '') + Number(v).toFixed(d) + '%';
  }

  function pctCls(v) {
    if (v === null || v === undefined || !isFinite(v)) return 'muted';
    if (v > 0.005) return 'up';
    if (v < -0.005) return 'down';
    return 'flat';
  }

  function seamTag(row) {
    if (!row || !row.extCount) return '<span class="tag">확장 없음</span>';
    if (row.verdict === 'none') return '<span class="tag amber">검증 불가</span>';
    var txt = fmtPct(row.diffPct);
    var kind = row.verdict === 'overlap' ? '겹침 오차 ' : '단차 ';
    if (row.seamless === true) return '<span class="tag teal">연결 정상</span><span class="cell-sub"> ' + kind + U.esc(txt) + '</span>';
    if (row.seamless === false) return '<span class="tag red">단차</span><span class="cell-sub"> ' + kind + U.esc(txt) + '</span>';
    return '<span class="tag">확인 불가</span>';
  }

  function srcTag(row) {
    if (!row.latestKey) return '<span class="tag">—</span>';
    return row.latestSource === 'wb'
      ? '<span class="tag blue">기존</span>'
      : '<span class="tag teal">ECOS·FRED</span>';
  }

  /* ---------------- 화면의 '데이터 기준' ----------------
     워크북 기준일(2022.05)은 더 이상 '현재'가 아니다.
     화면이 신뢰해야 하는 기준은 **자동 수집으로 확장된 최신 월**이다.
     엑셀 업로드 시절의 날짜 표기를 여기 한 곳에서만 계산해
     상단 메타·배너·KPI 가 모두 같은 값을 쓰게 한다. */

  function currentMonthKey() {
    var d = new Date();
    return String(d.getFullYear()) + (d.getMonth() < 9 ? '0' : '') + String(d.getMonth() + 1);
  }

  /** 'YYYYMM' 두 개의 개월 차 (to - from) */
  function monthsBetween(fromKey, toKey) {
    var a = String(fromKey || ''), b = String(toKey || '');
    if (!/^\d{6}$/.test(a) || !/^\d{6}$/.test(b)) return null;
    return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 +
      (Number(b.slice(4, 6)) - Number(a.slice(4, 6)));
  }

  /** 'YYYYMM' 다음 달 */
  function nextMonthKey(key) {
    var k = String(key || '');
    if (!/^\d{6}$/.test(k)) return '';
    var y = Number(k.slice(0, 4));
    var m = Number(k.slice(4, 6)) + 1;
    if (m > 12) { m = 1; y += 1; }
    return String(y) + (m < 10 ? '0' : '') + String(m);
  }

  /**
   * 화면이 신뢰해야 하는 기준 = 자동 수집으로 확장된 최신 월.
   * @returns {null|{key,label,behind,dueKey,dueLabel,state,wbKey,wbLabel,extCount,total,partial,ahead}}
   *   behind: 오늘 기준 몇 개월 늦었는가 (0 = 이번 달까지 반영)
   *   state : ok | stale
   */
  function dataBasis() {
    var st = X.state();
    if (!st || !st.loaded) return null;
    var sm = X.summary();
    if (!sm || !sm.latestKey) return null;
    var behind = monthsBetween(sm.latestKey, currentMonthKey());
    var dueKey = nextMonthKey(sm.latestKey);
    return {
      key: sm.latestKey,
      label: sm.latestLabel || X.fmtMonth(sm.latestKey),
      behind: behind,
      dueKey: dueKey,
      dueLabel: dueKey ? X.fmtMonth(dueKey) : '-',
      state: (behind !== null && behind >= 2) ? 'stale' : 'ok',
      wbKey: sm.wbLastKey || '',
      wbLabel: sm.wbLastLabel || '-',
      extCount: sm.extCount || 0,
      total: sm.total || 0,
      partial: !!st.partial,
      ahead: !!sm.ahead
    };
  }

  /* ---------------- 요약 지표 ---------------- */

  function metricGrid(sm) {
    var b = dataBasis();
    var h = '<div class="risk-metric-grid" style="margin-bottom:12px">';
    h += '<div class="risk-metric"><span class="k">최신 시점</span>' +
      '<span class="v mono">' + U.esc(sm.latestLabel || '-') + '</span>' +
      '<span class="n">' + (b && b.behind !== null
        ? (b.behind === 0 ? '이번 달까지 반영' : b.behind === 1 ? '지난달까지 반영' : b.behind + '개월 전까지 반영')
        : '자동 수집') + '</span></div>';
    h += '<div class="risk-metric"><span class="k">수집 계열</span>' +
      '<span class="v mono">' + sm.extCount + '</span>' +
      '<span class="n">전체 ' + sm.total + '개 중</span></div>';
    h += '<div class="risk-metric"><span class="k">다음 갱신</span>' +
      '<span class="v mono">' + U.esc((b && b.dueLabel) || '-') + '</span>' +
      '<span class="n">ECOS · FRED 공표 주기</span></div>';
    h += '</div>';
    return h;
  }

  /* ---------------- 표 ---------------- */

  function tableHtml(rows, opts) {
    opts = opts || {};
    var limit = opts.limit || rows.length;
    var list = rows.slice(0, limit);

    var html = '<div class="table-scroll" style="max-height:' + (opts.maxHeight || 380) + 'px;overflow-y:auto">' +
      '<table class="mm-table"><thead><tr>' +
        '<th scope="col">지표</th>' +
        '<th scope="col" style="text-align:right">이전 시점</th>' +
        '<th scope="col" style="text-align:right">최신값</th>' +
        '<th scope="col">출처</th>' +
        '<th scope="col" style="text-align:right">전월비</th>' +
        '<th scope="col" style="text-align:right">전년동월비</th>' +
        '<th scope="col">접합</th>' +
      '</tr></thead><tbody>';

    html += list.map(function (r) {
      return '<tr>' +
        '<td class="name">' + U.esc(r.label) +
          '<span class="cell-sub"> ' + U.esc(r.unit || '') + '</span></td>' +
        '<td class="num muted">' + U.esc(fmtVal(r.unit, r.lastWbValue)) +
          '<span class="cell-sub"> ' + U.esc(X.fmtMonth(r.lastWb)) + '</span></td>' +
        '<td class="num"><b>' + U.esc(fmtVal(r.unit, r.latest)) + '</b>' +
          '<span class="cell-sub"> ' + U.esc(X.fmtMonth(r.latestKey)) + '</span></td>' +
        '<td>' + srcTag(r) + '</td>' +
        '<td class="num ' + pctCls(r.prevPct) + '">' + U.esc(fmtPct(r.prevPct)) + '</td>' +
        '<td class="num ' + pctCls(r.yoyPct) + '">' + U.esc(fmtPct(r.yoyPct)) + '</td>' +
        '<td>' + seamTag(r) + '</td>' +
      '</tr>';
    }).join('');

    html += '</tbody></table></div>';
    if (rows.length > limit) {
      html += '<p class="small muted" style="margin:8px 0 0">외 ' + (rows.length - limit) + '개 지표는 ‘시장현황’ 탭에서 확인하세요.</p>';
    }
    return html;
  }

  /* ---------------- 차트 ---------------- */

  function chartFor(rows, key) {
    var row = rows.filter(function (r) { return r.id === key; })[0] || rows[0];
    if (!row) return null;
    var pts = X.seriesPoints(row, 72);
    if (!pts.labels.length) return null;
    return { row: row, labels: pts.labels, values: pts.values };
  }

  function renderChart(chartId, rows, key) {
    var d = chartFor(rows, key);
    if (!d || !global.MMCharts) return;
    global.MMCharts.lineChart(chartId, d.labels, [
      { label: d.row.label, data: d.values, color: global.MMCharts.C.blue }
    ]);
  }

  function selectHtml(id, rows, key) {
    return '<select id="' + id + '" class="mm-select" style="flex:1;min-width:180px" aria-label="확장 지표 선택">' +
      rows.map(function (r) {
        return '<option value="' + U.esc(r.id) + '"' + (r.id === key ? ' selected' : '') + '>' +
          U.esc(r.label) + '</option>';
      }).join('') + '</select>';
  }

  /* ---------------- 접합 주의 문구 ---------------- */

  function caveatHtml(sm) {
    var notes = [];
    if (sm.ecosErrors && sm.ecosErrors.length) {
      notes.push('일부 ECOS 피드를 읽지 못했습니다: ' + sm.ecosErrors.slice(0, 3).join(' / '));
    }
    if (sm.step > 0) {
      notes.push('단차가 남은 계열은 원천별 계열 정의 차이로 발생합니다. 값을 감추지 않고 그대로 표시합니다.');
    }
    if (!notes.length) return '';
    return '<p class="small muted" style="margin:10px 0 0">' + U.esc(notes.join(' ')) + '</p>';
  }

  /* ---------------- 렌더: 개요 ---------------- */

  function renderOverview() {
    var host = document.getElementById('extOverview');
    if (!host) return;
    var sub = document.getElementById('extOverviewSub');

    var st = X.state();
    var sm = X.summary();

    if (!st.loaded) {
      if (sub) sub.textContent = st.error ? '불러오기 실패' : '수집 중';
      host.innerHTML = '<div class="risk-empty">' +
        '<strong>서버에서 최신 시점까지 수집하는 중입니다</strong>' +
        '<p>한국은행 ECOS · FRED 값을 읽어 최신 월까지 채웁니다.</p>' +
        '</div>';
      return;
    }

    if (sub) {
      sub.textContent = '최신 ' + (sm.latestLabel || '-') +
        ' · ' + sm.extCount + '/' + sm.total + '계열' +
        (sm.partial ? ' · 수집 중' : '');
    }

    /* 수집이 끝났는지 화면에도 표시해 둔다(자동 검증·디버깅용). */
    host.setAttribute('data-state', st.partial || st.loading ? 'collecting' : 'settled');

    if (!sm.withData) {
      host.innerHTML = '<div class="risk-empty">' +
        '<strong>표시할 계열이 없습니다</strong>' +
        '<p>자동 수집 설정을 확인한 뒤 다시 계산해 주세요.</p>' +
        '</div>';
      return;
    }

    var rows = sm.rows.filter(function (r) { return r.latest !== null; });

    var html = '';
    html += metricGrid(sm);
    html += '<div class="risk-cols">';
    html += '<div>' + tableHtml(rows, { limit: 6, maxHeight: 260 }) + '</div>';
    html += '<div>' +
      '<div class="chart-wrap" style="height:230px"><canvas id="extChartOverview" aria-label="확장 시계열 추이" role="img"></canvas></div>' +
      '<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">' +
        selectHtml('extSelectOverview', rows, charts.overview) +
      '</div>' +
      '</div>';
    html += '</div>';
    html += caveatHtml(sm);

    host.innerHTML = html;
    renderChart('extChartOverview', rows, charts.overview);
    bindSelect('extSelectOverview', 'extChartOverview', rows, 'overview');
  }

  /* ---------------- 렌더: 시장현황 ---------------- */

  function renderMarket() {
    var host = document.getElementById('extMarket');
    if (!host) return;
    var sub = document.getElementById('extMarketSub');

    var st = X.state();
    var sm = X.summary();

    if (!st.loaded) {
      if (sub) sub.textContent = st.error ? '불러오기 실패' : '수집 중';
      host.innerHTML = '<div class="empty">최신 시계열을 불러오는 중…</div>';
      return;
    }

    if (sub) {
      sub.textContent = '최신 ' + (sm.latestLabel || '-') + ' · ' + sm.extCount + '/' + sm.total + '계열';
    }

    /* 수집이 끝났는지 화면에도 표시해 둔다(자동 검증·디버깅용). */
    host.setAttribute('data-state', st.partial || st.loading ? 'collecting' : 'settled');

    var rows = sm.rows.filter(function (r) { return r.latest !== null; });
    if (!rows.length) {
      host.innerHTML = '<div class="empty">표시할 계열이 없습니다.</div>';
      return;
    }

    var html = '';
    html += metricGrid(sm);
    html += tableHtml(rows, { maxHeight: 420 });
    html += '<div class="chart-wrap" style="height:250px;margin-top:14px">' +
      '<canvas id="extChartMarket" aria-label="확장 시계열 추이" role="img"></canvas></div>';
    html += '<div style="display:flex;gap:8px;margin-top:10px;flex-wrap:wrap">' +
      selectHtml('extSelectMarket', rows, charts.market) +
      '<button type="button" class="mm-btn mm-btn-small mm-btn-ghost" id="extReloadBtn">다시 수집</button>' +
      '</div>';
    html += caveatHtml(sm);

    host.innerHTML = html;
    renderChart('extChartMarket', rows, charts.market);
    bindSelect('extSelectMarket', 'extChartMarket', rows, 'market');
    bindReload();
  }

  /* ---------------- 이벤트 ---------------- */

  function bindSelect(selectId, chartId, rows, mode) {
    if (bound[mode]) return;
    var host = document.getElementById(selectId);
    if (!host) return;
    bound[mode] = true;
    host.addEventListener('change', function () {
      charts[mode] = host.value;
      renderChart(chartId, rows, charts[mode]);
    });
  }

  function bindReload() {
    var btn = document.getElementById('extReloadBtn');
    if (!btn || btn.dataset.bound) return;
    btn.dataset.bound = '1';
    btn.addEventListener('click', function () {
      btn.disabled = true;
      var snap = global.MMApp && global.MMApp.activeSnapshot ? global.MMApp.activeSnapshot() : null;
      X.reload(snap).then(function () {
        refreshAll();
        btn.disabled = false;
        if (U.toast) U.toast('최신 시계열을 다시 수집했습니다.');
      }, function (e) {
        btn.disabled = false;
        if (U.toast) U.toast('수집 실패: ' + ((e && e.message) || e));
      });
    });
  }

  function refreshAll() {
    renderOverview();
    renderMarket();
    if (global.MMApp && global.MMApp.refreshBanner) global.MMApp.refreshBanner();
  }

  /* 리스너는 앱 생애 1회만 등록한다(렌더마다 등록하면 중복 호출이 쌓인다). */
  var watchRegistered = false;
  var rerender = null;

  /**
   * 스냅샷 기준으로 확장을 보장한다.
   * @param {object} snapshot 현재 활성 스냅샷
   * @param {function} [cb] 데이터가 갱신될 때 호출할 렌더 함수
   */
  function ensure(snapshot, cb) {
    if (typeof cb === 'function') {
      rerender = cb;
      if (!watchRegistered) {
        watchRegistered = true;
        X.onUpdate(function () { if (rerender) rerender(); });
      }
    }
    return X.ensure(snapshot);
  }

  global.MMExtView = {
    ensure: ensure,
    dataBasis: dataBasis,
    currentMonthKey: currentMonthKey,
    monthsBetween: monthsBetween,
    renderOverview: renderOverview,
    renderMarket: renderMarket,
    refreshAll: refreshAll,
    get: function () { return X.state(); }
  };
})(window);
