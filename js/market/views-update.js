/* =========================================================
   뷰: 자동 수집 · 업데이트 / 스냅샷 관리
   ---------------------------------------------------------
   운영은 '자동 수집'이 기본이다. 엑셀 업로드는 보조 수단으로만 남긴다.
   화면에 보이는 '데이터 기준일'은 엑셀 기준일이 아니라
   서버에서 수집한 최신 월(MMExtView.dataBasis)이다.
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var store = global.MMStore;
  var app = null; // set via init

  var busy = false;

  /* ---------------- 데이터 기준 요약 ---------------- */

  function updateSettingsHint() {
    var hint = document.getElementById('settingsHint');
    if (!hint) return;

    var ev = global.MMExtView;
    var b = ev && typeof ev.dataBasis === 'function' ? ev.dataBasis() : null;

    if (!b) {
      var st = global.MMExt ? global.MMExt.state() : null;
      hint.innerHTML = st && st.error
        ? '<span class="down">수집 실패:</span> ' + U.esc(st.error)
        : '시계열을 수집하는 중입니다.';
      return;
    }

    var behind = b.behind === null ? ''
      : b.behind === 0 ? '이번 달까지 반영'
      : b.behind === 1 ? '지난달까지 반영'
      : b.behind + '개월 전까지 반영';

    var lines = [
      '데이터 기준: <b>' + U.esc(b.label) + '</b>' +
        ' <span class="tag ' + (b.state === 'stale' ? 'amber' : 'teal') + '">' + U.esc(behind) + '</span>',
      '다음 갱신: <b>' + U.esc(b.dueLabel) + '</b>',
      '수집 계열: <b>' + b.extCount + ' / ' + b.total + '</b>'
    ];
    if (b.partial) {
      lines.push('<span class="muted">한국은행 ECOS 피드를 받는 중입니다.</span>');
    }
    hint.innerHTML = lines.join('<br>');
  }

  /* ---------------- 스냅샷 목록 ---------------- */

  function renderSnapshotList() {
    var host = document.getElementById('snapList');
    var sub = document.getElementById('snapSub');
    if (!host) return;
    var items = store.all();
    if (sub) {
      sub.textContent = items.length + '개 · ' +
        (store.backend() === 'table' ? '테이블 저장소' : '브라우저 저장소');
    }
    if (!items.length) {
      host.innerHTML = '<div class="empty">저장된 레코드가 없습니다. 자동 수집이 되면 여기에 쌓입니다.</div>';
      return;
    }
    var activeId = app ? app.activeId() : (items[0] && items[0].id);
    host.innerHTML = items.map(function (s) {
      var q = (s.payload.market && s.payload.market.qual) || { totalA: 0, totalB: 0 };
      var tags = [
        '<span class="tag blue">포지셔닝 ' + ((s.payload.positioning.rows || []).length) + '</span>',
        '<span class="tag teal">정량 ' + ((s.payload.market ? s.payload.market.series.length : 0)) + '</span>',
        '<span class="tag amber">열기 ' + (q.totalA || 0) + '</span>',
        '<span class="tag violet">냉각 ' + (q.totalB || 0) + '</span>',
        s.origin === 'local' ? '<span class="tag">로컬</span>' : ''
      ].join(' ');
      return '' +
        '<div class="snap-row">' +
          '<span class="snap-date">' + U.esc(U.fmtAsOf(s.asOf)) + '</span>' +
          '<span style="flex:1;min-width:0">' +
            '<span style="display:block;font-size:12.5px">' + U.esc(s.sourceFile || s.note || '기준 시점') +
              (s.id === activeId ? ' <span class="tag teal">보는 중</span>' : '') + '</span>' +
            '<span class="snap-meta">' + tags + '</span>' +
          '</span>' +
          '<button type="button" class="mm-btn mm-btn-small" data-act="view" data-id="' + U.esc(s.id) + '">보기</button>' +
          '<button type="button" class="mm-btn mm-btn-small mm-btn-ghost" data-act="delete" data-id="' + U.esc(s.id) + '">삭제</button>' +
        '</div>';
    }).join('');
  }

  function setBusy(on, label) {
    busy = on;
    var hint = document.getElementById('uploadHint');
    if (hint && on) {
      hint.innerHTML = '<span class="spinner" aria-hidden="true"></span> ' + U.esc(label || '처리 중...');
    }
  }

  async function handleFile(file) {
    if (busy) return;
    if (!file) return;
    if (!/\.(xlsx|xls)$/i.test(file.name)) {
      U.toast('.xlsx / .xls 파일만 지원합니다.');
      return;
    }
    setBusy(true, file.name + ' 분석 중...');
    try {
      var snapshot = await store.parseWorkbookFile(file);
      snapshot.note = '수동 업로드';
      var res = await store.save(snapshot, { note: '수동 업로드' });
      await app.reload();
      U.toast('스냅샷을 저장했습니다 (' + U.fmtAsOf(snapshot.asOf) + ' 기준)' +
        (res.backend === 'table' ? '' : ' · 브라우저 백업'));
      var hint = document.getElementById('uploadHint');
      if (hint) {
        hint.innerHTML = '업로드한 파일은 브라우저에서 바로 파싱되어 스냅샷으로 저장됩니다.';
      }
    } catch (e) {
      console.error(e);
      U.toast('파일을 처리하지 못했습니다: ' + e.message);
      var h2 = document.getElementById('uploadHint');
      if (h2) h2.innerHTML = '<span class="down">업로드 실패:</span> ' + U.esc(e.message);
    } finally {
      setBusy(false);
      busy = false;
    }
  }

  /* ---------------- 자동 수집 상태 카드 ---------------- */
  var SRC_ROWS = [
    { key: 'fng', label: 'CNN Fear & Greed', mode: '브라우저 직접', src: 'production.dataviz.cnn.io' },
    { key: 'ecos', label: '한국은행 ECOS 4계열', mode: '동일 출처 피드', src: 'data/feeds/ecos-manifest.json' },
    { key: 'fx', label: '원/달러 환율', mode: '브라우저 직접', src: 'frankfurter.dev' }
  ];

  function fmtNum(v, digits) {
    if (v === null || v === undefined || !isFinite(v)) return '—';
    return Number(v).toLocaleString('ko-KR', {
      minimumFractionDigits: digits === undefined ? 0 : digits,
      maximumFractionDigits: digits === undefined ? 0 : digits
    });
  }

  function valueFor(key, live) {
    if (!live) return { value: '—', sub: '아직 수집 전' };
    try {
      if (key === 'fng') {
        if (!live.fng) return { value: '수집 실패', sub: 'CORS/네트워크 차단' };
        return { value: fmtNum(live.fng.score, 1) + ' (' + (live.fng.ratingKo || live.fng.rating || '') + ')', sub: live.fng.asOf || '' };
      }
      if (key === 'fx') {
        if (!live.fx) return { value: '수집 실패', sub: 'CORS/네트워크 차단' };
        return { value: fmtNum(live.fx.rate, 2) + '원', sub: live.fx.date || '' };
      }
      if (key === 'ecos') {
        if (!live.ecos) return { value: '수집 실패', sub: '피드 없음' };
        var n = 0;
        var s = live.ecos.series || {};
        Object.keys(s).forEach(function (k) { n += (s[k] || []).length; });
        return { value: n + '개 관측치', sub: '통화승수 ' + fmtNum(live.mult, 2) + '배' };
      }
    } catch (e) { /* ignore */ }
    return { value: '—', sub: '' };
  }

  function renderCollectStatus() {
    var host = document.getElementById('collectStatus');
    if (!host) return;
    var live = global.MMLive ? global.MMLive.current() : null;
    var sub = document.getElementById('collectSub');
    if (sub) {
      sub.textContent = live
        ? '마지막 수집 ' + live.loadedAt.toLocaleTimeString('ko-KR')
        : '수집 기록 없음 · 아래 버튼을 눌러 지금 갱신';
    }
    host.innerHTML = SRC_ROWS.map(function (r) {
      var v = valueFor(r.key, live);
      var failed = /실패/.test(v.value);
      return '' +
        '<article class="card card-tight">' +
          '<div class="kpi-label" style="color:#6f7c8f">' + U.esc(r.label) + '</div>' +
          '<div class="kpi-value" style="font-size:19px;margin:4px 0 6px">' + U.esc(v.value) + '</div>' +
          '<div style="display:flex;gap:6px;flex-wrap:wrap">' +
            '<span class="tag ' + (failed ? 'down' : 'teal') + '">' + (failed ? '대기' : '정상') + '</span>' +
            '<span class="tag">' + U.esc(r.mode) + '</span>' +
          '</div>' +
          '<p class="small muted" style="margin:6px 0 0">' + U.esc(v.sub || r.src) + '</p>' +
        '</article>';
    }).join('');

    var hint = document.getElementById('collectHint');
    if (hint) {
      var errs = (live && live.errors) || [];
      hint.innerHTML = errs.length
        ? '<span class="down">일부 소스 실패:</span> ' + U.esc(errs.join(' / '))
        : 'CNN·환율은 방문자 브라우저에서 직접 조회하고, ECOS는 서버가 받아 둔 동일 출처 피드를 읽습니다.';
    }
  }

  async function runCollect() {
    var btn = document.getElementById('collectNow');
    if (!btn || btn.disabled) return;
    if (!global.MMLive) { U.toast('수집 모듈을 불러오지 못했습니다.'); return; }
    btn.disabled = true;
    var hint = document.getElementById('collectHint');
    if (hint) hint.innerHTML = '<span class="spinner" aria-hidden="true"></span> 세 소스를 동시에 조회하는 중...';
    try {
      await global.MMLive.load(true);
      renderCollectStatus();
      U.toast('자동 수집을 마쳤습니다.');
    } catch (e) {
      U.toast('수집 실패: ' + e.message);
      if (hint) hint.innerHTML = '<span class="down">수집 실패:</span> ' + U.esc(e.message);
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------------- 이벤트 ---------------- */

  function bind() {
    var collectBtn = document.getElementById('collectNow');
    if (collectBtn && !collectBtn.dataset.bound) {
      collectBtn.dataset.bound = '1';
      collectBtn.addEventListener('click', runCollect);
    }

    var dz = document.getElementById('dropzone');
    var input = document.getElementById('fileInput');

    if (input && !input.dataset.bound) {
      input.dataset.bound = '1';
      input.addEventListener('change', function () {
        if (input.files && input.files[0]) handleFile(input.files[0]);
        input.value = '';
      });
    }
    if (dz && !dz.dataset.bound) {
      dz.dataset.bound = '1';
      dz.addEventListener('click', function () { if (input) input.click(); });
      dz.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); if (input) input.click(); }
      });
      ['dragenter', 'dragover'].forEach(function (ev) {
        dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.add('drag'); });
      });
      ['dragleave', 'drop'].forEach(function (ev) {
        dz.addEventListener(ev, function (e) { e.preventDefault(); dz.classList.remove('drag'); });
      });
      dz.addEventListener('drop', function (e) {
        var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
        if (f) handleFile(f);
      });
    }

    var host = document.getElementById('snapList');
    if (host && !host.dataset.bound) {
      host.dataset.bound = '1';
      host.addEventListener('click', async function (e) {
        var btn = e.target.closest('button[data-act]');
        if (!btn) return;
        var id = btn.getAttribute('data-id');
        if (btn.getAttribute('data-act') === 'view') {
          if (app) app.select(id);
        } else if (btn.getAttribute('data-act') === 'delete') {
          if (!window.confirm('이 스냅샷을 삭제할까요? 되돌릴 수 없습니다.')) return;
          await store.remove(id);
          await app.reload();
          U.toast('스냅샷을 삭제했습니다.');
        }
      });
    }
  }

  global.MMViewUpdate = {
    init: function (appRef) { app = appRef; },
    render: function () {
      updateSettingsHint();
      renderSnapshotList();
      renderPipeline();
      renderCollectStatus();
      renderRiskQuality();
    },
    bind: bind,
    refreshList: renderSnapshotList
  };

  /* 데이터 파이프라인(DB) — 운영 저장소 상태와 수동 갱신·내보내기 */
  function renderPipeline() {
    var pv = global.MMPipeView;
    if (!pv) return;
    pv.bind();
    pv.render();
    /* DB/수집 준비가 끝나면 상태 카드를 다시 그린다 */
    var X = global.MMExt;
    if (X && X.onUpdate) {
      if (!renderPipeline.registered) {
        renderPipeline.registered = true;
        X.onUpdate(function () {
          pv.render();
          updateSettingsHint();
        });
      }
    }
  }

  /* 리스크 지표 데이터 품질 — 출처·최신 기준일·확정/잠정·미연결 사유. */
  function renderRiskQuality() {
    var rv = global.MMRiskView;
    if (!rv) return;
    rv.renderUpdateQuality();
    rv.ensure(function () { rv.renderUpdateQuality(); });
  }
})(window);
