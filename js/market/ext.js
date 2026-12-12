/* =========================================================
   장기 시계열 확장 — 앱 전역 로더 (ext)
   ---------------------------------------------------------
   [왜 필요한가]
   원본 워크북(data/market-monitoring.xlsx)의 DATA_* 시트는 2022년에서
   멈춰 있다. 그 값을 '수정하지 않고' 보존하면서, 그 다음 달부터
   한국은행 ECOS · FRED 값으로 이어 붙여 '최신'까지 보여줘야 한다.

   이전에는 그 계산이 '자동 수집 · 업데이트' 탭 안에서만 돌아서,
   개요·시장현황 화면에는 2022년 값만 보였다. 이 모듈은 확장 계산을
   앱 전역으로 끌어올려 모든 탭이 '같은 최신값'을 쓰게 한다.

   [원칙]
   - 원본 워크북 값은 절대 덮어쓰지 않는다 (wb / ext 를 분리 보관).
   - 접합이 어긋나면 숨기지 않고 '단차'로 그대로 표시한다.
   - 확장 실패는 치명적이지 않다. 워크북 값만으로도 화면은 성립한다.
   - 네트워크·DOM 접근은 이 로더에서만. 계산은 MMHistory 가 담당.
   ========================================================= */
(function (global) {
  'use strict';

  var ECOS_MANIFEST = 'data/feeds/ecos-manifest.json';
  var FRED_FILE = 'data/feeds/h_us10.csv';

  /* 계약 경로는 사이트 루트 기준이다. tests/ 하위 페이지에서도 열리도록
     이 스크립트 자신의 src 에서 루트를 역산한다. */
  var BASE = (function () {
    try {
      var scripts = document.getElementsByTagName('script');
      for (var i = 0; i < scripts.length; i++) {
        var src = scripts[i].src || '';
        var m = src.match(/^(.*)\/js\/market\/ext\.js(?:[?#].*)?$/);
        if (m) return m[1] ? m[1] + '/' : '';
      }
    } catch (e) { /* noop */ }
    return '';
  })();

  function resolve(u) {
    u = String(u || '');
    if (!u) return u;
    if (/^(https?:)?\/\//i.test(u) || u.charAt(0) === '/') return u;
    return BASE + u;
  }

  var state = {
    loaded: false,     // 화면에 그릴 수 있는 데이터가 있는가
    loading: false,
    partial: false,    // FRED 까지만 반영 (ECOS 수집 중)
    settled: false,    // 이 스냅샷에 대한 시도가 끝났는가(실패 포함) — 자동 재시도 방지
    data: null,        // MMHistory.assemble 결과 (또는 DB 에서 복원한 동일 형상)
    error: null,
    source: '',        // 'db' | 'cache' | 'computed' — 값이 어디서 왔는가
    sig: null,         // 어떤 스냅샷 기준으로 계산했는지
    fetchedAt: null,
    ecosOk: false,
    ecosErrors: [],
    saveResult: null
  };

  var onceListeners = [];
  var watchers = [];
  var running = null;   // 현재 실행 중인 run() 프로미스 (동시 실행 금지)
  var runSeq = 0;       // 최신 실행 번호 — 뒤늦게 끝난 옛 실행이 상태를 덮어쓰지 못하게 한다

  function fire(fn) {
    try { fn(state); } catch (e) { console.warn('[ext] 리스너 실패', e); }
  }

  function notify() {
    var ls = onceListeners.slice();
    onceListeners.length = 0;
    ls.forEach(fire);
    watchers.forEach(fire);
  }

  function sigOf(snap) {
    if (!snap) return 'none';
    return String(snap.id || snap.asOf || 'x');
  }

  /** 오늘 기준 YYYYMM — DB 최신 시점이 이보다 과거면 갱신 대상 */
  function currentMonthKey() {
    var d = new Date();
    return String(d.getFullYear()) + (d.getMonth() < 9 ? '0' : '') + String(d.getMonth() + 1);
  }

  /** DB·워크북·ECOS/FRED 를 모두 써서 계산하고 DB 에 반영한다. */
  async function computeAndSave(snap) {
    state.source = 'computed';
    state.partial = true;
    notify();

    var fred = {};
    try {
      fred = await global.MMHistory.loadFred(resolve(FRED_FILE));
    } catch (e) {
      fred = {};
    }

    /* 1단계 — FRED(미국채 10년)만으로 먼저 그린다.
       ECOS 응답을 기다리는 동안 화면이 비지 않게 한다. */
    try {
      state.data = global.MMHistory.assemble(snap, null, fred);
      state.loaded = true;
      state.fetchedAt = new Date();
      notify();
    } catch (e) {
      state.error = String((e && e.message) || e);
    }

    /* 2단계 — ECOS 확장 구간(2022.05 ~ 최신) 병합 */
    var ecosErrors = [];
    try {
      var res = await fetch(resolve(ECOS_MANIFEST), { cache: 'no-store' });
      if (!res.ok) throw new Error('ECOS 매니페스트 HTTP ' + res.status);
      var man = await res.json();
      var ecos = await global.MMCollect.loadEcosFeeds(
        (man && man.series) || [],
        resolve('data/feeds/')
      );
      ecosErrors = (ecos && ecos.errors) || [];
      if (ecos && Object.keys(ecos.series || {}).length) {
        state.data = global.MMHistory.assemble(snap, ecos, fred);
        state.ecosOk = true;
        state.fetchedAt = new Date();
      }
    } catch (e) {
      ecosErrors = [String((e && e.message) || e)];
    }

    state.ecosErrors = ecosErrors;

    /* 3단계 — 이 계산 결과를 DB 에 반영한다(파이프라인). */
    if (global.MMPipe && state.data) {
      try {
        state.saveResult = await global.MMPipe.save(state.data);
      } catch (e) {
        state.saveResult = { ok: false, error: String((e && e.message) || e) };
      }
    }

    return state;
  }

  async function run(snap, sig, forceComputed) {
    var myRun = ++runSeq;
    function current() { return myRun === runSeq; }

    state.loading = true;
    state.error = null;

    /* 기준이 바뀌었으면 이전 값은 다른 스냅샷의 결과이므로 버린다. */
    if (state.sig !== sig) {
      state.sig = sig;
      state.data = null;
      state.loaded = false;
      state.partial = false;
      state.settled = false;
      state.ecosErrors = [];
    }

    /* ── 1순위: DB. 워크북·네트워크 없이도 즉시 뜬다. ── */
    if (!forceComputed && global.MMPipe) {
      try {
        var dbData = await global.MMPipe.load(false);
        if (!current()) return state;
        if (dbData) {
          state.data = dbData;
          state.loaded = true;
          state.partial = false;
          state.settled = true;
          state.source = global.MMPipe.state().source || 'db';
          state.fetchedAt = new Date();
          state.loading = false;
          notify();

          /* DB 가 낡았으면 조용히 재계산해 갱신한다.
             화면은 DB 값으로 이미 떠 있으므로 사용자를 기다리게 하지 않는다.
             낡음 판정 ①행 형식 버전이 구버전 ②최신 시점이 이번 달보다 과거 */
          var sm = summary();
          var staleVer = !!global.MMPipe.state().stale;
          var staleMonth = !!(sm.latestKey && sm.latestKey < currentMonthKey());
          if (staleVer || staleMonth) {
            computeAndSave(snap).then(function () {
              if (!current()) return;
              state.partial = false;
              state.settled = true;
              state.loading = false;
              notify();
            });
          }
          return state;
        }
      } catch (e) {
        state.error = String((e && e.message) || e);
      }
    }

    /* ── 2순위: 계산(워크북 + ECOS/FRED) 후 DB 저장 ── */
    await computeAndSave(snap);
    if (!current()) return state;

    state.partial = false;
    state.settled = true;
    state.loading = false;
    notify();
    return state;
  }

  function start(snap, sig, forceComputed) {
    var p = run(snap, sig, forceComputed);
    running = p;
    function clear() { if (running === p) running = null; }
    p.then(clear, clear);
    return p;
  }

  /**
   * 스냅샷당 1회만 준비하고, 준비되면 콜백으로 다시 그리게 한다.
   * 이미 실행 중이면 그 실행이 끝난 뒤 필요한 경우에만 새로 시작한다.
   */
  function ensure(snap, cb) {
    var sig = sigOf(snap);

    if (!running && state.settled && state.sig === sig) {
      if (typeof cb === 'function') { try { cb(state); } catch (e) { /* noop */ } }
      return Promise.resolve(state);
    }

    if (typeof cb === 'function') onceListeners.push(cb);

    if (running) {
      return running.then(function () {
        if (state.settled && state.sig === sig) return state;
        return start(snap, sig, false);
      });
    }
    return start(snap, sig, false);
  }

  /**
   * 이미 DB 에 반영된 계산 결과를 화면 상태로 받아들인다.
   * (워크북 적재처럼 '외부에서 만든 결과'를 다시 계산하지 않고 그대로 보여줄 때)
   */
  function adopt(data) {
    if (!data || !data.series || !data.series.length) return state;
    state.data = data;
    state.loaded = true;
    state.partial = false;
    state.settled = true;
    state.error = null;
    state.source = 'imported';
    state.fetchedAt = new Date();
    /* 이 데이터는 특정 스냅샷 기준이 아니다 — 다음 ensure() 가 다시 로드하도록 비워 둔다 */
    state.sig = null;
    notify();
    return state;
  }

  /** 강제 재계산 (사용자가 '지금 갱신'을 누를 때) — DB 를 건너뛰고 다시 만든다. */
  function reload(snap, cb) {
    var sig = sigOf(snap);
    state.settled = false;
    state.partial = false;
    if (typeof cb === 'function') onceListeners.push(cb);
    if (running) return running.then(function () { return start(snap, sig, true); });
    return start(snap, sig, true);
  }

  /* ---------------- 값 계산 헬퍼 ---------------- */

  function fmtMonth(k) {
    var s = String(k || '');
    if (!/^\d{6}$/.test(s)) return '-';
    return s.slice(0, 4) + '.' + s.slice(4);
  }

  function addMonths(key, delta) {
    var s = String(key || '');
    if (!/^\d{6}$/.test(s)) return '';
    var y = Number(s.slice(0, 4));
    var m = Number(s.slice(4, 6)) - 1 + delta;
    var ny = y + Math.floor(m / 12);
    var nm = ((m % 12) + 12) % 12;
    return String(ny) + (nm < 9 ? '0' : '') + String(nm + 1);
  }

  function val(p) {
    if (!p) return null;
    if (p.ext !== undefined && p.ext !== null && isFinite(p.ext)) return p.ext;
    if (p.wb !== undefined && p.wb !== null && isFinite(p.wb)) return p.wb;
    return null;
  }

  function pct(from, to) {
    if (from === null || from === undefined || to === null || to === undefined) return null;
    if (!isFinite(from) || !isFinite(to) || from === 0) return null;
    return ((to - from) / Math.abs(from)) * 100;
  }

  function buildRow(s) {
    var pts = s.points || [];
    var map = {};
    pts.forEach(function (p) {
      var v = val(p);
      if (v !== null) map[p.t] = v;
    });
    var keys = Object.keys(map).sort();
    var lastKey = keys.length ? keys[keys.length - 1] : '';
    var latest = lastKey ? map[lastKey] : null;

    /* 원본 워크북 쪽 마지막 값 (수정하지 않은 그 값) */
    var wbPts = pts.filter(function (p) {
      return p.wb !== undefined && p.wb !== null && isFinite(p.wb);
    });
    var lastWbPt = wbPts.length ? wbPts[wbPts.length - 1] : null;

    var prevV = lastKey ? map[addMonths(lastKey, -1)] : undefined;
    var yoyV = lastKey ? map[addMonths(lastKey, -12)] : undefined;

    return {
      id: s.id,
      label: s.label,
      unit: s.unit || '',
      wbCount: s.wbCount || 0,
      extCount: s.extCount || 0,
      lastWb: s.lastWb || '',
      lastWbValue: lastWbPt ? lastWbPt.wb : null,
      latestKey: lastKey,
      latest: latest,
      latestSource: (lastWbPt && s.lastWb === lastKey) ? 'wb' : 'ext',
      prevPct: pct(prevV === undefined ? null : prevV, latest),
      yoyPct: pct(yoyV === undefined ? null : yoyV, latest),
      verdict: s.verdict,
      seamless: s.seamless,
      diffPct: s.diffPct,
      points: pts
    };
  }

  function rows() {
    if (!state.data || !state.data.series) return [];
    return state.data.series.map(buildRow);
  }

  function summary() {
    var rs = rows();
    var withData = rs.filter(function (r) { return r.latest !== null; });
    var ext = rs.filter(function (r) { return r.extCount > 0 && r.latestKey; });

    var latestKey = ext.map(function (r) { return r.latestKey; }).sort().pop() || '';
    var wbKeys = rs.map(function (r) { return r.lastWb; }).filter(Boolean).sort();

    return {
      rows: rs,
      total: rs.length,
      withData: withData.length,
      extCount: ext.length,
      splicedCount: (state.data && state.data.splicedCount) || 0,
      seamless: rs.filter(function (r) { return r.seamless === true; }).length,
      step: rs.filter(function (r) { return r.seamless === false; }).length,
      unverified: rs.filter(function (r) { return r.verdict === 'none' && r.extCount > 0; }).length,
      latestKey: latestKey,
      latestLabel: latestKey ? fmtMonth(latestKey) : '',
      wbLastKey: wbKeys.length ? wbKeys[wbKeys.length - 1] : '',
      wbLastLabel: wbKeys.length ? fmtMonth(wbKeys[wbKeys.length - 1]) : '',
      partial: !!state.partial,
      ecosErrors: state.ecosErrors || [],
      /** 확장이 실제로 최신까지 이어졌는가 */
      ahead: !!(latestKey && wbKeys.length && latestKey > wbKeys[wbKeys.length - 1])
    };
  }

  /** 한 계열의 (최근 n개월) 라벨·값 — 차트용. 워크북 값과 확장값을 잇는다. */
  function seriesPoints(row, n) {
    var out = [];
    (row.points || []).forEach(function (p) {
      var v = val(p);
      if (v === null) return;
      out.push({ key: p.t, v: v });
    });
    var limit = n || 72;
    if (out.length > limit) out = out.slice(out.length - limit);
    return {
      labels: out.map(function (o) { return fmtMonth(o.key); }),
      values: out.map(function (o) { return o.v; })
    };
  }

  global.MMExt = {
    BASE: BASE,
    MANIFEST: ECOS_MANIFEST,
    FRED_FILE: FRED_FILE,
    state: function () { return state; },
    ensure: ensure,
    reload: reload,
    adopt: adopt,
    onUpdate: function (fn) { if (typeof fn === 'function') watchers.push(fn); },
    rows: rows,
    summary: summary,
    seriesPoints: seriesPoints,
    fmtMonth: fmtMonth,
    addMonths: addMonths,
    resolve: resolve
  };
})(window);
