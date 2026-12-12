/* =========================================================
   앱 셸 - 뷰 전환 / 스냅샷 선택 / 갱신 배너
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var store = global.MMStore;

  var runtime = {
    snapshots: [],
    activeId: null,
    view: 'overview',
    settings: null
  };

  /* ---------- 배너 ---------- */
  /**
   * 화면이 신뢰해야 하는 기준 = 자동 수집으로 확장된 최신 월.
   * (엑셀 업로드 기준일은 더 이상 '현재'가 아니다)
   */
  function basis() {
    var ev = global.MMExtView;
    if (!ev || typeof ev.dataBasis !== 'function') return null;
    return ev.dataBasis();
  }

  function bannerHtml() {
    var b = basis();
    var ext = global.MMExt ? global.MMExt.state() : null;

    /* 확장 계산 전 — 숫자를 꾸미지 않고 상태만 알린다 */
    if (!b) {
      if (ext && ext.error) {
        return '' +
          '<div class="banner banner-warn">' +
            '<span class="banner-icon" aria-hidden="true">!</span>' +
            '<div class="banner-body">' +
              '<strong>자동 수집한 시계열을 읽지 못했습니다</strong>' +
              '<p>' + U.esc(ext.error) + '</p>' +
            '</div>' +
          '</div>';
      }
      return '' +
        '<div class="banner banner-warn">' +
          '<span class="banner-icon" aria-hidden="true">◔</span>' +
          '<div class="banner-body">' +
            '<strong>데이터를 불러오는 중입니다</strong>' +
            '<p>한국은행 ECOS · FRED 에서 최신 시점까지 시계열을 채우고 있습니다.</p>' +
          '</div>' +
        '</div>';
    }

    var behind = b.behind;
    var behindTxt = behind === null ? ''
      : behind === 0 ? '이번 달까지 반영'
      : behind === 1 ? '지난달까지 반영'
      : behind + '개월 전까지 반영';

    if (b.state === 'stale') {
      return '' +
        '<div class="banner banner-warn">' +
          '<span class="banner-icon" aria-hidden="true">◔</span>' +
          '<div class="banner-body">' +
            '<strong>자동 갱신이 ' + U.esc(String(behind)) + '개월 늦었습니다</strong>' +
            '<p>마지막 데이터 ' + U.esc(b.label) + ' · ' + U.esc(behindTxt) +
              '. 원천 공표 일정에 따라 반영이 늦어질 수 있습니다.</p>' +
          '</div>' +
          '<div class="banner-actions">' +
            '<button type="button" class="mm-btn mm-btn-small" data-banner-act="sync-now">지금 다시 수집</button>' +
          '</div>' +
        '</div>';
    }

    return '' +
      '<div class="banner banner-ok">' +
        '<span class="banner-icon" aria-hidden="true">✓</span>' +
        '<div class="banner-body">' +
          '<strong>최신 데이터를 보고 있습니다</strong>' +
          '<p>데이터 기준 ' + U.esc(b.label) + ' · ' + U.esc(behindTxt) +
            ' · 다음 갱신 ' + U.esc(b.dueLabel) +
            (b.partial ? ' · ECOS 수집 중' : '') + '</p>' +
        '</div>' +
      '</div>';
  }

  function renderBanner() {
    var host = document.getElementById('updateBanner');
    if (!host) return;
    host.innerHTML = bannerHtml();
  }

  /* ---------- 상단 메타 ---------- */
  function renderTopMeta() {
    var host = document.getElementById('topMeta');
    if (!host) return;
    var b = basis();
    var parts = [];

    if (b) {
      var pillCls = b.state === 'stale' ? 'is-warn' : 'is-ok';
      var note = b.behind === null ? ''
        : b.behind === 0 ? '이번 달 반영'
        : b.behind === 1 ? '지난달 반영'
        : b.behind + '개월 전';
      parts.push('<span class="pill ' + pillCls + '"><span class="dot"></span>' + U.esc(note) + '</span>');
      parts.push('<span class="pill">기준 <b>' + U.esc(b.label) + '</b></span>');
      parts.push('<span class="pill">다음 갱신 <b>' + U.esc(b.dueLabel) + '</b></span>');
    } else {
      parts.push('<span class="pill is-warn"><span class="dot"></span>불러오는 중</span>');
    }

    host.innerHTML = parts.join('');
  }

  function active() {
    return runtime.snapshots.filter(function (s) { return s.id === runtime.activeId; })[0] || null;
  }

  /* ---------- 뷰 ---------- */
  function showView(name) {
    runtime.view = name;
    document.querySelectorAll('.mm-tab').forEach(function (tab) {
      tab.setAttribute('aria-selected', tab.getAttribute('data-view') === name ? 'true' : 'false');
    });
    document.querySelectorAll('.mm-view').forEach(function (section) {
      section.hidden = section.id !== 'view-' + name;
    });
    render();
    if (history.replaceState) {
      history.replaceState(null, '', '#' + name);
    }
  }

  function render() {
    var snap = active();

    renderTopMeta();

    if (runtime.view === 'positioning') {
      global.MMViewPositioning.render(snap);
    } else if (runtime.view === 'econ') {
      global.MMViewEcon.render(snap);
    } else {
      /* 개요 — 리스크 배지 / CNN F&G / 정성 체크리스트 / 정량 흐름 */
      global.MMViewOverview.render(snap, runtime.snapshots);
    }
  }

  function refreshBanner() {
    runtime.settings = store.getSettings();
    renderBanner();
    renderTopMeta();
    var footer = document.getElementById('footerMeta');
    if (footer) {
      var b = basis();
      footer.textContent = b
        ? '데이터 기준 ' + b.label + ' · 다음 갱신 ' + b.dueLabel
        : '';
    }
  }

  /* ---------- 데이터 로드 ---------- */
  async function reload(keepId) {
    await store.load();
    runtime.snapshots = store.all();
    await ensureDataExtras(runtime.snapshots);
    runtime.settings = store.getSettings();

    var wanted = keepId || runtime.activeId;
    var exists = runtime.snapshots.some(function (s) { return s.id === wanted; });
    runtime.activeId = exists ? wanted : (runtime.snapshots[0] ? runtime.snapshots[0].id : null);

    refreshBanner();
    render();
    return runtime.snapshots;
  }
  function select(id) {
    runtime.activeId = id;
    refreshBanner();
    render();
    showView('overview');
  }

  /* ---------- 초기화 ---------- */
  var VIEWS = ['overview', 'positioning', 'econ'];

  /** DATA_* 시트는 나중에 추가된 파서라, 그 이전에 저장된 스냅샷에는 data 가 없다.
      저장된 레코드는 건드리지 않고, 원본 워크북에서 런타임으로 보강한다. */
  var bundledData = null;

  async function ensureDataExtras(snapshots) {
    var missing = snapshots.filter(function (s) { return !s.data; });
    if (!missing.length) return;
    try {
      if (!bundledData) {
        var parsed = await store.parseBundled();
        bundledData = parsed.data || null;
      }
      if (!bundledData) return;
      missing.forEach(function (s) { s.data = bundledData; });
    } catch (e) {
      console.warn('[app] DATA 시트 보강 실패', e);
    }
  }

  async function init() {
    var hash = (location.hash || '').replace('#', '');
    var param = '';
    try { param = new URLSearchParams(location.search).get('view') || ''; } catch (e) { param = ''; }
    if (VIEWS.indexOf(hash) >= 0) runtime.view = hash;
    else if (VIEWS.indexOf(param) >= 0) runtime.view = param;

    document.querySelectorAll('.mm-tab').forEach(function (tab) {
      tab.addEventListener('click', function () { showView(tab.getAttribute('data-view')); });
    });

    var refreshBtn = document.getElementById('refreshBtn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', async function () {
        await reload(runtime.activeId);
        U.toast('스냅샷을 다시 불러왔습니다.');
      });
    }

    document.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-banner-act]');
      if (!btn) return;
      var act = btn.getAttribute('data-banner-act');
      if (act === 'sync-now') {
        btn.disabled = true;
        var X = global.MMExt;
        var snap = active();
        if (X && typeof X.reload === 'function') {
          X.reload(snap).then(function () {
            refreshBanner();
            render();
            U.toast('최신 시점까지 다시 수집했습니다.');
          }, function (err) {
            U.toast('수집 실패: ' + ((err && err.message) || err));
          }).then(function () { btn.disabled = false; });
        } else {
          btn.disabled = false;
        }
      }
    });

    var appRef = {
      reload: reload,
      select: select,
      activeId: function () { return runtime.activeId; },
      activeSnapshot: active,
      refreshBanner: refreshBanner,
      settings: function () { return runtime.settings; }
    };
    global.MMApp = appRef;

    /* 배너는 '원본 워크북 기준일'과 '확장 최신 시점'을 함께 말한다.
       확장 계산이 끝나는 시점에 맞춰 다시 그리도록 직접 구독한다(타이밍 의존 제거). */
    if (global.MMExt && typeof global.MMExt.onUpdate === 'function') {
      global.MMExt.onUpdate(function () { refreshBanner(); });
    }

    await reload();

    // 최초 실행: 저장된 스냅샷이 없으면 번들된 원본 워크북으로 자동 시드
    if (!runtime.snapshots.length) {
      try {
        var seeded = await store.parseBundled();
        seeded.note = '원본 워크북 자동 시드';
        await store.save(seeded, { note: seeded.note });
        await reload();
        U.toast('원본 워크북에서 초기 스냅샷을 만들었습니다 (' + U.fmtAsOf(seeded.asOf) + ' 기준)');
      } catch (e) {
        console.warn('[app] 초기 시드 실패', e);
      }
    }

    render();
    showView(runtime.view);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})(window);
