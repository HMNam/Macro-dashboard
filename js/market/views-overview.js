/* =========================================================
   뷰: 개요
   ---------------------------------------------------------
   개요는 아래 네 개 박스만 담당한다.
     1) 리스크 핵심 배지        → MMRiskView
     2) CNN Fear & Greed        → MMFngView
     3) 정성적 지표 체크리스트  → MMMarketPanels
     4) 정량적 지표 흐름        → MMMarketPanels
   (KPI 카드 · 코멘트 · 도넛 요약 · 스냅샷 비교 · 포지셔닝 요약은
    탭 단순화와 함께 화면에서 제거되었다.)
   ========================================================= */
(function (global) {
  'use strict';

  global.MMViewOverview = {
    render: function (snapshot) {
      renderRiskBadges();
      renderFng();
      renderPanels(snapshot);
      kickExt(snapshot);
    }
  };

  /* CNN Fear & Greed — 매일 1건씩 DB 에 누적한다.
     스냅샷과 무관한 외부 지표라 먼저 그리고, 수집이 끝나면 스스로 다시 그린다. */
  function renderFng() {
    var fv = global.MMFngView;
    if (!fv) return;
    fv.ensure();
  }

  /* 정성 체크리스트 · 정량 지표 흐름 (원래 '시장현황' 탭에 있던 두 박스) */
  function renderPanels(snapshot) {
    var mp = global.MMMarketPanels;
    if (!mp) return;
    mp.render(snapshot);
  }

  /* 리스크 배지는 스냅샷과 무관하게 '동일출처 리스크 데이터'만 쓴다.
     연결 전에는 자료 부족 / 미설정으로 정직하게 표시한다. */
  function renderRiskBadges() {
    var rv = global.MMRiskView;
    if (!rv) return;
    rv.renderOverviewBadges();
    rv.ensure(function () { rv.renderOverviewBadges(); });
  }

  /* 상단 메타·푸터가 말하는 '데이터 기준일'은 자동 수집 최신 월에서 나온다.
     개요를 열면 수집을 한 번 보장해 두고, 도착하면 배너/메타만 다시 그린다. */
  function kickExt(snapshot) {
    var ev = global.MMExtView;
    if (!ev || typeof ev.ensure !== 'function') return;
    ev.ensure(snapshot, function () {
      if (global.MMApp && global.MMApp.refreshBanner) global.MMApp.refreshBanner();
    });
  }
})(window);
