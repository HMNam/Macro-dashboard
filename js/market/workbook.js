/* =========================================================
   확장 워크북 생성 · 적재 (workbook)
   ---------------------------------------------------------
   [무엇을 하나]
   원본 워크북(data/market-monitoring.xlsx)의 DATA_시장금리 ·
   DATA_통화승수 시트가 2022년(금리) / 2021년(통화)에서 멈춰 있다.
   그 뒤 빈 구간을 ECOS · FRED 값으로 '채운' 새 워크북을 만든다.

   [중요 — 원본은 건드리지 않는다]
   - 원본 파일은 읽기만 한다(덮어쓰기 없음).
   - 결과는 '다른 이름'의 새 파일이다.
   - 채운 구간은 출처와주의 시트에 명시한다.

   [업로드]
   만든 워크북을 곧바로 대시보드 DB(market_series)에 적재한다.
   즉 "워크북을 만들어서 업로드"를 한 번에 처리한다.
   `_pipeline` 시트에 계열별 원본/확장 구분을 그대로 담아 두므로,
   다시 적재해도 '원본 워크북 마지막 2022.04' 같은 이력이 보존된다.

   [정직성]
   - 채운 값은 추정이 아니라 한국은행 ECOS · FRED 실측값이다.
   - M2 · 본원통화 · 통화승수는 원본 시트의 계열 정의가 달라
     수준(level)이 어긋난다. 단차를 숨기지 않고 그대로 둔다.
   ========================================================= */
(function (global) {
  'use strict';

  var BUNDLED = 'data/market-monitoring.xlsx';

  /* 원본 시트의 열 위치 (실측 확인: 헤더는 1행) */
  var RATES_COL = { gov3: 1, corpBBB: 2, deposit: 3, us10: 4, spread: 5 };
  var MONEY_COL = { mult: 1, baseMoney: 2, m2: 3 };

  function xlsx() {
    if (!global.XLSX) throw new Error('엑셀 모듈(XLSX)을 불러오지 못했습니다');
    return global.XLSX;
  }

  function ext() {
    if (!global.MMExt) throw new Error('확장 모듈을 불러오지 못했습니다');
    return global.MMExt;
  }

  /** YYYYMM -> 엑셀 시리얼(그 달 1일) */
  function monthSerial(key) {
    var s = String(key || '');
    if (!/^\d{6}$/.test(s)) return null;
    var y = Number(s.slice(0, 4));
    var m = Number(s.slice(4, 6));
    if (!(m >= 1 && m <= 12)) return null;
    return Math.round(Date.UTC(y, m - 1, 1) / 86400000) + 25569;
  }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /** 계열 행(row) → { 'YYYYMM': 값 } (원본 우선, 없으면 확장) */
  function valueMap(row, preferExt) {
    var out = {};
    (row.points || []).forEach(function (p) {
      var wb = isNum(p.wb) ? p.wb : null;
      var ex = isNum(p.ext) ? p.ext : null;
      var v = preferExt ? (ex !== null ? ex : wb) : (wb !== null ? wb : ex);
      if (v !== null) out[String(p.t)] = v;
    });
    return out;
  }

  /* ---------------- 시트 재작성 ---------------- */

  /**
   * 원본 시트를 '빈 구간까지 채운' 형태로 다시 만든다.
   * @param {Array} rows    원본 시트(header:1)
   * @param {object} cols   { id: 열번호 }
   * @param {object} maps   { id: {월: 값} }
   * @param {object} derive 계산 파생 { id: function(월, maps) }
   * @param {string} from   원본 데이터 첫 시리얼(문자열 아님, 숫자)
   */
  function fillSheet(rows, cols, maps, derive, keepMarkerCols) {
    var X = xlsx();
    var headCount = 4;                     // 통계표 / 항목명1 / 단위 / 변환
    var head = rows.slice(0, headCount).map(function (r) {
      return (r || []).slice();
    });

    /* 원본 데이터 행: A열이 엑셀 시리얼인 행만 */
    var dataRows = [];
    var lastCol = 0;
    for (var i = headCount; i < rows.length; i++) {
      var r = rows[i] || [];
      var a = r[0];
      if (typeof a === 'number' && a > 20000 && a < 80000) {
        dataRows.push({ serial: a, row: r.slice() });
        lastCol = Math.max(lastCol, r.length);
      }
    }

    /* 모든 계열의 월 키 합집합 */
    var allKeys = {};
    Object.keys(maps).forEach(function (id) {
      Object.keys(maps[id] || {}).forEach(function (k) { allKeys[k] = 1; });
    });
    var keys = Object.keys(allKeys).sort();

    /* 원본에 있던 달은 원본 시리얼을 그대로 쓰고, 새 달은 1일로 계산 */
    var serialByKey = {};
    dataRows.forEach(function (d) {
      var code = X.SSF.parse_date_code(d.serial);
      if (!code || !code.y) return;
      var k = String(code.y) + (code.m < 10 ? '0' : '') + String(code.m);
      serialByKey[k] = d.serial;
    });

    /* 원본 값(TSV 형태)을 월 단위로 보관 — 원본에 있는 달은 원본 값을 유지 */
    var originalByKey = {};
    dataRows.forEach(function (d) {
      var code = X.SSF.parse_date_code(d.serial);
      if (!code || !code.y) return;
      var k = String(code.y) + (code.m < 10 ? '0' : '') + String(code.m);
      originalByKey[k] = d.row;
    });

    var added = 0;
    var out = [];
    keys.forEach(function (k) {
      var serial = serialByKey[k] !== undefined ? serialByKey[k] : monthSerial(k);
      if (serial === null || serial === undefined) return;

      var orig = originalByKey[k];
      var line = [];
      var width = Math.max(lastCol, 7);
      for (var c = 0; c < width; c++) line.push('');

      if (orig) {
        for (var c2 = 0; c2 < orig.length; c2++) line[c2] = orig[c2];
      } else {
        added++;
      }
      line[0] = serial;

      /* 값 채우기: 원본 행이 있어도 '비어 있는 칸'만 채운다(원본 값 우선) */
      Object.keys(cols).forEach(function (id) {
        var col = cols[id];
        var v = (maps[id] || {})[k];
        if (!isNum(v)) return;
        var cur = line[col];
        if (cur === '' || cur === null || cur === undefined) line[col] = v;
      });

      /* 수식 파생(스프레드 · 통화승수)은 항상 재계산해 일관성 유지 */
      Object.keys(derive || {}).forEach(function (id) {
        var v = derive[id](k, maps);
        if (isNum(v)) line[cols[id]] = v;
      });

      out.push(line);
    });

    return {
      aoa: head.concat(out),
      added: added,
      firstKey: keys[0] || '',
      lastKey: keys[keys.length - 1] || '',
      total: out.length
    };
  }

  /* ---------------- 통합 시트 ---------------- */

  function mergedSheet(rows) {
    var allKeys = {};
    rows.forEach(function (r) {
      (r.points || []).forEach(function (p) {
        var v = isNum(p.ext) ? p.ext : (isNum(p.wb) ? p.wb : null);
        if (v !== null) allKeys[String(p.t)] = 1;
      });
    });
    var keys = Object.keys(allKeys).sort();

    var head = ['시점'];
    rows.forEach(function (r) {
      head.push(r.label + (r.unit ? ' (' + r.unit + ')' : ''));
    });

    var aoa = [head];
    keys.forEach(function (k) {
      var line = [k.slice(0, 4) + '-' + k.slice(4)];
      rows.forEach(function (r) {
        var hit = null;
        (r.points || []).forEach(function (p) {
          if (String(p.t) === k) hit = p;
        });
        var v = hit ? (isNum(hit.ext) ? hit.ext : (isNum(hit.wb) ? hit.wb : null)) : null;
        line.push(v === null ? '' : v);
      });
      aoa.push(line);
    });
    return { aoa: aoa, months: keys.length };
  }

  function summarySheet(rows) {
    var aoa = [[
      '계열ID', '계열', '단위', '원본마지막', '원본값', '최신시점', '최신값',
      '확장개월', '원본개월', '접합판정', '접합오차(%)'
    ]];
    rows.forEach(function (r) {
      aoa.push([
        r.id, r.label, r.unit || '',
        ext().fmtMonth(r.lastWb), isNum(r.lastWbValue) ? r.lastWbValue : '',
        ext().fmtMonth(r.latestKey), isNum(r.latest) ? r.latest : '',
        r.extCount || 0, r.wbCount || 0,
        r.verdict === 'overlap' ? '겹침대조' : r.verdict === 'step' ? '단차추정' : '검증불가',
        isNum(r.diffPct) ? Number(r.diffPct.toFixed(4)) : ''
      ]);
    });
    return aoa;
  }

  function metaSheet(sm, info) {
    return [
      ['항목', '값'],
      ['파일', info.fileName],
      ['생성시각', new Date().toISOString()],
      ['원본 워크북', BUNDLED + ' (읽기 전용, 수정하지 않음)'],
      ['원본 워크북 마지막', sm.wbLastLabel || '-'],
      ['채운 구간', (info.firstKey ? ext().fmtMonth(info.firstKey) : '-') + ' ~ ' +
        (info.lastKey ? ext().fmtMonth(info.lastKey) : '-')],
      ['채운 계열 수', String(sm.extCount)],
      ['접합 정상 / 단차', sm.seamless + ' / ' + sm.step],
      ['DATA_시장금리', '2022.04 이후 ' + info.ratesAdded + '개월 추가'],
      ['DATA_통화승수', '2021.07 이후 ' + info.moneyAdded + '개월 추가'],
      ['출처', '한국은행 ECOS (금리·기준금리·CPI·M2·본원통화), FRED DGS10 (미국채 10년)'],
      ['주의', '원본 워크북의 기존 값은 한 칸도 바꾸지 않았습니다. 비어 있던 구간만 채웠습니다.'],
      ['주의', 'M2 · 본원통화 · 통화승수는 원본 시트의 계열 정의가 달라 수준이 어긋납니다(단차). 숨기지 않았습니다.'],
      ['주의', '스프레드 · 통화승수는 원본 수식(회사채-국채, M2÷본원통화)을 재계산했습니다.'],
      ['주의', '이 파일은 스냅샷이며, 대시보드는 DB(market_series)를 운영 저장소로 씁니다.']
    ];
  }

  /** 계열별 원본/확장 구분을 그대로 담는 기계용 시트 (재적재용) */
  function pipelineSheet(rows) {
    var aoa = [['id', 'label', 'unit', 'verdict', 'diff_pct', 'wb_last_period', 'periods_json']];
    rows.forEach(function (r) {
      var periods = [];
      (r.points || []).forEach(function (p) {
        if (isNum(p.wb)) periods.push({ t: String(p.t), v: p.wb, k: 'wb' });
        else if (isNum(p.ext)) periods.push({ t: String(p.t), v: p.ext, k: 'ext' });
      });
      aoa.push([
        r.id, r.label, r.unit || '',
        r.verdict || 'none',
        isNum(r.diffPct) ? Number(r.diffPct.toFixed(6)) : '',
        r.lastWb || '',
        JSON.stringify(periods)
      ]);
    });
    return aoa;
  }

  /* ---------------- 빌드 ---------------- */

  /**
   * 빈 구간을 채운 워크북을 만든다.
   * @returns {Promise<{arrayBuffer:ArrayBuffer, fileName:string, months:number,
   *                    ratesAdded:number, moneyAdded:number, wb:object}>}
   */
  async function build() {
    var X = xlsx();
    var E = ext();
    var sm = E.summary();
    var rows = sm.rows || [];
    if (!rows.length) throw new Error('채울 계열이 없습니다. 먼저 데이터를 불러오세요.');

    var byId = {};
    rows.forEach(function (r) { byId[r.id] = r; });

    /* 원본 워크북 (없으면 DATA 시트만으로 새로 만든다) */
    var wb = null;
    var ratesRows = null;
    var moneyRows = null;
    try {
      var res = await fetch(E.resolve(BUNDLED), { cache: 'no-store' });
      if (res.ok) {
        var buf = await res.arrayBuffer();
        wb = X.read(new Uint8Array(buf), { type: 'array', cellDates: false });
        ratesRows = sheetRows(wb, 'DATA_시장금리');
        moneyRows = sheetRows(wb, 'DATA_통화승수');
      }
    } catch (e) {
      console.warn('[workbook] 원본 워크북을 읽지 못했습니다', e);
    }

    var maps = {};
    rows.forEach(function (r) { maps[r.id] = valueMap(r, false); });

    /* --- DATA_시장금리 --- */
    var ratesAdded = 0, ratesInfo = null;
    if (ratesRows && ratesRows.length) {
      var ratesFill = fillSheet(
        ratesRows, RATES_COL, maps,
        {
          /* 스프레드 = 회사채 - 국고채 (원본 F열 수식과 동일) */
          spread: function (k, m) {
            var c = (m.corpBBB || {})[k];
            var g = (m.gov3 || {})[k];
            if (!isNum(c) || !isNum(g)) return null;
            return c - g;
          }
        }
      );
      ratesAdded = ratesFill.added;
      ratesInfo = ratesFill;
      replaceSheet(wb, 'DATA_시장금리', ratesFill.aoa);
    }

    /* --- DATA_통화승수 --- */
    var moneyAdded = 0, moneyInfo = null;
    if (moneyRows && moneyRows.length) {
      var moneyFill = fillSheet(
        moneyRows, MONEY_COL, maps,
        {
          /* 통화승수 = M2 ÷ 본원통화 (원본 B열 수식과 동일) */
          mult: function (k, m) {
            var b = (m.baseMoney || {})[k];
            var mm = (m.m2 || {})[k];
            if (!isNum(b) || !isNum(mm) || b === 0) return null;
            return mm / b;
          }
        }
      );
      moneyAdded = moneyFill.added;
      moneyInfo = moneyFill;
      replaceSheet(wb, 'DATA_통화승수', moneyFill.aoa);
    }

    if (!wb) wb = X.utils.book_new();

    /* --- 부가 시트 --- */
    var merged = mergedSheet(rows);
    putSheet(wb, '통합시계열', merged.aoa);
    putSheet(wb, '계열요약', summarySheet(rows));

    var fileName = '시장모니터링_확장_' + (sm.latestLabel || '').replace(/\./g, '') + '.xlsx';
    var info = {
      fileName: fileName,
      firstKey: (ratesInfo && ratesInfo.firstKey) || '',
      lastKey: (ratesInfo && ratesInfo.lastKey) || (moneyInfo && moneyInfo.lastKey) || '',
      ratesAdded: ratesAdded,
      moneyAdded: moneyAdded
    };
    putSheet(wb, '출처와주의', metaSheet(sm, info));
    putSheet(wb, '_pipeline', pipelineSheet(rows));

    var out = X.write(wb, { bookType: 'xlsx', type: 'array' });
    return {
      arrayBuffer: out,
      fileName: fileName,
      months: merged.months,
      ratesAdded: ratesAdded,
      moneyAdded: moneyAdded,
      wb: wb
    };
  }

  function sheetRows(wb, name) {
    var X = xlsx();
    var hit = null;
    (wb.SheetNames || []).forEach(function (n) {
      if (hit) return;
      if (String(n).replace(/\s/g, '') === name.replace(/\s/g, '')) hit = n;
    });
    if (!hit) return null;
    return X.utils.sheet_to_json(wb.Sheets[hit], {
      header: 1, blankrows: true, defval: '', raw: true
    });
  }

  function replaceSheet(wb, name, aoa) {
    var X = xlsx();
    var hit = null;
    (wb.SheetNames || []).forEach(function (n) {
      if (hit) return;
      if (String(n).replace(/\s/g, '') === name.replace(/\s/g, '')) hit = n;
    });
    var ws = X.utils.aoa_to_sheet(aoa);
    if (hit) wb.Sheets[hit] = ws;
    else addSheet(wb, name, ws);
  }

  function addSheet(wb, name, ws) {
    wb.SheetNames.push(name);
    wb.Sheets[name] = ws;
  }

  function putSheet(wb, name, aoa) {
    addSheet(wb, name, xlsx().utils.aoa_to_sheet(aoa));
  }

  /* ---------------- 적재(업로드) ---------------- */

  /**
   * 만든(또는 사용자가 올린) 워크북 바이트를 DB 파이프라인에 적재한다.
   * `_pipeline` 시트가 있으면 원본/확장 구분까지 그대로 복원한다.
   * @returns {Promise<{ok:boolean, source:string, series:number, written:number, error?:string}>}
   */
  async function importBuffer(arrayBuffer, fileName) {
    var X = xlsx();
    if (!global.MMPipe) throw new Error('파이프라인 모듈을 불러오지 못했습니다');

    var wb = X.read(new Uint8Array(arrayBuffer), { type: 'array', cellDates: false });

    /* 1순위: 우리가 만든 워크북 — 계열별 wb/ext 구분이 그대로 살아 있다 */
    var pipe = sheetRows(wb, '_pipeline');
    if (pipe && pipe.length > 1) {
      var data = dataFromPipeline(pipe);
      if (data && data.series.length) {
        var saved = await global.MMPipe.save(data);
        if (global.MMExt && global.MMExt.adopt) global.MMExt.adopt(data);
        return {
          ok: !!saved.ok,
          source: 'pipeline',
          series: data.series.length,
          written: saved.written || 0,
          error: saved.ok ? null : saved.error
        };
      }
    }

    /* 2순위: 일반 워크북 — DATA 시트에서 다시 계산한다.
       이 경우 원본/확장 경계가 사라지므로 verdict 는 'none' 으로 정직하게 둔다. */
    var parsed = global.MarketParse.parseArrayBuffer(arrayBuffer, fileName || '업로드.xlsx');
    var fred = {};
    try { fred = await global.MMHistory.loadFred(global.MMExt.resolve ? global.MMExt.resolve('data/feeds/h_us10.csv') : undefined); } catch (e) { fred = {}; }
    var assembled = global.MMHistory.assemble(parsed, null, fred);
    var res2 = await global.MMPipe.save(assembled);
    if (global.MMExt && global.MMExt.adopt) global.MMExt.adopt(assembled);
    return {
      ok: !!res2.ok,
      source: 'data-sheets',
      series: (assembled.series || []).length,
      written: res2.written || 0,
      error: res2.ok ? null : res2.error
    };
  }

  /** _pipeline 시트 → assemble 형상 */
  function dataFromPipeline(aoa) {
    var head = (aoa[0] || []).map(function (h) { return String(h || '').trim(); });
    var ix = {};
    ['id', 'label', 'unit', 'verdict', 'diff_pct', 'wb_last_period', 'periods_json'].forEach(function (k) {
      ix[k] = head.indexOf(k);
    });
    if (ix.id < 0 || ix.periods_json < 0) return null;

    var series = [];
    for (var i = 1; i < aoa.length; i++) {
      var r = aoa[i] || [];
      var id = String(r[ix.id] || '').trim();
      if (!id) continue;
      var periods = [];
      try { periods = JSON.parse(r[ix.periods_json] || '[]'); } catch (e) { periods = []; }
      if (!periods.length) continue;

      var points = periods.map(function (p) {
        var o = { t: String(p.t) };
        if (p.k === 'wb') o.wb = p.v; else o.ext = p.v;
        return o;
      }).sort(function (a, b) { return a.t.localeCompare(b.t); });

      var wbCount = periods.filter(function (p) { return p.k === 'wb'; }).length;
      var extCount = periods.filter(function (p) { return p.k === 'ext'; }).length;
      var diff = r[ix.diff_pct];
      var verdict = String(r[ix.verdict] || 'none');

      series.push({
        id: id,
        label: String(r[ix.label] || id),
        unit: String(r[ix.unit] || ''),
        wbCount: wbCount,
        extCount: extCount,
        lastWb: String(r[ix.wb_last_period] || ''),
        verdict: verdict,
        seamless: verdict === 'overlap' ? (Math.abs(Number(diff) || 0) <= 0.5)
          : verdict === 'step' ? (Math.abs(Number(diff) || 0) <= 2) : null,
        diffPct: (diff === '' || diff === null || diff === undefined) ? null : Number(diff),
        points: points
      });
    }
    if (!series.length) return null;

    var lastAll = series.map(function (s) {
      var ps = s.points.filter(function (p) { return isNum(p.wb) || isNum(p.ext); });
      return ps.length ? ps[ps.length - 1].t : '';
    }).sort().pop() || '';

    return {
      series: series,
      lastMonth: lastAll,
      builtAt: new Date(),
      ecosOk: false,
      ecosErrors: [],
      splicedCount: series.filter(function (s) { return s.extCount > 0; }).length,
      seamlessCount: series.filter(function (s) { return s.seamless === true; }).length,
      stepCount: series.filter(function (s) { return s.seamless === false; }).length
    };
  }

  /** 만들고 → 내려받고 → DB 에 적재까지 */
  async function buildAndUpload() {
    var built = await build();
    download(built.arrayBuffer, built.fileName);
    var res = await importBuffer(built.arrayBuffer, built.fileName);
    return { built: built, imported: res };
  }

  function download(arrayBuffer, fileName) {
    var blob = new Blob([arrayBuffer], {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
  }

  global.MMWorkbook = {
    BUNDLED: BUNDLED,
    build: build,
    buildAndUpload: buildAndUpload,
    importBuffer: importBuffer,
    download: download,
    monthSerial: monthSerial,
    dataFromPipeline: dataFromPipeline
  };
})(window);
