/* =========================================================
   정량 지표 33종 확장 (quant)
   ---------------------------------------------------------
   [문제]
   M_시장현황 시트의 '정량적 지표' 33종은 원본 워크북에서
   2022.05 에서 멈춰 있다. 그래서 시장현황 탭의 '정량적 지표 흐름'
   차트와 '정량 지표 시계열 표'가 2022년에서 끊긴다.

   [해결]
   실측으로 원천을 확인한 계열만 ECOS·FRED 로 이어 붙인다.
   확인되지 않은 계열은 건드리지 않고 '원본만'으로 표시한다.

   [정직성 — 중요]
   원본 시트는 2015=100, ECOS 는 2020=100 이다. 게다가 원본은
   개정 전(vintage) 값이라 겹치는 구간에서도 값이 정확히 같지 않다
   (실측: 선행지수 겹침 차이 -1.00~+2.40, 표준편차 0.98).
   실측 결과 이 차이는 '상수'가 아니어서 기준연도만으로는 설명되지
   않는다. 따라서 **최근 구간은 ECOS 값을 그대로 쓰고(수준 보정 없음)**,
   워크북과 ECOS 가 만나는 지점의 단차를 **숨기지 않고 그대로** 보여준다.
   얼마나 벌어지는지는 rawAnchor 로 함께 계산해 화면에 적는다.
   값을 감추거나 원본을 고치지 않는다.
   ========================================================= */
(function (global) {
  'use strict';

  var MANIFEST = 'data/feeds/quant-manifest.json';
  var FEED_DIR = 'data/feeds/';

  var state = {
    loaded: false,
    loading: false,
    error: null,
    rows: [],        // 확장 반영된 계열(값은 최신 -> 과거) — 현재값까지 닿는 것만
    dates: [],       // 최신 -> 과거 라벨(YYYY.MM)
    extendedCount: 0,
    total: 0,        // 원본 워크북의 계열 수(보존 확인용)
    kept: 0,         // 실제로 화면에 남긴 계열 수
    dropped: [],     // 현재값까지 닿지 않아 제외한 계열명
    lastExt: '',     // 확장된 마지막 월
    wbLast: '',      // 원본 마지막 월
    pending: null,   // 실행 중에 들어온 최신 스냅샷
    defs: [],        // 매니페스트 정의
    sources: {},     // 계열별 확장 소스 맵
    sourcesReady: false,
    notes: []
  };

  /* 화면·자동검증이 준비 상태를 읽을 수 있게 표시 */
  function mark(tag) {
    try {
      if (typeof document === 'undefined' || !document.documentElement) return;
      document.documentElement.setAttribute('data-quant', tag);
      document.documentElement.setAttribute('data-quant-extended', String(state.extendedCount || 0));
      if (state.error) document.documentElement.setAttribute('data-quant-error', state.error);
    } catch (e) { /* noop */ }
  }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  function resolve(u) {
    var X = global.MMExt;
    if (X && typeof X.resolve === 'function') return X.resolve(u);
    return u;
  }

  /** '22-05-13' / '2022-05-13' / '202205' -> '202205' */
  function monthOf(d) {
    var s = String(d === null || d === undefined ? '' : d).trim();
    var y6 = s.match(/^(\d{4})(\d{2})$/);
    if (y6) {
      var m6 = Number(y6[2]);
      return (m6 >= 1 && m6 <= 12) ? y6[1] + y6[2] : '';
    }
    var m = s.match(/^(\d{2}|\d{4})[-\/.](\d{1,2})/);
    if (!m) return '';
    var y = m[1].length === 2 ? '20' + m[1] : m[1];
    var mm = Number(m[2]);
    if (!(mm >= 1 && mm <= 12)) return '';
    return y + (mm < 10 ? '0' + mm : String(mm));
  }

  function fmtMonth(k) {
    var s = String(k || '');
    return /^\d{6}$/.test(s) ? s.slice(0, 4) + '.' + s.slice(4) : '-';
  }

  /* ---------------- 확장 소스 ---------------- */

  /** ECOS 원본 JSON 창들을 병렬로 병합 -> { 'YYYYMM': 값 } */
  async function loadWindows(files) {
    var list = files || [];
    var results = await Promise.all(list.map(function (f) {
      return fetch(resolve(FEED_DIR + f), { cache: 'no-store' })
        .then(function (res) {
          if (!res.ok) throw new Error(f + ' HTTP ' + res.status);
          return res.json();
        })
        .then(function (json) { return { file: f, json: json }; })
        .catch(function (e) { return { file: f, error: String((e && e.message) || e) }; });
    }));

    var map = {};
    var errors = [];
    results.forEach(function (r) {
      if (r.error) { errors.push(r.error); return; }
      var rows = (r.json && r.json.StatisticSearch && r.json.StatisticSearch.row) || [];
      if (!rows.length && r.json && r.json.RESULT) {
        errors.push(r.file + ' ' + r.json.RESULT.CODE);
        return;
      }
      rows.forEach(function (x) {
        var v = Number(x.DATA_VALUE);
        if (x.TIME && isFinite(v)) map[String(x.TIME)] = v;
      });
    });
    return { map: map, errors: errors };
  }

  /** CSV 한 줄을 쉼표로 나눈다(따옴표로 감싼 칸 지원) */
  function splitCsv(line) {
    var out = [], cur = '', q = false;
    for (var i = 0; i < line.length; i++) {
      var c = line.charAt(i);
      if (q) {
        if (c === '"') {
          if (line.charAt(i + 1) === '"') { cur += '"'; i++; } else q = false;
        } else cur += c;
      } else if (c === '"') q = true;
      else if (c === ',') { out.push(cur); cur = ''; }
      else cur += c;
    }
    out.push(cur);
    return out;
  }

  /** 'YYYYMM' 을 n개월 뒤로 옮긴다(발표 시차 보정에만 사용) */
  function shiftMonth(k, n) {
    if (!n) return k;
    var y = Number(k.slice(0, 4));
    var m = Number(k.slice(4)) + n;
    while (m > 12) { m -= 12; y += 1; }
    while (m < 1) { m += 12; y -= 1; }
    return String(y) + (m < 10 ? '0' + m : String(m));
  }

  /** 이번 달 키('YYYYMM') — 미래 월이 생기지 않게 막는 상한 */
  function thisMonthKey() {
    var d = new Date();
    return String(d.getFullYear()) + (d.getMonth() + 1 < 10 ? '0' : '') + String(d.getMonth() + 1);
  }

  /**
   * FRED·OECD CSV 피드 -> { 'YYYYMM': 값 }
   * - 일별 파일(DEXKOUS 등)은 agg:'avg' 로 월평균을 만든다.
   * - 월별 파일(CLI 등)은 agg:'last' 로 그 달 값을 그대로 쓴다.
   * - lag>0 이면 원본의 발표 시차를 반영해 원천 값을 lag 개월 뒤로 옮긴다.
   *   (워크북의 '22-05-13' 행은 5월 13일까지 공표된 값이라, 유가처럼
   *    한 달 늦게 나오는 계열은 실측으로 lag=1 이 더 잘 맞는다.)
   * @returns {{map: object, rows: number, min: string, max: string}}
   */
  async function loadCsvFeed(file, agg, lag) {
    var res = await fetch(resolve(FEED_DIR + file), { cache: 'no-store' });
    if (!res.ok) throw new Error(file + ' HTTP ' + res.status);
    var text = await res.text();

    var lines = text.split(/\r?\n/).filter(function (x) { return x.trim(); });
    if (lines.length < 2) return { map: {}, rows: 0, min: '', max: '' };

    var head = splitCsv(lines[0]);
    var di = head.indexOf('TIME_PERIOD');
    if (di < 0) di = head.indexOf('observation_date');
    if (di < 0) di = head.indexOf('DATE');
    if (di < 0) di = 0;

    var vi = head.indexOf('OBS_VALUE');
    if (vi < 0) vi = (di === 1 ? 0 : 1);

    var bucket = {};   // 'YYYYMM' -> [값...]
    for (var i = 1; i < lines.length; i++) {
      var c = splitCsv(lines[i]);
      var d = String(c[di] === undefined ? '' : c[di]).trim();
      var raw = String(c[vi] === undefined ? '' : c[vi]).trim();
      if (!d || !raw || raw === '.' || raw === 'NaN') continue;
      var mv = d.match(/^(\d{4})-(\d{2})/);
      if (!mv) continue;
      var n = Number(raw);
      if (!isFinite(n)) continue;
      var k = mv[1] + mv[2];
      if (!bucket[k]) bucket[k] = [];
      bucket[k].push(n);
    }

    var cap = thisMonthKey();
    var map = {};
    Object.keys(bucket).forEach(function (k) {
      var a = bucket[k];
      var v = (agg === 'last') ? a[a.length - 1]
        : a.reduce(function (x, y) { return x + y; }, 0) / a.length;
      var key = shiftMonth(k, lag || 0);
      if (key > cap) return;          // 아직 오지 않은 달은 만들지 않는다
      map[key] = v;
    });

    var ks = Object.keys(map).sort();
    return {
      map: map,
      rows: ks.length,
      min: ks.length ? ks[0] : '',
      max: ks.length ? ks[ks.length - 1] : ''
    };
  }

  /** MMExt(DB·ECOS) 가 이미 들고 있는 계열을 재사용한다(같은 피드를 두 번 읽지 않는다) */
  function extMapFromExt(id) {
    var X = global.MMExt;
    if (!X) return {};
    var d = X.state() && X.state().data;
    if (!d || !d.series) return {};
    var s = d.series.filter(function (x) { return x.id === id; })[0];
    if (!s) return {};
    var out = {};
    (s.points || []).forEach(function (p) {
      var v = (p.ext !== undefined && p.ext !== null) ? p.ext : p.wb;
      if (isNum(v) && p.t) out[String(p.t)] = v;
    });
    return out;
  }

  /** ecos-manifest.json 의 windows 를 그대로 읽는다(파일 중복 저장 없이 재사용) */
  var ecosManifestPromise = null;

  async function ecosWindows(id) {
    if (!ecosManifestPromise) {
      ecosManifestPromise = fetch(resolve(FEED_DIR + 'ecos-manifest.json'), { cache: 'no-store' })
        .then(function (res) { return res.ok ? res.json() : null; })
        .catch(function () { return null; });
    }
    var man = await ecosManifestPromise;
    if (!man || !man.series) return null;
    var s = man.series.filter(function (x) { return x.id === id; })[0];
    if (!s || !s.windows) return null;
    return s.windows.map(function (w) { return w.file; });
  }

  /* ---------------- 계열 확장 ---------------- */

  /**
   * 워크북 계열 하나를 ECOS 값으로 이어 붙인다.
   * @param {Array} wbAsc  [{t, v}] 오름차순 (null 은 v=null 로 유지)
   * @param {object} extMap { 월: 값 }
   */
  function splice(wbAsc, extMap) {
    var wbMonths = wbAsc.filter(function (p) { return isNum(p.v); }).map(function (p) { return p.t; });
    var lastWb = wbMonths.length ? wbMonths[wbMonths.length - 1] : '';

    /* 겹치는 달의 수준 차이 (원본 - ECOS). 월별 상세도 함께 남긴다. */
    var diffs = [];
    var overlaps = [];
    wbAsc.forEach(function (p) {
      if (!isNum(p.v)) return;
      var e = extMap[p.t];
      if (isNum(e)) {
        diffs.push({ t: p.t, d: p.v - e });
        overlaps.push({
          t: p.t, wb: p.v, ecos: e,
          diff: p.v - e,
          ratio: e !== 0 ? p.v / e : null,
          diffPct: e !== 0 ? ((p.v - e) / Math.abs(e)) * 100 : null
        });
      }
    });

    /* [요청 반영] 최근 구간은 ECOS 값을 '그대로' 쓴다. 수준을 맞추지 않는다(anchor = 0).
       원본(2015=100)과 ECOS(2020=100) 사이에 생기는 단차는 숨기지 않고 화면에 그대로 표시한다.
       참고값(rawAnchor)은 '얼마나 벌어지는지'를 보여주기 위해서만 계산해 둔다. */
    var rawAnchor = diffs.length ? diffs[diffs.length - 1].d : 0;
    var anchor = 0;

    /* ---- 기준연도 효과의 크기를 직접 계산한다 ----
       순환변동치는 한 주기 평균이 기준연도에서 100 이 되도록 만든 지수다.
       따라서 '2020=100' 을 '2015=100' 으로 옮기는 것은 배율 (2015평균 / 2020평균) 을
       곱하는 것과 같다. 이 배율이 만드는 변화폭이 '기준연도 차이'의 최대 기여분이다.
       이 값이 실측 겹침 차이보다 훨씬 작다면, 단차의 주원인은 기준연도가 아니다. */
    function yearAvg(y) {
      var ks = Object.keys(extMap).filter(function (k) {
        return /^\d{6}$/.test(k) && k.slice(0, 4) === y && isNum(extMap[k]);
      });
      if (!ks.length) return null;
      return ks.reduce(function (a, k) { return a + extMap[k]; }, 0) / ks.length;
    }
    var a15 = yearAvg('2015');
    var a20 = yearAvg('2020');
    var baseFactor = (isNum(a15) && isNum(a20) && a20 !== 0) ? a15 / a20 : null;
    /* 접합 기준월(마지막 겹침) 값에 기준연도 개편을 적용했을 때의 변화폭(p) */
    var baseEffect = null;
    if (baseFactor !== null && overlaps.length) {
      var refV = overlaps[overlaps.length - 1].ecos;
      if (isNum(refV)) baseEffect = refV * (baseFactor - 1);
    }
    var offMin = null, offMax = null;
    diffs.forEach(function (x) {
      if (offMin === null || x.d < offMin) offMin = x.d;
      if (offMax === null || x.d > offMax) offMax = x.d;
    });

    /* 오프셋이 상수인가? — 기준연도 차이만이라면 상수여야 한다.
       상수가 아니면 개정(vintage) 차이가 섞였다는 뜻이다. */
    var offSd = null;
    if (diffs.length > 1) {
      var mean = diffs.reduce(function (a, b) { return a + b.d; }, 0) / diffs.length;
      offSd = Math.sqrt(diffs.reduce(function (a, b) {
        return a + (b.d - mean) * (b.d - mean);
      }, 0) / diffs.length);
    }

    var extKeys = Object.keys(extMap)
      .filter(function (k) { return /^\d{6}$/.test(k) && (!lastWb || k > lastWb); })
      .sort();

    var points = wbAsc.slice();
    var lastWbVal = null;
    wbAsc.forEach(function (p) { if (isNum(p.v)) lastWbVal = p.v; });

    extKeys.forEach(function (k) {
      points.push({ t: k, v: extMap[k] + anchor, ext: true });
    });

    var seamPct = null;
    if (isNum(lastWbVal) && extKeys.length && lastWbVal !== 0) {
      seamPct = ((extMap[extKeys[0]] + anchor - lastWbVal) / Math.abs(lastWbVal)) * 100;
    }

    return {
      points: points,
      extCount: extKeys.length,
      lastExt: extKeys.length ? extKeys[extKeys.length - 1] : '',
      lastWb: lastWb,
      seamPct: seamPct,
      offMin: offMin,
      offMax: offMax,
      offSd: offSd,
      overlaps: overlaps,
      anchor: anchor,
      rawAnchor: rawAnchor,
      overlap: diffs.length,
      firstExt: extKeys.length ? extKeys[0] : '',
      a15: a15,
      a20: a20,
      baseFactor: baseFactor,
      baseEffect: baseEffect,
      firstExtVal: extKeys.length ? extMap[extKeys[0]] + anchor : null,
      firstExtRaw: extKeys.length ? extMap[extKeys[0]] : null,
      lastWbVal: lastWbVal
    };
  }

  /* ---------------- 로드 ---------------- */

  async function load(snapshot) {
    if (state.loading) return state;
    state.loading = true;
    state.error = null;
    try {
      await loadSources(snapshot);
      build(snapshot, state.defs, state.sources, state.notes);
    } catch (e) {      /* loading 고착으로 영구 차단되지 않게 한다 */
      state.error = String((e && e.message) || e);
      state.loaded = true;
      console.error('[quant] 확장 계산 실패', e);
    } finally {
      state.loading = false;
      mark(state.error ? 'error' : 'settled');
    }
    return state;
  }

  /**
   * 화면 재렌더용 동기 재계산.
   * 소스(네트워크)는 한 번만 받고, 스냅샷이 바뀔 때마다 이 함수로 즉시 다시 만든다.
   * 비동기 경합으로 '다른 스냅샷 기준' 값이 화면에 남는 일을 막는다.
   * @returns {boolean} 준비된 소스로 재계산했다면 true
   */
  function apply(snapshot) {
    if (!state.sourcesReady) return false;
    try {
      build(snapshot, state.defs, state.sources, state.notes);
      mark('settled');
      return true;
    } catch (e) {
      state.error = String((e && e.message) || e);
      mark('error');
      return false;
    }
  }

  async function loadSources(snapshot) {
    var res = await fetch(resolve(MANIFEST), { cache: 'no-store' });
    if (!res.ok) throw new Error('매니페스트 HTTP ' + res.status);
    var man = await res.json();

    /* MMExt 가 이미 받아 둔 값을 먼저 재사용한다(중복 네트워크 방지). */
    try {
      if (global.MMExt && typeof global.MMExt.ensure === 'function') {
        await global.MMExt.ensure(snapshot);
      }
    } catch (e) { /* MMExt 실패는 quant 를 막지 않는다 */ }

    /* match 가 긴 정의를 먼저 쓴다. 'M2' 같은 짧은 이름이
       '통화승수(M2/본원통화)' 를 먼저 잡아 엉뚱한 값을 붙이는 것을 막는다. */
    var defs = ((man && man.series) || []).slice().sort(function (a, b) {
      return String(b.match || '').length - String(a.match || '').length;
    });

    var notes = [];
    var sources = {};

    for (var i = 0; i < defs.length; i++) {
      var d = defs[i];
      try {
        /* 1순위: MMExt 가 이미 들고 있는 계열(추가 네트워크 없음) */
        var reuseId = d.ecosFeed || d.ecos || d.fred || null;
        if (reuseId) {
          var reused = extMapFromExt(reuseId);
          if (Object.keys(reused).length >= 12) {
            sources[d.match] = reused;
            continue;
          }
        }

        /* CSV 피드(FRED·OECD SDMX 를 서버측에서 받아 커밋한 파일).
           브라우저는 같은 출처 파일만 읽으므로 CORS 영향이 없다. */
        if (d.csvFeed) {
          var cf = await loadCsvFeed(d.csvFeed.file, d.csvFeed.agg || 'avg', d.csvFeed.lag || 0);
          sources[d.match] = cf.map;
          if (!cf.rows) notes.push(d.label + ': CSV 피드 비어 있음');
          continue;
        }

        if (d.windows && d.windows.length) {
          var w = await loadWindows(d.windows);
          sources[d.match] = w.map;
          if (w.errors.length) notes.push(d.label + ': ' + w.errors.slice(0, 2).join(' / '));
        } else if (d.ecosFeed) {
          var files = await ecosWindows(d.ecosFeed);
          if (files && files.length) {
            var w2 = await loadWindows(files);
            sources[d.match] = w2.map;
            if (!Object.keys(w2.map).length) notes.push(d.label + ': ECOS 피드 없음');
          } else {
            sources[d.match] = {};
          }
        } else {
          sources[d.match] = {};
        }
      } catch (e) {
        sources[d.match] = {};
        notes.push(d.match + ': ' + ((e && e.message) || e));
      }
    }

    /* 소스를 상태에 보관한다. 이후 스냅샷이 바뀌면 apply() 로 네트워크 없이 즉시 재계산. */
    state.defs = defs;
    state.sources = sources;
    state.notes = notes;
    state.sourcesReady = true;
  }
  function build(snapshot, defs, sources, notes) {
    var market = (snapshot && snapshot.market) || {};
    var series = market.series || [];
    var dates = market.seriesDates || [];
    state.total = series.length;

    if (!series.length) {
      /* 스냅샷이 없어도 DB(MMExt) 값이 있으면 그걸로 라벨을 만든다 */
      state.rows = [];
      state.dates = [];
      state.extendedCount = 0;
      state.kept = 0;
      state.dropped = [];
      state.notes = notes || [];
      state.loaded = true;
      return;
    }

    /* 원본 마지막 월 */
    var wbLast = '';
    series.forEach(function (s) {
      (s.values || []).forEach(function (v, k) {
        if (!isNum(v)) return;
        var m = monthOf(dates[k]);
        if (m && m > wbLast) wbLast = m;
      });
    });
    state.wbLast = wbLast;

    var lastExt = '';

    var rows = series.map(function (s) {
      /* 최신 -> 과거 배열을 오름차순으로 */
      var asc = [];
      for (var k = (s.values || []).length - 1; k >= 0; k--) {
        var m = monthOf(dates[k]);
        if (!m) continue;
        asc.push({ t: m, v: isNum(s.values[k]) ? s.values[k] : null });
      }
      asc.sort(function (a, b) { return a.t.localeCompare(b.t); });

      var def = defs.filter(function (d) {
        return d.match && String(s.name).indexOf(d.match) >= 0;
      })[0];

      var sp = null;
      if (def) {
        var map = sources[def.match] || {};
        if (Object.keys(map).length) sp = splice(asc, map);
      }

      var ext = !!(sp && sp.extCount > 0);
      if (ext && sp.lastExt > lastExt) lastExt = sp.lastExt;

      var pts = sp ? sp.points : asc;
      /* 최신 -> 과거로 되돌린다(기존 뷰와 동일 규약) */
      var newestFirst = pts.slice().reverse();

      return {
        name: s.name,
        cycle: s.cycle,
        change: s.change,
        values: newestFirst.map(function (p) { return p.v; }),
        months: newestFirst.map(function (p) { return p.t; }),
        source: def ? def.source : '',
        baseNote: def ? def.baseNote : '',
        extended: ext,
        extCount: sp ? sp.extCount : 0,
        lastExt: sp ? sp.lastExt : '',
        lastWb: sp ? sp.lastWb : '',
        seamPct: sp ? sp.seamPct : null,
        offMin: sp ? sp.offMin : null,
        offMax: sp ? sp.offMax : null,
        offSd: sp ? sp.offSd : null,
        overlaps: sp ? sp.overlaps : [],
        anchor: sp ? sp.anchor : 0,
        rawAnchor: sp ? sp.rawAnchor : 0,
        overlap: sp ? sp.overlap : 0,
        a15: sp ? sp.a15 : null,
        a20: sp ? sp.a20 : null,
        baseFactor: sp ? sp.baseFactor : null,
        baseEffect: sp ? sp.baseEffect : null,
        firstExtVal: sp ? sp.firstExtVal : null,
        firstExtRaw: sp ? sp.firstExtRaw : null,
        lastWbVal: sp ? sp.lastWbVal : null
      };
    });

    /* ---------- 현재값까지 닿는 계열만 남긴다 ----------
       원본 워크북은 2022.05 에서 멈춰 있다. 확장이 붙지 않은 계열은
       몇 해 전 값이 '현재'처럼 보이므로 목록에서 제외한다.
       발표 시차로 두세 달 늦는 계열(실업률·M2·통화승수)은 여전히 지금 값이라
       남긴다 — 그래서 몇 달의 여유를 둔다.
       주의: 여기서 거르는 것은 '화면에 올릴 계열'이고, 원본 워크북 파일과
       저장된 기준 시점 기록은 건드리지 않는다. */
    var CURRENT_TOLERANCE = 3;

    function newestMonthOf(r) {
      var ms = (r && r.months) || [];
      for (var i = 0; i < ms.length; i++) { if (ms[i]) return ms[i]; }
      return '';
    }

    var newestObs = '';
    rows.forEach(function (r) {
      var m = newestMonthOf(r);
      if (m && m > newestObs) newestObs = m;
    });

    var floor = newestObs ? shiftMonth(newestObs, -CURRENT_TOLERANCE) : '';
    var keptRows = [];
    var droppedNames = [];
    rows.forEach(function (r) {
      var m = newestMonthOf(r);
      if (floor && (!m || m < floor)) droppedNames.push(r.name);
      else keptRows.push(r);
    });

    /* 전부 걸러지면(= 확장이 아예 실패한 경우) 원본이라도 보여준다.
       빈 화면보다 '2022년 값'이 낫다 — 대신 부제에 미연결임이 드러난다. */
    if (keptRows.length) rows = keptRows;
    else droppedNames = [];

    state.rows = rows;
    state.kept = rows.length;
    state.dropped = droppedNames;
    state.extendedCount = rows.filter(function (r) { return r.extended; }).length;
    state.lastExt = lastExt;
    state.notes = notes || [];

    var months = {};
    rows.forEach(function (r) { r.months.forEach(function (m) { if (m) months[m] = 1; }); });
    state.dates = Object.keys(months).sort().reverse().map(fmtMonth);
    state.loaded = true;
  }

  /**
   * 한 계열의 차트용 라벨·값(과거 -> 최신).
   * row.values/months 는 '최신 -> 과거' 순서이므로,
   * 최근 n개월을 보려면 앞쪽(최신)을 잘라야 한다.
   */
  function chartPoints(row, limit) {
    var vals = (row && row.values) || [];
    var mons = (row && row.months) || [];
    var n = limit || 48;

    var pairs = [];
    for (var i = 0; i < vals.length && pairs.length < n; i++) {
      if (!isNum(vals[i])) continue;
      pairs.push({ m: mons[i] || '', v: vals[i] });
    }
    pairs.reverse();

    return {
      labels: pairs.map(function (p) { return fmtMonth(p.m); }),
      values: pairs.map(function (p) { return p.v; })
    };
  }

  function rowByName(name) {
    return state.rows.filter(function (r) { return r.name === name; })[0] || null;
  }

  /**
   * 한 계열의 '기준연도 · 접합' 진단.
   * 화면에서 사용자가 직접 확인할 수 있도록 근거 수치를 그대로 돌려준다.
   * - overlaps : 원본과 ECOS 가 겹치는 달의 값 차이(단차의 실측 크기)
   * - baseEffect : 기준연도를 2015=100 으로 옮겼을 때 생기는 변화폭(기준연도 탓의 상한)
   * - offSd : 겹침 차이의 표준편차. 0 에 가까워야 '상수 차이(=기준연도)' 다.
   */
  function diag(row) {
    if (!row) return null;
    var ov = row.overlaps || [];
    if (!ov.length) {
      return {
        ok: false, reason: '겹치는 구간이 없어 접합 오차를 측정할 수 없습니다.',
        overlap: 0, anchor: row.anchor, extended: !!row.extended
      };
    }

    var ds = ov.map(function (x) { return x.diff; });
    var mean = ds.reduce(function (a, b) { return a + b; }, 0) / ds.length;
    var min = Math.min.apply(null, ds);
    var max = Math.max.apply(null, ds);
    var sd = Math.sqrt(ds.reduce(function (a, b) {
      return a + (b - mean) * (b - mean);
    }, 0) / ds.length);

    /* 겹침 차이가 상수라면 = 순수 기준연도 차이 */
    var isConst = sd < 0.15;
    var be = row.baseEffect;
    var baseExplains = null;
    if (isNum(be)) baseExplains = Math.abs(be);

    /* 실제 단차 = 마지막 워크북 값 -> 첫 확장 원값(보정 전) */
    var rawGap = (isNum(row.lastWbVal) && isNum(row.firstExtRaw))
      ? row.firstExtRaw - row.lastWbVal : null;

    return {
      ok: true,
      extended: !!row.extended,
      overlap: ov.length,
      overlaps: ov,
      anchor: row.anchor,
      rawAnchor: row.rawAnchor,
      /* 표시 방식: ECOS 원값을 그대로 쓴다(수준 보정 없음) */
      adjusted: !!(row.anchor && row.anchor !== 0),
      mean: mean, min: min, max: max, sd: sd, spread: max - min,
      isConst: isConst,
      baseFactor: row.baseFactor,
      baseEffect: row.baseEffect,
      baseExplains: baseExplains,
      a15: row.a15,
      a20: row.a20,
      lastWb: row.lastWb,
      lastWbVal: row.lastWbVal,
      firstExt: row.firstExt || row.lastExt,
      firstExtRaw: row.firstExtRaw,
      firstExtVal: row.firstExtVal,
      lastExt: row.lastExt,
      rawGap: rawGap,
      /* 기준연도로 설명 가능한가? */
      verdict: isConst
        ? '겹침 차이가 거의 일정합니다 → 기준연도(2015↔2020) 차이로 설명됩니다.'
        : '겹침 차이가 달마다 다릅니다(표준편차 ' + sd.toFixed(2) + 'p) → 기준연도만으로는 설명되지 않고, 통계 개정(vintage) 차이가 섞여 있습니다.'
    };
  }

  function summary() {
    return {
      loaded: state.loaded,
      loading: state.loading,
      error: state.error,
      total: state.total,
      kept: state.kept,
      dropped: state.dropped,
      extendedCount: state.extendedCount,
      lastExt: state.lastExt,
      lastExtLabel: state.lastExt ? fmtMonth(state.lastExt) : '',
      wbLast: state.wbLast,
      wbLastLabel: state.wbLast ? fmtMonth(state.wbLast) : '',
      rows: state.rows,
      notes: state.notes
    };
  }

  global.MMQuant = {
    MANIFEST: MANIFEST,
    state: function () { return state; },
    load: load,
    apply: apply,
    summary: summary,
    rowByName: rowByName,
    diag: diag,
    chartPoints: chartPoints,
    monthOf: monthOf,
    fmtMonth: fmtMonth,
    splice: splice
  };
})(window);
