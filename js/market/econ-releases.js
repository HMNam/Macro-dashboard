/* =========================================================
   보도자료 저장소 (MMReleaseStore)
   ---------------------------------------------------------
   DB가 아닌 보도자료로만 나오는 출처를 "유지 가능한 파이프라인"으로 만든다.
   · 기준 데이터: data/releases/*.json (커밋된 숫자)
   · 갱신 데이터: 대시보드에서 올린 보도자료 → 숫자만 econ_releases 테이블
                  (실패 시 이 브라우저 localStorage 백업)
   · 병합 규칙: 같은 분기가 여러 보도자료에 있으면 공표일이 늦은 값(개정치)
   · 다음 보도자료 예정일을 계산해 지연을 알린다.
   ========================================================= */
(function (global) {
  'use strict';

  var TABLE = 'econ_releases';
  var LS_KEY = 'mm.econ.releases.v1';
  var BASE = { bok_flow: 'data/releases/bok_flow.json', fki_bsi: 'data/releases/fki_bsi.json' };
  var GROUPS = ['sector', 'hh', 'corp', 'gov', 'row', 'bal'];

  var META = {
    bok_flow: {
      label: '한국은행 자금순환(잠정)',
      cadence: '분기 · 분기 종료 후 100일 이내 공표 (연간 잠정은 익년 4월초)',
      list: 'https://www.bok.or.kr/portal/singl/newsData/list.do?menuNo=201263',
      accept: 'PDF',
      how: [
        '한국은행 홈페이지 → 뉴스/정보 → 보도자료 목록을 열고 "자금순환"으로 검색합니다.',
        '가장 최근의 「YYYY년 N/4분기중 자금순환(잠정)」 글을 엽니다.',
        '첨부파일 중 "(보도자료) … 자금순환_잠정.pdf"를 내려받습니다(hwp·부표 xlsx 아님).',
        '이 패널에 그대로 올리면 부문별 표·요지를 뽑아 검산(국내 = −국외)한 뒤 저장합니다.'
      ]
    },
    fki_bsi: {
      label: '한경협 기업경기동향조사(BSI)',
      cadence: '월 · 매월 하순에 다음 달 전망 공표',
      list: 'https://www.fki.or.kr/kor/news/statement.do',
      accept: 'xlsx',
      how: [
        '한국경제인협회 → 뉴스룸 → 보도자료·발표문을 열고 "BSI"로 검색합니다.',
        '가장 최근의 「N월 전망 기업경기동향조사(BSI)」 글을 엽니다.',
        '첨부파일 중 "(별첨) 통계편_YYYY.MM.xlsx"를 내려받습니다(hwp 아님).',
        '이 패널에 올리면 2004년부터의 전망치·실적치와 부문별 BSI를 한 번에 갱신합니다.'
      ]
    }
  };

  var cache = null;

  /* ---------------- 날짜 ---------------- */
  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function ymd(d) { return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate()); }
  function today() { var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function parseYmd(s) { var m = String(s || '').match(/^(\d{4})-(\d{2})-(\d{2})/); return m ? new Date(+m[1], +m[2] - 1, +m[3]) : null; }

  function nextFor(source, period) {
    if (source === 'bok_flow') {
      var m = String(period).match(/^(\d{4})Q(\d)$/);
      if (!m) return null;
      var y = +m[1], q = +m[2] + 1;
      if (q > 4) { y++; q = 1; }
      var due = new Date(y, q * 3, 0);           // 분기 말일
      due.setDate(due.getDate() + 100);          // + 100일
      return { period: y + 'Q' + q, label: y + '년 ' + q + '/4분기', due: ymd(due) };
    }
    if (source === 'fki_bsi') {
      var mm = String(period).match(/^(\d{4})(\d{2})$/);
      if (!mm) return null;
      var y0 = +mm[1], m0 = +mm[2];
      var ny = m0 === 12 ? y0 + 1 : y0, nm = m0 === 12 ? 1 : m0 + 1;
      return { period: ny + pad2(nm), label: ny + '년 ' + nm + '월 전망', due: ymd(new Date(y0, m0 - 1, 28)) };
    }
    return null;
  }

  function dueStatus(next, now) {
    if (!next) return { code: 'na', days: null };
    var d = parseYmd(next.due);
    var t = now || today();
    var diff = Math.round((t - d) / 86400000);
    if (diff > 7) return { code: 'late', days: diff };
    if (diff >= -7) return { code: 'soon', days: diff };
    return { code: 'ok', days: diff };
  }

  /* ---------------- 읽기 ---------------- */
  function readLS() {
    try { var a = JSON.parse(global.localStorage.getItem(LS_KEY) || '[]'); return Array.isArray(a) ? a : []; }
    catch (e) { return []; }
  }

  function fromRow(row, origin) {
    var p;
    try { p = typeof row.payload === 'string' ? JSON.parse(row.payload) : row.payload; } catch (e) { return null; }
    if (!p || !p.source || !p.period) return null;
    p.origin = origin;
    p.rowId = row.id || null;
    p.fileName = row.file_name || '';
    p.uploadedAt = Number(row.uploaded_at) || null;
    if (!p.released && p.uploadedAt) p.released = ymd(new Date(p.uploadedAt));
    return p;
  }

  async function fetchTable() {
    var res = await fetch('tables/' + TABLE + '?limit=200', { cache: 'no-store' });
    if (!res.ok) throw new Error('테이블 HTTP ' + res.status);
    var j = await res.json();
    return (j && j.data) || [];
  }

  var ORIGIN_RANK = { base: 0, local: 1, table: 2 };
  function byRelease(a, b) {
    var ra = a.released || '', rb = b.released || '';
    if (ra !== rb) return ra < rb ? -1 : 1;
    if ((ORIGIN_RANK[a.origin] || 0) !== (ORIGIN_RANK[b.origin] || 0)) return (ORIGIN_RANK[a.origin] || 0) - (ORIGIN_RANK[b.origin] || 0);
    return (a.uploadedAt || 0) - (b.uploadedAt || 0);
  }

  /* ---------------- 병합 ---------------- */
  function mergeBok(list) {
    var qList = list.filter(function (r) { return r.freq !== 'A'; }).sort(byRelease);
    var aList = list.filter(function (r) { return r.freq === 'A'; }).sort(byRelease);
    if (!qList.length) return null;
    var map = {}, revisions = [];
    qList.forEach(function (r) {
      (r.quarters || []).forEach(function (q, i) {
        var cell = map[q] || (map[q] = { v: {}, from: null });
        GROUPS.forEach(function (g) {
          var o = r[g] || {};
          Object.keys(o).forEach(function (k) {
            var val = o[k] && o[k][i];
            if (val === undefined || val === null || !isFinite(val)) return;
            var key = g + '.' + k, prev = cell.v[key];
            if (prev !== undefined && Math.abs(prev - val) >= 0.05) revisions.push({ q: q, key: key, from: prev, to: val, by: r.period });
            cell.v[key] = val;
          });
        });
        cell.from = r.period;
      });
    });
    var quarters = Object.keys(map).sort();
    var q = { quarters: quarters, from: quarters.map(function (k) { return map[k].from; }) };
    GROUPS.forEach(function (g) { q[g] = {}; });
    quarters.forEach(function (k, i) {
      Object.keys(map[k].v).forEach(function (key) {
        var p = key.split('.');
        var arr = q[p[0]][p[1]] || (q[p[0]][p[1]] = quarters.map(function () { return null; }));
        arr[i] = map[k].v[key];
      });
    });
    var latest = qList.slice().sort(function (a, b) { return a.period < b.period ? -1 : a.period > b.period ? 1 : byRelease(a, b); }).pop();
    var annual = aList.length ? aList.slice().sort(function (a, b) { return a.period < b.period ? -1 : 1; }).pop() : null;
    return { q: q, annual: annual, latest: latest, revisions: revisions, count: list.length };
  }

  function expand(c) {
    if (!c || !c.start || !c.v) return [];
    var y = +c.start.slice(0, 4), m = +c.start.slice(4, 6), out = [];
    c.v.forEach(function (v) {
      if (v !== null && v !== undefined && isFinite(v)) out.push({ t: y + pad2(m), v: v });
      m++; if (m > 12) { m = 1; y++; }
    });
    return out;
  }

  function mergeFki(list) {
    if (!list.length) return null;
    var latest = list.slice().sort(function (a, b) { return a.period < b.period ? -1 : a.period > b.period ? 1 : byRelease(a, b); }).pop();
    return { latest: latest, outlook: expand(latest.outlook), actual: expand(latest.actual), sectors: latest.sectors || {}, count: list.length };
  }

  function decorate(source, m) {
    if (!m) return null;
    var L = m.latest;
    m.meta = META[source];
    m.title = L.title; m.released = L.released; m.url = L.url || ''; m.origin = L.origin; m.period = L.period;
    m.fileName = L.fileName || '';
    m.next = nextFor(source, L.period);
    m.due = dueStatus(m.next);
    m.status = m.due.code;
    return m;
  }

  function build(recs, errors) {
    var bok = recs.filter(function (r) { return r.source === 'bok_flow'; });
    var fki = recs.filter(function (r) { return r.source === 'fki_bsi'; });
    return {
      bok_flow: decorate('bok_flow', mergeBok(bok)),
      fki_bsi: decorate('fki_bsi', mergeFki(fki)),
      meta: META,
      records: recs,
      errors: errors,
      loadedAt: new Date()
    };
  }

  async function load(force) {
    if (cache && !force) return cache;
    var recs = [], errors = [];
    var keys = Object.keys(BASE);
    var base = await Promise.allSettled(keys.map(function (k) {
      return fetch(BASE[k], { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error(BASE[k] + ' HTTP ' + r.status);
        return r.json();
      });
    }));
    base.forEach(function (r, i) {
      if (r.status !== 'fulfilled') { errors.push(keys[i] + ' 기준 데이터: ' + r.reason.message); return; }
      (r.value.releases || []).forEach(function (x) { var c = JSON.parse(JSON.stringify(x)); c.origin = 'base'; recs.push(c); });
    });
    var tableKeys = {};
    try {
      (await fetchTable()).forEach(function (row) {
        var p = fromRow(row, 'table');
        if (p) { recs.push(p); tableKeys[p.source + '|' + p.period] = 1; }
      });
    } catch (e) { errors.push('econ_releases 테이블: ' + e.message); }
    readLS().forEach(function (row) {
      var p = fromRow(row, 'local');
      if (p && !tableKeys[p.source + '|' + p.period]) recs.push(p);
    });
    cache = build(recs, errors);
    return cache;
  }

  /* ---------------- 저장 ---------------- */
  async function save(parsed, fileName) {
    if (!parsed || !parsed.source || !parsed.period) throw new Error('저장할 보도자료 숫자가 없습니다');
    var rec = {
      source: parsed.source, period: parsed.period, freq: parsed.freq || '',
      title: parsed.title || '', released: parsed.released || '',
      file_name: fileName || '', payload: JSON.stringify(parsed), uploaded_at: Date.now()
    };
    var where = 'table', error = null, saved = null;
    try {
      var rows = await fetchTable();
      var hit = rows.filter(function (r) { return r.source === rec.source && r.period === rec.period; })[0];
      var res;
      if (hit) {
        res = await fetch('tables/' + TABLE + '/' + encodeURIComponent(hit.id), {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec)
        });
        if (res.status === 404) res = null;          // 명시적 404 일 때만 새로 만든다
        else if (!res.ok) throw new Error('수정 실패 HTTP ' + res.status);
      }
      if (!res) {
        res = await fetch('tables/' + TABLE, {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(rec)
        });
        if (!res.ok) throw new Error('저장 실패 HTTP ' + res.status);
      }
      saved = await res.json();
    } catch (e) {
      where = 'local'; error = e.message;
    }
    /* 이 브라우저에도 항상 백업 (기존 백업은 지우지 않고 같은 분기만 교체) */
    try {
      var arr = readLS();
      var idx = -1;
      arr.forEach(function (x, i) { if (x.source === rec.source && x.period === rec.period) idx = i; });
      if (idx >= 0) arr[idx] = rec; else arr.push(rec);
      global.localStorage.setItem(LS_KEY, JSON.stringify(arr));
    } catch (e2) {
      if (where === 'local') throw new Error('테이블 저장(' + error + ')과 브라우저 백업이 모두 실패했습니다');
    }
    cache = null;
    return { where: where, error: error, record: saved || rec };
  }

  global.MMReleaseStore = {
    TABLE: TABLE,
    LS_KEY: LS_KEY,
    META: META,
    load: load,
    save: save,
    current: function () { return cache; },
    _t: { nextFor: nextFor, dueStatus: dueStatus, mergeBok: mergeBok, mergeFki: mergeFki, expand: expand, parseYmd: parseYmd }
  };
})(window);
