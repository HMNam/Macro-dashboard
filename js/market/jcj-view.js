/* =========================================================
   정채진 멘토 매크로 신호등 & 장기 백테스트 뷰 (개요 탭 통합)
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var S = global.MMJcjSignals;

  var LS_BUFFETT = 'mm.jcj.buffett.v1';
  var LS_CHECKS = 'mm.jcj.checks.v1';

  var CHECKLIST_ITEMS = [
    { id: 'crowd', label: '[군중심리] 지인 계좌 수익률 자랑 · 식당 주식 대화 · 고배율 레버리지 상품 봇물' },
    { id: 'sell10', label: '[매도 1단계] 경고 2개↑ 점등 시 고점 맞추지 않고 보유 물량 10~20% 선제 정찰 매도' },
    { id: 'shoulder', label: '[매도 2단계] 1차 급락 후 기술적 반등(오른쪽 어깨) 구간에서 추가 현금화 실행' },
    { id: 'hurdle', label: '[현금 보존] 차익실현 후 신규 매수 밸류에이션 허들 2배 상향 (추격 매수 잠금)' },
    { id: 'shock', label: '[비경제적 충격] 탄핵·지정학 등 경기 외적 충격 투매에 동참 금지 (역발상 매수 대기)' }
  ];

  var ltCache = null;
  var ffCache = null;
  var ltChart = null;
  var ltRange = 'all';
  var ltLogScale = true;
  var bound = false;

  function getBuffett() {
    try {
      var v = localStorage.getItem(LS_BUFFETT);
      return v ? Number(v) : null;
    } catch (e) { return null; }
  }
  function setBuffett(val) {
    try {
      if (val === null || val === '' || !isFinite(Number(val))) localStorage.removeItem(LS_BUFFETT);
      else localStorage.setItem(LS_BUFFETT, String(val));
    } catch (e) {}
  }

  function getChecks() {
    try {
      return JSON.parse(localStorage.getItem(LS_CHECKS) || '{}') || {};
    } catch (e) { return {}; }
  }
  function setCheck(id, val) {
    try {
      var cur = getChecks();
      cur[id] = !!val;
      localStorage.setItem(LS_CHECKS, JSON.stringify(cur));
    } catch (e) {}
  }

  function fmtPct(v, d) {
    if (v === null || v === undefined || !isFinite(v)) return '-';
    var n = Number(v).toFixed(d === undefined ? 1 : d);
    return (v > 0 ? '+' : '') + n + '%';
  }
  function fmtYm(t) {
    if (!t) return '-';
    var s = String(t);
    return s.length === 6 ? s.slice(0, 4) + '.' + s.slice(4, 6) : s;
  }
  function toneTag(tone, text) {
    var cls = tone && tone !== 'gray' ? 'tag ' + tone : 'tag';
    return '<span class="' + cls + '">' + U.esc(text) + '</span>';
  }

  async function loadForeignDaily() {
    if (ffCache) return ffCache;
    try {
      var r = await fetch('data/feeds/jcj_foreign_daily.json', { cache: 'no-store' });
      if (!r.ok) return null;
      ffCache = await r.json();
      return ffCache;
    } catch (e) { return null; }
  }

  async function loadLongterm() {
    if (ltCache) return ltCache;
    try {
      var r = await fetch('data/feeds/jcj_longterm.json', { cache: 'no-store' });
      if (!r.ok) return null;
      ltCache = await r.json();
      return ltCache;
    } catch (e) { return null; }
  }

  function renderCards(res) {
    var bufVal = getBuffett();
    var o = res.overheat;
    var k = res.kim;
    var l = res.lee;
    var f = res.foreign;

    return '' +
      '<div class="jcj-head">' +
        '<div>' +
          '<h3 class="jcj-title">정채진 멘토 매크로 신호등</h3>' +
          '<p class="small muted" style="margin:2px 0 0">평상시엔 바텀업 집중 · 단기 과열 및 매크로 경고 중첩 시 선제 현금화</p>' +
        '</div>' +
        '<div class="jcj-stance">' +
          toneTag(res.stanceTone, res.stance) +
          '<span class="small muted">경고 ' + res.warnCount + '/4개</span>' +
        '</div>' +
      '</div>' +
      '<div class="banner banner-' + (res.stanceTone === 'teal' ? 'ok' : 'warn') + '" style="margin-bottom:12px">' +
        '<span class="banner-icon" aria-hidden="true">' + (res.stanceTone === 'teal' ? '✓' : '!') + '</span>' +
        '<div class="banner-body"><strong>대응 가이드</strong><p>' + U.esc(res.action) + '</p></div>' +
      '</div>' +
      '<div class="mm-grid mm-grid-4 jcj-grid">' +
        /* 1. 과열 트리거 */
        '<div class="jcj-card">' +
          '<div class="jcj-card-top"><span class="jcj-k">① 과열 트리거</span>' + toneTag(o.tone, o.label) + '</div>' +
          '<div class="jcj-big mono">' + (o.fromLowPct !== null ? fmtPct(o.fromLowPct, 1) : '-') + '</div>' +
          '<div class="small muted">1년 저점 대비 상승률 (기준: 50% 경계 · 100% 과열)</div>' +
          '<div class="jcj-meta">1년 전 대비: <b class="mono">' + fmtPct(o.yoyPct, 1) + '</b>' +
            (o.latest ? ' · KOSPI ' + Number(o.latest.close).toLocaleString('ko-KR', { maximumFractionDigits: 0 }) : '') +
          '</div>' +
        '</div>' +
        /* 2. 김영익 모델 */
        '<div class="jcj-card">' +
          '<div class="jcj-card-top"><span class="jcj-k">② 김영익 교수 모델</span>' + toneTag(k.tone, k.label) + '</div>' +
          '<div class="jcj-big mono">' + (k.cli ? k.cli.v.toFixed(2) : '-') + '</div>' +
          '<div class="small muted">OECD 한국 선행지수 (' + (k.cli ? fmtYm(k.cli.t) + ' · ' + U.esc(k.cli.state) : '미연결') + ')</div>' +
          '<div class="jcj-meta">' +
            '수출 YoY: <b class="mono">' + (k.exportsYoy ? fmtPct(k.exportsYoy.v, 1) + ' (' + fmtYm(k.exportsYoy.t) + ')' : '-') + '</b><br>' +
            '버핏 지수: <input type="number" step="1" min="20" max="300" id="jcjBuffettInput" class="jcj-mini-input mono" placeholder="예: 115" value="' + (bufVal !== null ? bufVal : '') + '"> % ' +
            '<span class="muted">(110%↑ 경계)</span>' +
          '</div>' +
        '</div>' +
        /* 3. 이은택 모델 */
        '<div class="jcj-card">' +
          '<div class="jcj-card-top"><span class="jcj-k">③ 이은택 모델 (물가×재고)</span>' + toneTag(l.tone, l.label) + '</div>' +
          '<div class="jcj-big mono">' + (l.cpi ? l.cpi.v.toFixed(2) + '%' : '-') + '</div>' +
          '<div class="small muted">한국 CPI YoY (' + (l.cpi ? fmtYm(l.cpi.t) : '-') + ' · 3.0% 돌파 여부)</div>' +
          '<div class="jcj-meta">' +
            '재고율(재고÷출하): <b class="mono">' + (l.invRatio ? l.invRatio.v.toFixed(1) + ' (' + (l.invRatio.rising ? '상승중' : '안정') + ')' : '-') + '</b><br>' +
            '중첩 경보: <b>' + (l.overlap ? 'ON (물가3%↑+재고↑)' : 'OFF') + '</b>' +
          '</div>' +
        '</div>' +
        /* 4. 외국인 수급 (일별 코스피 우선) */
        (f.mode === 'daily' && f.dailyLatest
          ? '<div class="jcj-card">' +
              '<div class="jcj-card-top"><span class="jcj-k">④ 외국인 수급 (코스피 일별)</span>' + toneTag(f.tone, f.label) + '</div>' +
              '<div class="jcj-big mono">' + (f.dailyLatest.foreign > 0 ? '+' : '') + Number(f.dailyLatest.foreign).toLocaleString('ko-KR') + '억</div>' +
              '<div class="small muted">' + U.esc(f.dailyLatest.date) + ' 코스피 외국인 순매수 (네이버 증권)</div>' +
              '<div class="jcj-meta">' +
                '최근 ' + Math.min(5, f.daysCount) + '일 누적: <b class="mono">' + (f.sum5 > 0 ? '+' : '') + Number(f.sum5).toLocaleString('ko-KR') + '억</b><br>' +
                '누적(' + f.daysCount + '일): <b class="mono">' + (f.sum20 > 0 ? '+' : '') + Number(f.sum20).toLocaleString('ko-KR') + '억</b>' +
                (f.streakSell >= 2 ? ' · 연속 순매도 ' + f.streakSell + '일' : '') +
              '</div>' +
            '</div>'
          : '<div class="jcj-card">' +
              '<div class="jcj-card-top"><span class="jcj-k">④ 외국인 수급 (자금순환)</span>' + toneTag(f.tone, f.label) + '</div>' +
              '<div class="jcj-big mono">' + (f.latest && f.latest.v !== null ? (f.latest.v > 0 ? '+' : '') + f.latest.v.toFixed(1) + '조' : '-') + '</div>' +
              '<div class="small muted">' + (f.latest ? U.esc(f.latest.q) + ' 비거주자 국내주식 순취득' : '수급 자료 대기') + '</div>' +
              '<div class="jcj-meta">' +
                (f.prev && f.prev.v !== null ? '직전(' + U.esc(f.prev.q) + '): <b class="mono">' + (f.prev.v > 0 ? '+' : '') + f.prev.v.toFixed(1) + '조</b><br>' : '') +
                '<span class="muted">일별 코스피 외국인 수급 연결 중</span>' +
              '</div>' +
            '</div>') +
      '</div>';
  }

  function renderChecklistAndScenario() {
    var checks = getChecks();
    var listHtml = CHECKLIST_ITEMS.map(function (it) {
      var checked = checks[it.id] ? ' checked' : '';
      return '<label class="jcj-check-row"><input type="checkbox" data-jcj-chk="' + it.id + '"' + checked + '><span>' + U.esc(it.label) + '</span></label>';
    }).join('');

    return '' +
      '<div class="mm-grid mm-grid-2" style="margin-top:12px">' +
        '<div class="jcj-subbox">' +
          '<div class="jcj-subhead"><b>매도 · 현금화 실행 체크리스트</b><span class="small muted">브라우저 자동 저장</span></div>' +
          '<div class="jcj-checklist">' + listHtml + '</div>' +
        '</div>' +
        '<div class="jcj-subbox">' +
          '<div class="jcj-subhead"><b>2026말~2027 시나리오 기준표</b><span class="small muted">정채진 멘토 지침</span></div>' +
          '<ul class="jcj-bullets">' +
            '<li><b>지수 하단 / 분할매수 구간:</b> 기본 하단 <b>3,800pt</b> · <b>4,600pt 이하</b>부터 우량 대형주 분할 매수 시작</li>' +
            '<li><b>단기(2027 1Q):</b> 디램 가격 하락 우려 선반영 후 2~3월 안도 반등 가능 → 반등 시 현금 비중 재점검</li>' +
            '<li><b>중기(2027 하반기):</b> OECD CLI 둔화 속 2000~2001년식 계단식 조정·박스권 경계, 추격 매수 자제</li>' +
            '<li><b>시크리컬 정상화 마진:</b> 반도체 고점 저PER 착시 경계 → 정상 영업이익률 <b>20~30%</b> 기준으로 밸류에이션</li>' +
            '<li><b>핵심 변수:</b> 상방(1~2분기 이후 DRAM·NAND 가격 견조) / 하방(중동 전쟁 등으로 유가 80$ 돌파 급등)</li>' +
          '</ul>' +
        '</div>' +
      '</div>';
  }

  function renderLongtermChartBox() {
    return '' +
      '<div class="jcj-subbox" style="margin-top:12px">' +
        '<div class="jcj-subhead" style="flex-wrap:wrap;gap:8px">' +
          '<div><b>1981~현재 장기 백테스트 오버레이</b> <span class="small muted">한국 주가지수(2015=100) × 한·미 CPI · 미국 PPI (YoY %)</span></div>' +
          '<div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap">' +
            '<select id="jcjLtRange" class="mm-select" style="padding:4px 8px;font-size:12px">' +
              '<option value="all"' + (ltRange === 'all' ? ' selected' : '') + '>1981~현재 (전체)</option>' +
              '<option value="2000"' + (ltRange === '2000' ? ' selected' : '') + '>2000~현재 (닷컴 이후)</option>' +
              '<option value="2015"' + (ltRange === '2015' ? ' selected' : '') + '>2015~현재</option>' +
            '</select>' +
            '<button type="button" id="jcjLtScale" class="mm-btn mm-btn-small mm-btn-ghost">' + (ltLogScale ? '로그 스케일' : '선형 스케일') + '</button>' +
          '</div>' +
        '</div>' +
        '<div class="chart-wrap" style="height:260px;margin-top:8px"><canvas id="jcjLtChart" role="img" aria-label="1981년 이후 장기 주가 및 한미 물가 오버레이"></canvas></div>' +
        '<p class="small muted" id="jcjLtNote" style="margin:6px 0 0">데이터 불러오는 중…</p>' +
      '</div>';
  }

  function drawLongtermChart() {
    var canvas = document.getElementById('jcjLtChart');
    var note = document.getElementById('jcjLtNote');
    if (!canvas || !ltCache || !ltCache.rows || !global.Chart) return;

    var minM = ltRange === '2000' ? '2000-01' : ltRange === '2015' ? '2015-01' : '1981-01';
    var rows = ltCache.rows.filter(function (r) { return r.m >= minM; });

    if (ltChart) { ltChart.destroy(); ltChart = null; }
    ltChart = new global.Chart(canvas.getContext('2d'), {
      type: 'line',
      data: {
        labels: rows.map(function (r) { return r.m; }),
        datasets: [
          {
            label: '한국 주가지수(2015=100)',
            data: rows.map(function (r) { return r.krIdx; }),
            borderColor: '#4d8dff',
            borderWidth: 2,
            pointRadius: 0,
            yAxisID: 'yIdx',
            spanGaps: true
          },
          {
            label: '한국 CPI YoY (%)',
            data: rows.map(function (r) { return r.krCpi; }),
            borderColor: '#2dd4bf',
            borderWidth: 1.5,
            pointRadius: 0,
            yAxisID: 'yInf',
            spanGaps: true
          },
          {
            label: '미국 CPI YoY (%)',
            data: rows.map(function (r) { return r.usCpi; }),
            borderColor: '#f5b544',
            borderWidth: 1.5,
            pointRadius: 0,
            yAxisID: 'yInf',
            spanGaps: true
          },
          {
            label: '미국 PPI YoY (%)',
            data: rows.map(function (r) { return r.usPpi; }),
            borderColor: '#ff6b6b',
            borderWidth: 1.2,
            borderDash: [4, 3],
            pointRadius: 0,
            yAxisID: 'yInf',
            spanGaps: true
          }
        ]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { labels: { color: '#a8b3c4', boxWidth: 12, font: { size: 11 } } }
        },
        scales: {
          x: {
            ticks: { color: '#6f7c8f', maxTicksLimit: 10 },
            grid: { color: 'rgba(255,255,255,0.05)' }
          },
          yIdx: {
            type: ltLogScale ? 'logarithmic' : 'linear',
            position: 'left',
            ticks: { color: '#7fd6ff' },
            grid: { color: 'rgba(255,255,255,0.06)' },
            title: { display: true, text: '주가지수(2015=100)', color: '#7fd6ff', font: { size: 11 } }
          },
          yInf: {
            position: 'right',
            ticks: { color: '#f5b544', callback: function (v) { return v + '%'; } },
            grid: { drawOnChartArea: false },
            title: { display: true, text: '물가 YoY (%)', color: '#f5b544', font: { size: 11 } }
          }
        }
      }
    });

    var lastR = rows[rows.length - 1];
    if (note && lastR) {
      note.textContent = '기준: FRED SPASTT01KRM661N · CPIAUCSL · PPIACO · OECD CPI (최신 ' + lastR.m +
        ' · 한CPI ' + (lastR.krCpi !== null ? lastR.krCpi + '%' : '-') +
        ' · 미CPI ' + (lastR.usCpi !== null ? lastR.usCpi + '%' : '-') +
        ' · 미PPI ' + (lastR.usPpi !== null ? lastR.usPpi + '%' : '-') + ')';
    }
  }

  function bindEvents(host) {
    if (bound) return;
    bound = true;
    host.addEventListener('change', function (e) {
      if (e.target && e.target.id === 'jcjBuffettInput') {
        setBuffett(e.target.value);
        render();
      } else if (e.target && e.target.hasAttribute('data-jcj-chk')) {
        setCheck(e.target.getAttribute('data-jcj-chk'), e.target.checked);
      } else if (e.target && e.target.id === 'jcjLtRange') {
        ltRange = e.target.value;
        drawLongtermChart();
      }
    });
    host.addEventListener('click', function (e) {
      if (e.target && e.target.id === 'jcjLtScale') {
        ltLogScale = !ltLogScale;
        e.target.textContent = ltLogScale ? '로그 스케일' : '선형 스케일';
        drawLongtermChart();
      }
    });
  }

  function gatherInputs() {
    var rd = global.MMRiskData ? global.MMRiskData.state() : null;
    var kospiSeries = (rd && rd.kr && rd.kr.kospi) ? (Array.isArray(rd.kr.kospi) ? rd.kr.kospi : (rd.kr.kospi.series || null)) : null;
    var econ = global.MMEconEngine ? global.MMEconEngine.current() : null;
    var econSeries = econ ? econ.series : null;
    var releases = econ ? econ.releases : null;
    return {
      kospiSeries: kospiSeries,
      econSeries: econSeries,
      releases: releases,
      dailyForeign: ffCache,
      buffettPct: getBuffett()
    };
  }

  function render() {
    var host = document.getElementById('jcjDashboard');
    if (!host || !S) return;
    bindEvents(host);
    var res = S.evaluateAll(gatherInputs());
    host.innerHTML =
      '<article class="card">' +
        renderCards(res) +
        renderChecklistAndScenario() +
        renderLongtermChartBox() +
      '</article>';
    loadLongterm().then(function () { drawLongtermChart(); });
  }

  function ensure() {
    render();
    loadForeignDaily().then(function (d) { if (d) render(); });
    if (global.MMRiskData && typeof global.MMRiskData.load === 'function') {
      global.MMRiskData.load().then(render, function () {});
    }
    if (global.MMEconEngine && typeof global.MMEconEngine.load === 'function') {
      global.MMEconEngine.load().then(render, function () {});
    }
  }

  global.MMJcjView = { ensure: ensure, render: render };
})(window);
