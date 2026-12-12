/* =========================================================
   스냅샷 저장소
   - 1순위: 프로젝트 테이블 API (tables/market_snapshots)
   - 실패 시: localStorage 백업 (키를 바꾸지 않고 동일 스키마 유지)
   ========================================================= */
(function (global) {
  'use strict';

  var TABLE = 'market_snapshots';
  var LS_KEY = 'mm.snapshots.v1';
  var SETTINGS_KEY = 'mm.settings.v1';
  var BUNDLED = 'data/market-monitoring.xlsx';

  var state = { backend: 'unknown', snapshots: [], error: null };

  function readLS() {
    try {
      var raw = localStorage.getItem(LS_KEY);
      if (!raw) return [];
      var arr = JSON.parse(raw);
      return Array.isArray(arr) ? arr : [];
    } catch (e) { return []; }
  }

  function writeLS(rows) {
    try { localStorage.setItem(LS_KEY, JSON.stringify(rows)); return true; }
    catch (e) { console.warn('[store] localStorage 쓰기 실패', e); return false; }
  }

  function normalizePayload(payload) {
    if (typeof payload === 'string') {
      try { return JSON.parse(payload); } catch (e) { return null; }
    }
    return payload || null;
  }

  /** 어떤 경로로 저장된 스냅샷이든 화면에서 안전하게 쓸 수 있도록 형상 보정 */
  function normalizeSnapshot(payload) {
    var p = payload || {};
    if (!p.positioning || typeof p.positioning !== 'object') p.positioning = {};
    if (!Array.isArray(p.positioning.dates)) p.positioning.dates = [];
    if (!Array.isArray(p.positioning.rows)) p.positioning.rows = [];
    if (!p.market || typeof p.market !== 'object') p.market = {};
    if (!p.market.qual || typeof p.market.qual !== 'object') p.market.qual = { rows: [], totalA: 0, totalB: 0 };
    if (!Array.isArray(p.market.qual.rows)) p.market.qual.rows = [];
    if (!Array.isArray(p.market.series)) p.market.series = [];
    if (!Array.isArray(p.market.seriesDates)) p.market.seriesDates = [];
    if (!Array.isArray(p.market.econ)) p.market.econ = [];
    p.positioning.rows.forEach(function (r) { if (!Array.isArray(r.history)) r.history = []; });
    p.market.series.forEach(function (s) { if (!Array.isArray(s.values)) s.values = []; });
    return p;
  }

  /** 스냅샷 객체: payload 필드를 최상위로 펼쳐 뷰에서 바로 접근 가능하게 한다 */
  function buildSnapshot(row, origin) {
    var payload = normalizeSnapshot(normalizePayload(row.payload));
    if (!payload) return null;
    var snap = Object.assign({}, payload);
    snap.id = row.id;
    snap.asOf = row.as_of || payload.asOf || '';
    snap.capturedAt = row.captured_at || payload.capturedAt || '';
    snap.sourceFile = row.source_file || payload.sourceFile || '';
    snap.note = row.note || payload.note || '';
    snap.payload = payload;
    snap.origin = origin;
    return snap;
  }

  function rowFromApi(row) { return buildSnapshot(row, 'table'); }

  function rowFromLS(row) {
    if (!row) return null;
    return buildSnapshot(row, 'local');
  }

  function sortDesc(list) {
    return list.slice().sort(function (a, b) {
      if (a.asOf === b.asOf) return String(b.capturedAt).localeCompare(String(a.capturedAt));
      return String(b.asOf).localeCompare(String(a.asOf));
    });
  }

  function snapshotId(snapshot) {
    var digits = String(snapshot.asOf || '').replace(/[^0-9]/g, '');
    if (digits) return 's' + digits;
    return 's' + Date.now();
  }

  async function load() {
    state.error = null;
    var merged = [];
    var seen = {};

    try {
      var res = await fetch('tables/' + TABLE + '?limit=100', { headers: { Accept: 'application/json' } });
      if (!res.ok) throw new Error('테이블 응답 ' + res.status);
      var json = await res.json();
      var rows = (json && json.data) || [];
      rows.forEach(function (row) {
        var item = rowFromApi(row);
        if (!item) return;
        if (seen[item.id]) return;
        seen[item.id] = true;
        merged.push(item);
      });
      state.backend = 'table';
    } catch (e) {
      state.error = e.message || String(e);
      state.backend = 'local';
    }

    // 로컬 백업 병합 (테이블에 없는 것만)
    readLS().forEach(function (row) {
      var item = rowFromLS(row);
      if (!item || seen[item.id]) return;
      seen[item.id] = true;
      merged.push(item);
    });

    state.snapshots = sortDesc(merged);
    return state.snapshots;
  }

  async function save(snapshot, opts) {
    opts = opts || {};
    var id = snapshotId(snapshot);
    var payloadText = JSON.stringify(snapshot);
    var qual = (snapshot.market && snapshot.market.qual) || { totalA: 0, totalB: 0 };

    var record = {
      id: id,
      as_of: snapshot.asOf || '',
      captured_at: snapshot.capturedAt || new Date().toISOString(),
      source_file: snapshot.sourceFile || '',
      payload: payloadText,
      positioning_count: (snapshot.positioning && snapshot.positioning.rows.length) || 0,
      series_count: (snapshot.market && snapshot.market.series.length) || 0,
      qual_a: qual.totalA || 0,
      qual_b: qual.totalB || 0,
      note: opts.note || ''
    };

    var result = { saved: false, backend: 'local', id: id };

    try {
      var res = await fetch('tables/' + TABLE, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(record)
      });
      if (!res.ok) throw new Error('저장 실패 (' + res.status + ')');
      result.saved = true;
      result.backend = 'table';
    } catch (e) {
      console.warn('[store] 테이블 저장 실패, 로컬 백업으로 전환', e);
      state.error = e.message || String(e);
    }

    // 항상 로컬 백업도 유지 (오프라인 열람용)
    var ls = readLS().filter(function (r) { return r && r.id !== id; });
    ls.push(record);
    writeLS(ls);

    await load();
    return result;
  }

  async function remove(id) {
    var ok = false;
    try {
      var res = await fetch('tables/' + TABLE + '/' + encodeURIComponent(id), { method: 'DELETE' });
      ok = res.ok || res.status === 404;
    } catch (e) { console.warn('[store] 삭제 실패', e); }
    writeLS(readLS().filter(function (r) { return !r || r.id !== id; }));
    await load();
    return ok;
  }

  function latest() { return state.snapshots[0] || null; }

  function getSettings() {
    var def = { cadence: 'weekly', weekday: 1, autoFetchUrl: '', autoFetch: true };
    try {
      var raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return def;
      var obj = JSON.parse(raw);
      return Object.assign(def, obj || {});
    } catch (e) { return def; }
  }

  function setSettings(patch) {
    var next = Object.assign(getSettings(), patch || {});
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch (e) { /* noop */ }
    return next;
  }

  /** 번들된 원본 워크북을 파싱해 스냅샷 생성 */
  async function parseWorkbookFile(file) {
    var buffer = await file.arrayBuffer();
    return global.MarketParse.parseArrayBuffer(buffer, file.name);
  }

  async function parseBundled() {
    var res = await fetch(BUNDLED, { cache: 'no-store' });
    if (!res.ok) throw new Error('번들 워크북을 불러오지 못했습니다 (' + res.status + ')');
    var buffer = await res.arrayBuffer();
    return global.MarketParse.parseArrayBuffer(buffer, '시장모니터링.xlsx');
  }

  global.MMStore = {
    TABLE: TABLE,
    BUNDLED: BUNDLED,
    load: load, save: save, remove: remove,
    latest: latest,
    all: function () { return state.snapshots.slice(); },
    backend: function () { return state.backend; },
    lastError: function () { return state.error; },
    getSettings: getSettings,
    setSettings: setSettings,
    parseWorkbookFile: parseWorkbookFile,
    parseBundled: parseBundled,
    snapshotId: snapshotId
  };
})(window);
