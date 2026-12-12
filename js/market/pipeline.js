/* =========================================================
   데이터 파이프라인 (DB 우선)
   ---------------------------------------------------------
   [목표]
   "워크북이 없어도 대시보드가 돈다."
   원본 워크북은 '과거 값의 출처'일 뿐이고, 실제 운영 데이터는 DB
   (테이블 market_series)에 계열별 통합 시계열로 저장한다.

   [동작]
   1) 화면 진입 → DB(market_series)를 먼저 읽는다.
   2) DB 가 비어 있으면 → 원본 워크북 + ECOS/FRED 로 계산해 DB 에 쓴다(시드).
   3) 이후 방문은 DB 만 읽는다 → 네트워크·워크북 없이도 즉시 뜬다.
   4) '지금 갱신' 을 누르면 다시 계산해 DB 를 덮어쓴다(수동 동기화).

   [정직성]
   - 서버 크론이 없다. '자동'은 "접속 시 자동 동기화"를 뜻한다.
   - DB 쓰기가 실패하면 조용히 넘어가지 않고 화면에 표시한다.
   - 원본 워크북 값은 wb 로, 확장값은 ext 로 구분해 보존한다.
   ========================================================= */
(function (global) {
  'use strict';

  var TABLE = 'market_series';
  var CACHE_KEY = 'mm.series.cache.v1';

  /* 행 형식 버전. 계산 로직이 바뀌면 올린다 → 낡은 DB 행을 자동 재계산.
     v2: wb_last_period 를 s.lastWb 기준으로 고침(이전 버전은 겹침 구간 때문에 밀렸음) */
  var PIPE_VER = 2;

  var state = {
    loaded: false,
    loading: false,
    source: '',        // 'db' | 'computed' | ''
    dbError: null,
    savedAt: null,
    writeError: null,
    fromCache: false
  };

  var computedAt = null;

  /* ---------------- 유틸 ---------------- */

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** 202205 -> 2022.05 */
  function fmtMonth(k) {
    var s = String(k || '');
    if (!/^\d{6}$/.test(s)) return '-';
    return s.slice(0, 4) + '.' + s.slice(4);
  }

  /**
   * MMHistory.assemble() 결과(series[].points[{t,wb?,ext?}])를
   * DB 행(계열 1건 = periods JSON)으로 변환한다.
   */
  function toDbRows(data) {
    if (!data || !data.series) return [];
    var now = new Date().toISOString();
    return data.series.map(function (s) {
      var periods = [];
      (s.points || []).forEach(function (p) {
        var v = null, k = '';
        if (p.ext !== undefined && p.ext !== null && isFinite(p.ext)) { v = p.ext; k = 'ext'; }
        else if (p.wb !== undefined && p.wb !== null && isFinite(p.wb)) { v = p.wb; k = 'wb'; }
        if (v === null || !/^\d{6}$/.test(String(p.t))) return;
        periods.push({ t: String(p.t), v: v, k: k });
      });
      periods.sort(function (a, b) { return a.t.localeCompare(b.t); });

      var last = periods.length ? periods[periods.length - 1] : null;

      /* 원본 워크북의 '진짜' 마지막 시점.
         겹치는 달은 ext 가 우선 저장되므로 periods 만 보고는 알 수 없다.
         MMHistory 가 계산해 둔 s.lastWb 를 그대로 신뢰한다. */
      var wbLastKey = s.lastWb || '';
      var wbLastVal = null;
      if (wbLastKey) {
        (s.points || []).forEach(function (p) {
          if (String(p.t) === wbLastKey && isNum(p.wb)) wbLastVal = p.wb;
        });
      }

      return {
        id: s.id,
        label: s.label || s.id,
        unit: s.unit || '',
        periods: JSON.stringify(periods),
        last_period: last ? last.t : '',
        last_value: last && isNum(last.v) ? last.v : null,
        wb_last_period: wbLastKey,
        wb_last_value: isNum(wbLastVal) ? wbLastVal : null,
        ext_count: periods.filter(function (p) { return p.k === 'ext'; }).length,
        source: sourceOf(s.id),
        verdict: s.verdict || '',
        diff_pct: isNum(s.diffPct) ? s.diffPct : null,
        pipe_ver: PIPE_VER,
        updated_at: now
      };
    }).filter(function (r) { return r.last_period; });
  }

  function sourceOf(id) {
    if (id === 'us10') return 'FRED DGS10';
    if (id === 'baseRate' || id === 'cpi' || id === 'm2' || id === 'baseMoney') return '한국은행 ECOS';
    if (id === 'spread' || id === 'mult') return '재계산(수식)';
    return '한국은행 ECOS';
  }

  /**
   * DB 행 → MMHistory.assemble() 과 같은 형상으로 되돌린다.
   * ext.js / ext-view.js 가 계산 결과와 동일하게 읽을 수 있어야 한다.
   */
  function toData(rows) {
    if (!rows || !rows.length) return null;
    var series = [];
    rows.forEach(function (r) {
      var periods = [];
      try { periods = JSON.parse(r.periods || '[]'); } catch (e) { periods = []; }
      if (!periods.length) return;

      var points = periods.map(function (p) {
        var o = { t: p.t };
        if (p.k === 'wb') o.wb = p.v; else o.ext = p.v;
        return o;
      });

      series.push({
        id: r.id,
        label: r.label || r.id,
        unit: r.unit || '',
        wbCount: periods.filter(function (p) { return p.k === 'wb'; }).length,
        extCount: periods.filter(function (p) { return p.k === 'ext'; }).length,
        lastWb: r.wb_last_period || '',
        verdict: r.verdict || 'none',
        seamless: r.verdict === 'overlap' ? (Math.abs(r.diff_pct || 0) <= 0.5)
          : r.verdict === 'step' ? (Math.abs(r.diff_pct || 0) <= 2) : null,
        diffPct: isNum(r.diff_pct) ? r.diff_pct : null,
        points: points
      });
    });
    if (!series.length) return null;

    var lastAll = series.map(function (s) {
      var v = s.points.filter(function (p) { return p.ext !== undefined || p.wb !== undefined; });
      return v.length ? v[v.length - 1].t : '';
    }).sort().pop() || '';

    /* 정렬: 원본 워크북 순서와 무관하게 화면에서 안정적인 순서 유지 */
    var ORDER = ['gov3', 'corpBBB', 'deposit', 'us10', 'spread', 'baseMoney', 'm2', 'mult', 'baseRate', 'cpi'];
    series.sort(function (a, b) {
      var ia = ORDER.indexOf(a.id), ib = ORDER.indexOf(b.id);
      if (ia < 0) ia = 99;
      if (ib < 0) ib = 99;
      return ia - ib;
    });

    return {
      series: series,
      lastMonth: lastAll,
      builtAt: new Date(),
      ecosOk: true,
      ecosErrors: [],
      splicedCount: series.filter(function (s) { return s.extCount > 0; }).length,
      seamlessCount: series.filter(function (s) { return s.seamless === true; }).length,
      stepCount: series.filter(function (s) { return s.seamless === false; }).length
    };
  }

  /* ---------------- 로컬 캐시 (DB 실패 시에도 화면 유지) ---------------- */

  function readCache() {
    try {
      var raw = localStorage.getItem(CACHE_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      if (!obj || !Array.isArray(obj.rows) || !obj.rows.length) return null;
      return obj;
    } catch (e) { return null; }
  }

  function writeCache(rows) {
    try {
      localStorage.setItem(CACHE_KEY, JSON.stringify({ rows: rows, at: new Date().toISOString() }));
    } catch (e) {
      /* 용량 초과 등 — 캐시는 보조 수단이므로 치명적이지 않다 */
      console.warn('[pipe] 로컬 캐시 저장 실패', e);
    }
  }

  /* ---------------- DB 읽기 ---------------- */

  async function readDb() {
    var res = await fetch('tables/' + TABLE + '?limit=100', {
      headers: { Accept: 'application/json' },
      cache: 'no-store'
    });
    if (!res.ok) throw new Error('DB 응답 ' + res.status);
    var json = await res.json();
    return (json && json.data) || [];
  }

  /* ---------------- DB 쓰기 ---------------- */

  async function writeDb(rows) {
    if (!rows || !rows.length) return { ok: false, written: 0, error: '저장할 계열이 없습니다' };

    var existing = {};
    try {
      var cur = await readDb();
      cur.forEach(function (r) { existing[r.id] = true; });
    } catch (e) {
      /* 읽기 실패 시 POST 만 시도한다 */
    }

    var written = 0;
    var errors = [];

    for (var i = 0; i < rows.length; i++) {
      var row = rows[i];
      var url = 'tables/' + TABLE + (existing[row.id] ? '/' + encodeURIComponent(row.id) : '');
      var method = existing[row.id] ? 'PUT' : 'POST';
      try {
        var res = await fetch(url, {
          method: method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(row)
        });
        if (!res.ok) throw new Error(row.id + ' HTTP ' + res.status);
        written++;
      } catch (e) {
        errors.push(String((e && e.message) || e));
      }
    }

    return { ok: errors.length === 0, written: written, error: errors.length ? errors.join(' / ') : null };
  }

  /* ---------------- 공개 API ---------------- */

  /**
   * DB 우선으로 데이터를 확보한다.
   * @param {boolean} forceComputed true 면 DB 를 건너뛰고 재계산 결과를 쓰게 한다
   * @returns {Promise<object|null>} assemble 형상의 data 또는 null(계산 필요)
   */
  async function load(forceComputed) {
    if (state.loading) return null;
    state.loading = true;
    state.dbError = null;
    state.stale = false;

    if (!forceComputed) {
      try {
        var rows = await readDb();
        if (rows && rows.length) {
          var data = toData(rows);
          if (data) {
            /* 행 형식이 낡았으면 알린다(호출측이 재계산을 트리거). */
            state.stale = rows.some(function (r) {
              return r.pipe_ver === undefined || r.pipe_ver === null || Number(r.pipe_ver) < PIPE_VER;
            });
            state.loaded = true;
            state.source = 'db';
            state.fromCache = false;
            state.savedAt = rows.map(function (r) { return r.updated_at; }).filter(Boolean).sort().pop() || null;
            state.loading = false;
            writeCache(rows);
            return data;
          }
        }
      } catch (e) {
        state.dbError = String((e && e.message) || e);
        /* DB 를 못 읽어도 로컬 캐시로 화면을 유지한다 */
        var cache = readCache();
        if (cache) {
          var cached = toData(cache.rows);
          if (cached) {
            state.loaded = true;
            state.source = 'cache';
            state.fromCache = true;
            state.savedAt = cache.at || null;
            state.loading = false;
            return cached;
          }
        }
      }
    }

    state.loading = false;
    return null;
  }

  /** 계산 결과를 DB 에 반영한다(시드 / 갱신). */
  async function save(data) {
    var rows = toDbRows(data);
    if (!rows.length) return { ok: false, written: 0, error: '변환된 행이 없습니다' };

    var r = await writeDb(rows);
    state.writeError = r.ok ? null : r.error;
    if (r.ok) {
      state.savedAt = new Date().toISOString();
      state.source = 'computed';
      state.loaded = true;
      computedAt = new Date();
      writeCache(rows);
    }
    return r;
  }

  /** DB 를 완전히 무시하고 다시 계산·저장한다. */
  function sync(snapshot) {
    return global.MMExt.reload(snapshot).then(function () {
      var st = global.MMExt.state();
      return save(st.data);
    });
  }

  function summary() {
    var X = global.MMExt;
    var sm = X ? X.summary() : null;
    return {
      source: state.source,
      savedAt: state.savedAt,
      computedAt: computedAt,
      dbError: state.dbError,
      writeError: state.writeError,
      fromCache: state.fromCache,
      rows: sm ? sm.rows : [],
      latestLabel: sm ? sm.latestLabel : '',
      wbLastLabel: sm ? sm.wbLastLabel : '',
      extCount: sm ? sm.extCount : 0,
      total: sm ? sm.total : 0
    };
  }

  global.MMPipe = {
    TABLE: TABLE,
    CACHE_KEY: CACHE_KEY,
    state: function () { return state; },
    load: load,
    save: save,
    sync: sync,
    summary: summary,
    readDb: readDb,
    toDbRows: toDbRows,
    toData: toData,
    fmtMonth: fmtMonth
  };
})(window);
