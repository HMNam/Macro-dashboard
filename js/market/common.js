/* =========================================================
   공통 유틸 - 포맷/날짜/스파크라인/토스트
   ========================================================= */
(function (global) {
  'use strict';

  function esc(v) {
    if (v === null || v === undefined) return '';
    return String(v)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  /** '22-05-13' -> Date(2022,4,13) ; 실패 시 null */
  function parseAsOf(asOf) {
    if (!asOf) return null;
    var m = String(asOf).match(/^(\d{2,4})[-.\/](\d{1,2})[-.\/](\d{1,2})$/);
    if (!m) return null;
    var y = Number(m[1]);
    if (y < 100) y += 2000;
    return new Date(y, Number(m[2]) - 1, Number(m[3]));
  }

  function fmtAsOf(asOf) {
    var d = parseAsOf(asOf);
    if (!d) return asOf || '-';
    return d.getFullYear() + '.' + pad2(d.getMonth() + 1) + '.' + pad2(d.getDate());
  }

  function fmtDateShort(d) {
    var dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return '-';
    return dt.getFullYear() + '.' + pad2(dt.getMonth() + 1) + '.' + pad2(dt.getDate());
  }

  function fmtDateTime(d) {
    var dt = d instanceof Date ? d : new Date(d);
    if (isNaN(dt.getTime())) return '-';
    return fmtDateShort(dt) + ' ' + pad2(dt.getHours()) + ':' + pad2(dt.getMinutes());
  }

  function daysBetween(from, to) {
    if (!from) return null;
    var a = from instanceof Date ? from : new Date(from);
    var b = to instanceof Date ? to : new Date(to || Date.now());
    if (isNaN(a.getTime())) return null;
    return Math.floor((b.getTime() - a.getTime()) / 86400000);
  }

  function fmtNum(n, digits) {
    if (n === null || n === undefined || !isFinite(n)) return '-';
    var d = digits;
    if (d === undefined) {
      var abs = Math.abs(n);
      if (abs >= 10000) d = 0;
      else if (abs >= 1000) d = 1;
      else if (abs >= 100) d = 1;
      else if (abs >= 1) d = 2;
      else d = 3;
    }
    return Number(n).toLocaleString('ko-KR', { minimumFractionDigits: d, maximumFractionDigits: d });
  }

  function fmtSigned(n, digits) {
    if (n === null || n === undefined || !isFinite(n)) return '-';
    var s = fmtNum(n, digits);
    return (n > 0 ? '+' : '') + s;
  }

  function fmtPct(n, digits) {
    if (n === null || n === undefined || !isFinite(n)) return '-';
    var d = digits === undefined ? 2 : digits;
    return (n > 0 ? '+' : '') + Number(n).toFixed(d) + '%';
  }

  /** 지표명의 마지막 괄호에서 단위 추출 */
  var UNIT_HINT = /(%|원|달러|bbl|배|명|억|만|십억|백만|개|대|㎡|천명|연%|p|pt)/i;

  function splitUnit(name) {
    var m = String(name).match(/^(.*)\(([^()]*)\)\s*$/);
    if (m && UNIT_HINT.test(m[2])) {
      return { label: m[1].trim(), unit: m[2].trim() };
    }
    return { label: String(name).trim(), unit: '' };
  }

  /** 값 표시 규칙: % 지표가 비율(0~1)로 입력된 경우 100배 보정 */
  function presentValue(name, value) {
    var parts = splitUnit(name);
    if (value === null || value === undefined || !isFinite(value)) {
      return { label: parts.label, unit: parts.unit, text: '-', scaled: false };
    }
    var text;
    var scaled = false;
    if (/%/.test(parts.unit) && Math.abs(value) < 1 && Math.abs(value) > 0) {
      text = fmtNum(value * 100, 2);
      scaled = true;
    } else {
      text = fmtNum(value);
    }
    return { label: parts.label, unit: parts.unit, text: text, scaled: scaled };
  }

  /** 시계열 -> 인라인 SVG 스파크라인 */
  function sparkline(values, opts) {
    opts = opts || {};
    var width = opts.width || 88;
    var height = opts.height || 26;
    var pts = (values || []).filter(function (v) { return v !== null && isFinite(v); });
    if (pts.length < 2) return '<svg class="spark" viewBox="0 0 ' + width + ' ' + height + '"></svg>';
    var min = Math.min.apply(null, pts);
    var max = Math.max.apply(null, pts);
    var span = max - min || 1;
    var stepX = width / (pts.length - 1);
    var d = '';
    pts.forEach(function (v, i) {
      var x = i * stepX;
      var y = height - 3 - ((v - min) / span) * (height - 6);
      d += (i === 0 ? 'M' : 'L') + x.toFixed(1) + ' ' + y.toFixed(1);
    });
    var rising = pts[pts.length - 1] >= pts[0];
    var color = opts.color || (rising ? '#4ade80' : '#ff6b6b');
    var lastY = height - 3 - ((pts[pts.length - 1] - min) / span) * (height - 6);
    return '<svg class="spark" viewBox="0 0 ' + width + ' ' + height + '" preserveAspectRatio="none" aria-hidden="true">' +
      '<path d="' + d + '" fill="none" stroke="' + color + '" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>' +
      '<circle cx="' + width + '" cy="' + lastY.toFixed(1) + '" r="2.1" fill="' + color + '"/>' +
      '</svg>';
  }

  function toast(message) {
    var node = document.getElementById('mmToast');
    if (!node) {
      node = document.createElement('div');
      node.id = 'mmToast';
      node.className = 'toast';
      document.body.appendChild(node);
    }
    node.textContent = message;
    node.classList.add('show');
    clearTimeout(node._timer);
    node._timer = setTimeout(function () { node.classList.remove('show'); }, 3200);
  }

  function pctChange(from, to) {
    if (from === null || from === undefined || to === null || to === undefined) return null;
    if (!isFinite(from) || !isFinite(to) || from === 0) return null;
    return ((to - from) / Math.abs(from)) * 100;
  }

  global.MMUtil = {
    esc: esc, pad2: pad2, parseAsOf: parseAsOf, fmtAsOf: fmtAsOf,
    fmtDateShort: fmtDateShort, fmtDateTime: fmtDateTime, daysBetween: daysBetween,
    fmtNum: fmtNum, fmtSigned: fmtSigned, fmtPct: fmtPct,
    splitUnit: splitUnit, presentValue: presentValue, sparkline: sparkline,
    toast: toast, pctChange: pctChange
  };
})(window);
