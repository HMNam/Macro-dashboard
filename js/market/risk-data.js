/* =========================================================
   리스크 지표 데이터 로더 (동일출처 전용)
   ---------------------------------------------------------
   - 브라우저는 '같은 출처'의 JSON/CSV 만 읽습니다.
   - 외부 시세 API 를 직접 호출하지 않습니다(CORS 차단 + 미연결 상태).
   - 실패/부재는 '미연결'로 정직하게 남깁니다. 값을 지어내지 않습니다.

   읽는 대상 (계약: data/feeds/risk/manifest.json)
     data/feeds/risk/manifest.json
     manifest.us.series.TIP.file / .QQQ.file
     manifest.kr.kospi.file
     manifest.kr.universe.etfs[].file   (목록이 확정된 경우에만)

   사용자가 직접 만든 CSV 를 연결하려면:
     MMRiskData.fromFiles({ TIP: File, QQQ: File, kospi: File, etfs: [{ticker,file}] })
   → File 객체를 브라우저 안에서만 파싱합니다. 업로드/전송하지 않습니다.
   ========================================================= */
(function (global) {
  'use strict';

  var R = global.MMRisk;
  var MANIFEST = 'data/feeds/risk/manifest.json';

  /**
   * 사이트 루트 계산.
   * manifest 경로는 '사이트 루트 기준'으로 쓰여 있으므로, 하위 폴더 페이지
   * (예: tests/risk-data.test.html)에서도 같은 파일을 읽도록 기준을 고정한다.
   * 이 스크립트가 <root>/js/market/risk-data.js 에 있으므로 그 접미사를 떼면 루트다.
   */
  var ROOT = (function () {
    try {
      var el = document.currentScript;
      if (!el) {
        var all = document.getElementsByTagName('script');
        for (var i = all.length - 1; i >= 0; i--) {
          if (/risk-data\.js(\?|$)/.test(all[i].src || '')) { el = all[i]; break; }
        }
      }
      if (el && el.src) {
        var u = new URL(el.src, location.href);
        var p = u.pathname.replace(/js\/market\/risk-data\.js$/, '');
        return u.origin + p;
      }
    } catch (e) { /* below */ }
    return '';
  })();

  /** 사이트 루트 기준 경로를 실제 URL 로 */
  function url(path) {
    if (!path) return path;
    if (/^(https?:)?\/\//.test(path) || path.indexOf('data:') === 0) return path;
    return ROOT + String(path).replace(/^\.?\//, '');
  }

  var state = {
    loaded: false,
    loading: null,
    manifest: null,
    error: null,
    fetchedAt: null,
    source: 'none',        // 'manifest' | 'files' | 'none'
    us: null,
    kr: null
  };

  function emptyUs(reason) {
    return {
      TIP: [], QQQ: [],
      status: {
        TIP: { connected: false, reason: reason || '미연결', rows: 0, lastDate: null, source: null },
        QQQ: { connected: false, reason: reason || '미연결', rows: 0, lastDate: null, source: null }
      }
    };
  }

  function emptyKr(reason) {
    return {
      universe: [],
      universeStatus: { configured: false, reason: reason || '섹터 ETF 목록 미설정', source: null, confirmedAt: null },
      kospi: [],
      kospiStatus: { connected: false, reason: reason || '미연결', rows: 0, lastDate: null, source: null }
    };
  }

  function fail(name, reason, extra) {
    var o = { connected: false, reason: reason, rows: 0, lastDate: null, source: null };
    if (extra) Object.keys(extra).forEach(function (k) { o[k] = extra[k]; });
    return o;
  }

  async function fetchText(url) {
    var res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status + ' · ' + url);
    return await res.text();
  }

  /**
   * 파일 경로 → 시계열.
   * manifest 의 파일 경로(사이트 루트 기준)를 그대로 읽는다.
   * 실패하면 '미연결'로 남기고 값을 지어내지 않는다.
   */
  async function loadCsv(path, label) {
    var target = url(path);
    try {
      var text = await fetchText(target);
      var rows = R.parseCsv(text);
      if (rows.length) {
        return {
          series: rows,
          status: {
            connected: true, reason: null, rows: rows.length,
            lastDate: rows[rows.length - 1].date,
            firstDate: rows[0].date,
            source: path
          }
        };
      }
      return { series: [], status: fail(label, 'CSV 형식 불일치 또는 유효 행 0개', { url: path }) };
    } catch (e) {
      return { series: [], status: fail(label, '읽기 실패: ' + e.message, { url: path }) };
    }
  }

  /** manifest 를 읽어 연결 상태를 만든다. 실패해도 예외를 던지지 않는다. */
  async function loadManifest() {
    var man;
    try {
      var res = await fetch(url(MANIFEST), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      man = await res.json();
    } catch (e) {
      state.manifest = null;
      state.error = MANIFEST + ' 읽기 실패: ' + e.message;
      state.us = emptyUs('계약 파일 없음');
      state.kr = emptyKr('계약 파일 없음');
      state.source = 'none';
      state.loaded = true;
      state.fetchedAt = new Date();
      return state;
    }

    state.manifest = man;
    state.error = null;

    // ---- 미국 ----
    var usOut = emptyUs('계약에 없음');
    var usSeries = (man.us && man.us.series) || {};
    var usKeys = ['TIP', 'QQQ'];
    var usResults = await Promise.all(usKeys.map(function (k) {
      var spec = usSeries[k];
      if (!spec || !spec.file) return Promise.resolve({ series: [], status: fail(k, '계약에 파일 경로 없음') });
      if (spec.status && spec.status !== 'connected') {
        // 계약이 '미연결'이라고 말하면 파일을 읽지 않는다(빈 파일로 오해 방지)
        return Promise.resolve({ series: [], status: fail(k, '미연결 (계약 status=' + spec.status + ')', { url: spec.file }) });
      }
      return loadCsv(spec.file, k);
    }));
    usKeys.forEach(function (k, i) {
      usOut[k] = usResults[i].series;
      usOut.status[k] = usResults[i].status;
    });

    // ---- 한국: 섹터 목록 (확정 목록이 없으면 미설정) ----
    var uni = (man.kr && man.kr.universe) || {};
    var etfs = Array.isArray(uni.etfs) ? uni.etfs : [];
    var krOut = emptyKr();
    if (!etfs.length) {
      krOut.universe = [];
      krOut.universeStatus = {
        configured: false,
        reason: uni.whyUnknown || '섹터 ETF 목록 미설정',
        source: uni.source || null,
        confirmedAt: uni.confirmedAt || null,
        status: uni.status || 'unset'
      };
    } else {
      var loaded = await Promise.all(etfs.map(async function (e) {
        if (!e.file) return { ticker: e.ticker, name: e.name, sector: e.sector, series: [], status: fail(e.ticker, '파일 경로 없음') };
        var r = await loadCsv(e.file, e.ticker);
        return { ticker: e.ticker, name: e.name, sector: e.sector, series: r.series, status: r.status };
      }));
      krOut.universe = loaded;
      krOut.universeStatus = { configured: true, reason: null, source: uni.source || null, confirmedAt: uni.confirmedAt || null, status: 'connected' };
    }

    // ---- 한국: 코스피 ----
    var ks = (man.kr && man.kr.kospi) || {};
    if (!ks.file) {
      krOut.kospi = [];
      krOut.kospiStatus = fail('KOSPI', '계약에 파일 경로 없음');
    } else if (ks.status && ks.status !== 'connected') {
      krOut.kospi = [];
      krOut.kospiStatus = fail('KOSPI', '미연결 (계약 status=' + ks.status + ')', { url: ks.file });
    } else {
      var krRes = await loadCsv(ks.file, 'KOSPI');
      krOut.kospi = krRes.series;
      krOut.kospiStatus = krRes.status;
    }

    state.us = usOut;
    state.kr = krOut;
    state.source = 'manifest';
    state.loaded = true;
    state.fetchedAt = new Date();
    return state;
  }

  /** 한 번만 읽고 캐시. force=true 면 다시 읽는다. */
  function load(force) {
    if (!force && state.loaded) return Promise.resolve(state);
    if (state.loading) return state.loading;
    state.loading = loadManifest().then(function (s) {
      state.loading = null;
      return s;
    }, function (e) {
      state.loading = null;
      state.error = String(e && e.message || e);
      state.us = emptyUs('읽기 실패');
      state.kr = emptyKr('읽기 실패');
      state.loaded = true;
      return state;
    });
    return state.loading;
  }

  /** File 객체 → 시계열 (로컬에서만 파싱, 전송 없음) */
  function readFile(file) {
    return new Promise(function (resolve) {
      if (!file) { resolve({ series: [], status: fail('file', '파일 없음') }); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var rows = R.parseCsv(String(reader.result || ''));
        if (!rows.length) {
          resolve({ series: [], status: fail(file.name, 'CSV 형식 불일치 또는 유효 행 0개', { url: 'local:' + file.name }) });
          return;
        }
        resolve({
          series: rows,
          status: {
            connected: true, reason: null, rows: rows.length,
            lastDate: rows[rows.length - 1].date, firstDate: rows[0].date,
            source: 'local:' + file.name
          }
        });
      };
      reader.onerror = function () { resolve({ series: [], status: fail(file.name, '파일 읽기 실패') }); };
      reader.readAsText(file, 'utf-8');
    });
  }

  /**
   * 사용자가 고른 CSV 파일로 상태를 덮어쓴다.
   * @param {object} picked {TIP?:File, QQQ?:File, kospi?:File, etfs?:[{ticker,name,sector,file}]}
   */
  async function fromFiles(picked) {
    picked = picked || {};
    var usOut = state.us || emptyUs();
    if (picked.TIP) {
      var t = await readFile(picked.TIP);
      usOut.TIP = t.series; usOut.status.TIP = t.status;
    }
    if (picked.QQQ) {
      var q = await readFile(picked.QQQ);
      usOut.QQQ = q.series; usOut.status.QQQ = q.status;
    }

    var krOut = state.kr || emptyKr();
    if (picked.kospi) {
      var kk = await readFile(picked.kospi);
      krOut.kospi = kk.series; krOut.kospiStatus = kk.status;
    }
    if (Array.isArray(picked.etfs) && picked.etfs.length) {
      var loadedEtfs = await Promise.all(picked.etfs.map(async function (e) {
        var r = await readFile(e.file);
        return { ticker: e.ticker, name: e.name, sector: e.sector, series: r.series, status: r.status };
      }));
      krOut.universe = loadedEtfs;
      krOut.universeStatus = {
        configured: true, reason: null,
        source: 'local:사용자 CSV', confirmedAt: new Date().toISOString().slice(0, 10),
        status: 'connected'
      };
    }

    state.us = usOut;
    state.kr = krOut;
    state.source = 'files';
    state.loaded = true;
    state.fetchedAt = new Date();
    state.error = null;
    return state;
  }

  /** 파일 입력 없이 빈 상태로 되돌린다(데이터 삭제 아님 — 메모리 상태만) */
  function reset() {
    state.us = emptyUs();
    state.kr = emptyKr();
    state.source = 'none';
    state.fetchedAt = new Date();
    return state;
  }

  /** MMRisk 입력 형태로 변환 */
  function usInputs(s) {
    s = s || state;
    return { TIP: (s.us && s.us.TIP) || [], QQQ: (s.us && s.us.QQQ) || [] };
  }
  function krInputs(s) {
    s = s || state;
    var kr = s.kr || emptyKr();
    return {
      universe: (kr.universe || []).filter(function (e) { return e && e.series && e.series.length; })
        .map(function (e) { return { ticker: e.ticker, name: e.name, sector: e.sector, series: e.series }; }),
      kospi: kr.kospi || []
    };
  }

  /** 화면 표시용 연결 요약 */
  function summary(s) {
    s = s || state;
    var us = emptyUs(), kr = emptyKr();
    if (s.us) us = s.us;
    if (s.kr) kr = s.kr;
    var usConnected = !!(us.status && us.status.TIP && us.status.QQQ &&
      us.status.TIP.connected && us.status.QQQ.connected);
    var krListed = !!(kr.universeStatus && kr.universeStatus.configured);
    var krConnected = krListed && !!(kr.kospiStatus && kr.kospiStatus.connected);
    return {
      source: s.source,
      fetchedAt: s.fetchedAt,
      error: s.error,
      us: {
        connected: usConnected,
        TIP: us.status ? us.status.TIP : null,
        QQQ: us.status ? us.status.QQQ : null,
        latestDate: (us.status && us.status.QQQ && us.status.QQQ.lastDate) ||
          (us.status && us.status.TIP && us.status.TIP.lastDate) || null
      },
      kr: {
        universeConfigured: krListed,
        universeReason: kr.universeStatus ? kr.universeStatus.reason : null,
        universeCount: (kr.universe || []).length,
        kospi: kr.kospiStatus || null,
        kospiConnected: !!(kr.kospiStatus && kr.kospiStatus.connected),
        latestDate: kr.kospiStatus ? kr.kospiStatus.lastDate : null,
        connected: krConnected
      }
    };
  }

  global.MMRiskData = {
    MANIFEST: MANIFEST,
    state: function () { return state; },
    load: load,
    fromFiles: fromFiles,
    reset: reset,
    readFile: readFile,
    usInputs: usInputs,
    krInputs: krInputs,
    summary: summary
  };
})(window);
