/* =========================================================
   스냅샷 파생 계산 (추세/변화/집계)
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;

  /** values 는 최신 -> 과거 순 */
  function latestPair(values) {
    var arr = values || [];
    var latest = null, latestIdx = -1, prev = null;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i] !== null && arr[i] !== undefined && isFinite(arr[i])) { latest = arr[i]; latestIdx = i; break; }
    }
    for (var j = latestIdx + 1; j < arr.length; j++) {
      if (arr[j] !== null && arr[j] !== undefined && isFinite(arr[j])) { prev = arr[j]; break; }
    }
    return { latest: latest, prev: prev, index: latestIdx };
  }

  /** 최신 -> 과거 순 값을 그래프용 오름차순으로 */
  function ascending(values) {
    return (values || []).slice().reverse();
  }

  function seriesRows(snapshot) {
    var market = snapshot && snapshot.market;
    if (!market) return [];
    return market.series.map(function (s) {
      var p = latestPair(s.values);
      var change = U.pctChange(p.prev, p.latest);
      return {
        cycle: s.cycle,
        name: s.name,
        change: s.change,
        values: s.values,
        latest: p.latest,
        prev: p.prev,
        pct: change,
        rawLatest: s.values[0] !== undefined ? s.values[0] : null
      };
    });
  }

  /** 정성 체크 성향: 열기(공격) vs 냉각(방어) */
  function qualOrientation(qual) {
    var a = (qual && qual.totalA) || 0;
    var b = (qual && qual.totalB) || 0;
    var total = a + b;
    var pctA = total ? (a / total) * 100 : 0;
    var label, state;
    if (!total) { label = '데이터 없음'; state = 'none'; }
    else if (pctA >= 65) { label = '열기 우위 (공격적 국면)'; state = 'hot'; }
    else if (pctA >= 55) { label = '완만한 열기'; state = 'warm'; }
    else if (pctA > 45) { label = '혼조 (중립)'; state = 'neutral'; }
    else if (pctA > 35) { label = '완만한 냉각'; state = 'cool'; }
    else { label = '냉각 우위 (방어적 국면)'; state = 'cold'; }
    return { a: a, b: b, total: total, pctA: pctA, label: label, state: state };
  }

  function econCategories(econ) {
    var seen = [];
    (econ || []).forEach(function (e) {
      if (e.category && seen.indexOf(e.category) < 0) seen.push(e.category);
    });
    return seen;
  }

  function econSummary(econ) {
    var list = (econ || []).filter(function (e) { return e.name; });
    var withValue = list.filter(function (e) { return e.value !== null && isFinite(e.value); });
    var periods = list.map(function (e) { return e.period; }).filter(function (p) { return /^\d{4}\.\d{2}/.test(p); }).sort();
    return {
      total: list.length,
      withValue: withValue.length,
      categories: econCategories(list),
      latestPeriod: periods.length ? periods[periods.length - 1] : ''
    };
  }

  /** 두 스냅샷의 정량 시계열 값 비교 */
  function diffSeries(prevSnap, nextSnap) {
    if (!prevSnap || !nextSnap) return [];
    var prevRows = seriesRows(prevSnap);
    var nextRows = seriesRows(nextSnap);
    var index = {};
    prevRows.forEach(function (r) { index[r.name] = r; });
    var out = [];
    nextRows.forEach(function (r) {
      var before = index[r.name];
      if (!before) return;
      if (before.latest === null || r.latest === null) return;
      if (before.latest === r.latest) return;
      out.push({
        name: r.name,
        cycle: r.cycle,
        before: before.latest,
        after: r.latest,
        pct: U.pctChange(before.latest, r.latest)
      });
    });
    out.sort(function (x, y) { return Math.abs(y.pct || 0) - Math.abs(x.pct || 0); });
    return out;
  }

  /** 두 스냅샷의 포지셔닝 코멘트 변화 */
  function diffPositioning(prevSnap, nextSnap) {
    if (!prevSnap || !nextSnap) return [];
    var index = {};
    ((prevSnap.positioning && prevSnap.positioning.rows) || []).forEach(function (r) { index[r.name] = r; });
    var out = [];
    ((nextSnap.positioning && nextSnap.positioning.rows) || []).forEach(function (r) {
      var before = index[r.name];
      if (!before) return;
      var parts = [];
      if (before.sentiment !== r.sentiment) parts.push({ field: '심리', from: before.sentiment, to: r.sentiment });
      if (before.marketCycle !== r.marketCycle) parts.push({ field: '시장사이클', from: before.marketCycle, to: r.marketCycle });
      if (parts.length) out.push({ name: r.name, changes: parts });
    });
    return out;
  }

  function positionGroups(snapshot) {
    var rows = (snapshot && snapshot.positioning && snapshot.positioning.rows) || [];
    var groups = {};
    rows.forEach(function (r) {
      var key = r.cycle || '기타';
      if (!groups[key]) groups[key] = [];
      groups[key].push(r);
    });
    return groups;
  }

  function positionDates(snapshot) {
    var d = (snapshot && snapshot.positioning && snapshot.positioning.dates) || [];
    return d;
  }

  global.MMDerive = {
    latestPair: latestPair,
    ascending: ascending,
    seriesRows: seriesRows,
    qualOrientation: qualOrientation,
    econCategories: econCategories,
    econSummary: econSummary,
    diffSeries: diffSeries,
    diffPositioning: diffPositioning,
    positionGroups: positionGroups,
    positionDates: positionDates
  };
})(window);
