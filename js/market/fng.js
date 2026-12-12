/* =========================================================
   CNN Fear & Greed — 매일 수집 · 일별 누적
   ---------------------------------------------------------
   실측 결과
    - CNN 원본(production.dataviz.cnn.io)은 브라우저에서 HTTP 200 / CORS 허용.
      응답에 fear_and_greed(현재) + fear_and_greed_historical(약 252일 일별) 이 함께 온다.
    - 서버측(wrangler/파일 다운로드)은 HTTP 418 로 차단된다.
      => 수집은 브라우저에서만 가능하고, '매일' 쌓으려면 결과를 저장해야 한다.

   그래서 하는 일
    1) 방문할 때 CNN 에서 현재 점수 + 일별 이력을 받는다.
    2) 오늘 날짜 관측치를 확정해 market_fng_daily 테이블에 '하루 1건'으로 남긴다.
       (CNN 이 주는 252일 이력 중 DB 에 없는 날짜도 함께 채운다 — 첫 실행 1회 백필)
    3) 화면에는 DB 에 누적된 일별 시계열을 그대로 보여준다.
       CNN 창이 굴러가 사라진 과거 날짜도 DB 에 남아 있으므로 계속 보인다.

   원칙
    - 값은 절대 만들지 않는다. 응답에 없으면 error 로 남긴다.
    - localStorage 는 DB 실패 시 열람용 사본일 뿐, DB 를 대체하지 않는다.
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var C = global.MMCollect;

  var TABLE = 'market_fng_daily';
  var LS_KEY = 'mm.fng.cache.v1';
  /* 첫 실행 백필 상한. CNN 은 약 252일 이력을 주므로 그 범위를 채운다.
     저장은 최신 날짜부터 순차로 하며, 방문을 반복하면 남은 구간이 점진적으로 메워진다. */
  var MAX_BACKFILL = 252;

  var state = {
    loaded: false,
    loading: false,
    writing: false,
    error: null,
    current: null,       // { score, rating, ratingKo, timestamp, previousClose, weekAgo, monthAgo, yearAgo }
    history: [],         // [{ t:'YYYY-MM-DD', v:number }] 오름차순
    todayKey: '',        // CNN 이 알려준 최신 관측일
    dbDays: 0,           // DB 에 실제로 저장된 일수
    historyDays: 0,      // 화면에 그리는 일수 (DB + CNN 이력 병합)
    written: 0,          // 이번 실행에서 새로 저장한 건수
    savedAt: null,       // 마지막으로 DB 에 쓴 시각
    lastFetch: null,
    persistError: null
  };

  var listeners = [];
  function emit() {
    listeners.forEach(function (fn) { try { fn(state); } catch (e) { /* noop */ } });
  }

  /* ---------------- 날짜 ---------------- */

  function dayKeyFromMs(ms) {
    var d = new Date(ms);
    if (isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  }

  function todayKey() {
    return new Date().toISOString().slice(0, 10);
  }

  function round2(v) { return Math.round(v * 100) / 100; }

  /* ---------------- CNN 정규화 ----------------
     collectors.normalizeCnnFng 는 120개로 잘라 쓰므로,
     누적용으로는 전체 이력을 보존하는 정규화를 따로 둔다. */

  function normalize(json) {
    if (!json || !json.fear_and_greed) throw new Error('Fear & Greed 응답 형식 오류');
    var fg = json.fear_and_greed;
    var hist = (json.fear_and_greed_historical && json.fear_and_greed_historical.data) || [];

    var map = {};
    hist.forEach(function (d) {
      var v = Number(d.y);
      if (!isFinite(v)) return;
      var t = dayKeyFromMs(d.x);
      if (!t) return;
      map[t] = round2(v);
    });

    var score = Number(fg.score);
    var tsKey = fg.timestamp ? dayKeyFromMs(fg.timestamp) : todayKey();
    if (isFinite(score) && tsKey) map[tsKey] = round2(score);

    var points = Object.keys(map).sort().map(function (t) {
      return { t: t, v: map[t] };
    });

    return {
      current: {
        score: score,
        rating: fg.rating || '',
        ratingKo: C.ratingKo(fg.rating),
        timestamp: fg.timestamp,
        previousClose: Number(fg.previous_close),
        weekAgo: Number(fg.previous_1_week),
        monthAgo: Number(fg.previous_1_month),
        yearAgo: Number(fg.previous_1_year)
      },
      points: points,
      today: tsKey || todayKey()
    };
  }

  /* ---------------- 저장소 (DB + 로컬 사본) ---------------- */

  function readLS() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return null;
      var obj = JSON.parse(raw);
      return (obj && Array.isArray(obj.points)) ? obj : null;
    } catch (e) { return null; }
  }

  function writeLS(obj) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(obj)); }
    catch (e) { /* 용량 초과 등은 무시 — DB 가 원본 */ }
  }

  function rowToPoint(row) {
    if (!row) return null;
    var t = row.date || row.id || '';
    var v = Number(row.score);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(String(t)) || !isFinite(v)) return null;
    return { t: String(t), v: round2(v) };
  }

  /** DB 에서 누적분을 읽는다(여러 페이지 지원). 실패하면 null */
  async function loadDb() {
    var all = [];
    var page = 1;
    try {
      while (page <= 6) {
        var res = await fetch('tables/' + TABLE + '?limit=100&page=' + page, {
          headers: { Accept: 'application/json' }
        });
        if (!res.ok) throw new Error('테이블 응답 ' + res.status);
        var json = await res.json();
        var rows = (json && json.data) || [];
        rows.forEach(function (row) {
          var p = rowToPoint(row);
          if (p) all.push(p);
        });
        var total = Number(json && json.total);
        if (!rows.length || !isFinite(total) || all.length >= total) break;
        page += 1;
      }
      return all;
    } catch (e) {
      return null;
    }
  }

  /** 새 날짜만 저장한다(이미 있는 날짜는 건드리지 않는다). */
  async function persist(newPoints) {
    if (!newPoints.length) return { written: 0, error: null };

    var capturedAt = new Date().toISOString();
    var written = 0;
    var errors = [];

    /* 최신 날짜부터 '순차'로 쓴다.
       - 병렬로 던지면 방문자가 페이지를 닫는 순간 뒤쪽 날짜가 잘려 최신값이 빠진다.
       - 최신값이 가장 중요하므로 그것을 1번째 요청으로 보낸다. */
    var queue = newPoints.slice().sort(function (a, b) {
      return String(b.t).localeCompare(String(a.t));
    });

    for (var i = 0; i < queue.length; i++) {
      var p = queue[i];
      var isLatest = state.todayKey && p.t === state.todayKey;
      var cur = state.current || {};
      var body = {
        id: p.t,
        date: p.t,
        score: p.v,
        rating: isLatest ? (cur.rating || '') : '',
        rating_ko: isLatest ? (cur.ratingKo || '') : '',
        captured_at: capturedAt,
        source: 'browser-cnn'
      };
      try {
        var res = await fetch('tables/' + TABLE, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body)
        });
        if (!res.ok) throw new Error('HTTP ' + res.status);
        written += 1;
      } catch (e) {
        errors.push(p.t + ': ' + (e.message || e));
      }
    }

    return { written: written, error: errors.length ? errors[0] : null };
  }

  /* ---------------- 병합 ---------------- */

  function mergePoints(dbPoints, cnnPoints) {
    var map = {};
    (dbPoints || []).forEach(function (p) { map[p.t] = p.v; });
    var added = [];
    cnnPoints.forEach(function (p) {
      if (map[p.t] === undefined) {
        map[p.t] = p.v;
        added.push(p);
      }
    });
    var merged = Object.keys(map).sort().map(function (t) {
      return { t: t, v: map[t] };
    });
    return { points: merged, added: added };
  }

  /* ---------------- 수집 ----------------
     같은 날 재방문은 네트워크를 다시 때리지 않는다(force 로 강제). */

  function fetchedToday() {
    if (!state.lastFetch) return false;
    return dayKeyFromMs(state.lastFetch.getTime()) === todayKey();
  }

  async function load(force) {
    if (state.loading) return state;
    if (state.loaded && !force && fetchedToday()) return state;

    state.loading = true;
    state.error = null;
    state.persistError = null;

    var ls = readLS();

    /* 0) 로컬 사본이 있으면 먼저 그린다 — 네트워크를 기다리느라 화면을 비우지 않는다 */
    if (ls && ls.points && ls.points.length) {
      state.history = ls.points;
      state.historyDays = ls.points.length;
      state.dbDays = Number(ls.dbDays) || state.dbDays;
      if (!state.current && ls.current) state.current = ls.current;
      if (!state.savedAt && ls.savedAt) state.savedAt = new Date(ls.savedAt);
      state.loaded = true;
      emit();
    }

    /* 1) DB 누적분 (실패하면 null) */
    var dbPoints = await loadDb();

    /* 2) CNN 수집 */
    var cnn = null;
    try {
      var res = await fetch('https://production.dataviz.cnn.io/index/fearandgreed/graphdata', {
        cache: 'no-store',
        headers: { Accept: '*/*' }
      });
      if (!res.ok) throw new Error('CNN HTTP ' + res.status);
      cnn = normalize(await res.json());
      state.current = cnn.current;
      state.todayKey = cnn.today;
      state.lastFetch = new Date();
    } catch (e) {
      state.error = e.message || String(e);
    }

    /* 3) 누적분 결정 — DB 우선, DB 를 못 읽었으면 로컬 사본 */
    var base = (dbPoints !== null) ? dbPoints : (ls ? ls.points : []);
    var merged = mergePoints(base, cnn ? cnn.points : []);

    state.history = merged.points;
    state.historyDays = merged.points.length;
    state.dbDays = (dbPoints !== null) ? dbPoints.length : 0;
    state.loaded = true;
    state.loading = false;

    writeLS({
      points: merged.points,
      current: state.current,
      dbDays: state.dbDays,
      savedAt: state.savedAt ? state.savedAt.toISOString() : null,
      cachedAt: new Date().toISOString()
    });

    /* 화면을 먼저 완성한다 */
    emit();

    /* 4) 저장은 백그라운드 — 저장이 느려도 화면은 이미 떠 있다 */
    var toWrite = merged.added.slice(-MAX_BACKFILL);
    if (toWrite.length) {
      state.writing = true;
      emit();
      persist(toWrite).then(function (r) {
        state.written = r.written;
        if (r.written) state.dbDays += r.written;
        if (r.error) state.persistError = r.error;
        if (r.written) state.savedAt = new Date();
        state.writing = false;
        writeLS({
          points: merged.points,
          current: state.current,
          dbDays: state.dbDays,
          savedAt: state.savedAt ? state.savedAt.toISOString() : null,
          cachedAt: new Date().toISOString()
        });
        emit();
      });
    }

    return state;
  }

  /* ---------------- 조회 ---------------- */

  function last(offset) {
    var h = state.history;
    if (!h.length) return null;
    var i = h.length - 1 - (offset || 0);
    return i >= 0 ? h[i] : null;
  }

  function summary() {
    var cur = state.current;
    var latestPoint = last(0);
    var score = cur && isFinite(cur.score) ? cur.score : (latestPoint ? latestPoint.v : null);

    return {
      score: score,
      rating: cur ? cur.rating : '',
      ratingKo: cur ? cur.ratingKo : '',
      timestamp: cur ? cur.timestamp : null,
      previousClose: cur ? cur.previousClose : null,
      weekAgo: cur ? cur.weekAgo : null,
      monthAgo: cur ? cur.monthAgo : null,
      yearAgo: cur ? cur.yearAgo : null,
      latestDay: latestPoint ? latestPoint.t : '',
      dbDays: state.dbDays,
      historyDays: state.historyDays,
      written: state.written,
      writing: state.writing,
      savedAt: state.savedAt,
      lastFetch: state.lastFetch,
      error: state.error,
      persistError: state.persistError,
      loading: state.loading,
      loaded: state.loaded
    };
  }

  /** 최근 n일 (오름차순) */
  function recent(n) {
    var h = state.history;
    return n && h.length > n ? h.slice(-n) : h.slice();
  }

  function ensure(cb) {
    if (typeof cb === 'function') listeners.push(cb);
    return load();
  }

  global.MMFng = {
    TABLE: TABLE,
    LS_KEY: LS_KEY,
    load: load,
    ensure: ensure,
    summary: summary,
    recent: recent,
    state: function () { return state; },
    normalize: normalize,
    mergePoints: mergePoints,
    onUpdate: function (fn) { if (typeof fn === 'function') listeners.push(fn); }
  };
})(window);
