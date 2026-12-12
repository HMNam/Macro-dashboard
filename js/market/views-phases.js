/* =========================================================
   뷰: 7국면 판정 (DATA_7국면)
   ---------------------------------------------------------
   - 원본 시트의 체크 상태를 초기값으로 사용
   - 뉴스/지표 검수하며 항목을 켜고 끄면 국면 점수 재계산
   - 체크 상태와 검수 메모는 브라우저에 저장 (스냅샷과 분리)
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;
  var CH = global.MMCharts;

  var LS_KEY = 'mm.phase-checks.v1';
  var NEWS_KEY = 'mm.phase-news.v1';

  var state = {
    snapshot: null,
    phases: [],
    checks: {},     // "phase|type|text" -> true/false
    news: []
  };

  /* ---------------- 저장 ---------------- */
  function readJSON(key, fallback) {
    try {
      var raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (e) { return fallback; }
  }

  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); return true; }
    catch (e) { console.warn('[phases] 저장 실패', e); return false; }
  }

  function itemKey(phaseIndex, type, text) {
    return phaseIndex + '|' + type + '|' + text;
  }

  /** 원본 체크 상태를 기본값으로, 사용자가 바꾼 값이 있으면 그것을 우선 */
  function syncChecks(phases) {
    var saved = readJSON(LS_KEY, {});
    var next = {};
    phases.forEach(function (p) {
      (p.situations || []).forEach(function (text, i) {
        var k = itemKey(p.index, 'situation', text);
        next[k] = saved.hasOwnProperty(k) ? !!saved[k] : !!(p.situationChecks && p.situationChecks[i]);
      });
      (p.indicators || []).forEach(function (text, i) {
        var k = itemKey(p.index, 'indicator', text);
        next[k] = saved.hasOwnProperty(k) ? !!saved[k] : !!(p.indicatorChecks && p.indicatorChecks[i]);
      });
    });
    state.checks = next;
    writeJSON(LS_KEY, next);
  }

  function isChecked(phaseIndex, type, text) {
    return !!state.checks[itemKey(phaseIndex, type, text)];
  }

  function toggle(phaseIndex, type, text) {
    var k = itemKey(phaseIndex, type, text);
    state.checks[k] = !state.checks[k];
    writeJSON(LS_KEY, state.checks);
  }

  /* ---------------- 국면 점수 ---------------- */
  /** 각 국면의 체크율 = (체크된 항목 수) / (전체 항목 수) */
  function phaseScores() {
    return state.phases.map(function (p) {
      var total = 0, hit = 0;
      (p.situations || []).forEach(function (t) {
        total++;
        if (isChecked(p.index, 'situation', t)) hit++;
      });
      (p.indicators || []).forEach(function (t) {
        total++;
        if (isChecked(p.index, 'indicator', t)) hit++;
      });
      return {
        index: p.index,
        label: p.label,
        tagline: p.tagline,
        prep: p.prep,
        total: total,
        hit: hit,
        rate: total ? (hit / total) * 100 : 0
      };
    }).filter(function (p) { return p.total > 0; });
  }

  function leadingPhase(scores) {
    if (!scores.length) return null;
    // 체크가 전혀 없으면 판정 보류
    var anyHit = scores.some(function (s) { return s.hit > 0; });
    if (!anyHit) return null;
    return scores.slice().sort(function (a, b) {
      if (b.hit !== a.hit) return b.hit - a.hit;
      return b.rate - a.rate;
    })[0];
  }

  function phaseTone(index) {
    // 0~1 침체/점화, 2~3 회복/붐, 4~6 하락
    var tones = ['#ff6b6b', '#f5b544', '#4ade80', '#2dd4bf', '#a78bfa', '#4d8dff', '#6f7c8f'];
    return tones[index] || '#6f7c8f';
  }

  /* ---------------- 렌더 ---------------- */
  function renderNow() {
    var host = document.getElementById('phaseNow');
    var sub = document.getElementById('phaseNowSub');
    if (!host) return;

    if (!state.phases.length) {
      host.innerHTML = '<div class="empty">DATA_7국면 시트를 찾지 못했습니다.</div>';
      return;
    }

    var scores = phaseScores();
    var lead = leadingPhase(scores);
    var checked = scores.reduce(function (a, s) { return a + s.hit; }, 0);
    var total = scores.reduce(function (a, s) { return a + s.total; }, 0);

    if (sub) sub.textContent = '체크 ' + checked + ' / ' + total + ' 항목';

    if (!lead) {
      host.innerHTML =
        '<div class="empty" style="padding:20px 0">아직 체크된 항목이 없습니다.<br>' +
        '아래 체크리스트에서 뉴스·지표를 검수하며 해당 항목을 켜면 국면이 판정됩니다.</div>';
      return;
    }

    var runnerUp = scores.slice().sort(function (a, b) { return b.hit - a.hit; })[1];
    var color = phaseTone(lead.index);

    host.innerHTML = '' +
      '<div style="display:flex;align-items:baseline;gap:10px;flex-wrap:wrap">' +
        '<div style="font-size:30px;font-weight:800;letter-spacing:-1px;color:' + color + '">' + lead.index + ' 국면</div>' +
        '<span class="tag" style="border-color:' + color + '55;color:' + color + '">' +
          U.esc(lead.tagline || lead.label) + '</span>' +
      '</div>' +
      '<div class="ratio" style="margin-top:10px">' +
        '<div class="ratio-track"><span style="width:' + lead.rate.toFixed(1) + '%;background:' + color + '"></span>' +
        '<span style="flex:1;background:rgba(255,255,255,0.08)"></span></div>' +
        '<div class="ratio-legend"><span>일치 ' + lead.hit + ' / ' + lead.total + ' 항목</span>' +
        '<span>' + lead.rate.toFixed(0) + '%</span></div>' +
      '</div>' +
      (runnerUp && runnerUp.hit > 0
        ? '<p class="small muted" style="margin:10px 0 0">차순위: ' + runnerUp.index + '국면 (' +
          runnerUp.hit + '개 일치) — 국면은 겹쳐서 나타날 수 있습니다.</p>'
        : '') +
      (lead.prep
        ? '<div class="note-block" style="margin-top:12px"><h3>다음 국면으로의 채비</h3><p>' +
          U.esc(lead.prep) + '</p></div>'
        : '');
  }

  function renderChart() {
    var scores = phaseScores();
    CH.barChart(
      'phaseChart',
      scores.map(function (s) { return s.index + '국면'; }),
      scores.map(function (s) { return s.hit; }),
      scores.map(function (s) { return phaseTone(s.index); })
    );
  }

  function renderBlocks() {
    var host = document.getElementById('phaseBlocks');
    var sub = document.getElementById('phaseCheckSub');
    if (!host) return;

    if (!state.phases.length) {
      host.innerHTML = '<div class="empty">데이터가 없습니다.</div>';
      return;
    }
    if (sub) sub.textContent = state.phases.length + '개 국면';

    host.innerHTML = state.phases.map(function (p) {
      var color = phaseTone(p.index);
      var sitRows = (p.situations || []).map(function (t) {
        var on = isChecked(p.index, 'situation', t);
        return checkRow(p.index, 'situation', t, on, '상황');
      }).join('');
      var indRows = (p.indicators || []).map(function (t) {
        var on = isChecked(p.index, 'indicator', t);
        return checkRow(p.index, 'indicator', t, on, '지표');
      }).join('');

      return '' +
        '<details class="phase-block" ' + (p.index === 0 ? 'open' : '') + ' style="border-left-color:' + color + '">' +
          '<summary>' +
            '<span class="phase-name" style="color:' + color + '">' + U.esc(p.label) + '</span>' +
            '<span class="cell-sub">' + (p.situations || []).length + ' 상황 · ' + (p.indicators || []).length + ' 지표</span>' +
          '</summary>' +
          '<div class="phase-body">' +
            (sitRows ? '<div class="phase-col"><h4>상황</h4>' + sitRows + '</div>' : '') +
            (indRows ? '<div class="phase-col"><h4>인디케이터</h4>' + indRows + '</div>' : '') +
          '</div>' +
        '</details>';
    }).join('');

    // 이벤트 위임
    host.onclick = function (e) {
      var row = e.target.closest('[data-check]');
      if (!row) return;
      var phaseIndex = Number(row.getAttribute('data-phase'));
      var type = row.getAttribute('data-type');
      var text = row.getAttribute('data-text');
      toggle(phaseIndex, type, text);
      row.classList.toggle('on');
      row.setAttribute('aria-pressed', row.classList.contains('on') ? 'true' : 'false');
      renderNow();
      renderChart();
    };
  }

  function checkRow(phaseIndex, type, text, on, label) {
    return '' +
      '<button type="button" class="check-row' + (on ? ' on' : '') + '"' +
        ' data-check="1" data-phase="' + phaseIndex + '" data-type="' + type + '"' +
        ' data-text="' + U.esc(text) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' +
        '<span class="check-box" aria-hidden="true">' + (on ? '✓' : '') + '</span>' +
        '<span class="check-text">' + U.esc(text) + '</span>' +
      '</button>';
  }

  /* ---------------- 뉴스 검수 ---------------- */
  function renderNews() {
    var host = document.getElementById('newsList');
    if (!host) return;
    if (!state.news.length) {
      host.innerHTML = '<div class="empty">기록된 검수 메모가 없습니다. 뉴스·지표를 확인하며 국면 판단 근거를 남겨보세요.</div>';
      return;
    }
    host.innerHTML = state.news.map(function (n, i) {
      return '' +
        '<div class="news-row">' +
          '<span class="tag" style="border-color:' + phaseTone(n.phase) + '55;color:' + phaseTone(n.phase) + '">' +
            n.phase + '국면</span>' +
          '<span style="flex:1;min-width:0">' +
            '<span style="display:block;font-size:12.5px">' + U.esc(n.text) + '</span>' +
            '<span class="cell-sub">' + U.esc(U.fmtDateTime(n.at)) + '</span>' +
          '</span>' +
          '<button type="button" class="mm-btn mm-btn-small mm-btn-ghost" data-news-del="' + i + '">삭제</button>' +
        '</div>';
    }).join('');

    host.onclick = function (e) {
      var btn = e.target.closest('[data-news-del]');
      if (!btn) return;
      var idx = Number(btn.getAttribute('data-news-del'));
      state.news.splice(idx, 1);
      writeJSON(NEWS_KEY, state.news);
      renderNews();
    };
  }

  function bindNews() {
    var sel = document.getElementById('newsPhase');
    var input = document.getElementById('newsInput');
    var add = document.getElementById('newsAdd');
    if (sel && !sel.dataset.bound) {
      sel.dataset.bound = '1';
      sel.innerHTML = (state.phases.length ? state.phases : [{ index: 0, label: '0국면' }])
        .map(function (p) {
          return '<option value="' + p.index + '">' + U.esc(p.label) + '</option>';
        }).join('');
    }
    if (add && !add.dataset.bound) {
      add.dataset.bound = '1';
      add.addEventListener('click', function () {
        var text = (input && input.value || '').trim();
        if (!text) { U.toast('뉴스 요약을 입력하세요.'); return; }
        state.news.unshift({
          text: text,
          phase: Number(sel && sel.value || 0),
          at: new Date().toISOString()
        });
        writeJSON(NEWS_KEY, state.news);
        if (input) input.value = '';
        renderNews();
        U.toast('검수 메모를 기록했습니다.');
      });
      if (input) {
        input.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') add.click();
        });
      }
    }
  }

  global.MMViewPhases = {
    render: function (snapshot) {
      state.snapshot = snapshot;
      state.phases = (snapshot && snapshot.data && snapshot.data.phases && snapshot.data.phases.phases) || [];

      // 원본 체크 상태를 phases 에 주입 (parse-data 는 항목 텍스트만 보관)
      var items = (snapshot && snapshot.data && snapshot.data.phases && snapshot.data.phases.items) || [];
      state.phases.forEach(function (p) {
        p.situationChecks = [];
        p.indicatorChecks = [];
      });
      items.forEach(function (it) {
        var p = state.phases.filter(function (x) { return x.index === it.phase; })[0];
        if (!p) return;
        if (it.situation) p.situationChecks.push(!!it.checkedSituation);
        if (it.indicator) p.indicatorChecks.push(!!it.checkedIndicator);
      });

      syncChecks(state.phases);
      state.news = readJSON(NEWS_KEY, []);

      bindNews();
      renderNow();
      renderChart();
      renderBlocks();
      renderNews();
    }
  };
})(window);
