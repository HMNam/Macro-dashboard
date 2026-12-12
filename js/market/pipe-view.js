/* =========================================================
   파이프라인 상태 뷰 (업데이트 탭)
   ---------------------------------------------------------
   DB 가 운영 저장소임을 숨기지 않고 그대로 보여준다.
   - 데이터가 어디서 왔는가: DB / 로컬캐시 / 이번에 재계산
   - 언제 마지막으로 썼는가
   - 원본 워크북 마지막 시점 vs 최신 시점
   - 쓰기 실패가 있으면 빨간색으로 그대로 노출
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;

  function srcLabel(src) {
    if (src === 'db') return '<span class="tag teal">DB</span>';
    if (src === 'cache') return '<span class="tag amber">로컬 캐시</span>';
    if (src === 'computed') return '<span class="tag blue">방금 재계산</span>';
    return '<span class="tag">대기</span>';
  }

  function fmtWhen(iso) {
    if (!iso) return '-';
    var d = new Date(iso);
    if (isNaN(d.getTime())) return '-';
    return U.fmtDateTime(d);
  }

  function metric(k, v, n) {
    return '<div class="risk-metric"><span class="k">' + U.esc(k) + '</span>' +
      '<span class="v">' + v + '</span>' +
      '<span class="n">' + U.esc(n || '') + '</span></div>';
  }

  function render() {
    var host = document.getElementById('pipeStatus');
    if (!host) return;
    var sub = document.getElementById('pipeSub');

    var P = global.MMPipe;
    var X = global.MMExt;
    if (!P || !X) {
      if (sub) sub.textContent = '모듈 없음';
      host.innerHTML = '<div class="empty">파이프라인 모듈을 불러오지 못했습니다.</div>';
      return;
    }

    var ps = P.state();
    var xs = X.state();
    var sm = X.summary();

    if (!xs.loaded) {
      if (sub) sub.textContent = ps.dbError ? 'DB 읽기 실패' : '준비 중';
      host.setAttribute('data-state', 'collecting');
      host.innerHTML = '<div class="empty">데이터를 준비하는 중…</div>';
      return;
    }

    /* FRED(미국채)만 반영된 중간 단계와, ECOS 까지 끝난 최종 단계를 구분한다.
       구분하지 않으면 '확장 0개월' 이 마치 확장 실패처럼 보인다. */
    var partial = !!(xs.partial || xs.loading);

    if (sub) {
      sub.textContent = (ps.source === 'db' ? 'DB 에서 읽음' :
        ps.source === 'cache' ? '로컬 캐시에서 읽음' :
        ps.source === 'computed' ? '재계산 후 DB 저장' : '확인 중') +
        (ps.savedAt ? ' · ' + fmtWhen(ps.savedAt) : '');
    }

    host.setAttribute('data-state', partial ? 'collecting' : 'settled');

    var rows = sm.rows || [];
    var latest = rows.filter(function (r) { return r.latest !== null; }).sort(function (a, b) {
      return String(b.latestKey).localeCompare(String(a.latestKey));
    })[0];

    var html = '';
    html += '<div class="risk-metric-grid" style="margin-bottom:12px">';
    html += metric('데이터 출처', srcLabel(ps.source),
      ps.source === 'cache' ? 'DB 대신 브라우저 캐시' : '운영 저장소');
    html += metric('DB 계열 수', '<span class="mono">' + rows.length + '</span>',
      P.TABLE + ' 테이블');
    html += metric('최신 시점', '<span class="mono">' + U.esc(sm.latestLabel || '-') + '</span>',
      partial ? 'ECOS 수집 중' : (latest ? U.esc(latest.label) : '자료 없음'));
    html += metric('기준 시점', '<span class="mono">' + U.esc(sm.wbLastLabel || '-') + '</span>',
      '이후 자동 수집');
    html += metric('파이프라인 저장', ps.savedAt ? '<span class="mono">' + U.esc(fmtWhen(ps.savedAt)) + '</span>' : '<span class="tag">미저장</span>',
      ps.fromCache ? '캐시본' : 'DB 기준');
    html += '</div>';

    /* 중간 상태도 숨기지 않는다 */
    if (partial) {
      html += '<p class="small" style="color:#f5b544;margin:0 0 6px">' +
        '한국은행 ECOS 피드를 받는 중입니다. 지금 표는 <b>FRED(미국채)만 반영된 중간 상태</b>라 ' +
        '국고채·회사채의 확장 개월이 아직 0으로 보일 수 있습니다. 끝나면 자동으로 다시 그립니다.</p>';
    }

    /* 오류는 숨기지 않는다 */
    if (ps.dbError) {
      html += '<p class="small" style="color:#ffb0b0;margin:0 0 6px">DB 읽기 실패: ' + U.esc(ps.dbError) + '</p>';
    }
    if (ps.writeError) {
      html += '<p class="small" style="color:#ffb0b0;margin:0 0 6px">DB 쓰기 실패: ' + U.esc(ps.writeError) + '</p>';
    }
    if (xs.saveResult && !xs.saveResult.ok && xs.saveResult.error) {
      html += '<p class="small" style="color:#ffb0b0;margin:0 0 6px">마지막 저장 실패: ' + U.esc(xs.saveResult.error) + '</p>';
    }
    if (xs.ecosErrors && xs.ecosErrors.length) {
      html += '<p class="small" style="color:#f5b544;margin:0 0 6px">일부 ECOS 피드 실패: ' +
        U.esc(xs.ecosErrors.slice(0, 3).join(' / ')) + '</p>';
    }

    /* 계열별 저장 상태 */
    html += '<div class="table-scroll" style="max-height:320px;overflow-y:auto">' +
      '<table class="mm-table"><thead><tr>' +
        '<th scope="col">계열</th>' +
        '<th scope="col" style="text-align:right">기준 시점</th>' +
        '<th scope="col" style="text-align:right">최신</th>' +
        '<th scope="col" style="text-align:right">수집 구간</th>' +
        '<th scope="col">출처</th>' +
        '<th scope="col">접합</th>' +
      '</tr></thead><tbody>';

    html += rows.map(function (r) {
      var seam = r.seamless === true ? '<span class="tag teal">정상</span>'
        : r.seamless === false ? '<span class="tag red">단차</span>'
        : '<span class="tag">검증 불가</span>';
      var extCell = r.extCount > 0
        ? r.extCount + '개월'
        : (partial ? '<span class="tag amber">수집 중</span>' : '<span class="tag">없음</span>');
      return '<tr>' +
        '<td class="name">' + U.esc(r.label) + '</td>' +
        '<td class="num muted">' + U.esc(X.fmtMonth(r.lastWb)) + '</td>' +
        '<td class="num"><b>' + U.esc(X.fmtMonth(r.latestKey)) + '</b></td>' +
        '<td class="num">' + extCell + '</td>' +
        '<td class="cell-sub">' + U.esc(r.latestSource === 'wb' ? '기존' : 'ECOS·FRED') + '</td>' +
        '<td>' + seam + '</td>' +
      '</tr>';
    }).join('');

    html += '</tbody></table></div>';

    html += '<p class="small muted" style="margin:10px 0 0">' +
      '서버에서 주기적으로 도는 크론은 없습니다. “자동”은 <b>접속할 때 DB 를 먼저 읽고, ' +
      'DB 가 낡았으면 ECOS·FRED 로 최신 시점까지 다시 채우는</b> 방식을 뜻합니다.</p>';

    host.innerHTML = html;
  }

  /* ---------------- 확장 워크북 내보내기 ---------------- */

  /**
   * DB·계산 결과를 '빈 구간까지 채운' 엑셀로 만든다.
   * 실제 생성은 MMWorkbook 이 담당한다(원본 시트 구조를 그대로 채우기 때문).
   */
  function exportWorkbook() {
    if (!global.MMWorkbook) throw new Error('워크북 생성 모듈을 불러오지 못했습니다');
    throw new Error('MMWorkbook.build() 를 사용하세요');
  }

  /** 빈 구간을 채운 워크북을 만들어 내려받고, 곧바로 DB 에 적재한다. */
  async function buildAndUpload() {
    var W = global.MMWorkbook;
    if (!W) throw new Error('워크북 생성 모듈을 불러오지 못했습니다');
    if (!global.MMExt || !global.MMExt.state().loaded) {
      throw new Error('아직 데이터를 준비하지 못했습니다. 잠시 후 다시 시도하세요.');
    }
    return W.buildAndUpload();
  }

  function bind() {
    var syncBtn = document.getElementById('pipeSync');
    if (syncBtn && !syncBtn.dataset.bound) {
      syncBtn.dataset.bound = '1';
      syncBtn.addEventListener('click', function () {
        var hint = document.getElementById('pipeHint');
        var snap = global.MMApp && global.MMApp.activeSnapshot ? global.MMApp.activeSnapshot() : null;
        syncBtn.disabled = true;
        if (hint) hint.textContent = 'DB 를 다시 쓰는 중…';
        global.MMExt.reload(snap).then(function () {
          var st = global.MMExt.state();
          render();
          if (hint) {
            hint.textContent = (st.saveResult && st.saveResult.ok)
              ? 'DB 저장 완료 · ' + st.saveResult.written + '계열'
              : '저장 실패: ' + ((st.saveResult && st.saveResult.error) || '알 수 없음');
          }
          if (global.MMExtView) global.MMExtView.refreshAll();
          if (global.MMUtil && global.MMUtil.toast) global.MMUtil.toast('데이터 파이프라인을 갱신했습니다.');
        }, function (e) {
          if (hint) hint.textContent = '갱신 실패: ' + ((e && e.message) || e);
        }).then(function () { syncBtn.disabled = false; });
      });
    }

    var expBtn = document.getElementById('pipeExport');
    if (expBtn && !expBtn.dataset.bound) {
      expBtn.dataset.bound = '1';
      expBtn.addEventListener('click', async function () {
        var hint = document.getElementById('pipeHint');
        expBtn.disabled = true;
        if (hint) hint.textContent = '빈 구간을 채운 워크북을 만드는 중…';
        try {
          var r = await buildAndUpload();
          if (hint) {
            hint.textContent = '워크북 생성 완료 · ' + r.built.months + '시점 · 금리 ' +
              r.built.ratesAdded + '개월 / 통화 ' + r.built.moneyAdded + '개월 추가 · DB 적재 ' +
              (r.imported.ok ? r.imported.written + '계열' : '실패: ' + r.imported.error);
          }
          if (global.MMUtil && global.MMUtil.toast) {
            global.MMUtil.toast(r.imported.ok
              ? '빈 구간을 채운 워크북을 내려받고 DB 에 적재했습니다.'
              : '워크북은 만들었지만 DB 적재에 실패했습니다.');
          }
          if (global.MMExtView) global.MMExtView.refreshAll();
          render();
        } catch (e) {
          if (hint) hint.textContent = '워크북 생성 실패: ' + ((e && e.message) || e);
          if (global.MMUtil && global.MMUtil.toast) global.MMUtil.toast('워크북 생성 실패: ' + ((e && e.message) || e));
        } finally {
          expBtn.disabled = false;
        }
      });
    }
  }

  global.MMPipeView = {
    render: render,
    bind: bind,
    exportWorkbook: exportWorkbook,
    buildAndUpload: buildAndUpload
  };
})(window);
