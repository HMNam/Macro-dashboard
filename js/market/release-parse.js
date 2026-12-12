/* =========================================================
   보도자료 파서 (MMRelease)
   ---------------------------------------------------------
   DB가 아닌 "보도자료"로만 나오는 두 출처를 숫자로 바꾼다.
   · 한국은행 「YYYY년 N/4분기 자금순환(잠정)」 PDF → 부문별 분기 표
   · 한국경제인협회 「기업경기동향조사(BSI)」 (별첨) 통계편 xlsx → 월별 계열
   파일 자체는 저장하지 않는다. 추출한 숫자(JSON)만 돌려준다.
   ========================================================= */
(function (global) {
  'use strict';

  var PDFJS = 'https://cdn.jsdelivr.net/npm/pdfjs-dist@3.11.174/build/';
  var pdfReady = null;

  function loadPdfJs() {
    if (global.pdfjsLib) return Promise.resolve(global.pdfjsLib);
    if (pdfReady) return pdfReady;
    pdfReady = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = PDFJS + 'pdf.min.js';
      s.onload = function () {
        global.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS + 'pdf.worker.min.js';
        resolve(global.pdfjsLib);
      };
      s.onerror = function () { pdfReady = null; reject(new Error('PDF 해석기(pdf.js)를 불러오지 못했습니다')); };
      document.head.appendChild(s);
    });
    return pdfReady;
  }

  /* ---------------- PDF → 줄 ---------------- */
  async function pdfLines(buf) {
    var lib = await loadPdfJs();
    var pdf = await lib.getDocument({ data: buf }).promise;
    var out = [];
    for (var i = 1; i <= pdf.numPages; i++) {
      var page = await pdf.getPage(i);
      var tc = await page.getTextContent();
      var items = tc.items.filter(function (it) { return String(it.str).trim(); })
        .map(function (it) { return { x: it.transform[4], y: it.transform[5], s: it.str }; })
        .sort(function (a, b) { return b.y - a.y || a.x - b.x; });
      var rows = [];
      items.forEach(function (it) {
        var r = rows.length ? rows[rows.length - 1] : null;
        if (r && Math.abs(r.y - it.y) <= 2) r.items.push(it);
        else rows.push({ y: it.y, items: [it] });
      });
      rows.forEach(function (r) {
        var t = r.items.sort(function (a, b) { return a.x - b.x; }).map(function (o) { return o.s; })
          .join(' ').replace(/\s+/g, ' ').trim();
        if (t) out.push({ page: i, text: t });
      });
    }
    return out;
  }

  function norm(s) { return String(s).replace(/[\s‧·ㆍ]/g, ''); }
  function isNum(tok) { return /^-?\d{1,3}(,\d{3})*(\.\d+)?$|^-?\d+(\.\d+)?$/.test(tok); }
  function toNum(tok) { return Number(String(tok).replace(/,/g, '')); }

  /* 줄 끝의 숫자 n개 + 앞쪽 라벨 */
  function splitRow(text, n) {
    var t = text.replace(/\s*\(-?[\d,]+\.\d+\)\s*$/, '');      // 잔액표의 "(전분기대비 증감)" 제거
    var toks = t.split(' ');
    var nums = [];
    while (toks.length && isNum(toks[toks.length - 1])) nums.unshift(toNum(toks.pop()));
    if (nums.length !== n) return null;
    return { label: norm(toks.join(' ')), nums: nums };
  }

  /* 라벨 → 필드 */
  var MAP = {
    sector: { '국내': 'domestic', '가계및비영리단체': 'hh', '비금융법인': 'corp', '일반정부': 'gov', '금융법인': 'fin', '국외': 'row' },
    hh: {
      'A:자금운용(A)': 'use', 'A:금융기관예치금': 'deposit', 'A:보험및연금준비금': 'insurance', 'A:채권': 'bond',
      'A:지분증권및투자펀드': 'equity', 'B:자금조달(B)': 'raise', 'B:금융기관차입': 'borrow',
      'B:예금취급기관': 'borrowBank', 'B:기타금융기관': 'borrowNonbank', 'N:자금운용및조달차액(A-B)': 'net'
    },
    corp: {
      'A:자금운용(A)': 'use', 'A:금융기관예치금': 'deposit', 'A:채권': 'bond', 'A:지분증권및투자펀드': 'equity',
      'A:상거래신용': 'tradeCreditUse', 'A:직접투자': 'fdiOut', 'B:자금조달(B)': 'raise', 'B:금융기관차입': 'borrow',
      'B:직접금융': 'direct', 'B:채권발행': 'bondIssue', 'B:주식발행': 'stockIssue', 'B:상거래신용': 'tradeCreditRaise',
      'N:자금운용및조달차액(A-B)': 'net'
    },
    gov: {
      'A:자금운용(A)': 'use', 'B:자금조달(B)': 'raise', 'B:국채': 'govBond', 'B:금융기관차입': 'borrow',
      'N:자금운용및조달차액(A-B)': 'net'
    },
    row: {
      'A:자금운용(A)': 'use', 'A:국내예치금': 'deposit', 'A:채권': 'bond', 'A:지분증권및투자펀드': 'equity',
      'B:자금조달(B)': 'raise', 'B:채권': 'bondAbroad', 'B:주식': 'stockAbroad', 'N:자금운용및조달차액(A-B)': 'net'
    }
  };

  function qAdd(y, q, n) {
    var idx = y * 4 + (q - 1) + n;
    return Math.floor(idx / 4) + 'Q' + (idx % 4 + 1);
  }

  function tidy(s) {
    return String(s).replace(/\s+([,.)\]’”%])/g, '$1').replace(/([(\[‘“])\s+/g, '$1')
      .replace(/(\d)\s+\.\s*(\d)/g, '$1.$2').replace(/\s+/g, ' ').trim();
  }

  async function parseBokFlowPdf(buf) {
    var lines = await pdfLines(buf);
    var all = lines.map(function (l) { return norm(l.text); }).join('');
    var m = all.match(/(\d{4})년(?:(\d)\/4분기(?:중)?)?자금순환\(잠정\)/);
    if (!m) throw new Error('한국은행 "자금순환(잠정)" 보도자료가 아닙니다(제목을 찾지 못함)');
    var Y = Number(m[1]), Q = m[2] ? Number(m[2]) : 0;
    var annual = !Q;
    var pub = all.match(/(\d{4})년(\d{1,2})월(\d{1,2})일공보/);
    var out = {
      source: 'bok_flow', freq: annual ? 'A' : 'Q', period: annual ? String(Y) : Y + 'Q' + Q,
      title: annual ? Y + '년 자금순환(잠정)' : Y + '년 ' + Q + '/4분기 자금순환(잠정)',
      released: pub ? pub[1] + '-' + ('0' + pub[2]).slice(-2) + '-' + ('0' + pub[3]).slice(-2) : '',
      quarters: [], sector: {}, hh: {}, corp: {}, gov: {}, row: {}, bal: {}, notes: []
    };
    var section = null, side = 'A', cols = 0, balSeen = { hh: 0, tot: 0 };
    var BAL = ['Assets', 'Liab', 'Net', 'Ratio'];
    var note = null;
    var STOP = /추이$|^\(?\s*(분기중|연중|분기말|연말)\s*,|^주\s*:|^-\s*\d+\s*-$|^\*|^p(\s+p)*$|^문의처|^공보실|^“|^〈|^※/;
    lines.forEach(function (l) {
      var t = l.text.replace(/(\d)\/\s+(\d)/g, '$1/$2');
      var n = norm(t);
      var tt = t.trim();
      if (/경제부문별자금운용및조달차액$|^1\.자금운용및조달차액/.test(n)) { section = 'sector'; note = null; return; }
      if (/^1\)가계및비영리단체$/.test(n)) { section = 'hh'; side = 'A'; note = null; return; }
      if (/^2\)비금융법인$/.test(n)) { section = 'corp'; side = 'A'; note = null; return; }
      if (/^3\)일반정부$/.test(n)) { section = 'gov'; side = 'A'; note = null; return; }
      if (/^4\)국외$/.test(n)) { section = 'row'; side = 'A'; note = null; return; }
      if (/^Ⅱ\.국내비금융부문금융자산및부채잔액/.test(n)) { section = 'bal'; note = null; return; }
      if (/^자금순환통계개요/.test(n)) { section = 'end'; note = null; return; }
      if (section === 'end') return;

      var isHead = annual ? /^(\d{4}\s+){1,}\d{4}$/.test(tt) : /^(\d\/4\s*){3,}$/.test(tt);
      if (isHead) {
        note = null;
        cols = tt.split(/\s+/).length;
        if (!out.quarters.length) {
          if (annual) out.quarters = tt.split(/\s+/);
          else for (var k = cols - 1; k >= 0; k--) out.quarters.push(qAdd(Y, Q, -k));
        }
        return;
      }

      /* 보도자료 요지 문장(□ / o 항목) */
      if (/^□/.test(tt) || /^o\s*\(/.test(tt) || /^o\s+[가-힣]/.test(tt)) {
        note = { sec: section || 'summary', text: tt };
        out.notes.push(note);
        return;
      }
      var r = cols ? splitRow(t, cols) : null;
      if (note && !r && !STOP.test(tt) && !/^\d\)$/.test(tt)) { note.text += ' ' + tt; return; }
      note = null;

      if (!section || !cols || !r) return;
      if (section === 'sector') {
        var f = MAP.sector[r.label];
        if (f && !out.sector[f]) out.sector[f] = r.nums;
        return;
      }
      if (section === 'bal') {
        var who = /가계및비영리단체$/.test(r.label) ? 'hh' : /합계$/.test(r.label) ? 'tot' : null;
        if (who && balSeen[who] < 4) { out.bal[who + BAL[balSeen[who]]] = r.nums; balSeen[who]++; }
        return;
      }
      if (/^자금운용\(A\)$/.test(r.label)) side = 'A';
      else if (/^자금조달\(B\)$/.test(r.label)) side = 'B';
      var key = (/^자금운용및조달차액/.test(r.label) ? 'N' : side) + ':' + r.label;
      var fld = MAP[section][key];
      if (fld && !out[section][fld]) out[section][fld] = r.nums;
    });
    var miss = ['domestic', 'hh', 'corp', 'gov', 'row'].filter(function (k) { return !out.sector[k]; });
    if (miss.length) throw new Error('부문별 순자금운용 표를 읽지 못했습니다(' + miss.join(',') + ')');
    if (!out.quarters.length) throw new Error('기간 머리글을 읽지 못했습니다');
    /* 검산: 국내 = −국외 (자금순환표 항등식) */
    var d = out.sector.domestic, w = out.sector.row;
    for (var i = 0; i < d.length; i++) {
      if (Math.abs(d[i] + w[i]) > 0.15) throw new Error('검산 실패: 국내(' + d[i] + ')와 국외(' + w[i] + ')의 합이 0이 아닙니다');
    }
    out.notes = out.notes.map(function (x) { return { sec: x.sec, text: tidy(x.text) }; })
      .filter(function (x) { return x.text.length > 8 && !/자세한 내역은/.test(x.text); });
    return out;
  }

  /* ---------------- 한경협 BSI 통계편 xlsx ---------------- */
  function cellNum(v) {
    if (typeof v === 'number') return isFinite(v) ? v : null;
    var s = String(v || '').trim().replace(/^(\d+),(\d)$/, '$1.$2');   // 원본의 "91,2" 같은 오기
    return s && isFinite(Number(s)) ? Number(s) : null;
  }

  function parseFkiBsiXlsx(buf) {
    if (!global.XLSX) throw new Error('엑셀 해석기(SheetJS)가 없습니다');
    var wb = global.XLSX.read(buf, { type: 'array' });
    var s1 = wb.Sheets[wb.SheetNames.filter(function (n) { return /종합경기/.test(n); })[0] || wb.SheetNames[0]];
    if (!s1) throw new Error('"종합경기 BSI" 시트가 없습니다');
    var rows = global.XLSX.utils.sheet_to_json(s1, { header: 1, defval: '', raw: true });
    var block = null, series = { outlookRaw: {}, outlookSa: {}, actualRaw: {}, actualSa: {} };
    rows.forEach(function (r) {
      var a = String(r[0] || '').replace(/\s+/g, '');
      if (/\(1\)전망치/.test(a)) { block = 'outlook'; return; }
      if (/\(2\)실적치/.test(a)) { block = 'actual'; return; }
      var y = /^\d{4}$/.test(String(r[0]).trim()) ? Number(r[0]) : null;
      if (!block || !y) return;
      for (var mth = 1; mth <= 12; mth++) {
        var ym = y + ('0' + mth).slice(-2);
        var raw = cellNum(r[mth]), sa = cellNum(r[mth + 14]);
        if (raw !== null) series[block + 'Raw'][ym] = raw;
        if (sa !== null) series[block + 'Sa'][ym] = sa;
      }
    });
    /* 연속 월 배열로 압축: { start: 'YYYYMM', v: [..] } (빈 달은 null) */
    function compact(o) {
      var ks = Object.keys(o).sort();
      if (!ks.length) return { start: '', v: [] };
      var v = [], k = ks[0], end = ks[ks.length - 1];
      while (k <= end) {
        v.push(o[k] === undefined ? null : Math.round(o[k] * 10) / 10);
        var y = Number(k.slice(0, 4)), m = Number(k.slice(4)) + 1;
        if (m > 12) { y++; m = 1; }
        k = y + ('0' + m).slice(-2);
      }
      return { start: ks[0], v: v };
    }
    var ok = Object.keys(series.outlookRaw).sort();
    if (ok.length < 24) throw new Error('전망치 월별 계열을 읽지 못했습니다');
    var period = ok[ok.length - 1];
    var out = {
      source: 'fki_bsi', freq: 'M', period: period,
      title: period.slice(0, 4) + '년 ' + Number(period.slice(4)) + '월 전망 기업경기동향조사(BSI)',
      released: '',
      outlook: compact(series.outlookRaw),
      actual: compact(series.actualRaw),
      sectors: {}
    };
    var s2n = wb.SheetNames.filter(function (n) { return /부문별/.test(n); })[0];
    if (s2n) {
      var r2 = global.XLSX.utils.sheet_to_json(wb.Sheets[s2n], { header: 1, defval: '', raw: true });
      var NAMES = { '종합경기': 'total', '내수': 'domestic', '수출': 'export', '투자': 'invest', '고용': 'employ', '자금사정': 'funding', '채산성': 'profit', '재고': 'inventory' };
      var heads = null;
      r2.forEach(function (r) {
        var cells = r.map(function (c) { return String(c).replace(/\s+/g, ''); });
        var hs = [];
        cells.forEach(function (c, i) { var mm = c.match(/^\(\d\)(.+)$/); if (mm && NAMES[mm[1]]) hs.push({ col: i, key: NAMES[mm[1]] }); });
        if (hs.length) { heads = hs; return; }
        if (!heads) return;
        heads.forEach(function (h) {
          var lab = cells[h.col];
          var who = lab === '전산업' ? 'all' : lab === '제조업' ? 'mfg' : lab === '비제조업' ? 'nonmfg' : null;
          if (!who) return;
          var cur = cellNum(r[h.col + 1]), fwd = cellNum(r[h.col + 2]);
          if (cur === null || fwd === null) return;
          out.sectors[h.key] = out.sectors[h.key] || {};
          out.sectors[h.key][who] = { cur: Math.round(cur * 10) / 10, fwd: Math.round(fwd * 10) / 10 };
        });
      });
    }
    return out;
  }

  /* 파일 종류 자동 판별 */
  async function parseFile(file) {
    var buf = await file.arrayBuffer();
    var name = file.name || '';
    if (/\.pdf$/i.test(name) || file.type === 'application/pdf') return parseBokFlowPdf(buf);
    if (/\.xlsx?$/i.test(name)) return parseFkiBsiXlsx(buf);
    throw new Error('PDF(한국은행 자금순환) 또는 xlsx(한경협 BSI 통계편)만 읽을 수 있습니다');
  }

  global.MMRelease = {
    loadPdfJs: loadPdfJs,
    parseBokFlowPdf: parseBokFlowPdf,
    parseFkiBsiXlsx: parseFkiBsiXlsx,
    parseFile: parseFile,
    _t: { splitRow: splitRow, qAdd: qAdd, cellNum: cellNum }
  };
})(window);
