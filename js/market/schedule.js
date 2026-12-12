/* =========================================================
   갱신 주기 계산 / 자동 수집
   ========================================================= */
(function (global) {
  'use strict';

  var U = global.MMUtil;

  /** 데이터 기준일 + 주기 설정 -> 다음 갱신 예정일 */
  function nextDueDate(asOf, settings) {
    var d = U.parseAsOf(asOf);
    if (!d) return null;
    var s = settings || { cadence: 'weekly', weekday: 1 };
    var due = new Date(d.getTime());

    if (s.cadence === 'weekly') {
      due.setDate(due.getDate() + 7);
      var target = Number(s.weekday);
      if (isFinite(target)) {
        var diff = (target - due.getDay() + 7) % 7;
        due.setDate(due.getDate() + diff);
      }
    } else {
      var day = Number(s.monthday) || d.getDate();
      var year = due.getFullYear();
      var month = due.getMonth() + 1;
      if (month > 11) { month = 0; year += 1; }
      var lastDay = new Date(year, month + 1, 0).getDate();
      due = new Date(year, month, Math.min(day, lastDay));
    }
    due.setHours(0, 0, 0, 0);
    return due;
  }

  function todayStart() {
    var t = new Date();
    t.setHours(0, 0, 0, 0);
    return t;
  }

  /** 상태: ok | soon | late */
  function status(asOf, settings, now) {
    var due = nextDueDate(asOf, settings);
    if (!due) return { due: null, daysLeft: null, state: 'unknown' };
    var base = now ? new Date(now) : todayStart();
    base.setHours(0, 0, 0, 0);
    var daysLeft = Math.round((due.getTime() - base.getTime()) / 86400000);
    var state = daysLeft < 0 ? 'late' : (daysLeft <= 2 ? 'soon' : 'ok');
    return { due: due, daysLeft: daysLeft, state: state };
  }

  function cadenceLabel(settings) {
    var s = settings || {};
    if (s.cadence === 'monthly') {
      return '월간 · 매월 ' + (s.monthday || new Date().getDate()) + '일';
    }
    var names = ['일', '월', '화', '수', '목', '금', '토'];
    var idx = Number(s.weekday);
    return '주간 · 매주 ' + (names[isFinite(idx) ? idx : 1] || '월') + '요일';
  }

  /** 자동 수집 실행: URL -> 파싱 -> 최신이면 저장 */
  async function runAutoFetch(url, opts) {
    opts = opts || {};
    if (!url) throw new Error('자동 수집 URL이 설정되어 있지 않습니다.');
    var res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error('파일을 가져오지 못했습니다 (HTTP ' + res.status + ')');
    var buffer = await res.arrayBuffer();
    var fileName = decodeURIComponent((url.split('/').pop() || 'market-monitoring.xlsx').split('?')[0]);
    var snapshot = global.MarketParse.parseArrayBuffer(buffer, fileName);

    if (!opts.force) {
      var prev = global.MMStore.latest();
      if (prev && prev.asOf && snapshot.asOf && snapshot.asOf <= prev.asOf) {
        return { skipped: true, reason: 'no-newer', asOf: snapshot.asOf };
      }
    }
    snapshot.note = opts.note || '자동 수집';
    var result = await global.MMStore.save(snapshot, { note: snapshot.note });
    return Object.assign({ skipped: false, snapshot: snapshot }, result);
  }

  function notify(title, body) {
    try {
      if (!('Notification' in global)) return false;
      if (global.Notification.permission !== 'granted') return false;
      new global.Notification(title, { body: body, tag: 'market-monitor' });
      return true;
    } catch (e) { return false; }
  }

  /** 앱 구동 시 1회: 갱신 지연이면 알림 + (설정 시) 자동 수집 */
  async function bootstrap(settings) {
    var latest = global.MMStore.latest();
    if (!latest) return { checked: false };
    var st = status(latest.asOf, settings);
    var out = { checked: true, state: st.state, daysLeft: st.daysLeft, fetched: false, message: '' };

    if (st.state === 'late' && settings.autoFetch && settings.autoFetchUrl) {
      try {
        var r = await runAutoFetch(settings.autoFetchUrl, { note: '정기 자동 갱신' });
        out.fetched = !r.skipped;
        out.message = r.skipped
          ? '자동 수집을 시도했지만 새 기준일이 없었습니다.'
          : '새 스냅샷을 자동으로 저장했습니다.';
      } catch (e) {
        out.message = '자동 수집 실패: ' + e.message;
      }
    } else if (st.state === 'late') {
      notify('시장 모니터링 갱신 필요', '마지막 데이터 기준일이 ' + U.fmtAsOf(latest.asOf) + '입니다. 자동 수집 상태를 확인해 주세요.');
      out.message = '갱신 예정일이 지났습니다.';
    }
    return out;
  }

  global.MMSchedule = {
    nextDueDate: nextDueDate,
    status: status,
    cadenceLabel: cadenceLabel,
    runAutoFetch: runAutoFetch,
    notify: notify,
    bootstrap: bootstrap
  };
})(window);
