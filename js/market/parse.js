/**
 * 시장 모니터링 워크북 파서
 * 'M_시장현황' / 'M_포지셔닝' 두 시트를 구조화된 스냅샷 객체로 변환한다.
 * 외부 의존: XLSX(SheetJS) 전역
 */
(function (global) {
  'use strict';

  var QUAL_HEADER = ['검토분야', '상황', '체크'];
  var CYCLE_CODES = { M: 1, D: 1, Q: 1, Y: 1, W: 1 };

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function toText(v) {
    if (v === null || v === undefined) return '';
    if (typeof v === 'string') return v.replace(/\u00a0/g, ' ').trim();
    return String(v).trim();
  }

  function toNumber(v) {
    if (v === null || v === undefined || v === '') return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    if (typeof v === 'string') {
      var s = v.replace(/[,\s%]/g, '');
      if (s === '' || s === '-' || s === '#N/A') return null;
      var n = Number(s);
      return isFinite(n) ? n : null;
    }
    return null;
  }

  /** 22-05-13 형태의 짧은 날짜 문자열로 정규화 */
  function cellDate(v) {
    if (v instanceof Date) {
      return pad2(v.getFullYear() % 100) + '-' + pad2(v.getMonth() + 1) + '-' + pad2(v.getDate());
    }
    if (typeof v === 'number' && v > 20000 && v < 80000 && global.XLSX && global.XLSX.SSF) {
      var d = global.XLSX.SSF.parse_date_code(v);
      if (d && d.y) return pad2(d.y % 100) + '-' + pad2(d.m) + '-' + pad2(d.d);
    }
    var s = toText(v);
    if (!s) return '';
    var m = s.match(/^(\d{2,4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})$/);
    if (m) {
      var y = m[1].length === 4 ? m[1].slice(2) : m[1];
      return y + '-' + pad2(Number(m[2])) + '-' + pad2(Number(m[3]));
    }
    return s;
  }

  /** 2022 / 20221 / 202203 / 20220512 등 다양한 시점 표기를 사람이 읽는 형태로 */
  function formatPeriod(v) {
    var s = toText(v);
    if (!/^\d{4,8}$/.test(s)) return s;
    if (s.length === 4) return s + '년';
    if (s.length === 5) return s.slice(0, 4) + '년 ' + s.slice(4) + '분기';
    if (s.length === 6) return s.slice(0, 4) + '.' + s.slice(4) + '월';
    return s.slice(0, 4) + '.' + s.slice(4, 6) + '.' + s.slice(6);
  }

  function findSheetName(names, keyword) {
    var upper = names.map(function (n) { return n; });
    for (var i = 0; i < upper.length; i++) {
      if (toText(upper[i]) === 'M_' + keyword) return upper[i];
    }
    for (var j = 0; j < upper.length; j++) {
      if (toText(upper[j]).indexOf(keyword) >= 0) return upper[j];
    }
    return null;
  }

  function sheetRows(wb, name) {
    var ws = wb.Sheets[name];
    if (!ws) return [];
    return global.XLSX.utils.sheet_to_json(ws, {
      header: 1, blankrows: true, defval: '', raw: true
    });
  }

  function isBlankRow(row) {
    for (var i = 0; i < row.length; i++) {
      if (toText(row[i]) !== '') return false;
    }
    return true;
  }

  function rowEmptyFrom(row, from) {
    for (var i = from; i < row.length; i++) {
      if (toText(row[i]) !== '') return false;
    }
    return true;
  }

  /** M_포지셔닝: 주기/지수/현재/트랜드/시장사이클/심리 + 과거 관점 스냅샷 */
  function parsePositioning(rows) {
    var result = { asOf: '', dates: [], rows: [] };
    var headerIdx = -1;
    for (var i = 0; i < Math.min(rows.length, 60); i++) {
      var r = rows[i] || [];
      if (toText(r[0]) === '주기' && toText(r[1]) === '지수') { headerIdx = i; break; }
    }
    if (headerIdx < 0) return result;

    var header = rows[headerIdx] || [];
    var dates = [];
    for (var c = 6; c < header.length; c++) {
      var d = cellDate(header[c]);
      if (!d || dates.indexOf(d) >= 0) continue;
      dates.push(d);
    }
    result.dates = dates;
    result.asOf = dates[0] || '';

    for (var k = headerIdx + 1; k < rows.length; k++) {
      var row = rows[k] || [];
      if (isBlankRow(row)) continue;
      var name = toText(row[1]);
      if (!name) continue;
      var history = [];
      for (var h = 0; h < dates.length; h++) {
        var label = toText(row[6 + h]);
        if (label) history.push({ date: dates[h], label: label });
      }
      result.rows.push({
        cycle: toText(row[0]),
        name: name,
        value: toNumber(row[2]),
        trend: toText(row[3]),
        marketCycle: toText(row[4]),
        sentiment: toText(row[5]),
        history: history
      });
    }
    return result;
  }

  /** M_시장현황: 정성 체크리스트 + 정량 지표 시계열 + 경제지표 최신값 */
  function parseMarket(rows) {
    var out = {
      sentimentNote: '', fearGreedUpdated: '', marketNote: '',
      qual: { rows: [], totalA: 0, totalB: 0 },
      series: [], seriesDates: [],
      econ: []
    };

    // 상단 코멘트 (심리 / 시장상황)
    for (var i = 0; i < Math.min(rows.length, 12); i++) {
      var r = rows[i] || [];
      var c0 = toText(r[0]);
      var c5 = toText(r[5]);
      var c6 = toText(r[6]);
      if (!out.sentimentNote && c0 && c0.indexOf('심리상황') < 0 && c0.length > 6) out.sentimentNote = c0;
      if (!out.fearGreedUpdated && c5 && c5.toLowerCase().indexOf('last updated') >= 0) out.fearGreedUpdated = c5;
      if (!out.marketNote && c6 && c6.indexOf('시장상황') < 0 && c6.length > 10) out.marketNote = c6;
    }

    var qualHeaderIdx = -1;
    var seriesHeaderIdx = -1;
    var econHeaderIdx = -1;
    for (var j = 0; j < rows.length; j++) {
      var row = rows[j] || [];
      if (qualHeaderIdx < 0 && toText(row[0]) === QUAL_HEADER[0] && toText(row[1]) === QUAL_HEADER[1] && toText(row[2]) === QUAL_HEADER[2]) qualHeaderIdx = j;
      if (seriesHeaderIdx < 0 && toText(row[6]) === '주기' && toText(row[7]).indexOf('지표') >= 0) seriesHeaderIdx = j;
      if (econHeaderIdx < 0 && toText(row[0]) === '통계구분' && toText(row[1]) === '통계지표') econHeaderIdx = j;
    }

    // --- 정성 체크리스트 + 정량 시계열 (좌우로 나란히 배치) ---
    var start = Math.max(qualHeaderIdx, seriesHeaderIdx) + 1;
    if (start <= 0) start = 0;
    var end = econHeaderIdx > start ? econHeaderIdx : rows.length;
    var lastArea = '';

    if (seriesHeaderIdx >= 0) {
      var hrow = rows[seriesHeaderIdx] || [];
      for (var s = 10; s < hrow.length; s++) {
        var dt = cellDate(hrow[s]);
        if (
          dt &&
          out.seriesDates.indexOf(dt) < 0
        ) out.seriesDates.push(dt);
      }
      // 헤더 없는 날짜 열 정리: 빈 문자열은 제외, 중복 제거
      out.seriesDates = out.seriesDates.filter(function (d) { return !!d; });
    }

    for (var k = start; k < end; k++) {
      var rowk = rows[k] || [];
      if (isBlankRow(rowk)) continue;

      // 정성 체크리스트
      if (qualHeaderIdx >= 0) {
        var area = toText(rowk[0]);
        var sideA = toText(rowk[1]);
        var sideB = toText(rowk[3]);
        if (sideA === '합계' || sideB === '합계') {
          out.qual.totalA = toNumber(rowk[2]) || 0;
          out.qual.totalB = toNumber(rowk[4]) || 0;
        } else if (sideA || sideB) {
          if (area) lastArea = area;
          out.qual.rows.push({
            area: area || lastArea,
            sideA: sideA,
            sideB: sideB,
            checkA: toNumber(rowk[2]) === 1,
            checkB: toNumber(rowk[4]) === 1
          });
        }
      }

      // 정량 시계열
      if (seriesHeaderIdx >= 0) {
        var cycle = toText(rowk[6]).toUpperCase();
        var seriesName = toText(rowk[7]);
        if (CYCLE_CODES[cycle] && seriesName) {
          var values = [];
          for (var v = 0; v < out.seriesDates.length; v++) {
            values.push(toNumber(rowk[10 + v]));
          }
          out.series.push({
            cycle: cycle,
            name: seriesName,
            change: toText(rowk[8]),
            values: values
          });
        }
      }
    }

    if (!out.qual.totalA && !out.qual.totalB) {
      out.qual.totalA = out.qual.rows.filter(function (r) { return r.checkA; }).length;
      out.qual.totalB = out.qual.rows.filter(function (r) { return r.checkB; }).length;
    }

    // --- 경제지표 최신값 ---
    if (econHeaderIdx >= 0) {
      var byName = {};
      for (var e = econHeaderIdx + 1; e < rows.length; e++) {
        var er = rows[e] || [];
        if (isBlankRow(er)) continue;
        var nameA = toText(er[1]);
        var nameB = toText(er[6]);
        if (nameA) {
          byName[nameA] = {
            category: toText(er[0]) || (byName[nameA] && byName[nameA].category) || '',
            name: nameA,
            value: toNumber(er[2]),
            raw: toText(er[2]),
            unit: toText(er[3]),
            period: ''
          };
        }
        if (nameB) {
          var exist = byName[nameB] || {};
          byName[nameB] = {
            category: exist.category || toText(er[5]),
            name: nameB,
            value: toNumber(er[8]),
            raw: toText(er[8]),
            unit: toText(er[9]) || exist.unit || '',
            period: formatPeriod(er[7])
          };
        }
      }
      out.econ = Object.keys(byName).map(function (key) { return byName[key]; })
        .filter(function (item) { return item.name; });
    }

    return out;
  }

  function parseWorkbook(wb, meta) {
    meta = meta || {};
    var names = wb.SheetNames || [];
    var marketName = findSheetName(names, '시장현황');
    var positionName = findSheetName(names, '포지셔닝');
    if (!marketName && !positionName) {
      throw new Error("'시장현황' 또는 '포지셔닝' 시트를 찾을 수 없습니다. 원본 파일 형식을 확인해 주세요.");
    }

    var snapshot = {
      version: 1,
      sourceFile: meta.fileName || '시장모니터링.xlsx',
      capturedAt: new Date().toISOString(),
      sheets: { market: marketName, positioning: positionName },
      positioning: positionName ? parsePositioning(sheetRows(wb, positionName)) : { asOf: '', dates: [], rows: [] },
      market: marketName ? parseMarket(sheetRows(wb, marketName)) : null
    };
    snapshot.asOf =
      snapshot.positioning.asOf ||
      (snapshot.market && snapshot.market.seriesDates[0]) ||
      '';
    if (snapshot.market && !snapshot.market.asOf) snapshot.market.asOf = snapshot.asOf;
    snapshot.sheetList = names;

    // DATA_* 시트(7국면 / 김영익 경제지표 / 금리 / 버블 / 통화승수) 파싱
    // parse-data.js 가 나중에 로드되므로 런타임에 확인한다.
    if (global.MarketData && typeof global.MarketData.parseAll === 'function') {
      try {
        snapshot.data = global.MarketData.parseAll(wb);
      } catch (e) {
        console.warn('[parse] DATA 시트 파싱 실패', e);
        snapshot.data = null;
      }
    }
    return snapshot;
  }

  /** 업로드/다운로드된 바이너리를 스냅샷으로 */
  function parseArrayBuffer(buffer, fileName) {
    var wb = global.XLSX.read(new Uint8Array(buffer), { type: 'array', cellDates: false });
    return parseWorkbook(wb, { fileName: fileName });
  }

  global.MarketParse = {
    parseArrayBuffer: parseArrayBuffer,
    parseWorkbook: parseWorkbook,
    cellDate: cellDate,
    formatPeriod: formatPeriod,
    toNumber: toNumber
  };
})(window);
