/* =========================================================
   포지셔닝 지표 연장 (MMPosExt)
   ---------------------------------------------------------
   M_포지셔닝 8개 지표는 원본 워크북에서 2022.05 에 멈춰 있다.
   · 원본 이력(DATA_버블지수 / DATA_시장금리 / DATA_통화승수)을 그대로 두고
   · 그 이후를 같은 정의의 공식 통계(ECOS·FRED)로 잇는다.
   · 버블지수는 원본 수식 (매매−전세) 지역격차 − 전국격차 를 그대로 재계산한다.
   · 트랜드/시장사이클/심리는 데이터 규칙으로 "자동 작성"하며 그렇게 표시한다.
   · 원천이 없는 지표(PER)는 숫자를 만들지 않는다.
   ========================================================= */
(function (global) {
  'use strict';

  var FEED = 'data/feeds/';
  var cache = null, loading = null;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }
  function thisMonth() { var d = new Date(); return d.getFullYear() + pad2(d.getMonth() + 1); }
  function addM(k, n) {
    var y = +k.slice(0, 4), m = +k.slice(4, 6) - 1 + n;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return y + pad2(m + 1);
  }
  function fmtT(k) { return /^\d{6}$/.test(k) ? k.slice(0, 4) + '.' + k.slice(4) : String(k || '-'); }
  function ymOf(s) {
    var m = String(s || '').match(/^(\d{2,4})-(\d{1,2})/);
    if (!m) return null;
    return (m[1].length === 2 ? '20' + m[1] : m[1]) + pad2(+m[2]);
  }
  function isNum(v) { return v !== null && v !== undefined && isFinite(v); }

  async function getJson(path) {
    var r = await fetch(FEED + path, { cache: 'no-store' });
    if (!r.ok) throw new Error(path + ' HTTP ' + r.status);
    return r.json();
  }
  async function ecos(files) {
    var map = {}, ok = 0;
    var res = await Promise.allSettled(files.map(getJson));
    res.forEach(function (r) {
      if (r.status !== 'fulfilled') return;
      var rows = (r.value && r.value.StatisticSearch && r.value.StatisticSearch.row) || [];
      if (rows.length) ok++;
      rows.forEach(function (x) { var n = parseFloat(x.DATA_VALUE); if (isFinite(n) && /^\d{6}$/.test(x.TIME)) map[x.TIME] = n; });
    });
    if (!ok) throw new Error('ECOS 파일을 읽지 못했습니다(' + files[0] + ' 등)');
    return map;
  }
  async function fredLastOfMonth(file) {
    var r = await fetch(FEED + file, { cache: 'no-store' });
    if (!r.ok) throw new Error(file + ' HTTP ' + r.status);
    var lines = (await r.text()).split(/\r?\n/).slice(1), map = {}, cap = thisMonth();
    lines.forEach(function (l) {
      var c = l.split(','); var m = String(c[0] || '').match(/^(\d{4})-(\d{2})/);
      var v = parseFloat(c[1]);
      if (!m || !isFinite(v)) return;
      var k = m[1] + m[2];
      if (k >= cap) return;                       // 진행 중인 달은 월말값이 아니므로 제외
      map[k] = v;                                  // 날짜순이므로 마지막 값 = 월말
    });
    return map;
  }
  function toPts(map) { return Object.keys(map).sort().map(function (k) { return { t: k, v: map[k] }; }); }

  /* ---------------- 원본(워크북) 이력 ---------------- */
  function wbSeries(data, kind) {
    var out = {};
    if (!data) return out;
    if (kind === 'bubbleSeoul' || kind === 'bubbleCap' || kind === 'bubbleGG') {
      var f = kind === 'bubbleSeoul' ? 'seoul' : kind === 'bubbleCap' ? 'capital' : 'gyeonggi';
      ((data.bubble && data.bubble.points) || []).forEach(function (p) {
        var k = ymOf(p.date), b = p.values && p.values.__bubble;
        if (k && b && isNum(b[f])) out[k] = b[f];
      });
    } else if (kind === 'gov3' || kind === 'corpBBB' || kind === 'us10') {
      var re = kind === 'gov3' ? /국고채/ : kind === 'corpBBB' ? /회사채/ : /T\/Note|미국/;
      var cols = ((data.rates && data.rates.columns) || []).map(function (c) { return c.name; });
      var col = cols.filter(function (n) { return re.test(n); })[0];
      if (col) ((data.rates && data.rates.points) || []).forEach(function (p) {
        var k = ymOf(p.date), v = p.values && p.values[col];
        if (k && isNum(v)) out[k] = v;
      });
    } else if (kind === 'mult') {
      ((data.money && data.money.points) || []).forEach(function (p) {
        var k = ymOf(p.date), v = p.values && p.values.__multiplier;
        if (k && isNum(v)) out[k] = v;
      });
    }
    return out;
  }

  /* ---------------- 버블지수 재계산 ---------------- */
  async function bubbleFeed(man) {
    var B = man.bubble, F = B.files, R = B.link.ratio, n = F.windows;
    function files(prefix) { var a = []; for (var i = 1; i <= n; i++) a.push('pos/' + prefix + '_' + i + '.json'); return a; }
    var keys = ['all', 'cap', 'seoul', 'gg'];
    var sale = {}, jeon = {};
    var kbFeed = null;
    await Promise.all([
      Promise.all(keys.map(async function (k) {
        sale[k] = await ecos(files(F.sale[k]));
        jeon[k] = await ecos(files(F.jeonse[k]));
      })),
      getJson('pos/kb_bubble_feed.json').then(function (d) { kbFeed = d; }, function () {})
    ]);
    if (kbFeed && kbFeed.sale && kbFeed.jeonse) {
      keys.forEach(function (k) {
        var ks = Object.keys(sale[k]).sort();
        var lastS = ks[ks.length - 1];
        var kj = Object.keys(jeon[k]).sort();
        var lastJ = kj[kj.length - 1];
        if (lastS && kbFeed.sale[k] && kbFeed.sale[k][lastS]) {
          var rS = sale[k][lastS] / kbFeed.sale[k][lastS];
          Object.keys(kbFeed.sale[k]).sort().forEach(function (t) {
            if (t > lastS) sale[k][t] = kbFeed.sale[k][t] * rS;
          });
        }
        if (lastJ && kbFeed.jeonse[k] && kbFeed.jeonse[k][lastJ]) {
          var rJ = jeon[k][lastJ] / kbFeed.jeonse[k][lastJ];
          Object.keys(kbFeed.jeonse[k]).sort().forEach(function (t) {
            if (t > lastJ) jeon[k][t] = kbFeed.jeonse[k][t] * rJ;
          });
        }
      });
    }
    var RS = { all: R.saleAll, cap: R.saleCap, seoul: R.saleSeoul, gg: R.saleGG };
    var RJ = { all: R.jeonseAll, cap: R.jeonseCap, seoul: R.jeonseSeoul, gg: R.jeonseGG };
    var out = { seoul: {}, capital: {}, gyeonggi: {} };
    Object.keys(sale.all).sort().forEach(function (t) {
      function s(k) { return isNum(sale[k][t]) ? sale[k][t] * RS[k] : null; }
      function j(k) { return isNum(jeon[k][t]) ? jeon[k][t] * RJ[k] : null; }
      var sA = s('all'), jA = j('all');
      if (sA === null || jA === null) return;
      /* DATA_버블지수 원래 수식: 서울 (K−I)−(G−E) · 수도권 (J−I)−(F−E) · 경기 (L−I)−(H−E) */
      if (s('seoul') !== null && j('seoul') !== null) out.seoul[t] = (s('seoul') - sA) - (j('seoul') - jA);
      if (s('cap') !== null && j('cap') !== null) out.capital[t] = (s('cap') - sA) - (j('cap') - jA);
      if (s('gg') !== null && j('gg') !== null) out.gyeonggi[t] = (s('gg') - sA) - (j('gg') - jA);
    });
    return { series: out, raw: { sale: sale, jeonse: jeon } };
  }

  async function kbRef(man) {
    var K = man.bubble.kbReference.files;
    var m = {};
    await Promise.all(Object.keys(K).map(async function (k) {
      m[k] = await ecos(K[k].map(function (f) { return 'pos/' + f + '.json'; }));
    }));
    var ks = Object.keys(m.saleSeoul).sort();
    var last = ks[ks.length - 1];
    if (!last || !isNum(m.saleAll[last]) || !isNum(m.jeonseSeoul[last]) || !isNum(m.jeonseAll[last])) return null;
    var gap = (m.saleSeoul[last] - m.saleAll[last]) - (m.jeonseSeoul[last] - m.jeonseAll[last]);
    return {
      t: last, gap: gap,
      saleSeoulChg: m.saleSeoul[last] - 100, saleAllChg: m.saleAll[last] - 100,
      jeonseSeoulChg: m.jeonseSeoul[last] - 100, jeonseAllChg: m.jeonseAll[last] - 100
    };
  }

  /* ---------------- 원본 + 연장 병합 ---------------- */
  function merge(wb, feed, opt) {
    opt = opt || {};
    var ks = Object.keys(wb).sort();
    var wbEnd = opt.wbCut ? ks.filter(function (k) { return k <= opt.wbCut; }).pop() : ks[ks.length - 1];
    var map = {};
    ks.forEach(function (k) { if (!wbEnd || k <= wbEnd) map[k] = wb[k]; });
    var seam = null;
    Object.keys(feed).sort().forEach(function (k) {
      if (wbEnd && k <= wbEnd) {
        if (k === wbEnd) seam = { t: k, wb: wb[k], feed: feed[k], diff: feed[k] - wb[k] };
        return;
      }
      map[k] = feed[k];
    });
    var pts = toPts(map);
    var firstExt = pts.filter(function (p) { return !wbEnd || p.t > wbEnd; })[0];
    return { points: pts, wbEnd: wbEnd || null, extFrom: firstExt ? firstExt.t : null, seam: seam };
  }

  /* ---------------- 규칙 기반 자동 해석 ---------------- */
  function idxAt(pts, t) { var i = -1; for (var k = 0; k < pts.length; k++) { if (pts[k].t <= t) i = k; else break; } return i; }
  function valBack(pts, i, n) { var t = addM(pts[i].t, -n); var j = idxAt(pts, t); return j >= 0 && pts[j].t === t ? pts[j].v : (j >= 0 ? pts[j].v : null); }
  function pctRank(pts, i) {
    var v = pts[i].v, below = 0;
    for (var k = 0; k <= i; k++) if (pts[k].v < v) below++;
    return i > 0 ? Math.round(below / i * 100) : 50;
  }
  function sg(n, d) { return isNum(n) ? (n > 0 ? '+' : n < 0 ? '−' : '±') + Math.abs(n).toFixed(d) : '-'; }

  function judge(row, i, ctx) {
    var pts = row.points, v = pts[i].v;
    var v3 = valBack(pts, i, 3), v6 = valBack(pts, i, 6), v12 = valBack(pts, i, 12);
    var d3 = isNum(v3) ? v - v3 : null, d6 = isNum(v6) ? v - v6 : null, d12 = isNum(v12) ? v - v12 : null;
    var pr = pctRank(pts, i);
    var unitD = row.kind === 'rate' ? 2 : 2;
    var trend = '3개월 ' + sg(d3, unitD) + (row.kind === 'mult' ? '' : 'p') + ' · 1년 ' + sg(d12, unitD) + (row.kind === 'mult' ? '' : 'p');
    var cycle, mood, why;
    if (row.kind === 'bubble') {
      cycle = d12 === null ? '-' : d12 >= 2 ? '격차 확대(상승 사이클)' : d12 <= -2 ? '격차 축소(조정)' : '안정세';
      mood = pr >= 90 && d3 > 0 ? '과열 경계' : pr >= 90 ? '고점권 정체' : d3 >= 1 ? '추격 매수 확산' : d3 <= -1 ? '관망·조정' : pr <= 20 ? '저평가권' : '관망';
      why = '2014년 이후 ' + (i + 1) + '개월 중 상위 ' + (100 - pr) + '% 수준';
    } else if (row.kind === 'rate') {
      cycle = d6 === null ? '-' : d6 >= 0.5 ? '금리 상승기' : d6 <= -0.5 ? '금리 하락기' : pr >= 60 ? '고원 횡보' : pr <= 40 ? '저점 횡보' : '중립 횡보';
      mood = d3 >= 0.3 ? '채권가격 약세' : d3 <= -0.3 ? '채권 강세' : pr >= 80 ? '금리 부담 높음' : pr <= 20 ? '저금리 지속' : '관망';
      if (row.key === 'corpBBB' && ctx && ctx.gov3) {
        var g = ctx.gov3.points, gi = idxAt(g, pts[i].t), g6 = gi >= 0 ? valBack(g, gi, 6) : null, c6 = v6;
        if (gi >= 0 && isNum(g6) && isNum(c6)) {
          var sp = v - g[gi].v, sp6 = c6 - g6, ds = sp - sp6;
          row._spread = row._spread || {};
          row._spread[pts[i].t] = { spread: sp, d6: ds };
          if (ds >= 0.3) mood = '신용 경계(스프레드 확대)';
          else if (ds <= -0.3) mood = '신용 완화(스프레드 축소)';
        }
      }
      why = '보유 이력 ' + (i + 1) + '개월 중 상위 ' + (100 - pr) + '%';
    } else {
      cycle = d12 === null ? '-' : d12 <= -0.3 ? '승수 하락' : d12 >= 0.3 ? '승수 상승' : '정체';
      mood = d12 === null ? '-' : d12 < 0 ? '돈이 덜 돈다' : '유동성 회전 개선';
      why = '1년 변화 ' + sg(d12, 2) + '배';
    }
    return { t: pts[i].t, v: v, d3: d3, d6: d6, d12: d12, pct: pr, trend: trend, cycle: cycle, mood: mood, why: why };
  }

  /* ---------------- 주식 기대수익률 (1/KRX100 PER, 수동 입력분) ---------------- */
  function fmtD(k) { return /^\d{8}$/.test(k) ? k.slice(0, 4) + '.' + k.slice(4, 6) + '.' + k.slice(6) : fmtT(k); }
  function perRow(P, g, man) {
    var base = { key: 'per', kind: 'per', unit: '%', label: '한국주식기대수익률(1/KRX100 PER)' };
    var list = (P && P.rows || []).filter(function (r) { return isNum(r.per) && r.per > 0 && /^\d{4}-\d{2}-\d{2}$/.test(r.date); })
      .sort(function (a, b) { return a.date < b.date ? -1 : 1; });
    if (!list.length) { base.connected = false; base.points = []; base.reason = man.notConnected.per; return base; }
    var daily = list.map(function (r) { return { t: r.date.replace(/-/g, ''), v: 100 / r.per, per: r.per, pbr: r.pbr, dy: r.dy }; });
    var first = daily[0], last = daily[daily.length - 1], m = last.t.slice(0, 6);
    var pers = daily.map(function (x) { return x.per; });
    var ex = g && isNum(g.v) ? last.v - g.v : null;
    /* 규칙: 이익수익률 − 국고채 3년 ≥ 5%p 저평가 · 2~5%p 중립 · < 2%p 고평가 */
    var cycle = ex === null ? '-' : ex >= 5 ? '주식 저평가 구간' : ex >= 2 ? '중립 구간' : '주식 고평가 구간';
    var mood = ex === null ? '-' : ex >= 5 ? '현금 대비 주식 매력 큼' : ex >= 2 ? '주식·현금 비슷' : '현금이 유리';
    var latest = {
      t: m, v: last.v, d3: null, d6: null, d12: null, pct: null,
      trend: daily.length + '영업일 PER ' + first.per.toFixed(2) + '→' + last.per.toFixed(2) + ' (범위 ' + Math.min.apply(null, pers).toFixed(2) + '~' + Math.max.apply(null, pers).toFixed(2) + ')',
      cycle: cycle, mood: mood,
      why: '1/PER ' + last.v.toFixed(2) + '% − 국고채 3년 ' + (g ? g.v.toFixed(2) + '%(' + fmtT(g.t) + ')' : '-') + ' = ' + sg(ex, 2) + '%p · 배당수익률 ' + (isNum(last.dy) ? last.dy.toFixed(2) + '%' : '-'),
      dateLabel: fmtD(last.t), per: last.per, pbr: last.pbr, dy: last.dy, excess: ex
    };
    base.connected = true; base.manual = true; base.custom = true;
    base.points = [{ t: m, v: last.v }];
    base.daily = daily; base.latest = latest;
    base.at = function (t) { return t === m ? latest : null; };
    base.source = P.source || '';
    base.note = P.note || '';
    base.spanLabel = fmtD(first.t) + '~' + fmtD(last.t) + ' (' + daily.length + '영업일)';
    return base;
  }

  var DEFS = [
    { key: 'bubbleSeoul', match: /서울아파트버블/, kind: 'bubble', unit: 'p', label: '서울 아파트 버블지수' },
    { key: 'bubbleCap', match: /수도권아파트버블/, kind: 'bubble', unit: 'p', label: '수도권 아파트 버블지수' },
    { key: 'per', match: /기대수익률|PER/, kind: 'per', unit: '%', label: '한국주식기대수익률(1/KRX100 PER)' },
    { key: 'corpBBB', match: /회사채/, kind: 'rate', unit: '%', label: '회사채(3년 BBB−)' },
    { key: 'gov3', match: /국고채/, kind: 'rate', unit: '%', label: '국고채(3년)' },
    { key: 'deposit', match: /수신금리/, kind: 'rate', unit: '%', label: '예금은행 수신금리' },
    { key: 'us10', match: /미국채/, kind: 'rate', unit: '%', label: '미국채 10년' },
    { key: 'mult', match: /통화승수/, kind: 'mult', unit: '배', label: '통화승수(M2/본원통화)' }
  ];

  function defFor(name) { var n = String(name || '').replace(/\s/g, ''); return DEFS.filter(function (d) { return d.match.test(n); })[0] || null; }

  async function load(snapshot, force) {
    if (cache && !force) return cache;
    if (loading) return loading;
    loading = (async function () {
      var data = snapshot && snapshot.data;
      var man = await getJson('pos/manifest.json');
      var S = man.series, errors = [];
      var tasks = {
        bubble: bubbleFeed(man),
        kb: kbRef(man),
        corpBBB: ecos(S.corpBBB.files),
        gov3: ecos(S.gov3.files),
        deposit: ecos(S.deposit.files),
        us10: fredLastOfMonth(S.us10.csv),
        m2: ecos(S.m2.files),
        bm: ecos(S.baseMoney.files),
        per: getJson('pos/krx100_per.json')
      };
      var names = Object.keys(tasks), got = {};
      var res = await Promise.allSettled(names.map(function (k) { return tasks[k]; }));
      res.forEach(function (r, i) {
        if (r.status === 'fulfilled') got[names[i]] = r.value;
        else errors.push(names[i] + ': ' + r.reason.message);
      });
      var rows = {};
      function build(key, feed, extra) {
        var d = DEFS.filter(function (x) { return x.key === key; })[0];
        var wb = wbSeries(data, key === 'bubbleSeoul' || key === 'bubbleCap' ? key : key);
        var m = merge(wb, feed || {}, extra);
        var r = { key: key, kind: d.kind, unit: d.unit, label: d.label, connected: !!feed && Object.keys(feed).length > 0 };
        Object.keys(m).forEach(function (k) { r[k] = m[k]; });
        r.source = extra && extra.source || '';
        rows[key] = r;
        return r;
      }
      /* 버블지수: 원본 2022.02~03 행은 잠정 입력값(공식 지수와 비율 불일치)이라 2022.01 까지만 원본 사용 */
      var bub = got.bubble ? got.bubble.series : null;
      build('bubbleSeoul', bub && bub.seoul, { wbCut: '202201', source: man.bubble.source });
      build('bubbleCap', bub && bub.capital, { wbCut: '202201', source: man.bubble.source });
      rows.bubbleGG = (function () {
        var m = merge(wbSeries(data, 'bubbleGG'), (bub && bub.gyeonggi) || {}, { wbCut: '202201' });
        m.key = 'bubbleGG'; m.kind = 'bubble'; m.unit = 'p'; m.label = '경기 아파트 버블지수'; m.connected = !!bub; return m;
      })();
      build('corpBBB', got.corpBBB, { source: S.corpBBB.source });
      build('gov3', got.gov3, { source: S.gov3.source });
      build('deposit', got.deposit, { source: S.deposit.source });
      build('us10', got.us10, { source: S.us10.source + ' · 월말값' });
      var mult = {};
      if (got.m2 && got.bm) Object.keys(got.m2).forEach(function (k) { if (isNum(got.bm[k]) && got.bm[k]) mult[k] = got.m2[k] / got.bm[k]; });
      build('mult', Object.keys(mult).length ? mult : null, { source: '재계산 M2 ÷ 본원통화 (' + S.m2.source + ' / ' + S.baseMoney.source + ')' });
      /* 자동 해석 */
      Object.keys(rows).forEach(function (k) {
        var r = rows[k];
        if (!r.points || !r.points.length) return;
        r.at = function (t) { var i = idxAt(r.points, t); return i >= 0 ? judge(r, i, rows) : null; };
        r.latest = judge(r, r.points.length - 1, rows);
      });
      rows.per = perRow(got.per, rows.gov3 && rows.gov3.latest, man);
      var stale = rows.bubbleSeoul.latest ? rows.bubbleSeoul.latest.t : null;
      var result = {
        manifest: man, rows: rows, kb: got.kb || null, errors: errors, defFor: defFor,
        bubbleStale: stale && stale < addM(thisMonth(), -4) ? stale : null,
        hasWorkbook: !!data,
        loadedAt: new Date()
      };
      cache = data ? result : null;     // 원본 이력 없이 계산된 결과는 캐시하지 않는다
      loading = null;
      return result;
    })().catch(function (e) { loading = null; throw e; });
    return loading;
  }

  global.MMPosExt = {
    load: load,
    current: function () { return cache; },
    defFor: defFor,
    fmtT: fmtT,
    fmtD: fmtD,
    _t: { merge: merge, judge: judge, ymOf: ymOf, addM: addM, idxAt: idxAt, pctRank: pctRank }
  };
})(window);
