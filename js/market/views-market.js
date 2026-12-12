/* =========================================================
   개요 화면의 두 패널 — 정성 체크리스트 · 정량 지표 흐름
   ---------------------------------------------------------
   원래 '시장현황' 탭에 있던 두 박스를 개요로 옮기면서
   그 두 박스만 담당하는 모듈로 축소했다.
   (경제지표 표 · 기준연도 진단 · 확장 시리즈 표는 제거됨)
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var D = global.MMDerive;
  var CH = global.MMCharts;

  var state = { snapshot: null, seriesName: null, loading: false };

  /* ---------- 정량 지표 확장 (MMQuant) ---------- */
  function qRows() {
    var Q = global.MMQuant;
    if (!Q) return null;
    var st = Q.state();
    if (!st || !st.loaded || !st.rows || !st.rows.length) return null;
    return st.rows;
  }

  /* 현재값까지 닿는 계열만 남기는 일은 MMQuant 가 데이터 단계에서 이미 끝냈습니다.
     (확장이 붙지 않은 계열은 state.rows 에 아예 들어오지 않습니다)
     여기서는 남은 계열의 이름과 '몇 개를 뺐는지'만 화면에 전달합니다. */

  /** 그 계열의 가장 최근 관측 월 (rows 는 최신 -> 과거 순서) */
  function newestOf(row) {
    var ms = (row && row.months) || [];
    for (var i = 0; i < ms.length; i++) { if (ms[i]) return ms[i]; }
    return '';
  }

  /** 'YYYYMM' -> '2026.11' */
  function fmtYm(k) {
    var s = String(k || '');
    return /^\d{6}$/.test(s) ? s.slice(0, 4) + '.' + s.slice(4) : '-';
  }

  /** 차트가 쓰는 표시용 행 — 확장값이 준비되면 최신까지 이어진다 */
  function displayRows(snapshot) {
    var qs = qRows();
    if (qs) {
      return qs.map(function (r) {
        var latest = null, latestM = '', prev = null, prevM = '';
        for (var i = 0; i < r.values.length; i++) {
          var v = r.values[i];
          if (v === null || v === undefined || !isFinite(v)) continue;
          if (latest === null) { latest = v; latestM = r.months[i]; }
          else if (prev === null) { prev = v; prevM = r.months[i]; }
        }
        return {
          cycle: r.cycle,
          name: r.name,
          values: r.values,
          months: r.months,
          latest: latest,
          latestMonth: latestM,
          prev: prev,
          prevMonth: prevM,
          pct: U.pctChange(prev, latest),
          extended: !!r.extended,
          extCount: r.extCount || 0,
          lastExt: r.lastExt || '',
          lastWb: r.lastWb || ''
        };
      });
    }
    return D.seriesRows(snapshot).map(function (r) {
      return {
        cycle: r.cycle, name: r.name, values: r.values, months: null,
        latest: r.latest, latestMonth: '', prev: r.prev, prevMonth: '',
        pct: r.pct, extended: false, extCount: 0
      };
    });
  }

  /* ---------- 정성 체크리스트 (사용자가 직접 체크) ----------
     열기/냉각은 같은 항목의 양쪽 면이라 '둘 중 하나는 반드시 선택'이다.
     한 번 고른 항목은 해제되지 않고, 반대쪽을 누르면 그쪽으로 넘어간다.
     워크북의 checkA/checkB 는 초기값일 뿐이고, 사용자의 선택은
     이 브라우저에만 저장한다 — 원본 워크북은 건드리지 않는다. */
  var QUAL_LS_KEY = 'mm.qual.edit.v1';
  var QUAL_META_KEY = 'mm.qual.meta.v1';

  function lsGet(key) {
    try {
      var raw = localStorage.getItem(key);
      var obj = raw ? JSON.parse(raw) : null;
      return (obj && typeof obj === 'object' && !Array.isArray(obj)) ? obj : {};
    } catch (e) { return {}; }
  }

  function lsSet(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); return true; }
    catch (e) { console.warn('[qual] 체크 상태를 저장하지 못했습니다', e); return false; }
  }

  function qualAll() { return lsGet(QUAL_LS_KEY); }
  function qualSaveAll(store) { return lsSet(QUAL_LS_KEY, store); }
  function qualMetaAll() { return lsGet(QUAL_META_KEY); }

  /* 기준 시점별로 따로 저장한다 — 다른 스냅샷을 열어도 체크가 섞이지 않는다 */
  function qualSnapshotKey() {
    var s = state.snapshot;
    return (s && s.id) ? String(s.id) : 'default';
  }

  function qualEdits() {
    var e = qualAll()[qualSnapshotKey()];
    return (e && typeof e === 'object' && !Array.isArray(e)) ? e : {};
  }

  /** 행 인덱스 + side('a'|'b') → 사용자가 지정한 값(없으면 undefined) */
  function qualEditOf(ed, i, side) {
    var v = ed[i + ':' + side];
    return (v === true || v === false) ? v : undefined;
  }

  /** 한 항목은 좌·우 중 하나만 — 반대쪽은 자동으로 내려간다 */
  function qualSetSide(i, side) {
    var store = qualAll();
    var k = qualSnapshotKey();
    if (!store[k] || typeof store[k] !== 'object') store[k] = {};
    store[k][i + ':a'] = (side === 'a');
    store[k][i + ':b'] = (side === 'b');
    return qualSaveAll(store);
  }

  function qualReset() {
    var k = qualSnapshotKey();
    var store = qualAll();
    delete store[k];
    var ok = qualSaveAll(store);

    /* 회차 기준만 다시 잡는다 — 되돌리면 '금회 수정'은 0건이어야 한다.
       '지난번(prev)' 은 지우지 않는다: 이전 회차 기록은 오늘 되돌려도 남는다. */
    var eff = qualEffective(currentQual());
    var t = qualTotals(eff);
    var meta = qualMetaAll();
    var m = meta[k] || {};
    m.sess = { day: todayKey(), base: eff.map(function (e) { return [e.a, e.b]; }) };
    m.cur = { a: t.a, b: t.b };
    m.curAt = new Date().toISOString();
    meta[k] = m;
    lsSet(QUAL_META_KEY, meta);

    /* 메모리 캐시도 함께 비운다 — 남아 있으면 되돌린 뒤에도
       이전 회차 시작값으로 '금회 수정'을 세게 된다. */
    qualSession = { key: null, day: '', base: null, prev: null };

    return ok;
  }

  /** 현재 합계만 기록한다.
      '지난번(prev)' 은 회차가 바뀔 때 한 번만 확정되므로,
      오늘 몇 번을 고쳐도 비교 기준이 흔들리지 않는다. */
  function qualTouchMeta(a, b) {
    var k = qualSnapshotKey();
    var meta = qualMetaAll();
    var m = meta[k] || {};
    m.cur = { a: a, b: b };
    m.curAt = new Date().toISOString();
    meta[k] = m;
    return lsSet(QUAL_META_KEY, meta);
  }

  /** 워크북 값 + 사용자 체크를 합친 실제 상태 */
  function qualEffective(qual) {
    var ed = qualEdits();
    var rows = (qual && qual.rows) || [];
    return rows.map(function (r, i) {
      var ea = qualEditOf(ed, i, 'a');
      var eb = qualEditOf(ed, i, 'b');
      return {
        a: (ea === undefined) ? !!r.checkA : ea,
        b: (eb === undefined) ? !!r.checkB : eb
      };
    });
  }

  /** 워크북 값과 달라진 항목 수 — 되돌리기가 필요한지 판단 */
  function qualDiffCount(qual, eff) {
    var rows = (qual && qual.rows) || [];
    var n = 0;
    for (var i = 0; i < rows.length; i++) {
      var e = eff && eff[i];
      if (!e) continue;
      if (e.a !== !!rows[i].checkA || e.b !== !!rows[i].checkB) n++;
    }
    return n;
  }

  /** 이번 방문에서 내가 바꾼 항목 수 = '금회 수정' */
  function qualSessionCount(base, eff) {
    var n = 0;
    for (var i = 0; i < eff.length; i++) {
      var b = base && base[i];
      if (!b) continue;
      if (b.a !== eff[i].a || b.b !== eff[i].b) n++;
    }
    return n;
  }

  /** '지난번 → 지금' 한 줄 — 몇 대 몇이었고 어느 쪽이 늘었는지 */
  function qualPrevLine(prev, a, b, total) {
    if (!prev) return '<span class="ratio-prev-none">지난번 기록 없음 · 오늘 첫 체크</span>';

    var da = a - prev.a, db = b - prev.b;
    var at = prev.at ? U.fmtDateTime(prev.at) : '';
    var delta = (da === 0 && db === 0)
      ? '<span class="ratio-same">지난번과 동일</span>'
      : '<span class="ratio-delta">' +
          (da ? '<b class="' + (da > 0 ? 'up' : 'down') + '">열기 ' + (da > 0 ? '+' : '') + da + '</b>' : '') +
          (db ? '<b class="' + (db > 0 ? 'up' : 'down') + '">냉각 ' + (db > 0 ? '+' : '') + db + '</b>' : '') +
        '</span>';

    return '지난번 <b>' + prev.a + ' 대 ' + prev.b + '</b>' +
      (at ? ' <span class="ratio-prev-at">' + U.esc(at) + '</span>' : '') +
      ' → 지금 <b>' + a + ' 대 ' + b + '</b> ' + delta;
  }

  /** 열기/냉각/미선택 합계 — 미선택은 '아직 안 고른 항목' */
  function qualTotals(eff) {
    var a = 0, b = 0, u = 0;
    (eff || []).forEach(function (e) {
      if (e.a) a++;
      if (e.b) b++;
      if (!e.a && !e.b) u++;
    });
    return { a: a, b: b, undecided: u, total: a + b };
  }

  function todayKey() {
    var d = new Date();
    return d.getFullYear() + '-' + U.pad2(d.getMonth() + 1) + '-' + U.pad2(d.getDate());
  }

  /* 이번 회차(오늘)의 시작 상태 — '금회 수정'과 '지난번 몇 대 몇'의 기준
     meta[snapshot] = {
       day:  마지막 활동 날짜,
       cur:  그 시점의 마지막 합계(오늘 고칠 때마다 갱신),
       curAt: 그 시각,
       prev: 오늘 회차의 비교 기준(오늘 하루 동안 고정),
       sess: 오늘 시작 시점의 항목별 상태(새로고침해도 이어짐)
     } */
  var qualSession = { key: null, day: '', base: null, prev: null };

  function qualSessionStart(eff) {
    var k = qualSnapshotKey();
    var today = todayKey();

    if (qualSession.base && qualSession.key === k && qualSession.day === today) {
      return qualSession;
    }

    var meta = qualMetaAll();
    var m = meta[k] || {};
    var t = qualTotals(eff);

    /* 오늘 안에서 새로고침 — 오늘 시작 기준을 그대로 이어 쓴다 */
    if (m.sess && m.sess.day === today && Array.isArray(m.sess.base)) {
      qualSession = {
        key: k, day: today,
        base: m.sess.base.map(function (p) { return { a: !!p[0], b: !!p[1] }; }),
        prev: m.prev || null
      };
      return qualSession;
    }

    /* 새 회차 — 지난 회차의 마지막 합계를 '지난번'으로 확정한다.
       같은 날 다시 들어온 경우에는 이미 잡아 둔 기준을 유지한다. */
    var prev;
    if (m.day === today && m.prev) {
      prev = m.prev;
    } else {
      prev = m.cur ? { a: m.cur.a, b: m.cur.b, at: m.curAt || null } : null;
    }

    var base = eff.map(function (e) { return { a: e.a, b: e.b }; });
    m.day = today;
    m.sess = { day: today, base: base.map(function (p) { return [p.a, p.b]; }) };
    m.prev = prev;
    m.cur = { a: t.a, b: t.b };
    m.curAt = new Date().toISOString();
    meta[k] = m;
    lsSet(QUAL_META_KEY, meta);

    qualSession = { key: k, day: today, base: base, prev: prev };
    return qualSession;
  }

  function currentQual() {
    var s = state.snapshot;
    return (s && s.market && s.market.qual) || { rows: [] };
  }

  /** 한 항목의 두 방향 — 둘 중 하나만 선택된다(라디오)
      areaLabel 이 빈 문자열이면 같은 영역이 이어지는 행이라 라벨을 생략한다 */
  function qualPairHtml(r, i, st, areaLabel) {
    /* 라디오 그룹의 탭 정지점은 항상 하나 — 선택된 쪽, 없으면 왼쪽 */
    var focusSide = st.a ? 'a' : (st.b ? 'b' : 'a');
    function cell(side, cls, label) {
      var on = (side === 'a') ? st.a : st.b;
      return '' +
        '<button type="button" class="qual-row ' + cls + (on ? ' on-' + side : '') + '"' +
          ' role="radio" aria-checked="' + (on ? 'true' : 'false') + '"' +
          ' data-qual-row="' + i + '" data-qual-side="' + side + '"' +
          ' tabindex="' + (side === focusSide ? '0' : '-1') + '"' +
          ' aria-label="' + U.esc((r.area ? r.area + ' — ' : '') + (label || '-')) + '"' +
          ' title="' + (on ? '지금 선택된 쪽 (반대쪽을 누르면 넘어갑니다)' : '눌러서 이쪽 선택') + '">' +
          '<span class="qual-box" aria-hidden="true">' + (on ? '✓' : '') + '</span>' +
          '<span class="label">' + U.esc(label || '-') + '</span>' +
        '</button>';
    }
    return '<div class="qual-pair" role="radiogroup" aria-label="' +
        U.esc((r.area || '항목') + ' — ' + (r.sideA || '') + ' 대 ' + (r.sideB || '')) + '">' +
        '<span class="qual-area">' + U.esc(areaLabel || '') + '</span>' +
        cell('a', 'side-a', r.sideA) +
        cell('b', 'side-b', r.sideB) +
      '</div>';
  }

  function renderQual(snapshot) {
    var market = (snapshot && snapshot.market) || {};
    var qual = market.qual || { rows: [], totalA: 0, totalB: 0 };
    var rows = qual.rows || [];
    var eff = qualEffective(qual);
    var sess = qualSessionStart(eff);

    var t = qualTotals(eff);
    var ori = D.qualOrientation({ totalA: t.a, totalB: t.b });
    var changed = qualSessionCount(sess.base, eff);
    var diff = qualDiffCount(qual, eff);

    var sub = document.getElementById('qualHeadSub');
    if (sub) {
      sub.textContent = '열기 ' + t.a + ' · 냉각 ' + t.b + ' · ' + ori.label +
        (t.undecided ? ' · 미선택 ' + t.undecided : '') +
        (changed ? ' · 금회 수정 ' + changed + '건' : '');
    }

    var ratio = document.getElementById('qualRatio');
    if (ratio) {
      var pctA = ori.total ? Math.round(ori.pctA) : 0;
      ratio.innerHTML =
        '<div class="ratio-track">' +
          '<span style="width:' + pctA + '%;background:' + CH.C.amber + '"></span>' +
          '<span style="flex:1;background:' + CH.C.blue + '"></span>' +
        '</div>' +
        '<div class="ratio-legend">' +
          '<span>열기(공격) ' + t.a + '개' + (ori.total ? ' · ' + pctA + '%' : '') + '</span>' +
          '<span>냉각(방어) ' + t.b + '개' + (ori.total ? ' · ' + (100 - pctA) + '%' : '') + '</span>' +
        '</div>' +
        '<div class="ratio-prev">' + qualPrevLine(sess.prev, t.a, t.b) + '</div>';
    }

    var host = document.getElementById('qualChecklist');
    if (!host) return;
    if (!rows.length) {
      host.innerHTML = '<div class="empty">정성 체크리스트를 찾지 못했습니다.</div>';
      return;
    }

    var tools = '' +
      '<div class="qual-tools">' +
        '<span class="qual-tools-note">' +
          (t.undecided
            ? '아직 고르지 않은 항목이 ' + t.undecided + '개 있습니다 · 열기·냉각 중 하나를 고르세요'
            : '모든 항목 선택 완료 · 열기·냉각 중 한쪽을 누르면 그쪽으로 넘어갑니다') +
          ' · 이 브라우저에 저장됩니다' +
        '</span>' +
        '<span class="qual-tools-btns">' +
          '<button type="button" class="mm-btn mm-btn-small mm-btn-ghost" data-qual-act="reset"' +
            (diff ? '' : ' disabled') + '>워크북 값으로 되돌리기</button>' +
        '</span>' +
      '</div>';

    /* 같은 영역이 이어지면 라벨을 한 번만 — 항목 27개가 세로로 길어지지 않게 */
    var prevArea = null;
    var body = rows.map(function (r, i) {
      var area = String(r.area || '');
      var label = (area && area !== prevArea) ? area : '';
      if (area) prevArea = area;
      return qualPairHtml(r, i, eff[i], label);
    }).join('');
    host.innerHTML = tools + '<div class="qual-items">' + body + '</div>';
  }

  function bindQual() {
    var host = document.getElementById('qualChecklist');
    if (!host || host.dataset.qualBound) return;
    host.dataset.qualBound = '1';

    host.addEventListener('click', function (e) {
      var btn = e.target.closest('[data-qual-act]');
      if (btn) {
        if (btn.getAttribute('data-qual-act') === 'reset') {
          qualReset();
          renderQual(state.snapshot);
          var tr = qualTotals(qualEffective(currentQual()));
          qualTouchMeta(tr.a, tr.b);
          if (U.toast) U.toast('워크북 값으로 되돌렸습니다.');
        }
        return;
      }

      var cell = e.target.closest('[data-qual-side]');
      if (!cell) return;
      pickSide(Number(cell.getAttribute('data-qual-row')), cell.getAttribute('data-qual-side'));
    });

    /* 라디오 그룹 키보드 이동 — 좌·우 화살표로 같은 항목의 반대쪽으로 */
    host.addEventListener('keydown', function (e) {
      var cell = e.target.closest('[data-qual-side]');
      if (!cell) return;
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      e.preventDefault();
      var i = Number(cell.getAttribute('data-qual-row'));
      var next = (cell.getAttribute('data-qual-side') === 'a') ? 'b' : 'a';
      pickSide(i, next);
      var moved = document.querySelector(
        '#qualChecklist [data-qual-row="' + i + '"][data-qual-side="' + next + '"]');
      if (moved && moved.focus) moved.focus();
    });
  }

  /** 한쪽을 고르면 그쪽만 선택된다 — 이미 고른 쪽을 다시 눌러도 해제되지 않는다 */
  function pickSide(i, side) {
    var cur = document.querySelector(
      '#qualChecklist [data-qual-row="' + i + '"][data-qual-side="' + side + '"]');
    if (cur && cur.getAttribute('aria-checked') === 'true') return;
    qualSetSide(i, side);
    renderQual(state.snapshot);
    var t = qualTotals(qualEffective(currentQual()));
    qualTouchMeta(t.a, t.b);
  }

  /* ---------- 정량 시계열 차트 ---------- */
  function fillSeriesSelect(snapshot) {
    var sel = document.getElementById('seriesSelect');
    if (!sel) return;

    /* 현재값까지 닿는 계열만 남기는 일은 MMQuant.build 가 이미 끝냈다.
       displayRows() 에는 살아남은 계열만 들어온다. */
    var rows = displayRows(snapshot);
    if (!rows.length) { sel.innerHTML = ''; renderDropNote(); return; }

    var names = rows.map(function (r) { return r.name; });
    if (!state.seriesName || names.indexOf(state.seriesName) < 0) state.seriesName = names[0];

    sel.innerHTML = rows.map(function (r) {
      var m = newestOf(r);
      return '<option value="' + U.esc(r.name) + '"' + (r.name === state.seriesName ? ' selected' : '') + '>' +
        '[' + U.esc(r.cycle) + '] ' + U.esc(r.name) +
        (m ? ' · 최신 ' + fmtYm(m) : '') +
        (r.extended ? ' · ' + r.extCount + '개월 확장' : '') + '</option>';
    }).join('');

    renderDropNote();
  }

  /**
   * 무엇을 뺐는지 화면에 밝힌다.
   * 조용히 사라지면 '데이터가 유실됐다'와 구분이 안 되므로 개수를 반드시 적는다.
   */
  function renderDropNote() {
    var host = document.getElementById('seriesDropNote');
    if (!host) return;

    var Q = global.MMQuant;
    var st = Q ? Q.state() : null;
    var dropped = (st && st.dropped) || [];

    if (!dropped.length) { host.textContent = ''; host.hidden = true; return; }

    host.hidden = false;
    host.innerHTML = '<b>현재값까지 이어지지 않는 ' + dropped.length + '개 계열은 목록에서 제외했습니다</b>' +
      ' (원본 ' + U.esc(String(st.total || 0)) + '계열 → 남은 ' + U.esc(String(st.kept || 0)) + '계열). ' +
      '원본 워크북 파일과 저장된 기준 시점 기록은 그대로입니다.';
  }

  function renderSeriesChart(snapshot) {
    var Q = global.MMQuant;
    var rows = displayRows(snapshot);
    var row = rows.filter(function (r) { return r.name === state.seriesName; })[0];

    /* 확장값이 준비된 계열은 2022년 이후까지 이어서 그린다 */
    if (row && Q && row.months && row.months.length) {
      var pts = Q.chartPoints(row, 60);
      var ds = [{ label: row.name, data: pts.values, color: CH.C.blue }];

      /* ECOS 원값을 그대로 쓰므로 이음매 단차가 그래프에 그대로 보인다 */
      var dg = row.extended ? Q.diag(Q.rowByName(row.name)) : null;
      if (dg && dg.ok && dg.rawGap !== null && Math.abs(dg.rawGap) >= 0.3) {
        var seamIdx = -1;
        for (var i = 0; i < pts.labels.length; i++) {
          if (pts.labels[i] === Q.fmtMonth(dg.firstExt)) { seamIdx = i; break; }
        }
        if (seamIdx >= 0) {
          var marker = pts.values.map(function () { return null; });
          marker[seamIdx] = pts.values[seamIdx];
          ds.push({
            label: '단차 지점', data: marker, color: CH.C.amber,
            pointRadius: 5, pointStyle: 'rectRot', noLine: true
          });
        }
      }

      CH.lineChart('seriesChart', pts.labels, ds);

      var sub = document.getElementById('seriesChartSub');
      if (sub) {
        if (row.extended) {
          var gapTxt = (dg && dg.rawGap !== null)
            ? ' · 단차 ' + (dg.rawGap >= 0 ? '+' : '') + dg.rawGap.toFixed(2) + 'p'
            : '';
          /* 부제의 원천 이름은 계열마다 다르다(ECOS·OECD·FRED).
             차트용 행에는 source 가 없으므로 MMQuant 의 원본 계열에서 읽는다. */
          var qr = Q.rowByName(row.name);
          var srcStr = (qr && qr.source) || '';
          var prov = '수집';
          if (/OECD/.test(srcStr)) prov = 'OECD';
          else if (/FRED/.test(srcStr)) prov = 'FRED';
          else if (/ECOS|한국은행/.test(srcStr)) prov = 'ECOS';

          sub.textContent = '기준 ' + Q.fmtMonth(row.lastWb) + ' → ' + prov + ' ' + Q.fmtMonth(row.lastExt) +
            ' (' + row.extCount + '개월 · 보정 없음' + gapTxt + ')';
        } else {
          sub.textContent = '기준 시점 ' + Q.fmtMonth(row.lastWb || '') + ' · 수집 미연결';
        }
      }
      return;
    }

    var dates = (snapshot && snapshot.market && snapshot.market.seriesDates) || [];
    var labels = dates.slice().reverse().map(function (d) { return U.fmtAsOf(d).slice(2); });
    if (!row) {
      CH.lineChart('seriesChart', labels, []);
      return;
    }
    var values = D.ascending(row.values);
    CH.lineChart('seriesChart', labels, [{ label: row.name, data: values, color: CH.C.blue }]);
  }

  function bindControls() {
    var sel = document.getElementById('seriesSelect');
    if (sel && !sel.dataset.bound) {
      sel.dataset.bound = '1';
      sel.addEventListener('change', function () {
        state.seriesName = sel.value;
        renderSeriesChart(state.snapshot);
      });
    }
  }

  function redraw(snapshot) {
    if (!state.snapshot || state.snapshot !== snapshot) return;
    fillSeriesSelect(snapshot);
    renderSeriesChart(snapshot);
  }

  /* 정량 지표 33종 확장 — ECOS·FRED 로 최신까지 잇는다.
     앱이 snapshot=null 로 한 번 렌더한 뒤 진짜 스냅샷이 오므로,
     로딩이 끝나면 '현재' 스냅샷으로 반드시 다시 그린다. */
  function renderQuant(snapshot) {
    var Q = global.MMQuant;
    if (!Q) return;

    if (Q.apply(snapshot)) {
      redraw(snapshot);
      return;
    }

    if (state.loading) return;
    state.loading = true;

    Q.load(snapshot).then(function () {
      state.loading = false;
      var now = state.snapshot;
      if (!now) return;
      if (!Q.apply(now)) return;
      redraw(now);
    }, function (e) {
      state.loading = false;
      console.warn('[overview] 정량 지표 확장 실패', e);
    });
  }

  global.MMMarketPanels = {
    render: function (snapshot) {
      state.snapshot = snapshot;
      bindControls();
      bindQual();
      renderQual(snapshot);
      fillSeriesSelect(snapshot);
      renderSeriesChart(snapshot);
      renderQuant(snapshot);
    }
  };
})(window);
