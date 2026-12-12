/* =========================================================
   뷰: 포지셔닝
   ---------------------------------------------------------
   M_포지셔닝 시트(2022.05 기준)를 원본 그대로 보여 주고,
   MMPosExt 가 공식 통계로 이은 최신값과 자동 작성 해석을 덧붙인다.
   · 원본 열(22-05-13 이전)은 사용자가 쓴 그대로
   · 2022년 이후 열은 "자동" 표시 — 데이터 규칙으로 작성
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var D = global.MMDerive;
  var CH = global.MMCharts;
  var state = { snapshot: null, ext: null };

  function X() { return global.MMPosExt; }
  function fmtT(k) { return X() ? X().fmtT(k) : k; }
  function f2(v, d) { return v === null || v === undefined || !isFinite(v) ? '-' : Number(v).toFixed(d === undefined ? 2 : d); }

  /* 원본 행 ↔ 연장 행 */
  function extFor(r) {
    var e = state.ext;
    if (!e || !X()) return null;
    var d = X().defFor(r.name);
    return d ? e.rows[d.key] || null : null;
  }

  /* 연장 열: 각 연말 + 최신 */
  function extCols() {
    var e = state.ext;
    if (!e) return [];
    var last = '';
    Object.keys(e.rows).forEach(function (k) { var r = e.rows[k]; if (r.latest && r.latest.t > last) last = r.latest.t; });
    if (!last) return [];
    var cols = [];
    for (var y = 2022; y <= +last.slice(0, 4); y++) {
      var t = y + '12';
      if (t < last) cols.push({ t: t, label: y + '.12' });
    }
    cols.push({ t: 'latest', label: '최신' });
    return cols;
  }

  function valueText(r, ex) {
    if (ex && ex.latest) {
      return { text: f2(ex.latest.v, ex.kind === 'mult' ? 2 : 2), unit: ex.unit === '%' ? '%' : ex.unit, t: ex.latest.t };
    }
    var v = U.presentValue(r.name, r.value);
    return { text: v.text, unit: v.unit, t: null };
  }

  /* ---------------- 카드 ---------------- */
  function renderCards(snapshot) {
    var host = document.getElementById('posCards');
    if (!host) return;
    var rows = (snapshot && snapshot.positioning && snapshot.positioning.rows) || [];
    if (!rows.length) {
      host.innerHTML = '<div class="card"><div class="empty">포지셔닝 지표를 찾지 못했습니다.</div></div>';
      return;
    }
    host.innerHTML = rows.map(function (r) {
      var ex = extFor(r);
      var vt = valueText(r, ex);
      var label = U.splitUnit(r.name).label;
      var spark = ex && ex.daily && ex.daily.length > 1
        ? U.sparkline(ex.daily.map(function (p) { return p.v; }), { width: 110, height: 30 })
        : ex && ex.points && ex.points.length > 1
        ? U.sparkline(ex.points.slice(-48).map(function (p) { return p.v; }), { width: 110, height: 30 })
        : U.sparkline((r.history || []).map(function (h) { return global.MarketParse.toNumber(h.label); }).reverse(), { width: 96, height: 28 });
      var L = ex && ex.latest;
      var meta = '';
      if (L) {
        meta = '<span class="tag violet">' + U.esc(L.cycle) + '</span>' +
          '<span class="tag teal">심리: ' + U.esc(L.mood) + '</span>' +
          '<span class="tag pos-auto" title="데이터 규칙으로 자동 작성">자동</span>';
      } else {
        meta = (r.marketCycle ? '<span class="tag violet">' + U.esc(r.marketCycle) + '</span>' : '') +
          (r.sentiment ? '<span class="tag teal">심리: ' + U.esc(String(r.sentiment).replace(/\n/g, ' ')) + '</span>' : '');
      }
      var was = '<div class="pos-was"><span class="d">원본 22.05</span><span class="t">' +
        U.esc(U.presentValue(r.name, r.value).text) + ' · ' + U.esc([r.marketCycle, String(r.sentiment || '').replace(/\n/g, ' ')].filter(Boolean).join(' / ') || '-') + '</span></div>';
      var note = '';
      if (ex && !ex.connected && ex.reason) note = '<p class="pos-na">미연결 — ' + U.esc(ex.reason) + '</p>';
      else if (ex && ex.key === 'per' && ex.manual && L) note = '<p class="pos-na">수동 입력 · PER ' + f2(L.per) + '배 · PBR ' + f2(L.pbr) + ' · 배당 ' + f2(L.dy) + '% — ' + U.esc(L.why) + '</p>';
      return '' +
        '<article class="card card-tight pos-card" data-pos="' + U.esc(ex ? ex.key : '') + '">' +
          '<div class="pos-top">' +
            '<div>' +
              '<div class="pos-name">' + U.esc(label) + '</div>' +
              '<div class="cell-sub" style="margin-top:2px">' + (L && L.dateLabel ? U.esc(L.dateLabel) + ' 기준' : vt.t ? U.esc(fmtT(vt.t)) + ' 기준' : '원본 2022.05 기준') + (L ? ' · ' + U.esc(L.trend) : '') + '</div>' +
            '</div>' +
            '<span class="cycle-chip" title="주기">' + U.esc(r.cycle) + '</span>' +
          '</div>' +
          '<div style="display:flex;align-items:flex-end;justify-content:space-between;gap:10px">' +
            '<div class="pos-val">' + U.esc(vt.text) + '<span class="cell-sub"> ' + U.esc(vt.unit || '') + '</span></div>' +
            spark +
          '</div>' +
          '<div class="pos-meta">' + meta + '</div>' +
          note + was +
        '</article>';
    }).join('');
  }

  /* ---------------- 매트릭스 (원본 열 + 자동 열) ---------------- */
  function renderMatrix(snapshot) {
    var table = document.getElementById('posMatrix');
    var sub = document.getElementById('posMatrixSub');
    if (!table) return;
    var rows = (snapshot && snapshot.positioning && snapshot.positioning.rows) || [];
    var dates = D.positionDates(snapshot);
    var cols = extCols();
    if (sub) sub.textContent = (cols.length ? '자동 ' + cols.map(function (c) { return c.label; }).join(' · ') + ' · ' : '') + '원본 ' + dates.map(U.fmtAsOf).join(' · ');
    var thead = table.querySelector('thead'), tbody = table.querySelector('tbody');
    if (!rows.length || !dates.length) { thead.innerHTML = ''; tbody.innerHTML = '<tr><td class="empty">데이터가 없습니다.</td></tr>'; return; }

    thead.innerHTML = '<tr><th scope="col">지수</th>' +
      cols.slice().reverse().map(function (c, i) {
        return '<th scope="col" class="pos-auto-col">' + U.esc(c.label) + (i === 0 ? ' <span class="tag blue">현재</span>' : '') + ' <span class="tag pos-auto">자동</span></th>';
      }).join('') +
      dates.map(function (d) { return '<th scope="col" style="text-align:left">' + U.esc(U.fmtAsOf(d)) + '</th>'; }).join('') +
      '</tr>';

    tbody.innerHTML = rows.map(function (r) {
      var ex = extFor(r);
      var auto = cols.slice().reverse().map(function (c, i) {
        var j = ex && ex.at ? (c.t === 'latest' ? ex.latest : ex.at(c.t)) : null;
        if (!j || (c.t !== 'latest' && ex.wbEnd && j.t <= ex.wbEnd)) return '<td class="pos-auto-col"><span class="cell-sub">' + (ex && ex.key === 'per' ? (ex.connected ? '자료 없음' : '미연결') : '-') + '</span></td>';
        return '<td class="pos-auto-col" style="white-space:normal;max-width:180px">' +
          '<span' + (i === 0 ? ' style="color:#eef2f8;font-weight:600"' : '') + '>' + U.esc(j.mood) + '</span>' +
          '<span class="cell-sub" style="display:block">' + U.esc(j.cycle) + ' · ' + U.esc(f2(j.v)) + '</span></td>';
      }).join('');
      var orig = dates.map(function (d) {
        var item = (r.history || []).filter(function (h) { return h.date === d; })[0];
        var text = item ? String(item.label).replace(/\n/g, ' ') : '-';
        return '<td style="white-space:normal;max-width:160px"><span class="cell-sub">' + U.esc(text) + '</span></td>';
      }).join('');
      return '<tr><td class="name"><span class="cycle-chip">' + U.esc(r.cycle) + '</span> ' + U.esc(U.splitUnit(r.name).label) + '</td>' + auto + orig + '</tr>';
    }).join('');
  }

  /* ---------------- 상세 표 ---------------- */
  function renderTable(snapshot) {
    var table = document.getElementById('posTable');
    if (!table) return;
    var rows = (snapshot && snapshot.positioning && snapshot.positioning.rows) || [];
    var tbody = table.querySelector('tbody');
    if (!rows.length) { tbody.innerHTML = '<tr><td colspan="6" class="empty">데이터가 없습니다.</td></tr>'; return; }
    tbody.innerHTML = rows.map(function (r) {
      var ex = extFor(r), L = ex && ex.latest, vt = valueText(r, ex);
      return '<tr>' +
        '<td><span class="cycle-chip">' + U.esc(r.cycle) + '</span></td>' +
        '<td class="name">' + U.esc(U.splitUnit(r.name).label) +
          '<span class="cell-sub" style="display:block">' + U.esc(ex && ex.source ? ex.source : (ex && ex.reason ? '미연결' : '원본 워크북')) + '</span></td>' +
        '<td class="num">' + U.esc(vt.text) + '<span class="cell-sub"> ' + U.esc(vt.unit || '') + (L && L.dateLabel ? ' · ' + U.esc(L.dateLabel) : vt.t ? ' · ' + U.esc(fmtT(vt.t)) : ' · 22.05') + '</span></td>' +
        '<td>' + U.esc(L ? L.trend : (r.trend || '-')) + '</td>' +
        '<td>' + U.esc(L ? L.cycle : (r.marketCycle || '-')) + '</td>' +
        '<td style="white-space:pre-wrap">' + U.esc(L ? L.mood + ' (' + L.why + ')' : (r.sentiment || '-')) + '</td>' +
      '</tr>';
    }).join('');
  }

  /* ---------------- 추이 차트 · 버블지수 노트 ---------------- */
  function unionLabels(list, from) {
    var s = {};
    list.forEach(function (r) { (r && r.points || []).forEach(function (p) { if (p.t >= from) s[p.t] = 1; }); });
    return Object.keys(s).sort();
  }
  function ds(r, ks, label, color, dash) {
    var m = {}; (r && r.points || []).forEach(function (p) { m[p.t] = p.v; });
    return { label: label, color: color, borderDash: dash, data: ks.map(function (k) { return m[k] === undefined ? null : +m[k].toFixed(3); }) };
  }
  function legend(id, sets) {
    var el = document.getElementById(id);
    if (el) el.innerHTML = sets.map(function (d) { return '<span><i style="background:' + d.color + '"></i>' + U.esc(d.label) + '</span>'; }).join('');
  }

  function renderCharts() {
    var e = state.ext;
    if (!e || !CH) return;
    var R = e.rows;
    var bk = unionLabels([R.bubbleSeoul, R.bubbleCap, R.bubbleGG], '201401');
    var bs = [ds(R.bubbleSeoul, bk, '서울', CH.C.red), ds(R.bubbleCap, bk, '수도권', CH.C.amber), ds(R.bubbleGG, bk, '경기', CH.C.teal)];
    CH.lineChart('posBubbleChart', bk.map(fmtT), bs.map(function (d) { return { label: d.label, data: d.data, color: d.color, tension: 0.2 }; }));
    legend('posBubbleLegend', bs);

    var rk = unionLabels([R.corpBBB, R.gov3, R.deposit, R.us10], '201801');
    var rs = [ds(R.corpBBB, rk, '회사채 BBB−', CH.C.red), ds(R.gov3, rk, '국고채 3년', CH.C.blue), ds(R.deposit, rk, '수신금리', CH.C.teal), ds(R.us10, rk, '미국채 10년', CH.C.violet)];
    CH.lineChart('posRateChart', rk.map(fmtT), rs.map(function (d) { return { label: d.label, data: d.data, color: d.color, tension: 0.2 }; }));
    legend('posRateLegend', rs);

    var note = document.getElementById('posBubbleNote');
    if (note) {
      var man = e.manifest.bubble, L = R.bubbleSeoul.latest, Lc = R.bubbleCap.latest;
      var kb = e.kb;
      note.innerHTML =
        '<p><b>수식 확인</b> — DATA_버블지수의 원래 함수 그대로입니다: ' + U.esc(man.formula) + '. 가격이 전국보다 많이 오르면서(매매) 실수요 가격(전세)은 덜 오르면 값이 커집니다.</p>' +
        '<p><b>원천 개편</b> — ' + U.esc(man.oldSource) + '. 지금은 ' + U.esc(man.source) + '를 씁니다. 원본(2017.11=100)과 겹치는 2021.06~12의 비율로 새 지수를 환산해 이었고, 겹치는 7개월에서 원본 수식 결과와의 오차는 최대 ' +
          f2(Math.max(man.link.overlapMaxError.seoul, man.link.overlapMaxError.capital, man.link.overlapMaxError.gyeonggi), 2) + 'p입니다.</p>' +
        '<p><b>원본 마지막 값 보정</b> — ' + U.esc(man.link.workbookNote) + '</p>' +
        (L ? '<p><b>최신(' + U.esc(fmtT(L.t)) + ')</b> — 서울 ' + f2(L.v) + ' (1년 ' + U.esc((L.d12 > 0 ? '+' : '') + f2(L.d12)) + ', 2014년 이후 상위 ' + (100 - L.pct) + '%), 수도권 ' + (Lc ? f2(Lc.v) : '-') + '. 원본 마지막 값(22.03 서울 1.0)의 열 배 이상으로, 서울 아파트 가격이 전국·전세 대비 크게 앞서간 상태입니다.</p>' : '') +
        (e.bubbleStale ? '<p class="pos-warn"><b>갱신 지연</b> — 한국부동산원 지수가 ECOS에서 ' + U.esc(fmtT(e.bubbleStale)) + ' 이후 올라오지 않았습니다.' +
          (kb ? ' 참고로 KB 아파트 지수(2026.01=100) 기준 ' + U.esc(fmtT(kb.t)) + '까지 서울 매매 ' + (kb.saleSeoulChg >= 0 ? '+' : '') + f2(kb.saleSeoulChg, 1) + '%, 전국 ' + (kb.saleAllChg >= 0 ? '+' : '') + f2(kb.saleAllChg, 1) + '%, 서울 전세 ' + (kb.jeonseSeoulChg >= 0 ? '+' : '') + f2(kb.jeonseSeoulChg, 1) + '%로, 2026.01 이후에도 서울 격차는 ' + (kb.gap > 0 ? '더 벌어지는' : '좁혀지는') + ' 방향입니다(지수 체계가 달라 버블지수에 잇지 않음).' : '') + '</p>' : '');
    }
    var src = document.getElementById('posSources');
    if (src) {
      src.innerHTML = '<ul class="eg-src-list">' + ['bubbleSeoul', 'corpBBB', 'gov3', 'deposit', 'us10', 'mult', 'per'].map(function (k) {
        var r = R[k];
        var span = r && r.spanLabel ? r.spanLabel : r && r.points && r.points.length ? fmtT(r.points[0].t) + '~' + fmtT(r.points[r.points.length - 1].t) : '-';
        var seam = '';
        if (r.seam && Math.abs(r.seam.diff) >= 0.1) {
          seam = ' · <span class="pos-warn" style="display:inline">이음새 ' + U.esc(fmtT(r.seam.t)) + ': 원본 ' + f2(r.seam.wb) + ' vs 공식 ' + f2(r.seam.feed) +
            (k === 'mult' ? ' — 원본 시트의 M2·본원통화 계열 정의가 달라 단차가 있습니다(보정하지 않음)' : k === 'bubbleSeoul' ? ' — 위 환산 오차 범위' : '') + '</span>';
        }
        if (k === 'deposit' && !r.wbEnd) seam = ' · 원본 시트에는 이력 없이 단일값(1.74%)만 있어, 같은 값을 주는 공식 계열(2022.03 = 1.74%)로 이었습니다';
        if (k === 'per' && r.manual) seam = ' · <span class="pos-warn" style="display:inline">' + U.esc(r.note) + ' 원본(22.05)은 10.5%(PER 약 9.5배)였습니다.</span>';
        return '<li><b>' + U.esc(r.label) + '</b> — ' + (r.connected ? U.esc(r.source || '') + ' · ' + U.esc(span) + (r.wbEnd ? ' (원본 ~' + U.esc(fmtT(r.wbEnd)) + ', 이후 연장)' : '') + seam : '<span class="eg-src-st">미연결</span> ' + U.esc(r.reason || '')) + '</li>';
      }).join('') + '</ul>' +
      '<p class="small muted" style="margin:8px 0 0">트랜드·시장사이클·심리 중 "자동" 표시는 규칙으로 작성했습니다: 금리는 6개월 변화 ±0.5%p로 상승/하락기, 3개월 ±0.3%p로 채권 약세/강세, 회사채는 국고채 대비 스프레드 6개월 변화 ±0.3%p로 신용 경계/완화. 버블지수는 1년 ±2p로 격차 확대/축소, 2014년 이후 상위 10%면 과열 경계. 통화승수는 1년 ±0.3배. 원본 열의 문장은 손대지 않았습니다.</p>' +
      (e.errors.length ? '<p class="small" style="color:#f5b544;margin:6px 0 0">읽지 못한 원천: ' + U.esc(e.errors.join(' / ')) + '</p>' : '');
    }
  }

  function renderAll() {
    var s = state.snapshot;
    renderCards(s);
    renderMatrix(s);
    renderTable(s);
    renderCharts();
    var host = document.getElementById('posCards');
    if (host) host.setAttribute('data-pos', state.ext ? 'settled' : 'base');
  }

  global.MMViewPositioning = {
    render: function (snapshot) {
      state.snapshot = snapshot;
      renderAll();
      renderRisk();
      if (X()) {
        X().load(snapshot).then(function (e) { state.ext = e; renderAll(); })
          .catch(function (err) {
            console.warn('[pos] 연장 실패', err);
            var host = document.getElementById('posCards');
            if (host) host.setAttribute('data-pos', 'error');
          });
      }
    }
  };

  /* 리스크 관리 상세 — 스냅샷이 아니라 동일출처 리스크 데이터만 쓴다. */
  function renderRisk() {
    var rv = global.MMRiskView;
    if (!rv) return;
    rv.renderPositioningDetail();
    rv.ensure(function () { rv.renderPositioningDetail(); });
  }
})(window);
