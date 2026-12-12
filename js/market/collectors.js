/* =========================================================
   자동 수집 계층 (collectors)
   ---------------------------------------------------------
   실측 결과에 따른 3계층 구조:

   [A] 브라우저 직접 호출 가능 (완전 자동, 키 불필요)
       - CNN Fear & Greed  : CORS 허용 확인됨 (200)
       - 환율(frankfurter) : CORS 허용 확인됨 (200 / er-api 백업)

   [B] 브라우저 직접 호출 불가 (CORS 차단 확인됨)
       - 한국은행 ECOS, KOSIS, FRED, Yahoo, Stooq
       => 서버측에서 받아 data/feeds/*.json 으로 커밋해 두고,
          브라우저는 같은 출처 파일만 읽는다 (CORS 무관).

   [C] 수동: 원본 워크북 업로드 (기존 경로 유지)
   ========================================================= */
(function (global) {
  'use strict';

  var FEED_BASE = 'data/feeds/';
  var CNN_URL = 'https://production.dataviz.cnn.io/index/fearandgreed/graphdata';
  var FX_URL = 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=KRW';

  /* ---------------------------------------------------------
     ECOS 원본 응답 -> 정규화 시계열
     { StatisticSearch: { row: [ {TIME, DATA_VALUE, ...} ] } }
     --------------------------------------------------------- */
  function normalizeEcos(json, id) {
    if (!json) return null;
    if (json.RESULT) {
      return { id: id, ok: false, error: json.RESULT.CODE + ' ' + (json.RESULT.MESSAGE || '') };
    }
    var ss = json.StatisticSearch;
    if (!ss || !Array.isArray(ss.row)) return { id: id, ok: false, error: '응답 형식 오류' };

    var rows = ss.row.filter(function (r) {
      var v = r.DATA_VALUE;
      return v !== '' && v !== null && v !== undefined && !isNaN(Number(v));
    });
    var points = rows.map(function (r) {
      return { t: String(r.TIME), v: Number(r.DATA_VALUE) };
    }).sort(function (a, b) { return String(a.t).localeCompare(String(b.t)); });

    // 중복 시점 제거 (마지막 값 우선)
    var dedup = [];
    points.forEach(function (p) {
      if (dedup.length && dedup[dedup.length - 1].t === p.t) dedup[dedup.length - 1] = p;
      else dedup.push(p);
    });

    var first = rows[0] || {};
    var last = dedup[dedup.length - 1] || null;
    var prev = dedup[dedup.length - 2] || null;

    return {
      id: id,
      ok: true,
      statCode: first.STAT_CODE || '',
      statName: first.STAT_NAME || '',
      itemName: first.ITEM_NAME1 || '',
      unit: first.UNIT_NAME || '',
      points: dedup,
      latest: last,
      previous: prev,
      changePct: (last && prev && prev.v !== 0) ? ((last.v - prev.v) / Math.abs(prev.v)) * 100 : null
    };
  }

  /** 여러 기간 창의 ECOS 응답을 병합 (같은 시점은 나중 값 우선) */
  function mergeEcosWindows(jsons, id) {
    var merged = [];
    var errors = [];
    jsons.forEach(function (json) {
      var s = normalizeEcos(json, id);
      if (s && s.ok) merged = merged.concat(s.points);
      else if (s && s.error) errors.push(s.error);
    });
    if (!merged.length) return { id: id, ok: false, error: errors[0] || '데이터 없음' };

    merged.sort(function (a, b) { return String(a.t).localeCompare(String(b.t)); });
    var dedup = [];
    merged.forEach(function (p) {
      if (dedup.length && dedup[dedup.length - 1].t === p.t) dedup[dedup.length - 1] = p;
      else dedup.push(p);
    });

    var last = dedup[dedup.length - 1] || null;
    var prev = dedup[dedup.length - 2] || null;
    var first = jsons.map(function (j) {
      var r = j && j.StatisticSearch && j.StatisticSearch.row && j.StatisticSearch.row[0];
      return r || null;
    }).filter(Boolean)[0] || {};

    return {
      id: id,
      ok: true,
      statCode: first.STAT_CODE || '',
      statName: first.STAT_NAME || '',
      itemName: first.ITEM_NAME1 || '',
      unit: first.UNIT_NAME || '',
      points: dedup,
      latest: last,
      previous: prev,
      changePct: (last && prev && prev.v !== 0) ? ((last.v - prev.v) / Math.abs(prev.v)) * 100 : null
    };
  }

  /**
   * ECOS 파일들을 병렬로 읽어 시리즈 맵 구성 (windows 배열 지원)
   * @param {Array} manifest  ecos-manifest.json 의 series
   * @param {string} [base]   피드 경로 재정의(사이트 루트 기준). 기본 'data/feeds/'
   */
  async function loadEcosFeeds(manifest, base) {
    var root = (base === undefined || base === null) ? FEED_BASE : String(base);
    var out = { ok: true, series: {}, fetchedAt: new Date().toISOString(), errors: [] };
    var tasks = manifest.map(async function (m) {
      var files = Array.isArray(m.windows)
        ? m.windows.map(function (w) { return w.file; })
        : [m.file];

      try {
        var jsons = await Promise.all(files.map(async function (f) {
          var res = await fetch(root + f, { cache: 'no-store' });
          if (!res.ok) throw new Error(f + ' HTTP ' + res.status);
          return res.json();
        }));
        var s = mergeEcosWindows(jsons, m.id);
        if (!s || !s.ok) {
          out.errors.push(m.id + ': ' + (s && s.error ? s.error : '없음'));
          return;
        }
        s.label = m.label;
        s.files = files;
        s.cycle = m.cycle || '월';
        s.source = m.source || '한국은행 ECOS';
        out.series[m.id] = s;
      } catch (e) {
        out.errors.push(m.id + ': ' + e.message);
      }
    });
    await Promise.all(tasks);
    out.ok = out.errors.length < manifest.length;
    return out;
  }

  /* ---------------------------------------------------------
     CNN Fear & Greed
     --------------------------------------------------------- */
  function normalizeCnnFng(json) {
    if (!json || !json.fear_and_greed) throw new Error('Fear & Greed 응답 형식 오류');
    var fg = json.fear_and_greed;
    var hist = (json.fear_and_greed_historical && json.fear_and_greed_historical.data) || [];

    var points = hist.map(function (d) {
      return { t: new Date(d.x).toISOString().slice(0, 10), v: Number(d.y) };
    }).filter(function (p) { return isFinite(p.v); });

    return {
      ok: true,
      score: Number(fg.score),
      rating: fg.rating,
      ratingKo: ratingKo(fg.rating),
      timestamp: fg.timestamp,
      previousClose: Number(fg.previous_close),
      weekAgo: Number(fg.previous_1_week),
      monthAgo: Number(fg.previous_1_month),
      yearAgo: Number(fg.previous_1_year),
      points: points.slice(-120),
      source: 'CNN Business'
    };
  }

  function ratingKo(r) {
    var map = {
      'extreme fear': '극단적 공포',
      'fear': '공포',
      'neutral': '중립',
      'greed': '탐욕',
      'extreme greed': '극단적 탐욕'
    };
    return map[String(r || '').toLowerCase()] || (r || '-');
  }

  async function fetchFearGreed() {
    var res = await fetch(CNN_URL, { headers: { Accept: '*/*' }, cache: 'no-store' });
    if (!res.ok) throw new Error('CNN 응답 ' + res.status);
    var json = await res.json();
    return normalizeCnnFng(json);
  }

  /* ---------------------------------------------------------
     환율
     --------------------------------------------------------- */
  async function fetchFx() {
    try {
      var res = await fetch(FX_URL, { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      var j = await res.json();
      var usdKrw = j && j.rates && j.rates.KRW;
      if (!usdKrw) throw new Error('KRW 없음');
      return { ok: true, usdKrw: Number(usdKrw), date: j.date, source: 'frankfurter.dev' };
    } catch (e) {
      var res2 = await fetch('https://open.er-api.com/v6/latest/USD', { cache: 'no-store' });
      var j2 = await res2.json();
      return {
        ok: true,
        usdKrw: Number(j2.rates.KRW),
        date: (j2.time_last_update_utc || '').slice(5, 16),
        source: 'open.er-api.com'
      };
    }
  }

  /* ---------------------------------------------------------
     수식 파생 (워크북 수식 재현)
     --------------------------------------------------------- */
  /** 통화승수 = M2 / 본원통화 */
  function deriveMoneyMultiplier(m2Series, baseSeries) {
    if (!m2Series || !baseSeries || !m2Series.points || !baseSeries.points) return null;
    var base = {};
    baseSeries.points.forEach(function (p) { base[p.t] = p.v; });
    var points = m2Series.points
      .filter(function (p) { return base[p.t]; })
      .map(function (p) { return { t: p.t, v: p.v / base[p.t] }; });
    var last = points[points.length - 1] || null;
    var prev = points[points.length - 2] || null;
    return {
      id: 'moneyMultiplier',
      ok: points.length > 0,
      label: '통화승수(M2/본원통화)',
      itemName: 'M2 ÷ 본원통화',
      unit: '배',
      formula: 'M2 / 본원통화',
      source: 'ECOS 원자료로 재계산',
      points: points,
      latest: last,
      previous: prev,
      changePct: (last && prev && prev.v !== 0) ? ((last.v - prev.v) / Math.abs(prev.v)) * 100 : null,
      derived: true
    };
  }

  /** 소비자물가 상승률(전년동월대비) */
  function deriveCpiYoY(cpiSeries) {
    if (!cpiSeries || !cpiSeries.points) return null;
    var map = {};
    cpiSeries.points.forEach(function (p) { map[p.t] = p.v; });
    var points = [];
    cpiSeries.points.forEach(function (p) {
      var yoyKey = String(Number(p.t.slice(0, 4)) - 1) + p.t.slice(4);
      var before = map[yoyKey];
      if (before) points.push({ t: p.t, v: ((p.v - before) / before) * 100 });
    });
    var last = points[points.length - 1] || null;
    var prev = points[points.length - 2] || null;
    return {
      id: 'cpiYoY',
      ok: points.length > 0,
      label: '소비자물가 상승률(전년동월비)',
      itemName: '전년동월대비',
      unit: '%',
      formula: 'CPI(t) / CPI(t-12) - 1',
      source: 'ECOS 원자료로 재계산',
      points: points,
      latest: last,
      previous: prev,
      changePct: null,
      derived: true
    };
  }

  /** 최신 시점 기준 n개월 전 값 */
  function nMonthsAgo(points, n) {
    if (!points || points.length < n + 1) return null;
    return points[points.length - 1 - n] || null;
  }

  global.MMCollect = {
    FEED_BASE: FEED_BASE,
    normalizeEcos: normalizeEcos,
    normalizeCnnFng: normalizeCnnFng,
    loadEcosFeeds: loadEcosFeeds,
    fetchFearGreed: fetchFearGreed,
    fetchFx: fetchFx,
    deriveMoneyMultiplier: deriveMoneyMultiplier,
    deriveCpiYoY: deriveCpiYoY,
    ratingKo: ratingKo,
    nMonthsAgo: nMonthsAgo
  };
})(window);
