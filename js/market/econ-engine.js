/* =========================================================
   김영익 경제지표 — 지침 기반 해석 엔진 (MMEconEngine)
   ---------------------------------------------------------
   · data/econ-guide.json : DATA_경제지표 A·B(제목) / C(출처) / D(지침)
                            + D열 붉은 글씨 구간(keys)
   · data/feeds/econ/manifest.json : C열 출처를 대체하는 실제 파이프라인
   · 각 지표의 "현재값"을 그 지표 자신의 시계열 흐름 안에서 D열 지침대로
     판정한다. 자료가 없으면 판정하지 않고 '미연결'로 남긴다(지어내지 않음).
   ========================================================= */
(function (global) {
  'use strict';

  var FEED = 'data/feeds/';
  var cache = null;
  var loading = null;

  /* ---------------- 로딩 ---------------- */
  async function getJson(url) {
    var r = await fetch(url, { cache: 'no-store' });
    if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
    return r.json();
  }
  var textCache = {};
  function getText(url) {
    if (!textCache[url]) {
      textCache[url] = fetch(url, { cache: 'no-store' }).then(function (r) {
        if (!r.ok) throw new Error(url + ' HTTP ' + r.status);
        return r.text();
      });
    }
    return textCache[url];
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function timeKey(raw, freq) {
    var s = String(raw || '').trim().replace(/^"|"$/g, '');
    if (freq === 'A') { var y = s.match(/^(\d{4})/); return y ? y[1] : null; }
    var m = s.match(/^(\d{4})-(\d{2})/);
    if (!m) return /^\d{6}$/.test(s) ? s : null;
    if (freq === 'Q') return m[1] + 'Q' + (Math.floor((Number(m[2]) - 1) / 3) + 1);
    return m[1] + m[2];
  }

  function toPoints(map) {
    return Object.keys(map).sort().map(function (k) { return { t: k, v: map[k] }; });
  }

  async function loadCsv(def) {
    var text = await getText(FEED + def.file);
    var lines = text.split(/\r?\n/).filter(function (l) { return l.trim(); });
    var head = lines[0].split(',').map(function (h) { return h.replace(/^"|"$/g, '').trim(); });
    var ti = head.indexOf('TIME_PERIOD');
    if (ti < 0) ti = head.indexOf('observation_date');
    if (ti < 0) ti = 0;
    var vi = def.col ? head.indexOf(def.col) : head.indexOf('OBS_VALUE');
    if (vi < 0) vi = 1;
    var filt = def.filter ? Object.keys(def.filter).map(function (k) { return [head.indexOf(k), def.filter[k]]; }) : [];
    var map = {};
    for (var i = 1; i < lines.length; i++) {
      var c = lines[i].split(',');
      var ok = true;
      for (var f = 0; f < filt.length; f++) { if (filt[f][0] < 0 || c[filt[f][0]] !== filt[f][1]) { ok = false; break; } }
      if (!ok) continue;
      var k = timeKey(c[ti], def.freq);
      var n = parseFloat(c[vi]);
      if (!k || !isFinite(n)) continue;
      map[k] = n * (def.scale || 1);
    }
    return toPoints(map);
  }

  async function loadEcos(def) {
    var map = {};
    var res = await Promise.allSettled(def.files.map(function (f) { return getJson(FEED + f); }));
    var okCount = 0;
    res.forEach(function (r) {
      if (r.status !== 'fulfilled') return;
      var rows = (r.value && r.value.StatisticSearch && r.value.StatisticSearch.row) || [];
      if (rows.length) okCount++;
      rows.forEach(function (x) {
        var n = parseFloat(x.DATA_VALUE);
        if (isFinite(n) && /^\d{6}$/.test(String(x.TIME))) map[x.TIME] = n * (def.scale || 1);
      });
    });
    if (!okCount) throw new Error('ECOS 파일을 읽지 못했습니다');
    return toPoints(map);
  }

  async function load(force) {
    if (cache && !force) return cache;
    if (loading) return loading;
    loading = (async function () {
      var RS = global.MMReleaseStore;
      var both = await Promise.all([
        getJson('data/econ-guide.json'),
        getJson(FEED + 'econ/manifest.json'),
        RS ? RS.load(force).catch(function (e) { return { errors: [e.message] }; }) : Promise.resolve(null)
      ]);
      var guide = both[0], man = both[1], rel = both[2];
      var ids = Object.keys(man.series);
      var res = await Promise.allSettled(ids.map(function (id) {
        var d = man.series[id];
        return d.type === 'ecos' ? loadEcos(d) : loadCsv(d);
      }));
      var S = {}, errors = [];
      res.forEach(function (r, i) {
        if (r.status === 'fulfilled' && r.value.length) S[ids[i]] = r.value;
        else errors.push(ids[i] + ': ' + (r.reason ? r.reason.message : '빈 계열'));
      });
      var results = guide.items.map(function (it) {
        var fn = ANALYZERS[it.id];
        var out;
        try { out = fn ? fn(S, man.series, rel) : naOnly(it.id, 'D열 지침에 연결할 분석기가 없습니다.'); }
        catch (e) { out = naOnly(it.id, '해석 중 오류: ' + e.message); }
        out.item = it;
        return out;
      });
      if (rel && rel.errors && rel.errors.length) errors = errors.concat(rel.errors.filter(function (x) { return !/테이블/.test(x); }));
      cache = { guide: guide, manifest: man, series: S, releases: rel, errors: errors, results: results, summary: summarize(results), loadedAt: new Date() };
      loading = null;
      return cache;
    })().catch(function (e) { loading = null; throw e; });
    return loading;
  }

  /* ---------------- 시계열 도우미 ---------------- */
  function last(p) { return p && p.length ? p[p.length - 1] : null; }
  function at(p, k) { return p && p.length > k ? p[p.length - 1 - k] : null; }
  function idx(p) { var m = {}; (p || []).forEach(function (x) { m[x.t] = x.v; }); return m; }
  function addM(k, n) {
    var y = Number(k.slice(0, 4)), m = Number(k.slice(4, 6)) - 1 + n;
    y += Math.floor(m / 12); m = ((m % 12) + 12) % 12;
    return y + pad2(m + 1);
  }
  function diffM(a, b) { return (Number(b.slice(0, 4)) - Number(a.slice(0, 4))) * 12 + (Number(b.slice(4, 6)) - Number(a.slice(4, 6))); }
  function fmtT(k) {
    k = String(k || '');
    if (/^\d{6}$/.test(k)) return k.slice(0, 4) + '.' + k.slice(4);
    if (/^\d{4}Q\d$/.test(k)) return k.slice(0, 4) + ' ' + k.slice(4);
    if (/^\d{4}$/.test(k)) return k + '년';
    return k;
  }
  function f(n, d) {
    if (n === null || n === undefined || !isFinite(n)) return '-';
    return Number(n).toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  function sg(n, d) { return (n > 0 ? '+' : n < 0 ? '−' : '±') + f(Math.abs(n), d); }
  function mean(a) { return a.length ? a.reduce(function (x, y) { return x + y; }, 0) / a.length : null; }
  function yoy(p) {
    var L = last(p); if (!L || !/^\d{6}$/.test(L.t)) return null;
    var prev = idx(p)[addM(L.t, -12)];
    return prev ? (L.v / prev - 1) * 100 : null;
  }
  function yoySeries(p) {
    var m = idx(p);
    return p.filter(function (x) { return m[addM(x.t, -12)]; })
      .map(function (x) { return { t: x.t, v: (x.v / m[addM(x.t, -12)] - 1) * 100 }; });
  }
  function streak(p) {
    var n = 0, dir = 0;
    for (var i = p.length - 1; i > 0; i--) {
      var d = p[i].v - p[i - 1].v;
      var s = d > 0 ? 1 : d < 0 ? -1 : 0;
      if (!s) break;
      if (!dir) dir = s;
      if (s !== dir) break;
      n++;
    }
    return { dir: dir, n: n };
  }
  function maxPt(p) { return p.reduce(function (a, b) { return b.v > a.v ? b : a; }, p[0]); }
  function minPt(p) { return p.reduce(function (a, b) { return b.v < a.v ? b : a; }, p[0]); }
  function join(a, b, fn) {
    var mb = idx(b);
    return (a || []).filter(function (x) { return mb[x.t] !== undefined; })
      .map(function (x) { return { t: x.t, v: fn(x.v, mb[x.t]) }; });
  }
  function pctRank(p, n) {
    var w = p.slice(-n).map(function (x) { return x.v; });
    var L = w[w.length - 1];
    var below = w.filter(function (x) { return x < L; }).length;
    return w.length > 1 ? Math.round(below / (w.length - 1) * 100) : null;
  }

  /* ---------------- 판정 결합 ---------------- */
  var SCORE = { pos: 1, neu: 0, warn: -0.5, neg: -1 };
  function combine(sigs) {
    var a = sigs.filter(function (s) { return s.status in SCORE; });
    if (!a.length) return 'na';
    var avg = mean(a.map(function (s) { return SCORE[s.status]; }));
    if (avg >= 0.5) return 'pos';
    if (avg <= -0.75) return 'neg';
    if (avg < -0.2) return 'warn';
    return 'neu';
  }

  function base(id) { return { id: id, status: 'na', headline: '', signals: [], metrics: [], charts: [], missing: [], latest: '' }; }
  function naOnly(id, reason) { var o = base(id); o.headline = '자료 미연결'; o.missing.push({ label: '전체', reason: reason }); return o; }
  function finish(o) {
    var keys = o.signals.filter(function (s) { return s.key; });
    o.status = combine(keys.length ? keys : o.signals);
    return o;
  }

  /* 차트 사양 */
  var COL = { blue: '#4d8dff', teal: '#2dd4bf', amber: '#f5b544', red: '#ff6b6b', violet: '#a78bfa', green: '#4ade80', gray: '#8b97a8' };
  function lineSpec(cid, title, list, n, ref, refLabel) {
    var keys = {};
    list.forEach(function (s) { (s.pts || []).slice(-n).forEach(function (x) { keys[x.t] = 1; }); });
    var ks = Object.keys(keys).sort().slice(-n);
    var ds = list.map(function (s) {
      var m = idx(s.pts);
      return { label: s.label, color: s.color, data: ks.map(function (k) { return m[k] === undefined ? null : +m[k].toFixed(3); }), borderWidth: s.width || 2 };
    });
    if (ref !== undefined && ref !== null) {
      ds.push({ label: refLabel || ('기준 ' + ref), color: COL.gray, data: ks.map(function () { return ref; }), borderDash: [4, 4], borderWidth: 1, isRef: true });
    }
    return { id: cid, type: 'line', title: title, labels: ks.map(fmtT), datasets: ds };
  }
  function barSpec(cid, title, pts, n, colorFn) {
    var p = pts.slice(-n);
    return {
      id: cid, type: 'bar', title: title,
      labels: p.map(function (x) { return fmtT(x.t); }),
      values: p.map(function (x) { return +x.v.toFixed(3); }),
      colors: p.map(function (x) { return colorFn ? colorFn(x) : (x.v >= 0 ? COL.teal : COL.red); })
    };
  }

  /* =========================================================
     지표별 분석기 — D열 지침 그대로
     ========================================================= */
  var ANALYZERS = {};

  /* 1. 산업활동 동향 — 핵심: 선행지수 순환변동치(저점 5~6개월·정점 5~19개월 선행), 재고율 */
  ANALYZERS.industry = function (S) {
    var o = base('industry');
    var lead = S.lead, coinc = S.coinc;
    var leadTxt = '';
    if (lead && lead.length >= 13) {
      var L = last(lead), P = at(lead, 1), st = streak(lead);
      var win = lead.slice(-24), pk = maxPt(win), tr = minPt(win);
      o.latest = L.t;
      o.metrics.push({ label: '선행지수 순환변동치', value: f(L.v, 1), sub: fmtT(L.t) + ' · 전월 ' + sg(L.v - P.v, 1) });
      if (st.dir < 0 && st.n >= 3) {
        leadTxt = '정점 통과 신호';
        o.signals.push({ key: true, status: 'neg', text: '선행지수 순환변동치가 ' + st.n + '개월 연속 하락했습니다(최근 정점 ' + fmtT(pk.t) + ' ' + f(pk.v, 1) + ' → ' + fmtT(L.t) + ' ' + f(L.v, 1) + '). 지침 "정점 대비 5~19개월 선행"을 적용하면 실제 경기 정점은 ' + fmtT(addM(pk.t, 5)) + ' ~ ' + fmtT(addM(pk.t, 19)) + ' 사이에 올 수 있습니다. 경기민감 비중을 줄이는 쪽으로 대비할 구간입니다.' });
      } else if (st.dir < 0) {
        leadTxt = st.n + '개월 하락 — 정점 확인 중';
        o.signals.push({ key: true, status: 'warn', text: '선행지수 순환변동치가 최근 정점(' + fmtT(pk.t) + ' ' + f(pk.v, 1) + ') 이후 ' + st.n + '개월 하락했습니다(' + fmtT(L.t) + ' ' + f(L.v, 1) + '). 아직 3개월 연속 하락이 아니어서 정점 통과로 확정하지 않습니다. 하락이 이어지면 지침상 경기 정점은 ' + fmtT(addM(pk.t, 5)) + ' ~ ' + fmtT(addM(pk.t, 19)) + ' 구간이 됩니다.' });
      } else if (st.dir > 0 && st.n >= 3) {
        leadTxt = '저점 통과 신호';
        o.signals.push({ key: true, status: 'pos', text: '선행지수 순환변동치가 저점(' + fmtT(tr.t) + ' ' + f(tr.v, 1) + ') 이후 ' + st.n + '개월 연속 상승했습니다. 지침 "저점 대비 5~6개월 선행"을 적용하면 실제 경기 저점은 ' + fmtT(addM(tr.t, 5)) + ' ~ ' + fmtT(addM(tr.t, 6)) + ' 무렵입니다. 경기민감주를 미리 담는 쪽에 무게를 둘 수 있습니다.' });
      } else if (st.dir > 0) {
        leadTxt = '반등 초기';
        o.signals.push({ key: true, status: 'neu', text: '선행지수 순환변동치가 ' + st.n + '개월 상승했습니다(' + f(L.v, 1) + '). 3개월 이상 이어지는지 확인한 뒤 지침(저점 대비 5~6개월 선행)을 적용합니다.' });
      } else {
        leadTxt = '보합';
        o.signals.push({ key: true, status: 'neu', text: '선행지수 순환변동치가 전월과 같습니다(' + f(L.v, 1) + '). 방향이 정해질 때까지 판단을 미룹니다.' });
      }
    } else {
      o.missing.push({ label: '선행지수 순환변동치', reason: '계열을 읽지 못했습니다.' });
    }

    var ratio = join(S.inv, S.shp, function (a, b) { return a / b * 100; });
    if (ratio.length >= 13) {
      var R = last(ratio), R3 = at(ratio, 3);
      var avg12 = mean(ratio.slice(-13, -1).map(function (x) { return x.v; }));
      var d3 = R.v - R3.v;
      var invY = yoy(S.inv), shpY = yoy(S.shp);
      o.metrics.push({ label: '재고/출하 지수비', value: f(R.v, 1), sub: fmtT(R.t) + ' · 직전 12개월 평균 ' + f(avg12, 1) });
      var cyc = (invY !== null && shpY !== null)
        ? ' 전년 대비 출하 ' + sg(shpY, 1) + '%, 재고 ' + sg(invY, 1) + '%로 ' + (shpY > invY ? '출하가 재고보다 빨리 늘어 재고가 소진되는 중입니다.' : '재고가 출하보다 빨리 늘고 있습니다.')
        : '';
      var stI, msg;
      if (R.v > avg12 + 1.5 && d3 > 0) { stI = 'neg'; msg = '재고율이 오르고 있습니다: 팔리는 것보다 재고가 쌓여 경기가 둔화되는 신호입니다.'; }
      else if (R.v < avg12 - 1.5 && d3 < 0) { stI = 'pos'; msg = '재고율이 내려가고 있습니다: 재고가 소진되어 생산을 늘릴 여지가 생기는 신호입니다.'; }
      else { stI = 'neu'; msg = '재고율이 평균 범위 안에 있습니다(3개월 전 대비 ' + sg(d3, 1) + 'p). 뚜렷한 재고 부담이나 소진 신호는 없습니다.'; }
      o.signals.push({ key: true, status: stI, text: '재고율(재고÷출하, 광공업·계절조정) ' + f(R.v, 1) + ' — 직전 12개월 평균 ' + f(avg12, 1) + '. ' + msg + cyc });
    } else {
      o.missing.push({ label: '재고율', reason: '재고·출하 지수를 읽지 못했습니다.' });
    }

    if (coinc && coinc.length > 2) {
      var C = last(coinc);
      o.signals.push({ key: false, status: 'neu', text: '동행지수 순환변동치 ' + f(C.v, 1) + '(' + fmtT(C.t) + ', 전월 ' + sg(C.v - at(coinc, 1).v, 1) + '). 지침상 "new normal 시대엔 활용하기 어려움"이라 판정에는 넣지 않고 참고만 합니다.' });
    }
    o.missing.push({ label: '산업생산·설비가동률·내구재주문·산업재 가격지수', reason: '이번 파이프라인에는 연결하지 않았습니다(판정에서 제외).' });

    o.charts.push(lineSpec('eg-industry-1', '선행·동행 순환변동치 (최근 5년)', [
      { label: '선행지수 순환변동치', pts: lead, color: COL.blue },
      { label: '동행지수 순환변동치', pts: coinc, color: COL.gray, width: 1.5 }
    ], 60, 100, '100'));
    if (ratio.length) o.charts.push(lineSpec('eg-industry-2', '재고율(재고÷출하×100)', [{ label: '재고율', pts: ratio, color: COL.amber }], 60));
    o.headline = '선행지수 ' + (leadTxt || '자료 없음') + (ratio.length ? ' · 재고율 ' + f(last(ratio).v, 1) : '');
    return finish(o);
  };

  /* 2. 수출입 — 핵심: 품목별·일별 수출, OECD 선행지수(100 기준), 아시아 5개국 */
  function cliPhase(p) {
    var L = last(p), P = at(p, 1);
    var up = L.v > P.v, above = L.v >= 100;
    if (above && up) return { name: '확장', status: 'pos' };
    if (above && !up) return { name: '하강(둔화)', status: 'warn' };
    if (!above && !up) return { name: '수축', status: 'neg' };
    return { name: '회복', status: 'pos' };
  }
  ANALYZERS.trade = function (S) {
    var o = base('trade');
    var cc = [['cliKOR', '한국', COL.blue], ['cliCHN', '중국', COL.red], ['cliJPN', '일본', COL.violet], ['cliIND', '인도', COL.green], ['cliIDN', '인도네시아', COL.amber]];
    var kor = S.cliKOR, korPh = null, asiaPh = null;
    if (kor && kor.length > 2) {
      var L = last(kor); korPh = cliPhase(kor);
      o.latest = L.t;
      o.metrics.push({ label: 'OECD 선행지수(한국)', value: f(L.v, 2), sub: fmtT(L.t) + ' · ' + korPh.name });
      o.signals.push({ key: true, status: korPh.status, text: 'OECD 선행지수(한국) ' + f(L.v, 2) + '(' + fmtT(L.t) + ')는 100 ' + (L.v >= 100 ? '위' : '아래') + '에서 전월 대비 ' + (L.v > at(kor, 1).v ? '상승' : '하락') + ' → "' + korPh.name + '" 국면입니다. 지침(발표 2개월 지연, 6~9개월 선행)을 적용하면 ' + fmtT(addM(L.t, 6)) + ' ~ ' + fmtT(addM(L.t, 9)) + '의 한국 경기는 ' + korPh.name + ' 흐름으로 봅니다.' });
    }
    var have = cc.filter(function (c) { return S[c[0]] && S[c[0]].length > 2; });
    if (have.length >= 3) {
      var cnt = {};
      var parts = have.map(function (c) { var ph = cliPhase(S[c[0]]); cnt[ph.name] = (cnt[ph.name] || 0) + 1; return c[1] + ' ' + f(last(S[c[0]]).v, 1) + '(' + ph.name + ')'; });
      var avgPts = [];
      var ks = S[have[0][0]].map(function (x) { return x.t; });
      var ms = have.map(function (c) { return idx(S[c[0]]); });
      ks.forEach(function (k) { var vs = ms.map(function (m) { return m[k]; }); if (vs.every(function (v) { return v !== undefined; })) avgPts.push({ t: k, v: mean(vs) }); });
      var aPh = cliPhase(avgPts);
      asiaPh = aPh;
      o.metrics.push({ label: '아시아 5개국 평균', value: f(last(avgPts).v, 2), sub: aPh.name });
      o.signals.push({ key: true, status: aPh.status, text: '아시아 5개국(중·일·한·인도·인니): ' + parts.join(', ') + '. 평균 ' + f(last(avgPts).v, 2) + '로 "' + aPh.name + '" 국면이어서 아시아 경기 흐름은 ' + (aPh.status === 'pos' ? '수출에 우호적입니다.' : aPh.status === 'warn' ? '둔화 쪽입니다.' : '수축 쪽이라 수출 수요에 부담입니다.') });
      o.charts.push(lineSpec('eg-trade-1', 'OECD 선행지수 — 아시아 5개국 (최근 3년)', have.map(function (c) { return { label: c[1], pts: S[c[0]], color: c[2], width: c[0] === 'cliKOR' ? 2.6 : 1.6 }; }), 36, 100, '100 (장기추세)'));
    }
    var ex = S.exports, im = S.imports;
    if (ex && ex.length > 15) {
      var ey = yoySeries(ex);
      var E = last(ex), y1 = last(ey).v, y3 = mean(ey.slice(-3).map(function (x) { return x.v; }));
      var bal = im ? join(ex, im, function (a, b) { return a - b; }) : [];
      o.metrics.push({ label: '수출(계절조정, 월)', value: f(E.v, 0) + '억$', sub: fmtT(E.t) + ' · 전년비 ' + sg(y1, 1) + '%' });
      var stE = y3 > 5 ? 'pos' : y3 < -5 ? 'neg' : 'neu';
      o.signals.push({ key: false, status: stE, text: '총수출 ' + f(E.v, 0) + '억 달러(' + fmtT(E.t) + ', 계절조정) — 전년 대비 ' + sg(y1, 1) + '%, 최근 3개월 평균 ' + sg(y3, 1) + '%.' + (bal.length ? ' 무역수지 ' + sg(last(bal).v, 0) + '억 달러.' : '') + ' 품목별 내역은 연결되지 않아 총량으로만 판단합니다.' });
      o.charts.push(lineSpec('eg-trade-2', '수출·수입 (억 달러, 계절조정)', [
        { label: '수출', pts: ex, color: COL.teal }, { label: '수입', pts: im, color: COL.gray, width: 1.5 }
      ], 36));
    }
    o.missing.push({ label: '품목별 수출동향 (핵심)', reason: '산업통상부 보도자료(PDF)로만 공개되어 기계로 받을 공개 API가 없습니다.' });
    o.missing.push({ label: '일별(10일) 수출동향 → KOSPI 예측 (핵심)', reason: '관세청 공개 API는 인증키가 필요해 이 정적 사이트에서는 연결하지 않았습니다.' });
    o.headline = '한국 CLI ' + (korPh ? korPh.name : '-') + (asiaPh ? ' · 아시아 평균 ' + asiaPh.name : '');
    return finish(o);
  };

  /* 3. 재정 — 붉은 글씨 없음: 국가채무, 통합재정수지 */
  ANALYZERS.fiscal = function (S) {
    var o = base('fiscal');
    var cy = new Date().getFullYear();
    var debt = S.debt, bal = S.balance;
    if (debt && debt.length > 5) {
      var act = debt.filter(function (x) { return Number(x.t) < cy; });
      var A = last(act), A5 = idx(debt)[String(Number(A.t) - 5)];
      var proj = debt.filter(function (x) { return Number(x.t) >= cy; });
      o.latest = A.t;
      o.metrics.push({ label: '일반정부 부채/GDP', value: f(A.v, 1) + '%', sub: fmtT(A.t) + (A5 ? ' · 5년 ' + sg(A.v - A5, 1) + 'p' : '') });
      var bA = bal ? last(bal.filter(function (x) { return Number(x.t) < cy; })) : null;
      if (bA) o.metrics.push({ label: '일반정부 재정수지/GDP', value: sg(bA.v, 1) + '%', sub: fmtT(bA.t) });
      var rising = A5 !== undefined && A.v - A5 > 5;
      var stD = rising && bA && bA.v < 0 ? 'warn' : 'neu';
      o.signals.push({ key: false, status: stD, text: '일반정부 부채는 GDP 대비 ' + f(A.v, 1) + '%(' + fmtT(A.t) + ')' + (A5 !== undefined ? ', 5년 동안 ' + sg(A.v - A5, 1) + 'p 변했습니다' : '') + '. ' + (proj.length ? 'OECD 전망: ' + proj.map(function (x) { return x.t + '년 ' + f(x.v, 1) + '%'; }).join(', ') + '. ' : '') + (stD === 'warn' ? '부채가 빠르게 늘고 재정이 적자라 재정 여력이 줄어드는 쪽입니다.' : '부채 증가 속도가 빠르지 않아 재정 부담 신호는 크지 않습니다.') });
      if (bA) {
        var bP = bal.filter(function (x) { return Number(x.t) >= cy; });
        o.signals.push({ key: false, status: bA.v < -3 ? 'warn' : 'neu', text: '일반정부 재정수지 ' + sg(bA.v, 1) + '%(' + fmtT(bA.t) + ')' + (bP.length ? ', 전망 ' + bP.map(function (x) { return x.t + '년 ' + sg(x.v, 1) + '%'; }).join(', ') : '') + '. (OECD 기준 일반정부 수지로, 기재부 통합재정수지와 정의가 다릅니다.)' });
      }
      o.charts.push(lineSpec('eg-fiscal-1', '일반정부 부채 (GDP 대비 %, ' + cy + '년~ OECD 전망 포함)', [{ label: '부채/GDP', pts: debt.filter(function (x) { return Number(x.t) >= 2008; }), color: COL.violet }], 30));
      if (bal) o.charts.push(barSpec('eg-fiscal-2', '일반정부 재정수지 (GDP 대비 %, ' + cy + '년~ 전망)', bal.filter(function (x) { return Number(x.t) >= 2008; }), 30, function (x) { return Number(x.t) >= cy ? '#8b97a8' : (x.v >= 0 ? COL.teal : COL.red); }));
    } else {
      o.missing.push({ label: '국가채무', reason: 'OECD 재정 계열을 읽지 못했습니다.' });
    }
    o.missing.push({ label: '베트남·브라질 등 주요 투자국 국가채무', reason: '이번 파이프라인에는 한국만 연결했습니다.' });
    o.missing.push({ label: '통합재정수지(기재부 월간 재정동향)', reason: '기재부 원 출처(mosf.go.kr)는 이 환경에서 접속되지 않았습니다. OECD 일반정부 수지로 대신했습니다.' });
    o.headline = debt && debt.length ? '부채/GDP ' + f(last(debt.filter(function (x) { return Number(x.t) < cy; })).v, 1) + '%' : '자료 미연결';
    return finish(o);
  };

  /* 4. 고용 — 핵심: 산업별·종사별 취업자, 실업률·고용률·취업자수 증감 흐름 */
  ANALYZERS.employment = function (S) {
    var o = base('employment');
    var un = S.unemp, em = S.employed;
    var stU = null, stE = null;
    if (un && un.length > 13) {
      var U = last(un), avg = mean(un.slice(-13, -1).map(function (x) { return x.v; })), U3 = at(un, 3);
      o.latest = U.t;
      o.metrics.push({ label: '실업률', value: f(U.v, 1) + '%', sub: fmtT(U.t) + ' · 12개월 평균 ' + f(avg, 1) + '%' });
      stU = (U.v - U3.v >= 0.3) ? 'neg' : (U.v <= avg ? 'pos' : 'neu');
      o.signals.push({ key: true, status: stU, text: '실업률 ' + f(U.v, 1) + '%(' + fmtT(U.t) + ') — 직전 12개월 평균 ' + f(avg, 1) + '%, 3개월 전 대비 ' + sg(U.v - U3.v, 1) + 'p. ' + (stU === 'neg' ? '실업률이 빠르게 오르고 있어 고용이 나빠지는 흐름입니다.' : stU === 'pos' ? '평균보다 낮거나 같아 고용 흐름이 양호합니다.' : '평균보다 조금 높지만 급등은 아닙니다.') });
    }
    if (em && em.length > 13) {
      var E = last(em), Ey = idx(em)[addM(E.t, -12)], E3 = at(em, 3);
      var dy = Ey ? E.v - Ey : null, d3 = E.v - E3.v;
      o.metrics.push({ label: '취업자 수(계절조정)', value: f(E.v, 0) + '만명', sub: fmtT(E.t) + (dy !== null ? ' · 전년비 ' + sg(dy, 1) + '만' : '') });
      stE = dy === null ? 'neu' : dy > 0 && d3 >= 0 ? 'pos' : dy < 0 ? 'neg' : 'neu';
      o.signals.push({ key: true, status: stE, text: '취업자 수 ' + f(E.v, 0) + '만 명(' + fmtT(E.t) + ') — 전년 대비 ' + (dy !== null ? sg(dy, 1) + '만 명' : '-') + ', 최근 3개월 ' + sg(d3, 1) + '만 명. ' + (stE === 'pos' ? '취업자 증가 흐름이 이어지고 있습니다.' : stE === 'neg' ? '취업자가 1년 전보다 줄었습니다.' : '증감이 엇갈립니다.') });
      var dyS = em.filter(function (x) { return idx(em)[addM(x.t, -12)] !== undefined; }).map(function (x) { return { t: x.t, v: x.v - idx(em)[addM(x.t, -12)] }; });
      o.charts.push(barSpec('eg-employment-2', '취업자 수 전년동월 대비 증감 (만 명)', dyS, 24));
    }
    if (un) o.charts.unshift(lineSpec('eg-employment-1', '실업률 (%, 계절조정, 최근 5년)', [{ label: '실업률', pts: un, color: COL.amber }], 60));
    o.missing.push({ label: '산업별·종사상지위별 취업자 (핵심) → 유망 업종·유망 동네', reason: '국가데이터처 KOSIS 인증키가 필요해 연결하지 않았습니다. 이 지침은 화면에서 판정하지 않습니다.' });
    o.missing.push({ label: '고용률', reason: '확보한 대체 계열이 국내 공식 고용률과 정의가 달라(약 6p 차이) 넣지 않았습니다.' });
    o.headline = (un ? '실업률 ' + f(last(un).v, 1) + '%' : '') + (em && em.length > 13 && idx(em)[addM(last(em).t, -12)] ? ' · 취업자 전년비 ' + sg(last(em).v - idx(em)[addM(last(em).t, -12)], 1) + '만' : '');
    return finish(o);
  };

  /* 5. 물가 — 핵심: 구매력과 물가는 반비례 */
  ANALYZERS.prices = function (S) {
    var o = base('prices');
    var c = S.cpiYoY;
    if (c && c.length > 13) {
      var L = last(c), P = at(c, 1), st = streak(c);
      var run2 = 0; for (var i = c.length - 1; i >= 0 && c[i].v > 2; i--) run2++;
      o.latest = L.t;
      o.metrics.push({ label: '소비자물가 상승률', value: f(L.v, 2) + '%', sub: fmtT(L.t) + ' · 전월 ' + sg(L.v - P.v, 2) + 'p' });
      var stK, msg;
      if (L.v > 3 && st.dir > 0) { stK = 'neg'; msg = '물가가 높고 오름세라 가계 구매력이 떨어지고 있습니다. 소비재 판매가 둔화될 수 있습니다.'; }
      else if (L.v > 3) { stK = 'warn'; msg = '물가는 내려오는 중이지만 아직 높아 구매력 부담이 남아 있습니다.'; }
      else if (L.v >= 2 && st.dir > 0 && st.n >= 2) { stK = 'warn'; msg = '물가 오름세가 다시 붙고 있습니다. 구매력이 약해지면 소비재 수요가 줄 수 있습니다.'; }
      else if (L.v >= 1) { stK = 'pos'; msg = '물가가 안정 범위에 있어 구매력 부담이 크지 않습니다. 소비재 수요에는 우호적입니다.'; }
      else { stK = 'warn'; msg = '물가 상승률이 매우 낮습니다. 수요가 약한(디플레이션 쪽) 신호일 수 있습니다.'; }
      o.signals.push({ key: true, status: stK, text: '소비자물가 상승률 ' + f(L.v, 2) + '%(' + fmtT(L.t) + ', 전년동월비). 지침 "구매력과 물가는 반비례"를 적용하면, ' + msg });
      var persist = st.n >= 6;
      o.signals.push({ key: false, status: persist ? 'warn' : 'neu', text: '상승률이 ' + st.n + '개월 연속 ' + (st.dir > 0 ? '높아졌습니다' : st.dir < 0 ? '낮아졌습니다' : '같았습니다') + (run2 ? ' (2% 초과 ' + run2 + '개월째)' : '') + '. 지침 "인플레이션이든 디플레이션이든 한 방향으로 지속되는 것은 부정적" → ' + (persist ? '한 방향 지속이 6개월 이상이어서 주의합니다.' : '한 방향으로 오래 이어지는 흐름은 아닙니다.') });
      o.charts.push(lineSpec('eg-prices-1', '소비자물가 상승률 (전년동월비 %, 최근 5년)', [{ label: 'CPI 상승률', pts: c, color: COL.red }], 60, 2, '물가안정목표 2%'));
      o.headline = 'CPI ' + f(L.v, 2) + '% · ' + (st.dir < 0 ? '둔화' : st.dir > 0 ? '상승' : '보합') + ' ' + st.n + '개월';
    } else {
      o.missing.push({ label: '소비자물가', reason: '계열을 읽지 못했습니다.' });
    }
    o.missing.push({ label: '근원물가지수', reason: 'OECD 근원(식료품·에너지 제외) 계열을 받지 못해 연결하지 않았습니다.' });
    return finish(o);
  };

  /* 6. 금리 — 핵심: 장단기 금리차 모니터링(미국·중국·한국) */
  function spreadSignal(name, p) {
    var L = last(p), L6 = at(p, 6);
    var lastInv = null;
    for (var i = p.length - 1; i >= Math.max(0, p.length - 24); i--) { if (p[i].v < 0) { lastInv = p[i]; break; } }
    if (L.v < 0) return { status: 'neg', short: '역전', text: name + ' 장단기 금리차 ' + sg(L.v, 2) + '%p(' + fmtT(L.t) + ') — 역전 상태입니다. 장단기 금리 역전은 경기 침체에 앞서 나타나는 대표 신호라 경계합니다.' };
    if (lastInv) { var m = diffM(lastInv.t, L.t); return { status: 'warn', short: '역전 해소 ' + m + '개월', text: name + ' 장단기 금리차 ' + sg(L.v, 2) + '%p(' + fmtT(L.t) + ') — ' + fmtT(lastInv.t) + '까지 역전됐다가 ' + m + '개월 전 풀렸습니다. 역전이 풀린 직후에 경기 둔화가 나타나는 경우가 많아 주의 구간으로 봅니다.' }; }
    var widen = L6 ? L.v - L6.v : 0;
    if (widen >= 0) return { status: 'pos', short: '정상·확대', text: name + ' 장단기 금리차 ' + sg(L.v, 2) + '%p(' + fmtT(L.t) + ') — 정상(장기>단기)이고 6개월 전보다 ' + sg(widen, 2) + '%p 벌어졌습니다. 경기 기대가 유지되는 모양입니다.' };
    return { status: 'neu', short: '정상·축소', text: name + ' 장단기 금리차 ' + sg(L.v, 2) + '%p(' + fmtT(L.t) + ') — 정상이지만 6개월 전보다 ' + sg(widen, 2) + '%p 좁아졌습니다. 역전에 가까워지는지 지켜봅니다.' };
  }
  ANALYZERS.rates = function (S) {
    var o = base('rates');
    var kr = join(S.kr10, S.kr3m, function (a, b) { return a - b; });
    var us = join(S.us10, S.us2, function (a, b) { return a - b; });
    var heads = [];
    if (kr.length > 12) { var k = spreadSignal('한국(국채10년−CD3개월)', kr); o.signals.push({ key: true, status: k.status, text: k.text }); o.metrics.push({ label: '한국 장단기차', value: sg(last(kr).v, 2) + '%p', sub: fmtT(last(kr).t) + ' · ' + k.short }); heads.push('한국 ' + k.short); o.latest = last(kr).t; }
    if (us.length > 12) { var u = spreadSignal('미국(국채10년−2년)', us); o.signals.push({ key: true, status: u.status, text: u.text }); o.metrics.push({ label: '미국 장단기차', value: sg(last(us).v, 2) + '%p', sub: fmtT(last(us).t) + ' · ' + u.short }); heads.push('미국 ' + u.short); }
    if (kr.length || us.length) o.charts.push(lineSpec('eg-rates-1', '장단기 금리차 (%p, 최근 5년)', [{ label: '한국 10년−3개월', pts: kr, color: COL.blue }, { label: '미국 10년−2년', pts: us, color: COL.violet }], 60, 0, '0 (역전 경계)'));
    var br = S.baseRate;
    if (br && br.length > 12) {
      var B = last(br), B12 = at(br, 12), lastChg = null;
      for (var i = br.length - 1; i > 0; i--) { if (br[i].v !== br[i - 1].v) { lastChg = br[i]; break; } }
      var d = B.v - B12.v;
      var stB = d < 0 ? 'pos' : d > 0 ? 'warn' : 'neu';
      o.metrics.push({ label: '한국은행 기준금리', value: f(B.v, 2) + '%', sub: fmtT(B.t) + ' · 1년 ' + sg(d, 2) + '%p' });
      o.signals.push({ key: false, status: stB, text: '기준금리 ' + f(B.v, 2) + '%(' + fmtT(B.t) + '), 1년 동안 ' + sg(d, 2) + '%p' + (lastChg ? ' · 마지막 변경 ' + fmtT(lastChg.t) : '') + '. 지침(코스톨라니의 달걀: 돈이 쌀 때 씨를 뿌리고, 비싸지면 거둬들인다) → ' + (d < 0 ? '금리가 내려 돈이 싸지는 국면이라 씨를 뿌리는(분할 매수) 쪽입니다.' : d > 0 ? '금리가 올라 돈이 비싸지는 국면이라 거둬들이는(비중 축소) 쪽입니다.' : '금리가 1년째 같아 방향 전환을 기다리는 국면입니다.') });
      o.charts.push(lineSpec('eg-rates-2', '기준금리 · 국채10년 (%)', [{ label: '기준금리', pts: br, color: COL.teal }, { label: '국채10년', pts: S.kr10, color: COL.gray, width: 1.5 }], 48));
    }
    o.missing.push({ label: '중국 장단기 금리차 (핵심)', reason: '원 출처(chinabond)는 웹 화면뿐이고, 확보한 대체 계열(FRED)은 2025.06에서 멈춰 현재값 기준에 못 미칩니다.' });
    o.headline = heads.join(' · ') || '자료 미연결';
    return finish(o);
  };

  /* ---------------- 보도자료 기반 공통 ---------------- */
  function isNum(x) { return x !== null && x !== undefined && isFinite(x); }
  function pipeState(o, R) {
    if (R && R.status === 'late' && R.next) {
      o.missing.push({ label: '최신 보도자료 미반영', reason: R.next.label + ' 보도자료 예정일(' + R.next.due + ')이 ' + R.due.days + '일 지났습니다. 카드 아래 "보도자료 올리기"로 반영해 주세요. 지금 판정은 ' + R.title + ' 기준입니다.' });
    }
  }
  var SECT = { 'sector.hh': '가계', 'sector.corp': '기업', 'sector.gov': '정부', 'sector.row': '국외', 'sector.domestic': '국내', 'sector.fin': '금융법인' };

  /* 7. 자금순환 — 핵심: "어느 주체"가 잉여·부족인지 파악해 "투자에 참고" */
  ANALYZERS.flow = function (S, M, rel) {
    var o = base('flow');
    o.pipeline = 'bok_flow';
    var R = rel && rel.bok_flow;
    if (!R || !R.q || R.q.quarters.length < 2) {
      o.headline = '자료 미연결';
      o.missing.push({ label: '자금순환', reason: (rel && rel.errors && rel.errors.length) ? rel.errors.join(' / ') : '보도자료 숫자를 읽지 못했습니다.' });
      return o;
    }
    pipeState(o, R);
    var Q = R.q, qs = Q.quarters, i = qs.length - 1, qt = qs[i];
    function v(g, k, j) { var a = Q[g] && Q[g][k]; var x = a ? a[j === undefined ? i : j] : null; return isNum(x) ? x : null; }
    function prevAvg(g, k, n) { var a = (Q[g] && Q[g][k]) || []; var s = a.slice(Math.max(0, i - n), i).filter(isNum); return s.length ? mean(s) : null; }
    function s1(x) { return x === null ? '-' : sg(x, 1); }
    var yi = qs.indexOf((Number(qt.slice(0, 4)) - 1) + qt.slice(4));
    var NM = { hh: '가계', corp: '기업', gov: '정부', row: '국외' };
    o.latest = qt;
    ['hh', 'corp', 'gov', 'row'].forEach(function (k) {
      var x = v('sector', k), p = v('sector', k, i - 1), y = yi >= 0 ? v('sector', k, yi) : null;
      if (x === null) return;
      o.metrics.push({ label: NM[k] + (k === 'row' ? ' 부문' : '') + (x >= 0 ? ' 잉여' : ' 부족'), value: sg(x, 1) + '조', sub: fmtT(qt) + ' · 전분기 ' + s1(p) + (y === null ? '' : ' · 전년동기 ' + s1(y)) });
    });

    /* ① 어느 주체 (핵심) */
    var hh = v('sector', 'hh'), corp = v('sector', 'corp'), gov = v('sector', 'gov'), row = v('sector', 'row');
    var corpAvg = prevAvg('sector', 'corp', 4);
    var plus = [], minus = [];
    [['hh', hh], ['corp', corp], ['gov', gov]].forEach(function (x) { if (x[1] !== null) (x[1] >= 0 ? plus : minus).push(NM[x[0]] + ' ' + sg(x[1], 1) + '조'); });
    var stA, msgA;
    if (hh !== null && hh < 0) { stA = 'neg'; msgA = '가계가 자금 부족으로 돌아섰습니다. 쓰는 돈이 버는 돈보다 많아 소비 여력과 부채 부담이 나빠지는 신호입니다.'; }
    else if (corp !== null && corp > 0) { stA = 'warn'; msgA = '보통 기업은 가계의 남는 돈을 빌려 투자하는 "부족 주체"인데, 이번에는 기업도 ' + sg(corp, 1) + '조 원 잉여입니다. 빌린 돈보다 예치금·상거래신용 등으로 굴린 돈이 더 많다는 뜻이라, 기업이 외부자금을 끌어다 설비투자를 늘리는 확장 국면으로 보기는 어렵습니다(설비투자·산업생산 지표와 함께 확인).'; }
    else if (corp !== null && corpAvg !== null && corp < corpAvg - 5) { stA = 'pos'; msgA = '기업의 자금 부족(' + sg(corp, 1) + '조)이 최근 4분기 평균(' + sg(corpAvg, 1) + '조)보다 커졌습니다. 투자를 위해 외부자금을 더 쓰고 있다는 뜻으로 투자 확장 신호입니다.'; }
    else { stA = 'neu'; msgA = '가계 잉여·기업 부족의 정상 구조가 유지되고, 기업의 자금 수요도 평소 범위입니다.'; }
    o.signals.push({ key: true, status: stA, text: '[어느 주체] ' + fmtT(qt) + ' 자금 잉여: ' + (plus.join(', ') || '없음') + ' / 자금 부족: ' + (minus.join(', ') || '없음') + '. ' + msgA + (row !== null ? ' 국외 부문 ' + sg(row, 1) + '조는 우리나라가 그만큼 해외에 자금을 공급(대외 순자산 증가)했다는 뜻입니다.' : '') });

    /* ② 가계 자금의 행선지 (핵심: 투자에 참고) */
    var eq = v('hh', 'equity'), eqAvg = prevAvg('hh', 'equity', 4), dep = v('hh', 'deposit');
    if (eq !== null) {
      var stB, msgB;
      if (eq > 0 && eqAvg !== null && eq > Math.max(eqAvg * 1.5, eqAvg + 10)) {
        stB = 'pos';
        msgB = '최근 4분기 평균(' + f(eqAvg, 1) + '조)을 크게 웃돌았습니다' + (dep !== null && dep < 0
          ? '. 반면 금융기관 예치금은 ' + sg(dep, 1) + '조 원 빠졌습니다. 예금에서 주식·펀드로 옮겨 가는 흐름(머니무브)이라 증시 수급에는 우호적입니다.'
          : '. 가계 자금이 주식·펀드로 몰리고 있어 증시 수급에는 우호적입니다.') + ' 다만 개인 쏠림이 클수록 과열 여부(신용융자·밸류에이션)를 함께 봐야 합니다.';
      } else if (eq < 0) { stB = 'warn'; msgB = '가계가 주식·펀드를 순처분했습니다. 개인 자금이 증시에서 빠지는 흐름입니다.'; }
      else { stB = 'neu'; msgB = '최근 4분기 평균(' + (eqAvg === null ? '-' : f(eqAvg, 1)) + '조) 범위로, 가계 자금 배분에 뚜렷한 쏠림은 없습니다.'; }
      var A = R.annual && R.annual.hh && R.annual.hh.equity;
      var ann = A && A.length > 1 ? ' (연간: ' + R.annual.period + '년 ' + sg(A[A.length - 1], 1) + '조, 전년 ' + sg(A[A.length - 2], 1) + '조)' : '';
      o.signals.push({ key: true, status: stB, text: '[투자에 참고 ① 가계 자금의 행선지] 가계는 지분증권·투자펀드에 ' + sg(eq, 1) + '조 원을 운용했습니다' + ann + '. ' + msgB });
    }

    /* ③ 외국인 수급 (핵심: 투자에 참고) */
    var fe = v('row', 'equity'), feP = v('row', 'equity', i - 1), ra = v('row', 'stockAbroad');
    if (fe !== null) {
      var cross = (fe < 0 && eq !== null && eq > 0) ? ' 가계는 사고 외국인은 파는 손바뀜 구도입니다. 외국인 매도가 이어지면 지수 상승 탄력이 제한될 수 있습니다.'
        : (fe > 0 ? ' 외국인 자금이 국내 주식으로 들어와 수급에 우호적입니다.' : '');
      o.signals.push({ key: true, status: fe < 0 ? 'warn' : 'pos', text: '[투자에 참고 ② 외국인 수급] 비거주자는 국내 지분증권·투자펀드를 ' + sg(fe, 1) + '조 원 ' + (fe < 0 ? '순처분' : '순취득') + '했습니다(전분기 ' + s1(feP) + '조).' + cross + (ra !== null ? ' 같은 기간 거주자의 해외주식 매입은 ' + sg(ra, 1) + '조 원입니다.' : '') });
    }

    /* 참고: 가계 차입 · 기업 조달 방식 · 정부 · 잔액 */
    var br = v('hh', 'borrow'), brAvg = prevAvg('hh', 'borrow', 4);
    if (br !== null) {
      var hot = brAvg !== null && br > Math.max(brAvg * 1.3, brAvg + 5);
      o.signals.push({ key: false, status: hot ? 'warn' : 'neu', text: '가계 금융기관 차입 ' + sg(br, 1) + '조 원(예금취급기관 ' + s1(v('hh', 'borrowBank')) + ', 기타금융기관 ' + s1(v('hh', 'borrowNonbank')) + ')' + (brAvg !== null ? ', 최근 4분기 평균 ' + f(brAvg, 1) + '조' : '') + '. ' + (hot ? '차입이 평소보다 빠르게 늘고 있습니다. 주식 순취득 확대와 함께 보면 빚을 낸 투자(레버리지)가 늘었는지 점검할 구간입니다.' : '차입 증가 속도는 평소 범위입니다.') });
    }
    var cr = v('corp', 'raise'), cb = v('corp', 'borrow'), cd = v('corp', 'direct');
    if (cr !== null) {
      o.signals.push({ key: false, status: 'neu', text: '기업 자금조달 ' + sg(cr, 1) + '조 원: 금융기관 차입 ' + s1(cb) + ', 직접금융 ' + s1(cd) + '(채권 ' + s1(v('corp', 'bondIssue')) + ' · 주식 ' + s1(v('corp', 'stockIssue')) + '). ' + (cd !== null && cb !== null && cd > cb ? '은행 대출보다 채권·주식 발행이 많아 자본시장 조달 여건이 양호한 편입니다.' : '조달은 금융기관 차입 중심입니다.') });
    }
    if (gov !== null) {
      var gp = v('sector', 'gov', i - 1), gb = v('gov', 'govBond');
      o.signals.push({ key: false, status: 'neu', text: '일반정부 ' + (gov >= 0 ? '순자금운용' : '순자금조달') + ' ' + sg(gov, 1) + '조 원(전분기 ' + s1(gp) + ')' + (gb !== null ? ', 국채 발행 ' + sg(gb, 1) + '조' : '') + '. ' + (gov >= 0 && gp !== null && gp < 0 ? '정부가 자금 부족에서 잉여로 바뀌어 국채 공급 부담이 줄어든 분기입니다.' : gov < 0 ? '정부가 국채 등으로 자금을 끌어 쓰는 쪽입니다.' : '정부 자금 사정에 큰 변화는 없습니다.') });
    }
    var hr = v('bal', 'hhRatio'), hrP = v('bal', 'hhRatio', i - 1), tn = v('bal', 'totNet');
    if (hr !== null) {
      o.signals.push({ key: false, status: 'neu', text: '분기말 가계 금융자산/금융부채 배율 ' + f(hr, 2) + '배(전분기 ' + (hrP === null ? '-' : f(hrP, 2)) + '배)' + (tn !== null ? ', 국내 비금융부문 순금융자산 ' + f(tn, 1) + '조 원' : '') + '. ' + (hrP !== null && hr > hrP ? '자산 가격 상승 등으로 가계 재무 여력이 좋아졌습니다.' : '가계 재무 여력은 전분기와 비슷하거나 약해졌습니다.') });
    }

    /* 차트 */
    var lab = qs.map(fmtT);
    function ds(g, k, label, color) { return { label: label, color: color, data: qs.map(function (_, j) { return v(g, k, j); }) }; }
    o.charts.push({ id: 'eg-flow-1', type: 'mbar', title: '부문별 순자금운용 (분기, 조원 · +잉여 / −부족)', labels: lab,
      datasets: [ds('sector', 'hh', '가계', COL.teal), ds('sector', 'corp', '기업', COL.blue), ds('sector', 'gov', '정부', COL.violet), ds('sector', 'row', '국외', COL.gray)] });
    o.charts.push({ id: 'eg-flow-2', type: 'mbar', title: '가계 자금: 예금 · 주식·펀드 · 차입 (분기, 조원)', labels: lab,
      datasets: [ds('hh', 'deposit', '금융기관 예치금', COL.blue), ds('hh', 'equity', '지분증권·투자펀드', COL.red), ds('hh', 'borrow', '금융기관 차입', COL.amber)] });
    o.charts.push({ id: 'eg-flow-3', type: 'mbar', title: '주식 자금 흐름 (분기, 조원)', labels: lab,
      datasets: [ds('hh', 'equity', '가계 주식·펀드 순취득', COL.red), ds('row', 'equity', '외국인 국내 주식·펀드', COL.violet), ds('row', 'stockAbroad', '거주자 해외주식', COL.teal)] });

    /* 개정 이력 */
    var rv = (R.revisions || []).filter(function (x) { return SECT[x.key] && Math.abs(x.to - x.from) >= 0.5; });
    if (rv.length) {
      o.note = '자금순환은 잠정치라 다음 보도자료에서 개정됩니다. 이전 보도자료 대비 부문별 순자금 개정 ' + rv.length + '건을 최신값으로 반영했습니다(예: ' +
        rv.slice(-3).map(function (x) { return fmtT(x.q) + ' ' + SECT[x.key] + ' ' + f(x.from, 1) + '→' + f(x.to, 1); }).join(', ') + ').';
    }
    o.reportTitle = R.latest.title;
    o.reportNotes = (R.latest.notes || []).map(function (n) { return n.text; });
    o.headline = '가계 ' + s1(hh) + ' · 기업 ' + s1(corp) + ' · 정부 ' + s1(gov) + '조';
    return finish(o);
  };

  /* 8. 환율 — 환율↑ = 원화가치↓ → 수출↑·수입↓·물가↑·외화부채 부담↑ */
  ANALYZERS.fx = function (S) {
    var o = base('fx');
    var fx = S.fx;
    if (fx && fx.length > 13) {
      var L = last(fx), y = yoy(fx), pr = pctRank(fx, 60);
      o.latest = L.t;
      o.metrics.push({ label: '원/달러(월평균)', value: f(L.v, 1) + '원', sub: fmtT(L.t) + ' · 전년비 ' + sg(y, 1) + '%' });
      o.metrics.push({ label: '최근 5년 중 위치', value: pr + '%', sub: '0=최저, 100=최고' });
      var ex = yoy(S.exports), cpi = S.cpiYoY ? last(S.cpiYoY).v : null;
      var impl = y > 0
        ? '원화가 약해졌습니다. 지침대로라면 수출 증가·수입 감소·국내물가 상승, 외화를 빌린 기업의 상환 부담 증가로 이어집니다.'
        : '원화가 강해졌습니다. 지침의 반대 방향이라 수입물가는 안정되고, 수출 채산성과 외화부채 부담은 줄어드는 쪽입니다.';
      var check = (ex !== null ? ' 실제 확인: 수출 전년비 ' + sg(ex, 1) + '%' : '') + (cpi !== null ? ', 물가 ' + f(cpi, 2) + '%' : '') + '.';
      o.signals.push({ key: false, status: Math.abs(y) < 5 ? 'neu' : (y >= 5 ? 'warn' : 'neu'), text: '원/달러 ' + f(L.v, 1) + '원(' + fmtT(L.t) + ' 월평균), 전년 대비 ' + sg(y, 1) + '%로 최근 5년 범위의 ' + pr + '% 지점입니다. ' + impl + check });
      o.charts.push(lineSpec('eg-fx-1', '원/달러 환율 (월평균, 최근 5년)', [{ label: '원/달러', pts: fx, color: COL.blue }], 60));
      o.headline = f(L.v, 0) + '원 · 전년비 ' + sg(y, 1) + '%';
    } else o.missing.push({ label: '환율', reason: '계열을 읽지 못했습니다.' });
    return finish(o);
  };

  /* 9. 국제수지 — 경상수지 흑자의 구조적 배경 */
  ANALYZERS.bop = function (S) {
    var o = base('bop');
    var ca = S.ca;
    if (ca && ca.length >= 24) {
      var L = last(ca);
      var s12 = ca.slice(-12).reduce(function (a, b) { return a + b.v; }, 0);
      var p12 = ca.slice(-24, -12).reduce(function (a, b) { return a + b.v; }, 0);
      o.latest = L.t;
      o.metrics.push({ label: '경상수지(월)', value: sg(L.v, 0) + '억$', sub: fmtT(L.t) });
      o.metrics.push({ label: '최근 12개월 누적', value: sg(s12, 0) + '억$', sub: '직전 12개월 ' + sg(p12, 0) });
      var st = s12 > 0 && s12 >= p12 ? 'pos' : s12 > 0 ? 'neu' : 'warn';
      o.signals.push({ key: false, status: st, text: '경상수지 ' + sg(L.v, 0) + '억 달러(' + fmtT(L.t) + '). 최근 12개월 누적 ' + sg(s12, 0) + '억 달러로 직전 12개월(' + sg(p12, 0) + ')보다 ' + (s12 >= p12 ? '커졌습니다' : '줄었습니다') + '. ' + (s12 > 0 ? '대외 건전성과 원화 하단을 받쳐 주는 쪽입니다.' : '적자 전환은 원화 약세 압력입니다.') });
      o.signals.push({ key: false, status: 'neu', text: '지침의 배경 해석: 큰 흑자는 고령화로 저축이 늘고 설비투자가 줄어든 결과이기도 합니다. 그 돈이 노년층의 부동산·바이오(생명공학) 쪽으로 몰릴 수 있다는 관점으로 참고합니다(판정 아님).' });
      o.charts.push(barSpec('eg-bop-1', '경상수지 (월, 억 달러)', ca, 36));
      o.headline = '12개월 누적 ' + sg(s12, 0) + '억$';
    } else o.missing.push({ label: '경상수지', reason: '계열을 읽지 못했습니다.' });
    return finish(o);
  };

  /* 10. 통화 — 양(M2 등)과 흐름(통화승수=M2/본원통화) */
  ANALYZERS.money = function (S) {
    var o = base('money');
    var m2 = S.m2, bm = S.baseMoney;
    if (m2 && bm && m2.length > 15) {
      var mult = join(m2, bm, function (a, b) { return a / b; });
      var my = yoySeries(m2), M = last(m2), Y = last(my), Y3 = at(my, 3);
      var K = last(mult), K12 = idx(mult)[addM(K.t, -12)];
      o.latest = M.t;
      o.metrics.push({ label: 'M2 증가율(전년비)', value: f(Y.v, 1) + '%', sub: fmtT(Y.t) + ' · 3개월 전 ' + f(Y3.v, 1) + '%' });
      o.metrics.push({ label: '통화승수', value: f(K.v, 2) + '배', sub: K12 ? '1년 전 ' + f(K12, 2) + '배' : '' });
      var up = Y.v > Y3.v, mUp = K12 !== undefined && K.v > K12;
      var st = up && mUp ? 'pos' : (!up && !mUp ? 'warn' : 'neu');
      o.signals.push({ key: false, status: st, text: '양: M2 ' + f(M.v, 0) + '조 원(' + fmtT(M.t) + '), 전년 대비 ' + f(Y.v, 1) + '% 늘었고 증가 속도는 3개월 전(' + f(Y3.v, 1) + '%)보다 ' + (up ? '빨라졌습니다' : '느려졌습니다') + '. 흐름: 통화승수 ' + f(K.v, 2) + '배' + (K12 !== undefined ? '(1년 전 ' + f(K12, 2) + '배)로 ' + (mUp ? '높아져 돈이 은행 대출로 더 잘 돌고 있습니다.' : '낮아져 풀린 돈이 덜 돌고 있습니다.') : '.') + ' ' + (st === 'pos' ? '유동성 환경이 자산 가격에 우호적입니다.' : st === 'warn' ? '유동성이 식는 쪽이라 주의합니다.' : '양과 흐름이 엇갈립니다.') });
      o.charts.push(lineSpec('eg-money-1', '통화승수 (M2÷본원통화, 배)', [{ label: '통화승수', pts: mult, color: COL.teal }], 60));
      o.charts.push(lineSpec('eg-money-2', 'M2 증가율 (전년비 %)', [{ label: 'M2 증가율', pts: my, color: COL.blue }], 60));
      o.headline = 'M2 ' + f(Y.v, 1) + '% · 승수 ' + f(K.v, 2) + '배';
    } else o.missing.push({ label: 'M2·본원통화', reason: '계열을 읽지 못했습니다.' });
    o.missing.push({ label: 'M1·Lf·L', reason: '확보한 대체 계열이 원본과 정의·기준시점이 맞지 않아 연결하지 않았습니다.' });
    return finish(o);
  };

  /* 11. GDP — 핵심: 잠재GDP > 실질GDP 이면 디플레이션 압력 */
  ANALYZERS.gdp = function (S) {
    var o = base('gdp');
    var cy = new Date().getFullYear();
    var gap = S.gap;
    if (gap && gap.length > 3) {
      var m = idx(gap);
      var cur = m[String(cy)], nxt = m[String(cy + 1)], prv = m[String(cy - 1)];
      var useT = cur !== undefined ? String(cy) : last(gap.filter(function (x) { return Number(x.t) < cy; })).t;
      var v = m[useT];
      o.latest = useT;
      o.metrics.push({ label: 'GDP 갭 ' + useT + (useT === String(cy) ? '(추정)' : ''), value: sg(v, 2) + '%', sub: (prv !== undefined ? (cy - 1) + '년 ' + sg(prv, 2) + '% · ' : '') + (nxt !== undefined ? (cy + 1) + '년 전망 ' + sg(nxt, 2) + '%' : '') });
      var closing = nxt !== undefined && nxt > v;
      var st = v < -1 ? 'neg' : v < 0 ? (closing ? 'neu' : 'warn') : 'neu';
      o.signals.push({ key: true, status: st, text: 'OECD 추정 GDP 갭 ' + sg(v, 2) + '%(' + useT + '년). ' + (v < 0 ? '실질 GDP가 잠재 GDP보다 작으므로, 지침대로 디플레이션 압력이 있습니다.' : '실질 GDP가 잠재 GDP 이상이어서 지침상 디플레이션 압력은 없습니다(오히려 과열·물가 쪽).') + (nxt !== undefined ? ' ' + (cy + 1) + '년 전망은 ' + sg(nxt, 2) + '%로 갭이 ' + (closing ? '줄어(또는 플러스 전환) 압력이 약해지는' : '커지는') + ' 방향입니다.' : '') + ' 한국은행 통화정책은 이 방향(' + (v < 0 && !closing ? '완화 여지' : '완화 축소·동결 쪽') + ')을 함께 참고합니다.' });
      o.charts.push(barSpec('eg-gdp-1', 'GDP 갭 (잠재 대비 %, 회색 = 추정·전망)', gap.filter(function (x) { return Number(x.t) >= 2010; }), 30, function (x) { return Number(x.t) >= cy ? '#8b97a8' : (x.v >= 0 ? COL.teal : COL.red); }));
    } else o.missing.push({ label: 'GDP 갭', reason: 'OECD 계열을 읽지 못했습니다.' });
    var g = S.gdp;
    if (g && g.length > 5) {
      var q = g.map(function (x, i) { return i ? { t: x.t, v: (x.v / g[i - 1].v - 1) * 100 } : null; }).filter(Boolean);
      var Q = last(q), y4 = (last(g).v / at(g, 4).v - 1) * 100;
      o.metrics.push({ label: '실질 GDP 전기비', value: sg(Q.v, 2) + '%', sub: fmtT(Q.t) + ' · 전년동기비 ' + sg(y4, 1) + '%' });
      o.signals.push({ key: false, status: Q.v > 0.5 ? 'pos' : Q.v < 0 ? 'neg' : 'neu', text: '실질 GDP(계절조정) ' + fmtT(Q.t) + ' 전기 대비 ' + sg(Q.v, 2) + '%, 전년 동기 대비 ' + sg(y4, 1) + '%.' });
      o.charts.push(barSpec('eg-gdp-2', '실질 GDP 전기 대비 성장률 (%)', q, 20));
    }
    o.headline = gap && gap.length ? 'GDP 갭 ' + sg(idx(gap)[String(cy)] !== undefined ? idx(gap)[String(cy)] : last(gap).v, 2) + '%' : '자료 미연결';
    return finish(o);
  };

  /* 12. 한국은행 BSI — D열 지침 없음: 지표 정의(100 기준)와 자체 평균 대비 */
  ANALYZERS.bsiBok = function (S) {
    var o = base('bsiBok');
    var b = S.bsi, c = S.csi;
    if (b && b.length > 12) {
      var B = last(b), avg = mean(b.slice(0, -1).map(function (x) { return x.v; })), B3 = at(b, 3);
      o.latest = B.t;
      o.metrics.push({ label: '전산업 업황실적 BSI', value: f(B.v, 0), sub: fmtT(B.t) + ' · ' + b.length + '개월 평균 ' + f(avg, 1) });
      var st = B.v > avg + 3 ? 'pos' : B.v < avg - 3 ? 'neg' : 'neu';
      o.signals.push({ key: false, status: st, text: '기업 체감경기(BSI) ' + f(B.v, 0) + '(' + fmtT(B.t) + ') — 100 아래라 "나쁘다"는 기업이 더 많지만, 자체 평균(' + f(avg, 1) + ')보다 ' + (B.v >= avg ? '높고' : '낮고') + ' 3개월 전보다 ' + sg(B.v - B3.v, 0) + '. ' + (st === 'pos' ? '체감경기가 평균보다 뚜렷이 좋습니다.' : st === 'neg' ? '체감경기가 평균보다 뚜렷이 나쁩니다.' : '평균 수준입니다.') });
    }
    if (c && c.length > 12) {
      var Cc = last(c), C3 = at(c, 3);
      o.metrics.push({ label: '소비자심리지수(CCSI)', value: f(Cc.v, 1), sub: fmtT(Cc.t) + ' · 3개월 ' + sg(Cc.v - C3.v, 1) });
      o.signals.push({ key: false, status: Cc.v >= 100 ? (Cc.v >= C3.v ? 'pos' : 'neu') : 'warn', text: '소비자심리지수 ' + f(Cc.v, 1) + '(' + fmtT(Cc.t) + ') — 장기평균 100 ' + (Cc.v >= 100 ? '위(낙관)' : '아래(비관)') + ', 3개월 전 대비 ' + sg(Cc.v - C3.v, 1) + '.' });
    }
    if (b || c) o.charts.push(lineSpec('eg-bsiBok-1', 'BSI · 소비자심리지수', [{ label: '업황실적 BSI', pts: b, color: COL.blue }, { label: '소비자심리 CCSI', pts: c, color: COL.amber }], 60, 100, '100'));
    o.note = 'D열에 지침이 비어 있습니다. 지표 정의(100 = 낙관·비관 균형)와 자체 평균 대비로만 해석합니다.';
    o.headline = (b ? 'BSI ' + f(last(b).v, 0) : '') + (c ? ' · CCSI ' + f(last(c).v, 1) : '');
    return finish(o);
  };

  /* 13. 한경협(구 한경연) BSI — D열 지침 없음: BSI 정의(100 기준)와 장기 평균 대비 */
  var FKI_NM = { domestic: '내수', export: '수출', invest: '투자', employ: '고용', funding: '자금사정', profit: '채산성', inventory: '재고' };
  ANALYZERS.bsiKeri = function (S, M, rel) {
    var o = base('bsiKeri');
    o.pipeline = 'fki_bsi';
    o.note = 'D열 지침이 비어 있어 BSI 정의(100 초과 = 좋아진다는 기업이 더 많음, 단 재고는 100 초과 = 재고 과잉)와 장기 평균 대비로 해석합니다. 보도자료와 같은 원지수(계절조정 전)입니다.';
    var R = rel && rel.fki_bsi;
    if (!R || !R.outlook || R.outlook.length < 24) {
      o.headline = '자료 미연결';
      o.missing.push({ label: '한경협 BSI', reason: '보도자료 통계편 숫자를 읽지 못했습니다.' });
      return o;
    }
    pipeState(o, R);
    var out = R.outlook, act = R.actual || [];
    var L = last(out), P = at(out, 1), Y = idx(out)[addM(L.t, -12)];
    var longAvg = mean(out.map(function (x) { return x.v; }));
    var below = 0; for (var i = out.length - 2; i >= 0 && out[i].v < 100; i--) below++;
    o.latest = L.t;
    o.metrics.push({ label: '종합 전망 BSI', value: f(L.v, 1), sub: fmtT(L.t) + ' · 전월 ' + sg(L.v - P.v, 1) });
    var A = last(act);
    if (A) o.metrics.push({ label: '종합 실적 BSI', value: f(A.v, 1), sub: fmtT(A.t) });
    o.metrics.push({ label: '2004년~ 평균', value: f(longAvg, 1), sub: '전망치 ' + out.length + '개월' });

    var stO = L.v >= 100 ? (L.v >= P.v ? 'pos' : 'neu') : (L.v < P.v ? 'neg' : 'warn');
    o.signals.push({ key: false, status: stO, text: '종합 전망 BSI ' + f(L.v, 1) + '(' + fmtT(L.t) + ') — 기준선 100 ' + (L.v >= 100 ? '위로, 다음 달 경기가 좋아진다는 기업이 더 많습니다' : '아래로, 나빠진다는 기업이 더 많습니다') + '. 전월 대비 ' + sg(L.v - P.v, 1) + (Y !== undefined ? ', 1년 전 같은 달(' + f(Y, 1) + ') 대비 ' + sg(L.v - Y, 1) : '') + '. ' + (L.v >= 100 && below > 0 ? below + '개월 만의 긍정 전환입니다. ' : '') + '2004년 이후 평균(' + f(longAvg, 1) + ')보다 ' + (L.v >= longAvg ? '높아 기업 심리가 장기 기준으로 양호한 편입니다.' : '낮아 기업 심리가 장기 기준으로 약한 편입니다.') });

    if (A) {
      var Om = idx(out)[A.t];
      if (Om !== undefined) {
        var d = A.v - Om;
        o.signals.push({ key: false, status: d >= 0 ? 'pos' : 'warn', text: '실적 BSI ' + f(A.v, 1) + '(' + fmtT(A.t) + ')가 같은 달 전망(' + f(Om, 1) + ')을 ' + (d >= 0 ? '웃돌았습니다' : '밑돌았습니다') + '(' + sg(d, 1) + '). ' + (d >= 0 ? '기업이 예상했던 것보다 실제 업황이 좋았습니다.' : '실제 업황이 기대에 못 미쳤습니다.') });
      }
    }

    var sc = R.sectors || {};
    if (sc.total && sc.total.all) {
      var posL = [], negL = [];
      ['domestic', 'export', 'invest', 'employ', 'funding', 'profit'].forEach(function (k) {
        var x = sc[k] && sc[k].all; if (!x) return;
        (x.fwd >= 100 ? posL : negL).push(FKI_NM[k] + ' ' + f(x.fwd, 1));
      });
      var inv = sc.inventory && sc.inventory.all ? sc.inventory.all.fwd : null;
      var mfg = sc.total.mfg ? sc.total.mfg.fwd : null, non = sc.total.nonmfg ? sc.total.nonmfg.fwd : null;
      var stS = posL.length >= 4 ? 'pos' : posL.length <= 2 ? 'warn' : 'neu';
      o.signals.push({ key: false, status: stS, text: '[부문별 전망] 제조업 ' + (mfg === null ? '-' : f(mfg, 1)) + ' vs 비제조업 ' + (non === null ? '-' : f(non, 1)) + '. 100 이상: ' + (posL.join(', ') || '없음') + ' / 100 미만: ' + (negL.join(', ') || '없음') + '.' + (inv !== null ? ' 재고 ' + f(inv, 1) + (inv > 100 ? '(재고 과잉 쪽)' : '(재고 부담 크지 않음)') + '.' : '') + (mfg !== null && non !== null && mfg < 100 && non >= 100 ? ' 비제조업(내수·서비스)이 끌고 제조업(수출)이 부진한 엇갈림입니다.' : '') + (posL.length <= 2 ? ' 긍정 부문이 적어 업황 개선이 넓게 퍼지지는 않았습니다.' : '') });
      var bars = ['domestic', 'export', 'invest', 'employ', 'funding', 'profit', 'inventory']
        .filter(function (k) { return sc[k] && sc[k].all; })
        .map(function (k) { return { t: FKI_NM[k], v: sc[k].all.fwd, inv: k === 'inventory' }; });
      bars.unshift({ t: '종합', v: sc.total.all.fwd });
      o.charts.push(lineSpec('eg-bsiKeri-1', '한경협 종합 BSI — 전망 vs 실적 (원지수, 최근 5년)', [
        { label: '전망', pts: out, color: COL.blue }, { label: '실적', pts: act, color: COL.amber, width: 1.5 }
      ], 60, 100, '100 (기준선)'));
      o.charts.push(barSpec('eg-bsiKeri-2', '부문별 전망 BSI (전산업, ' + fmtT(L.t) + ' · 재고는 100 초과가 부정)', bars, bars.length, function (x) {
        return x.inv ? (x.v > 100 ? COL.red : COL.teal) : (x.v >= 100 ? COL.teal : COL.red);
      }));
    }
    o.headline = fmtT(L.t) + ' 전망 ' + f(L.v, 1) + (A ? ' · 실적 ' + f(A.v, 1) : '');
    return finish(o);
  };

  /* ---------------- 종합 ---------------- */
  function summarize(results) {
    var cnt = { pos: 0, neu: 0, warn: 0, neg: 0, na: 0 };
    results.forEach(function (r) { cnt[r.status] = (cnt[r.status] || 0) + 1; });
    var linked = results.filter(function (r) { return r.status !== 'na'; });
    var score = mean(linked.map(function (r) { return SCORE[r.status]; }));
    var keySigs = [];
    results.forEach(function (r) { r.signals.forEach(function (s) { if (s.key) keySigs.push({ id: r.id, title: r.item.title, status: s.status }); }); });
    var stance = score === null ? '판단 보류' : score >= 0.35 ? '우호 우세' : score <= -0.35 ? '경계 우세' : score < -0.1 ? '주의 우세' : '혼조';
    return { counts: cnt, score: score, stance: stance, linked: linked.length, total: results.length, keySignals: keySigs };
  }

  global.MMEconEngine = {
    load: load,
    current: function () { return cache; },
    _t: { streak: streak, combine: combine, cliPhase: cliPhase, spreadSignal: spreadSignal, addM: addM, timeKey: timeKey, join: join }
  };
})(window);
