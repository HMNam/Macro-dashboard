/* =========================================================
   뷰: 김영익 경제지표
   ---------------------------------------------------------
   DATA_경제지표 시트의 A·B(제목) / C(출처) / D(지침, 붉은 글씨 = 핵심)를
   MMEconEngine 이 해석한 결과로 그린다.
   · 지표마다: 판정 배지 · 현재값 · 자기 시계열 차트 · 지침 원문(핵심 강조)
               · 지침 적용 코멘트 · 미연결 항목 · 출처(원 C열 → 현재 파이프라인)
   · MMLive(실시간 보조 수집)는 다른 모듈(history/views-update)이 쓰므로 유지
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var CH = global.MMCharts;
  var C = global.MMCollect;
  var E = global.MMEconEngine;

  var state = { snapshot: null, live: null, loading: false, econ: null, pending: {}, msg: {} };

  /* ---------------- 실시간 보조 수집 (기존 계약 유지) ---------------- */
  async function loadLive(force) {
    if (state.loading) return state.live;
    if (state.live && !force) return state.live;
    state.loading = true;
    var out = { ecos: null, fng: null, fx: null, mult: null, cpiYoY: null, errors: [] };
    var results = await Promise.allSettled([
      (async function () {
        var res = await fetch('data/feeds/ecos-manifest.json', { cache: 'no-store' });
        if (!res.ok) throw new Error('매니페스트 HTTP ' + res.status);
        var man = await res.json();
        return C.loadEcosFeeds(man.series);
      })(),
      C.fetchFearGreed(),
      C.fetchFx()
    ]);
    if (results[0].status === 'fulfilled') {
      out.ecos = results[0].value;
      if (out.ecos.errors && out.ecos.errors.length) out.errors.push.apply(out.errors, out.ecos.errors);
      out.mult = C.deriveMoneyMultiplier(out.ecos.series.m2, out.ecos.series.baseMoney);
      out.cpiYoY = C.deriveCpiYoY(out.ecos.series.cpi);
    } else out.errors.push('ECOS: ' + (results[0].reason && results[0].reason.message));
    if (results[1].status === 'fulfilled') out.fng = results[1].value;
    else out.errors.push('Fear&Greed: ' + (results[1].reason && results[1].reason.message));
    if (results[2].status === 'fulfilled') out.fx = results[2].value;
    else out.errors.push('환율: ' + (results[2].reason && results[2].reason.message));
    out.loadedAt = new Date();
    state.live = out;
    state.loading = false;
    return out;
  }
  global.MMLive = { load: loadLive, current: function () { return state.live; } };

  /* ---------------- 표시 도우미 ---------------- */
  var ST = {
    pos:  { label: '우호', cls: 'eg-pos' },
    neu:  { label: '중립', cls: 'eg-neu' },
    warn: { label: '주의', cls: 'eg-warn' },
    neg:  { label: '경계', cls: 'eg-neg' },
    na:   { label: '미연결', cls: 'eg-na' }
  };
  function badge(s) { var x = ST[s] || ST.na; return '<span class="eg-badge ' + x.cls + '">' + x.label + '</span>'; }

  function guideHtml(it) {
    if (!it.guide) return '<p class="eg-guide-empty">D열 지침이 비어 있습니다.</p>';
    var html = U.esc(it.guide);
    (it.keys || []).slice().sort(function (a, b) { return b.length - a.length; }).forEach(function (k) {
      var ek = U.esc(String(k).trim());
      if (ek.length < 2) return;
      var i = html.indexOf(ek);
      if (i >= 0 && html.slice(0, i).lastIndexOf('<mark') <= html.slice(0, i).lastIndexOf('</mark>')) {
        html = html.slice(0, i) + '<mark class="eg-key">' + ek + '</mark>' + html.slice(i + ek.length);
      }
    });
    return '<p class="eg-guide-text">' + html + '</p>';
  }

  function host(url) {
    var m = String(url || '').match(/https?:\/\/([^\/\s]+)/);
    return m ? m[1].replace(/^www\./, '') : '';
  }

  function sourceLine(r, man, rel) {
    var it = r.item;
    if (r.pipeline) {
      var R = rel && rel[r.pipeline];
      return '<div class="eg-src">' +
        '<span>출처(C열, 사용자 지정): <a href="' + U.esc(it.source) + '" target="_blank" rel="noopener">' + U.esc(host(it.source)) + '</a> 보도자료</span>' +
        (R ? '<span>현재 반영: ' + U.esc(R.title) + (R.released ? ' (' + U.esc(R.released) + ' 공표)' : '') + ' · ' + (R.origin === 'base' ? '기준 데이터' : R.origin === 'table' ? '대시보드에서 반영' : '이 브라우저에만 반영') + '</span>' : '') +
      '</div>';
    }
    var ids = Object.keys(man.series).filter(function (id) {
      return (r._uses || []).indexOf(id) >= 0;
    });
    var cur = ids.map(function (id) { return man.series[id].source; });
    var old = host(it.source);
    return '<div class="eg-src">' +
      '<span>원 출처(C열): ' + (old ? '<a href="' + U.esc(String(it.source).split(/\s+/)[0]) + '" target="_blank" rel="noopener">' + U.esc(old) + '</a>' : '-') + '</span>' +
      (cur.length ? '<span>현재 파이프라인: ' + U.esc(uniq(cur).join(' · ')) + '</span>' : '') +
    '</div>';
  }
  function uniq(a) { var s = {}; return a.filter(function (x) { if (s[x]) return false; s[x] = 1; return true; }); }

  /* 분석기별로 어떤 계열을 쓰는지 (출처 표기용) */
  var USES = {
    industry: ['lead', 'coinc', 'inv', 'shp'],
    trade: ['cliKOR', 'exports', 'imports'],
    fiscal: ['debt', 'balance'],
    employment: ['unemp', 'employed'],
    prices: ['cpiYoY'],
    rates: ['kr10', 'kr3m', 'us10', 'us2', 'baseRate'],
    flow: [],
    fx: ['fx'],
    bop: ['ca'],
    money: ['m2', 'baseMoney'],
    gdp: ['gap', 'gdp'],
    bsiBok: ['bsi', 'csi'],
    bsiKeri: []
  };

  /* ---------------- 보도자료 파이프라인 패널 ---------------- */
  var DUE = { ok: ['eg-pos', '최신'], soon: ['eg-warn', '공표 임박'], late: ['eg-neg', '갱신 필요'], na: ['eg-na', '-'] };
  function pipeHtml(r, rel) {
    var key = r.pipeline;
    var RS = global.MMReleaseStore;
    var meta = (RS && RS.META[key]) || {};
    var R = rel && rel[key];
    var due = R ? DUE[R.status] || DUE.na : DUE.na;
    var p = state.pending[key], m = state.msg[key];
    var dueTxt = '';
    if (R && R.next) {
      var d = R.due.days;
      dueTxt = '다음: ' + R.next.label + ' · 예정 ' + R.next.due +
        (d === null ? '' : d > 0 ? ' (' + d + '일 지남)' : d === 0 ? ' (오늘)' : ' (' + (-d) + '일 남음)');
    }
    return '' +
      '<details class="eg-block eg-pipe" data-pipe="' + U.esc(key) + '"' + ((R && R.status === 'late') || p || m ? ' open' : '') + '>' +
        '<summary><span class="eg-badge ' + due[0] + '">' + due[1] + '</span> 보도자료 파이프라인 · ' + U.esc(meta.cadence || '') + '</summary>' +
        '<div class="eg-pipe-body">' +
          (R ? '<p class="eg-pipe-now">반영됨: <b>' + U.esc(R.title) + '</b>' + (R.released ? ' · ' + U.esc(R.released) + ' 공표' : '') + ' · 보도자료 ' + R.count + '건 병합<br>' + U.esc(dueTxt) + '</p>' : '') +
          '<ol class="eg-pipe-how">' + (meta.how || []).map(function (h) { return '<li>' + U.esc(h) + '</li>'; }).join('') + '</ol>' +
          '<div class="eg-pipe-act">' +
            '<a class="mm-btn mm-btn-ghost" href="' + U.esc(meta.list || '#') + '" target="_blank" rel="noopener">보도자료 목록 열기 ↗</a>' +
            '<label class="mm-btn eg-file">보도자료 올리기 (' + U.esc(meta.accept || '') + ')' +
              '<input type="file" data-pipe-file="' + U.esc(key) + '" accept="' + (key === 'bok_flow' ? '.pdf,application/pdf' : '.xlsx,.xls') + '" hidden>' +
            '</label>' +
          '</div>' +
          (p ? '<div class="eg-pipe-preview"><b>읽은 내용 확인</b> — ' + U.esc(p.summary) +
            '<div class="eg-pipe-act"><button type="button" class="mm-btn" data-pipe-save="' + U.esc(key) + '">이 숫자로 반영</button>' +
            '<button type="button" class="mm-btn mm-btn-ghost" data-pipe-cancel="' + U.esc(key) + '">취소</button></div></div>' : '') +
          (m ? '<p class="eg-pipe-msg ' + (m.ok ? 'ok' : 'err') + '">' + U.esc(m.text) + '</p>' : '') +
          '<p class="eg-pipe-note">파일 자체는 저장하지 않고, 표에서 뽑은 숫자만 econ_releases 테이블(및 이 브라우저 백업)에 저장합니다. 같은 기간을 다시 올리면 교체되고, 이전 분기가 개정되면 공표일이 늦은 값을 씌니다.</p>' +
        '</div>' +
      '</details>';
  }

  function summarizeParsed(p) {
    if (p.source === 'bok_flow') {
      var s = p.sector, n = p.quarters.length - 1;
      return p.title + (p.released ? ' (' + p.released + ' 공표)' : '') + ' · 기간 ' + p.quarters[0] + '~' + p.quarters[n] +
        ' · 최신 순자금운용: 가계 ' + s.hh[n] + ', 기업 ' + s.corp[n] + ', 정부 ' + s.gov[n] + ', 국외 ' + s.row[n] + '조원 · 검산(국내=−국외) 통과';
    }
    var o = p.outlook.v, a = p.actual.v;
    return p.title + ' · 전망치 ' + o.length + '개월(최신 ' + o[o.length - 1] + ') · 실적치 ' + a.length + '개월(최신 ' + a[a.length - 1] + ') · 부문 ' + Object.keys(p.sectors || {}).length + '개';
  }

  function cardHtml(r, man, rel) {
    var it = r.item;
    r._uses = USES[r.id] || [];
    var metrics = r.metrics.map(function (m) {
      return '<div class="eg-metric"><span class="eg-m-label">' + U.esc(m.label) + '</span>' +
        '<span class="eg-m-value mono">' + U.esc(m.value) + '</span>' +
        '<span class="eg-m-sub">' + U.esc(m.sub || '') + '</span></div>';
    }).join('');
    var charts = r.charts.map(function (c) {
      return '<figure class="eg-chart"><figcaption>' + U.esc(c.title) + '</figcaption>' +
        '<div class="eg-chart-box"><canvas id="' + U.esc(c.id) + '" role="img" aria-label="' + U.esc(c.title) + '"></canvas></div></figure>';
    }).join('');
    var sigs = r.signals.map(function (s) {
      return '<li class="eg-sig">' + badge(s.status) +
        (s.key ? '<span class="eg-keytag" title="D열 붉은 글씨(핵심 지침)에 해당">핵심</span>' : '') +
        '<span class="eg-sig-text">' + U.esc(s.text) + '</span></li>';
    }).join('');
    var miss = r.missing.map(function (m) {
      return '<li><b>' + U.esc(m.label) + '</b> — ' + U.esc(m.reason) + '</li>';
    }).join('');
    return '' +
      '<article class="card eg-card ' + (ST[r.status] || ST.na).cls + '-edge" id="eg-' + U.esc(r.id) + '" data-status="' + U.esc(r.status) + '">' +
        '<header class="eg-head">' +
          '<div class="eg-head-l">' +
            '<span class="eg-cat">' + U.esc(it.category) + '</span>' +
            '<h3>' + U.esc(it.title) + ' <span class="eg-cycle">' + U.esc(it.cycle || '') + '</span></h3>' +
          '</div>' +
          '<div class="eg-head-r">' + badge(r.status) +
            (r.latest ? '<span class="eg-latest">최신 ' + U.esc(fmtT(r.latest)) + '</span>' : '') +
          '</div>' +
        '</header>' +
        (r.headline ? '<p class="eg-headline">' + U.esc(r.headline) + '</p>' : '') +
        (metrics ? '<div class="eg-metrics">' + metrics + '</div>' : '') +
        (charts ? '<div class="eg-charts">' + charts + '</div>' : '') +
        (sigs ? '<div class="eg-block"><h4>지침 적용 해석</h4><ul class="eg-sigs">' + sigs + '</ul></div>' : '') +
        (r.note ? '<p class="eg-note">' + U.esc(r.note) + '</p>' : '') +
        (r.reportNotes && r.reportNotes.length ? '<details class="eg-block eg-guide"><summary>보도자료 요지 · ' + U.esc(r.reportTitle || '') + '</summary><ul class="eg-report">' +
          r.reportNotes.map(function (t) { return '<li>' + U.esc(t) + '</li>'; }).join('') + '</ul></details>' : '') +
        '<details class="eg-block eg-guide"' + ((it.keys && it.keys.length) ? '' : '') + '>' +
          '<summary>D열 지침 원문' + ((it.keys && it.keys.length) ? ' · <span class="eg-key-legend">붉은 글씨 ' + it.keys.length + '곳</span>' : '') + '</summary>' +
          guideHtml(it) +
        '</details>' +
        (miss ? '<div class="eg-block eg-miss"><h4>연결하지 못한 항목 (판정에서 제외)</h4><ul>' + miss + '</ul></div>' : '') +
        (r.pipeline ? pipeHtml(r, rel) : '') +
        sourceLine(r, man, rel) +
      '</article>';
  }

  function fmtT(k) {
    k = String(k || '');
    if (/^\d{6}$/.test(k)) return k.slice(0, 4) + '.' + k.slice(4);
    if (/^\d{4}Q\d$/.test(k)) return k.slice(0, 4) + ' ' + k.slice(4);
    if (/^\d{4}$/.test(k)) return k + '년';
    return k;
  }

  function renderSummary(res) {
    var el = document.getElementById('econSummary');
    if (!el) return;
    var s = res.summary;
    var order = ['pos', 'neu', 'warn', 'neg', 'na'];
    var counts = order.map(function (k) {
      return '<span class="eg-count ' + ST[k].cls + '"><b>' + (s.counts[k] || 0) + '</b>' + ST[k].label + '</span>';
    }).join('');
    var chips = res.results.map(function (r) {
      return '<a class="eg-chip ' + (ST[r.status] || ST.na).cls + '" href="#eg-' + U.esc(r.id) + '" data-target="eg-' + U.esc(r.id) + '">' +
        '<span class="eg-chip-t">' + U.esc(r.item.title.replace(/\s*\(.*\)$/, '')) + '</span>' +
        '<span class="eg-chip-h">' + U.esc(r.headline || ST[r.status].label) + '</span></a>';
    }).join('');
    var keyLines = [];
    res.results.forEach(function (r) {
      r.signals.forEach(function (sg) {
        if (sg.key && (sg.status === 'neg' || sg.status === 'warn' || sg.status === 'pos')) keyLines.push({ r: r, s: sg });
      });
    });
    var rank = { neg: 0, warn: 1, pos: 2 };
    keyLines.sort(function (a, b) { return rank[a.s.status] - rank[b.s.status]; });
    var keys = keyLines.slice(0, 6).map(function (x) {
      return '<li>' + badge(x.s.status) + '<b>' + U.esc(x.r.item.title) + '</b> ' + U.esc(firstSentence(x.s.text)) + '</li>';
    }).join('');
    el.innerHTML = '' +
      '<div class="eg-sum-top">' +
        '<div class="eg-stance"><span class="eg-stance-label">지침 기반 종합</span>' +
          '<span class="eg-stance-v">' + U.esc(s.stance) + '</span>' +
          '<span class="eg-stance-sub">연결 ' + s.linked + ' / ' + s.total + '개 지표 · 점수 ' + (s.score === null ? '-' : (s.score > 0 ? '+' : '') + s.score.toFixed(2)) + ' (−1 경계 ~ +1 우호)</span></div>' +
        '<div class="eg-counts">' + counts + '</div>' +
      '</div>' +
      '<div class="eg-chips">' + chips + '</div>' +
      (keys ? '<div class="eg-keys"><h4>핵심 지침(붉은 글씨) 신호</h4><ul>' + keys + '</ul></div>' : '') +
      '<p class="eg-disclaimer">판정은 D열 지침을 각 지표의 최신값과 그 지표 자신의 과거 흐름에 기계적으로 적용한 결과입니다. 자료가 없는 지침은 판정하지 않고 "미연결"로 남깁니다. 투자 권유가 아닌 판단 보조 자료입니다.</p>';
  }
  function firstSentence(t) {
    var m = String(t).match(/^(.+?[.다])\s/);
    var s = m ? m[1] : String(t);
    return s.length > 140 ? s.slice(0, 138) + '…' : s;
  }

  function renderSources(res) {
    var el = document.getElementById('econSources');
    if (!el) return;
    var checks = res.manifest.sourceChecks || [];
    el.innerHTML = '<ul class="eg-src-list">' + checks.map(function (c) {
      return '<li><span class="mono">' + U.esc(c.old) + '</span> <span class="eg-src-st">' + U.esc(c.status) + '</span> → ' + U.esc(c.now) + '</li>';
    }).join('') + '</ul>' +
    (res.errors.length ? '<p class="small" style="color:#f5b544;margin:8px 0 0">읽지 못한 계열: ' + U.esc(res.errors.join(' / ')) + '</p>' : '');
  }

  function drawCharts(res) {
    res.results.forEach(function (r) {
      r.charts.forEach(function (c) {
        if (c.type === 'bar') CH.barChart(c.id, c.labels, c.values, c.colors);
        else if (c.type === 'mbar') CH.groupBarChart(c.id, c.labels, c.datasets);
        else CH.lineChart(c.id, c.labels, c.datasets.map(function (d) {
          return { label: d.label, data: d.data, color: d.color, borderWidth: d.borderWidth, borderDash: d.borderDash, tension: d.isRef ? 0 : 0.25, pointHoverRadius: d.isRef ? 0 : 4 };
        }));
      });
    });
    // 범례가 필요한 다계열 차트는 캡션 아래 범례를 붙인다
    res.results.forEach(function (r) {
      r.charts.forEach(function (c) {
        if ((c.type !== 'line' && c.type !== 'mbar') || c.datasets.length < 2) return;
        var cv = document.getElementById(c.id);
        if (!cv) return;
        var fig = cv.closest('figure');
        if (!fig || fig.querySelector('.eg-legend')) return;
        var lg = document.createElement('div');
        lg.className = 'eg-legend';
        lg.innerHTML = c.datasets.map(function (d) {
          return '<span><i style="background:' + d.color + (d.isRef ? ';opacity:.6' : '') + '"></i>' + U.esc(d.label) + '</span>';
        }).join('');
        fig.appendChild(lg);
      });
    });
  }

  function renderAll(res) {
    var wrap = document.getElementById('econGuideCards');
    if (!wrap) return;
    var sub = document.getElementById('econBigSub');
    if (sub) sub.textContent = res.guide.sourceFile + ' · ' + res.results.length + '개 지표 · ' + U.fmtDateTime(res.loadedAt) + ' 계산';
    renderSummary(res);
    wrap.innerHTML = res.results.map(function (r) { return cardHtml(r, res.manifest, res.releases); }).join('');
    renderSources(res);
    drawCharts(res);
    wrap.setAttribute('data-econ', 'settled');
    bindChips();
    bindPipes(wrap);
  }

  /* ---------------- 업로드 → 파싱 → 확인 → 저장 ---------------- */
  function rerenderCard(key) {
    if (state.econ) renderAll(state.econ);
    var el = document.querySelector('.eg-pipe[data-pipe="' + key + '"]');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  function bindPipes(wrap) {
    if (wrap.dataset.pipeBound) return;
    wrap.dataset.pipeBound = '1';
    wrap.addEventListener('change', async function (e) {
      var inp = e.target;
      if (!inp || !inp.getAttribute || !inp.getAttribute('data-pipe-file')) return;
      var key = inp.getAttribute('data-pipe-file');
      var file = inp.files && inp.files[0];
      if (!file) return;
      delete state.pending[key];
      state.msg[key] = { ok: true, text: file.name + ' 읽는 중…' };
      rerenderCard(key);
      try {
        if (!global.MMRelease) throw new Error('보도자료 해석 모듈을 불러오지 못했습니다');
        var parsed = await global.MMRelease.parseFile(file);
        if (parsed.source !== key) {
          throw new Error('이 칸은 ' + (key === 'bok_flow' ? '한국은행 자금순환 PDF' : '한경협 BSI 통계편 xlsx') + '용입니다. 올린 파일은 ' + (parsed.source === 'bok_flow' ? '자금순환' : 'BSI') + ' 자료입니다.');
        }
        state.pending[key] = { parsed: parsed, fileName: file.name, summary: summarizeParsed(parsed) };
        delete state.msg[key];
      } catch (err) {
        state.msg[key] = { ok: false, text: '읽지 못했습니다: ' + err.message + ' (아무것도 저장하지 않았습니다)' };
      }
      inp.value = '';
      rerenderCard(key);
    });
    wrap.addEventListener('click', async function (e) {
      var t = e.target.closest && e.target.closest('[data-pipe-save],[data-pipe-cancel]');
      if (!t) return;
      var key = t.getAttribute('data-pipe-save') || t.getAttribute('data-pipe-cancel');
      if (t.hasAttribute('data-pipe-cancel')) { delete state.pending[key]; delete state.msg[key]; rerenderCard(key); return; }
      var p = state.pending[key];
      if (!p) return;
      t.disabled = true;
      try {
        var r = await global.MMReleaseStore.save(p.parsed, p.fileName);
        delete state.pending[key];
        state.msg[key] = r.where === 'table'
          ? { ok: true, text: p.parsed.title + ' 반영 완료 (econ_releases 테이블 저장).' }
          : { ok: false, text: p.parsed.title + '는 이 브라우저에만 반영했습니다. 테이블 저장 실패: ' + r.error };
        await renderEcon(true);
        rerenderCard(key);
      } catch (err) {
        state.msg[key] = { ok: false, text: '저장 실패: ' + err.message };
        rerenderCard(key);
      }
    });
  }

  function bindChips() {
    var el = document.getElementById('econSummary');
    if (!el || el.dataset.bound) return;
    el.dataset.bound = '1';
    el.addEventListener('click', function (e) {
      var a = e.target.closest && e.target.closest('.eg-chip');
      if (!a) return;
      e.preventDefault();
      var t = document.getElementById(a.getAttribute('data-target'));
      if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  function renderEcon(force) {
    var wrap = document.getElementById('econGuideCards');
    if (!wrap || !E) return Promise.resolve(null);
    if (!state.econ) wrap.innerHTML = '<div class="empty">지표 계열을 불러와 지침을 적용하는 중…</div>';
    return E.load(force).then(function (res) {
      state.econ = res;
      renderAll(res);
      return res;
    }).catch(function (e) {
      wrap.setAttribute('data-econ', 'error');
      wrap.innerHTML = '<div class="empty">지표를 불러오지 못했습니다: ' + U.esc(e.message) + '</div>';
      console.warn('[econ] 엔진 실패', e);
    });
  }

  global.MMViewEcon = {
    render: function (snapshot) {
      state.snapshot = snapshot;
      if (state.econ) renderAll(state.econ);
      renderEcon(false);
      loadLive().catch(function (e) { console.warn('[econ] live load 실패', e); });
    },
    refreshLive: function () {
      return Promise.all([loadLive(true), renderEcon(true)]);
    }
  };
})(window);
