/* =========================================================
   장기 시계열 (history)
   ---------------------------------------------------------
   워크북 DATA_* 시트는 2022년에서 멈춰 있다.
   ECOS(한국은행) / FRED 확장값을 이어 붙여 최근 시점까지 채운다.

   원칙:
   - 원본 워크북 값은 그대로 둔다(수정·덮어쓰기 없음).
   - 워크북 마지막 월 다음 달부터 '확장' 구간으로 표시한다.
   - 두 구간의 수준(level)이 어긋나면 숨기지 않고 step 으로 표시한다.
     (금리 계열은 일치, M2/본원통화는 계열 정의가 달라 어긋난다)
   ========================================================= */
(function (global) {
  'use strict';

  var FRED_FILE = 'data/feeds/h_us10.csv';

  /* 시리즈 정의: 워크북 열 이름 / 확장 소스 */
  var DEFS = [
    { id: 'gov3', label: '국고채(3년)', unit: '연%', wbCol: '국고채(3년)', ecos: 'gov3' },
    { id: 'corpBBB', label: '회사채(장외3년, BBB-)', unit: '연%', wbCol: '회사채(장외3년, BBB- 등급)', ecos: 'corpBBB' },
    { id: 'deposit', label: '정기예금(2~3년 미만)', unit: '연리%', wbCol: '정기예금(2~3년 미만)', ecos: 'deposit' },
    { id: 'us10', label: 'T/Note(10년)', unit: '연%', wbCol: 'T/Note(10년)', fred: true },
    { id: 'spread', label: '스프레드(회사채-국채)', unit: '%p', wbCol: '스프레드(회사채-국채)', derived: 'spread' },
    { id: 'baseMoney', label: '본원통화(평잔)', unit: '십억원', moneyCol: '본원통화(평잔, 계절조정계열)', ecos: 'baseMoney' },
    { id: 'm2', label: 'M2(평잔)', unit: '십억원', moneyCol: 'M2(평잔, 계절조정계열)', ecos: 'm2' },
    { id: 'mult', label: '통화승수(M2÷본원통화)', unit: '배', mult: true, derived: 'mult' },
    { id: 'baseRate', label: '한국은행 기준금리', unit: '연%', ecos: 'baseRate' },
    { id: 'cpi', label: '소비자물가지수', unit: '2020=100', ecos: 'cpi' }
  ];

  /** '22-05-13' / '2026-11' / '202211' / '20221130' -> '202211' */
  function monthOf(d) {
    var s = String(d === null || d === undefined ? '' : d).trim();
    // 6자리 'YYYYMM' (ECOS 원천 표기)
    var y6 = s.match(/^(\d{4})(\d{2})$/);
    if (y6) {
      var mm6 = Number(y6[2]);
      return (mm6 >= 1 && mm6 <= 12) ? y6[1] + y6[2] : '';
    }
    var m = s.match(/^(\d{2}|\d{4})[-\/.](\d{2})/);
    if (!m) return '';
    var y = m[1].length === 2 ? '20' + m[1] : m[1];
    var mm = Number(m[2]);
    if (!(mm >= 1 && mm <= 12)) return '';
    return y + (mm < 10 ? '0' + mm : String(mm));
  }

  function sortedKeys(a, b) {
    var seen = {};
    var keys = [];
    function add(o) {
      Object.keys(o || {}).forEach(function (k) {
        if (seen[k]) return;
        seen[k] = 1;
        keys.push(k);
      });
    }
    add(a); add(b);
    return keys.sort();
  }

  /* ---------------- 워크북 쪽 ---------------- */
  /** 컬럼명 공백 차이를 무시하고 값을 찾는다.
      실제 시트 키는 '회사채(장외3년,BBB- 등급)' 처럼 쉼표 뒤 공백이 없다. */
  function normKey(s) {
    return String(s === null || s === undefined ? '' : s).replace(/[\s\u00a0]/g, '');
  }

  function wbFromCol(block, col) {
    var out = {};
    if (!block || !block.points) return out;
    var want = normKey(col);
    block.points.forEach(function (p) {
      var v = null;
      var vals = p.values || {};
      if (vals[col] !== undefined) {
        v = vals[col];
      } else {
        var hit = Object.keys(vals).filter(function (k) { return normKey(k) === want; })[0];
        if (hit !== undefined) v = vals[hit];
      }
      var k = monthOf(p.date);
      if (k && v !== null && v !== undefined && isFinite(v)) out[k] = v;
    });
    return out;
  }

  function wbMultiplier(block) {
    var out = {};
    if (!block || !block.points) return out;
    block.points.forEach(function (p) {
      var k = monthOf(p.date);
      if (!k) return;
      var v = p.values && p.values.__multiplier;
      if (v === null || v === undefined || !isFinite(v)) {
        var vals = p.values || {};
        var b = null, m = null;
        Object.keys(vals).forEach(function (key) {
          if (/^본원통화/.test(normKey(key))) b = vals[key];
          if (/^M2/.test(normKey(key)) && !/__/.test(key)) m = vals[key];
        });
        if (b && m) v = m / b;
      }
      if (v !== null && v !== undefined && isFinite(v)) out[k] = v;
    });
    return out;
  }

  /* ---------------- 확장 쪽 ---------------- */
  function ecosMap(ecos, id) {
    var out = {};
    var s = ecos && ecos.series ? ecos.series[id] : null;
    if (!s || !s.points) return out;
    s.points.forEach(function (p) {
      var k = monthOf(p.t);
      if (k && isFinite(p.v)) out[k] = p.v;
    });
    return out;
  }

  /** FRED 일별 CSV -> 월별(그 달 마지막 거래일) */
  function monthlyFromCsv(text) {
    var out = {};
    if (!text) return out;
    var lines = String(text).trim().split(/\r?\n/);
    for (var i = 1; i < lines.length; i++) {
      var parts = lines[i].split(',');
      if (parts.length < 2) continue;
      var d = parts[0].trim();
      var v = Number(parts[1]);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !isFinite(v)) continue;
      out[d.slice(0, 4) + d.slice(5, 7)] = v;
    }
    return out;
  }

  /** @param {string} [url] 사이트 루트 기준 경로 재정의(서브디렉터리 페이지용) */
  function loadFred(url) {
    return fetch(url || FRED_FILE, { cache: 'no-store' })
      .then(function (r) { return r.ok ? r.text() : ''; })
      .then(monthlyFromCsv)
      .catch(function () { return {}; });
  }

  /* ---------------- 병합 ---------------- */
  function build(def, wb, ext) {
    var keys = sortedKeys(wb, ext);
    var wbKeys = keys.filter(function (k) { return wb[k] !== undefined; });
    var lastWb = wbKeys.length ? wbKeys[wbKeys.length - 1] : null;

    // 확장은 워크북 마지막 월 '다음'부터
    var extKeys = keys.filter(function (k) {
      return ext[k] !== undefined && (!lastWb || k > lastWb);
    });

    var series = {
      id: def.id,
      label: def.label,
      unit: def.unit || '',
      wbCount: wbKeys.length,
      extCount: extKeys.length,
      first: wbKeys[0] || extKeys[0] || '',
      firstExt: extKeys[0] || '',
      lastWb: lastWb || '',
      lastExt: extKeys.length ? extKeys[extKeys.length - 1] : '',
      last: extKeys.length ? extKeys[extKeys.length - 1] : lastWb,
      points: keys.map(function (k) {
        return { t: k, wb: wb[k], ext: ext[k] };
      })
    };

    // 겹치는 구간이 있으면 직접 비교 (절대값 + 상대값)
    var overlap = wbKeys.filter(function (k) { return ext[k] !== undefined; });
    var maxDiff = null, maxDiffPct = null;
    overlap.forEach(function (k) {
      var d = Math.abs(wb[k] - ext[k]);
      if (maxDiff === null || d > maxDiff) maxDiff = d;
      if (wb[k]) {
        var r = (d / Math.abs(wb[k])) * 100;
        if (maxDiffPct === null || r > maxDiffPct) maxDiffPct = r;
      }
    });
    series.overlapCount = overlap.length;
    series.overlapMaxDiff = maxDiff;
    series.overlapMaxDiffPct = maxDiffPct;

    // 판정: 겹치는 구간이 있으면 그 구간의 실제 오차로 판정(가장 신뢰도 높음).
    // 겹치지 않으면 접합부 단차로 추정한다.
    series.stepPct = null;
    if (lastWb && extKeys.length && wb[lastWb]) {
      var next = ext[extKeys[0]];
      if (next !== undefined) {
        series.stepPct = ((next - wb[lastWb]) / Math.abs(wb[lastWb])) * 100;
      }
    }
    if (overlap.length && maxDiffPct !== null) {
      series.verdict = 'overlap';
      series.seamless = maxDiffPct <= 0.5;
      series.diffPct = maxDiffPct;
    } else if (series.stepPct !== null) {
      series.verdict = 'step';
      series.seamless = Math.abs(series.stepPct) <= 2;
      series.diffPct = series.stepPct;
    } else {
      series.verdict = 'none';
      series.seamless = null;
      series.diffPct = null;
    }

    return series;
  }

  /**
   * @param {object} snapshot 현재 스냅샷(DATA_* 파싱 결과 포함)
   * @param {object} ecos     MMCollect.loadEcosFeeds 결과
   * @param {object} fred     월별 미국채 10년 맵
   */
  function assemble(snapshot, ecos, fred) {
    var data = (snapshot && snapshot.data) || {};
    var rates = data.rates || null;
    var money = data.money || null;
    fred = fred || {};

    // 확장용 원자료 맵
    var em = {
      gov3: ecosMap(ecos, 'gov3'),
      corpBBB: ecosMap(ecos, 'corpBBB'),
      deposit: ecosMap(ecos, 'deposit'),
      m2: ecosMap(ecos, 'm2'),
      baseMoney: ecosMap(ecos, 'baseMoney'),
      baseRate: ecosMap(ecos, 'baseRate'),
      cpi: ecosMap(ecos, 'cpi')
    };

    // 파생: 통화승수 = M2 / 본원통화
    var extMult = {};
    Object.keys(em.m2).forEach(function (k) {
      var b = em.baseMoney[k];
      if (b) extMult[k] = em.m2[k] / b;
    });

    // 파생: 스프레드 = 회사채 - 국고채
    var extSpread = {};
    Object.keys(em.corpBBB).forEach(function (k) {
      var g = em.gov3[k];
      if (g !== undefined) extSpread[k] = em.corpBBB[k] - g;
    });

    var wbMaps = {
      gov3: wbFromCol(rates, '국고채(3년)'),
      corpBBB: wbFromCol(rates, '회사채(장외3년, BBB- 등급)'),
      deposit: wbFromCol(rates, '정기예금(2~3년 미만)'),
      us10: wbFromCol(rates, 'T/Note(10년)'),
      spread: wbFromCol(rates, '스프레드(회사채-국채)'),
      m2: wbFromCol(money, 'M2(평잔, 계절조정계열)'),
      baseMoney: wbFromCol(money, '본원통화(평잔, 계절조정계열)'),
      mult: wbMultiplier(money),
      baseRate: {},
      cpi: {}
    };

    var extMaps = {
      gov3: em.gov3,
      corpBBB: em.corpBBB,
      deposit: em.deposit,
      us10: fred,
      spread: extSpread,
      m2: em.m2,
      baseMoney: em.baseMoney,
      mult: extMult,
      baseRate: em.baseRate,
      cpi: em.cpi
    };

    var series = DEFS.map(function (def) {
      return build(def, wbMaps[def.id] || {}, extMaps[def.id] || {});
    });

    var covered = series.filter(function (s) { return s.last; });
    var lastAll = covered.map(function (s) { return s.last; }).sort().pop() || '';

    return {
      series: series,
      lastMonth: lastAll,
      builtAt: new Date(),
      ecosOk: !!(ecos && Object.keys(ecos.series || {}).length),
      ecosErrors: (ecos && ecos.errors) || [],
      splicedCount: series.filter(function (s) { return s.extCount > 0; }).length,
      seamlessCount: series.filter(function (s) { return s.seamless === true; }).length,
      stepCount: series.filter(function (s) { return s.seamless === false; }).length
    };
  }

  global.MMHistory = {
    DEFS: DEFS,
    monthOf: monthOf,
    loadFred: loadFred,
    assemble: assemble,
    fetchAll: function (snapshot) {
      return Promise.all([
        global.MMLive ? global.MMLive.load() : Promise.resolve(null),
        loadFred()
      ]).then(function (res) {
        var live = res[0];
        return assemble(snapshot, live && live.ecos, res[1]);
      });
    }
  };
})(window);
