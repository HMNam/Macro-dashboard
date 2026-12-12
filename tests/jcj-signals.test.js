(function () {
  'use strict';
  if (typeof global !== 'undefined' && typeof window === 'undefined') {
    global.window = global;
    require('../js/market/jcj-signals.js');
  }
  var J = window.MMJcjSignals;
  var pass = 0, fail = 0;
  function assert(cond, msg) {
    if (cond) { pass++; }
    else { fail++; console.error('FAIL:', msg); }
  }

  // 1. Overheat trigger
  var sOk = Array.from({ length: 30 }, function (_, i) {
    return { date: '2026-01-' + String(i + 1).padStart(2, '0'), close: 100 + i };
  });
  assert(J.evalOverheat(sOk).status === 'ok', 'Overheat <50% should be ok');

  var sWarn = [{ date: '2026-01-01', close: 100 }].concat(
    Array.from({ length: 20 }, function (_, i) { return { date: '2026-02-' + String(i + 1).padStart(2, '0'), close: 160 }; })
  );
  assert(J.evalOverheat(sWarn).status === 'warn', 'Overheat >=50% should be warn');

  var sAlert = [{ date: '2026-01-01', close: 100 }].concat(
    Array.from({ length: 20 }, function (_, i) { return { date: '2026-02-' + String(i + 1).padStart(2, '0'), close: 210 }; })
  );
  assert(J.evalOverheat(sAlert).status === 'alert', 'Overheat >=100% should be alert');

  // 2. Lee model (CPI >= 3% AND invRatio rising)
  var inv = [];
  var shp = [];
  for (var m = 1; m <= 15; m++) {
    var ym = m <= 12 ? '2025' + String(m).padStart(2, '0') : '2026' + String(m - 12).padStart(2, '0');
    inv.push({ t: ym, v: 100 + (m >= 12 ? (m - 11) * 5 : 0) });
    shp.push({ t: ym, v: 100 });
  }
  var leeOn = J.evalLeeModel({ cpiYoY: [{ t: '202603', v: 3.2 }], inv: inv, shp: shp });
  assert(leeOn.overlap === true && leeOn.status === 'alert', 'Lee model should alert when CPI>=3% and inv rising');

  var leeOff = J.evalLeeModel({ cpiYoY: [{ t: '202603', v: 2.1 }], inv: inv, shp: shp });
  assert(leeOff.overlap === false && leeOff.status === 'warn', 'Lee model should warn (not alert) when only inv rising');

  // 3. Kim model (CLI peak turning down + Buffett >= 110)
  var kim = J.evalKimModel({
    cliKOR: [{ t: '202601', v: 101.2 }, { t: '202602', v: 101.5 }, { t: '202603', v: 101.1 }],
    exports: []
  }, 120);
  assert(kim.cli.turningDown === true && kim.buffettHigh === true && kim.status === 'alert', 'Kim model should alert on CLI downturn + high Buffett');

  // 4. Foreign flow
  var ff = J.evalForeignFlow({ bok: { quarters: [{ quarter: '2026Q1', row: { equity: -5.2 } }, { quarter: '2026Q2', row: { equity: -8.1 } }] } });
  assert(ff.status === 'alert', 'Consecutive foreign selling should alert');


  // 4b. Daily foreign flow
  var df = J.evalForeignFlow(null, {
    rows: [
      { date: '2026-12-07', foreign: -1000 },
      { date: '2026-12-08', foreign: -2000 },
      { date: '2026-12-09', foreign: -3000 },
      { date: '2026-12-10', foreign: -4000 },
      { date: '2026-12-11', foreign: -5000 }
    ]
  });
  assert(df.mode === 'daily' && df.status === 'alert' && df.streakSell === 5 && df.sum5 === -15000, '5-day foreign selling should alert');

  // 5. Evaluate all
  var all = J.evaluateAll({
    kospiSeries: sAlert,
    econSeries: { cliKOR: [{ t: '202601', v: 101.5 }, { t: '202602', v: 101.0 }], cpiYoY: [{ t: '202603', v: 3.4 }], inv: inv, shp: shp },
    releases: { bok: { quarters: [{ quarter: '2026Q1', row: { equity: -5.2 } }, { quarter: '2026Q2', row: { equity: -8.1 } }] } },
    buffettPct: 120
  });
  assert(all.warnCount === 4 && all.stanceTone === 'red', 'All 4 alerts should yield red defensive stance');

  console.log('jcj-signals.test.js: PASS ' + pass + ' / FAIL ' + fail);
  if (fail > 0) process.exit(1);
})();
