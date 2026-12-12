/* =========================================================
   DATA_* 시트 파서
   - DATA_7국면   : 국면별 상황/인디케이터 체크리스트
   - DATA_경제지표 : 김영익 경제지표 큰 그림 (분류·지표·주기·출처·관찰포인트)
   - DATA_시장금리 : 국고채/회사채/예금/미국채 + 스프레드(수식)
   - DATA_버블지수 : 매매-전세 가격지수 원자료 + 버블지수(수식)
   - DATA_통화승수 : 본원통화/M2 원자료 + 통화승수(수식)
   ========================================================= */
(function (global) {
  'use strict';

  var P = global.MarketParse || {};

  function txt(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v.replace(/\u00a0/g, ' ').replace(/\r/g, '').trim();
    return String(v).trim();
  }

  function num(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = txt(v).replace(/[,\s%]/g, '').replace(/^참/, '');
    if (s === '' || s === '-' || s === '#N/A') return null;
    var n = Number(s);
    return isFinite(n) ? n : null;
  }

  function isSerial(v) {
    return typeof v === 'number' && v > 20000 && v < 80000;
  }

  /** Excel 시리얼 -> 'YY-MM-DD' */
  function serialToDate(v) {
    if (global.XLSX && global.XLSX.SSF) {
      var d = global.XLSX.SSF.parse_date_code(v);
      if (d && d.y) {
        var p = function (n) { return (n < 10 ? '0' : '') + n; };
        return p(d.y % 100) + '-' + p(d.m) + '-' + p(d.d);
      }
    }
    return '';
  }

  function findSheet(names, keyword) {
    for (var i = 0; i < names.length; i++) {
      if (txt(names[i]).toUpperCase() === ('DATA_' + keyword).toUpperCase()) return names[i];
    }
    for (var j = 0; j < names.length; j++) {
      if (txt(names[j]).replace(/\s/g, '').toUpperCase().indexOf(keyword.toUpperCase()) >= 0) return names[j];
    }
    return null;
  }

  function rowsOf(wb, name) {
    if (!name || !wb.Sheets[name]) return [];
    return global.XLSX.utils.sheet_to_json(wb.Sheets[name], {
      header: 1, blankrows: true, defval: '', raw: true
    });
  }

  /* ---------------------------------------------------------
     DATA_7국면
     --------------------------------------------------------- */
  function parsePhases(rows) {
    var out = { phases: [], items: [], totals: { situations: 0, indicators: 0, checkedSituations: 0, checkedIndicators: 0 } };
    if (!rows.length) return out;

    var headerIdx = -1;
    for (var i = 0; i < Math.min(rows.length, 30); i++) {
      var r = rows[i] || [];
      if (txt(r[0]) === '이름' && txt(r[1]) === '상황') { headerIdx = i; break; }
    }
    if (headerIdx < 0) headerIdx = 8;

    var current = null;
    var PHASE_RE = /^(\d+)\s*국면/;

    for (var k = headerIdx + 1; k < rows.length; k++) {
      var row = rows[k] || [];
      var a = txt(row[0]);
      var b = txt(row[1]);
      var d = txt(row[3]);
      if (!a && !b && !d) continue;

      if (a) {
        var m = a.replace(/\n/g, ' ').match(PHASE_RE);
        if (m) {
          current = {
            index: Number(m[1]),
            label: a.replace(/\s+/g, ' ').trim(),
            tagline: a.split('\n').slice(1).join(' ').trim(),
            prep: txt(row[5]),
            situations: [],
            indicators: []
          };
          out.phases.push(current);
        } else {
          // 국면 구분이 끝나고 주석/부가자료 구간으로 진입 -> 수집 종료
          current = null;
          break;
        }
      }
      // 국면 시작 이후, A열이 비어 있는 연속 행 = 해당 국면의 세부 항목
      if (!current) continue;
      if (txt(row[5]) && !current.prep) current.prep = txt(row[5]);

      var checkS = num(row[2]) !== null && num(row[2]) > 0;
      var checkI = num(row[4]) !== null && num(row[4]) > 0;

      if (b) {
        current.situations.push(b);
        out.totals.situations++;
        if (checkS) out.totals.checkedSituations++;
      }
      if (d) {
        current.indicators.push(d);
        out.totals.indicators++;
        if (checkI) out.totals.checkedIndicators++;
      }

      out.items.push({
        phase: current.index,
        situation: b,
        indicator: d,
        checkedSituation: checkS,
        checkedIndicator: checkI
      });
    }

    out.phases.forEach(function (p) {
      p.situationCount = p.situations.length;
      p.indicatorCount = p.indicators.length;
      p.total = p.situationCount + p.indicatorCount;
    });
    return out;
  }

  /* ---------------------------------------------------------
     DATA_경제지표 (김영익 경제지표 큰 그림)
     --------------------------------------------------------- */
  function splitCycle(name) {
    var s = txt(name).replace(/\n/g, ' ');
    var m = s.match(/^(.*)\(([^()]*)\)\s*$/);
    if (m) return { label: m[1].trim(), cycle: m[2].trim() };
    return { label: s, cycle: '' };
  }

  function parseEconBig(rows) {
    var out = [];
    if (!rows.length) return out;

    // 월별 코멘트 헤더(2행)에서 최근 메모 열 찾기
    var headerRow = rows[1] || [];
    var noteCols = [];
    for (var c = 4; c < headerRow.length; c++) {
      if (txt(headerRow[c])) noteCols.push(c);
    }

    for (var i = 2; i < rows.length; i++) {
      var r = rows[i] || [];
      var cat = txt(r[0]);
      var rawName = txt(r[1]);
      if (!rawName) continue;
      if (/^가계와 기업|^무역시장|^정부의|^미래를|^현재의|^시간에/.test(cat) === false && !cat) continue;

      var parsed = splitCycle(rawName);
      var latestNote = '';
      for (var n = noteCols.length - 1; n >= 0; n--) {
        var v = txt(r[noteCols[n]]);
        if (v) { latestNote = v; break; }
      }

      out.push({
        row: i + 1,
        category: cat.replace(/:$/, '').trim(),
        name: parsed.label,
        cycle: parsed.cycle,
        url: txt(r[2]),
        watch: txt(r[3]),
        originalNote: latestNote
      });
    }
    return out;
  }

  /* ---------------------------------------------------------
     공통 시계열 블록 (항목명1 헤더를 가진 표)
     --------------------------------------------------------- */
  function parseSeriesBlock(rows) {
    var meta = { statNames: [], items: [], units: [], series: [], dates: [] };
    if (!rows.length) return meta;

    var headIdx = -1;
    for (var i = 0; i < Math.min(rows.length, 12); i++) {
      if (txt((rows[i] || [])[0]) === '항목명1') { headIdx = i; break; }
    }
    if (headIdx < 0) return meta;

    var statRow = rows[headIdx - 1] || [];
    var itemRow = rows[headIdx] || [];
    var unitRow = rows[headIdx + 1] || [];
    var convRow = rows[headIdx + 2] || [];

    var cols = [];
    for (var c = 1; c < itemRow.length; c++) {
      var name = txt(itemRow[c]);
      if (!name) continue;
      cols.push({
        col: c,
        name: name,
        // 항목명1 이 비어 있는 열(버블지수의 원자료 등)이 있으므로 위치 기반 키를 함께 둔다
        key: 'c' + c,
        stat: txt(statRow[c]),
        unit: txt(unitRow[c]),
        converted: txt(convRow[c]) !== '원자료' && txt(convRow[c]) !== ''
      });
      meta.statNames.push(txt(statRow[c]));
      meta.items.push(name);
      meta.units.push(txt(unitRow[c]));
    }
    meta.columns = cols;

    var startIdx = headIdx + 3;
    var points = [];
    for (var r = startIdx; r < rows.length; r++) {
      var row = rows[r] || [];
      var a = row[0];
      var date = isSerial(a) ? serialToDate(a) : txt(a);
      if (!date) continue;
      var rec = { date: date, values: {}, cols: {} };
      var any = false;
      cols.forEach(function (cc) {
        var v = num(row[cc.col]);
        rec.values[cc.name] = v;
        rec.cols[cc.key] = v;
        if (v !== null) any = true;
      });
      if (any) points.push(rec);
    }
    // 최신 -> 과거 정렬 유지 (원본과 동일). dates는 최신우선
    meta.points = points;
    meta.dates = points.map(function (p) { return p.date; });
    return meta;
  }

  /* ---------------------------------------------------------
     수식 재현
     --------------------------------------------------------- */
  /** 통화승수 = M2 / 본원통화  (원본 B5 = D5/C5) */
  function computeMoneyMultiplier(baseMoney, m2) {
    var b = num(baseMoney), m = num(m2);
    if (b === null || m === null || b === 0) return null;
    return m / b;
  }

  /** 버블지수 = (매매-전세) 차이의 지역간 벌어짐
   *  서울   B = (K-I)-(G-E)
   *  수도권 C = (J-I)-(F-E)
   *  경기   D = (L-I)-(H-E)
   *  E~H: 전세(전국/수도권/서울/경기), I~L: 매매(전국/수도권/서울/경기)
   */
  function computeBubble(v) {
    function g(k) { var n = num(v[k]); return n === null ? null : n; }
    var jeonse = { all: g('전세_전국'), cap: g('전세_수도권'), seoul: g('전세_서울'), gg: g('전세_경기') };
    var sale = { all: g('매매_전국'), cap: g('매매_수도권'), seoul: g('매매_서울'), gg: g('매매_경기') };
    function spread(js, ss) {
      if (js === null || ss === null) return null;
      return ss - js;
    }
    var gapAll = spread(jeonse.all, sale.all);
    var gapSeoul = spread(jeonse.seoul, sale.seoul);
    var gapCap = spread(jeonse.cap, sale.cap);
    var gapGG = spread(jeonse.gg, sale.gg);
    return {
      seoul: (gapSeoul === null || gapAll === null) ? null : gapSeoul - gapAll,
      capital: (gapCap === null || gapAll === null) ? null : gapCap - gapAll,
      gyeonggi: (gapGG === null || gapAll === null) ? null : gapGG - gapAll,
      gapAll: gapAll, gapSeoul: gapSeoul, gapCap: gapCap, gapGG: gapGG
    };
  }

  /** 금리 스프레드 = 회사채 - 국채 (원본 F = C-B) */
  function computeSpread(corp, gov) {
    var c = num(corp), g = num(gov);
    if (c === null || g === null) return null;
    return c - g;
  }

  /** DATA_시장금리: 원자료 + 스프레드 수식 재현 */
  function parseMarketRates(rows) {
    var block = parseSeriesBlock(rows);
    if (!block.points) return block;
    var colNames = (block.columns || []).map(function (c) { return c.name; });
    var govKey = colNames.filter(function (n) { return /국고채/.test(n); })[0];
    var corpKey = colNames.filter(function (n) { return /회사채/.test(n); })[0];
    var spreadKey = colNames.filter(function (n) { return /스프레드/.test(n); })[0];

    block.points.forEach(function (p) {
      // 원본 수식 셀이 계산값을 갖고 있으면 그대로, 없으면 재계산
      var computed = (spreadKey && p.values[spreadKey] !== null && p.values[spreadKey] !== undefined)
        ? p.values[spreadKey]
        : computeSpread(p.values[corpKey], p.values[govKey]);
      p.values.__spread = computed;
    });
    block.computed = { government: govKey || '', corporate: corpKey || '', spread: spreadKey || '스프레드' };
    return block;
  }

  /** DATA_통화승수: 본원통화/M2 원자료 + 승수 수식 재현 */
  function parseMoneyMultiplier(rows) {
    var block = parseSeriesBlock(rows);
    var colNames = (block.columns || []).map(function (c) { return c.name; });
    var baseKey = colNames.filter(function (n) { return /본원통화/.test(n); })[0];
    var m2Key = colNames.filter(function (n) { return /M2/.test(n); })[0];
    var multKey = colNames.filter(function (n) { return /통화승수|승수/.test(n); })[0];

    (block.points || []).forEach(function (p) {
      var computed = computeMoneyMultiplier(p.values[baseKey], p.values[m2Key]);
      p.values.__multiplier = computed;
      if (multKey && !(p.values[multKey] > 0)) p.values[multKey] = computed;
    });
    block.computed = { baseMoney: baseKey || '', m2: m2Key || '', multiplier: multKey || '통화승수' };
    block.formula = 'M2 / 본원통화';
    return block;
  }

  /** DATA_버블지수: 가격지수 원자료 + 버블지수 수식 재현 */
  function parseBubble(rows) {
    var block = parseSeriesBlock(rows);
    var cols = block.columns || [];

    // 항목명2(지역) 행을 활용해 원자료 키 구성 (컬럼명이 모두 '아파트'로 같으므로 위치 키 사용)
    var regionRow = null;
    for (var i = 0; i < Math.min(rows.length, 12); i++) {
      if (txt((rows[i] || [])[0]) === '항목명2') { regionRow = rows[i]; break; }
    }

    var keyMap = {};
    cols.forEach(function (cc) {
      var stat = cc.stat || '';
      var region = regionRow ? txt(regionRow[cc.col]) : '';
      var kind = /전세/.test(stat) ? '전세' : (/매매/.test(stat) ? '매매' : '');
      if (!kind || !region) return;
      keyMap[kind + '_' + region] = cc.key;
    });

    (block.points || []).forEach(function (p) {
      var raw = {};
      Object.keys(keyMap).forEach(function (k) { raw[k] = p.cols[keyMap[k]]; });
      p.values.__bubble = computeBubble(raw);
    });
    block.rawKeys = keyMap;
    block.formula = '(매매-전세) 지역 격차 - 전국 격차';
    return block;
  }

  function parseAll(wb) {
    var names = wb.SheetNames || [];
    return {
      phases: parsePhases(rowsOf(wb, findSheet(names, '7국면'))),
      econBig: parseEconBig(rowsOf(wb, findSheet(names, '경제지표'))),
      rates: parseMarketRates(rowsOf(wb, findSheet(names, '시장금리'))),
      bubble: parseBubble(rowsOf(wb, findSheet(names, '버블지수'))),
      money: parseMoneyMultiplier(rowsOf(wb, findSheet(names, '통화승수'))),
      per: parseSeriesBlock(rowsOf(wb, findSheet(names, 'PER')))
    };
  }

  var api = {
    parseAll: parseAll,
    parsePhases: parsePhases,
    parseEconBig: parseEconBig,
    parseSeriesBlock: parseSeriesBlock,
    parseMarketRates: parseMarketRates,
    parseMoneyMultiplier: parseMoneyMultiplier,
    parseBubble: parseBubble,
    computeMoneyMultiplier: computeMoneyMultiplier,
    computeBubble: computeBubble,
    computeSpread: computeSpread,
    serialToDate: serialToDate
  };

  global.MarketData = api;
  Object.keys(api).forEach(function (k) {
    if (!P[k]) P[k] = api[k];
  });
  global.MarketParse = P;
})(window);
