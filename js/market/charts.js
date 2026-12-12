/* =========================================================
   Chart.js 래퍼
   ========================================================= */
(function (global) {
  'use strict';

  var registry = {};
  var C = {
    text: '#a8b3c4',
    grid: 'rgba(255,255,255,0.07)',
    blue: '#4d8dff',
    teal: '#2dd4bf',
    amber: '#f5b544',
    red: '#ff6b6b',
    violet: '#a78bfa',
    green: '#4ade80'
  };

  function available() { return typeof global.Chart !== 'undefined'; }

  function destroy(key) {
    if (registry[key]) { registry[key].destroy(); delete registry[key]; }
  }

  function tip() {
    return {
      backgroundColor: '#1d2634',
      borderColor: 'rgba(255,255,255,0.14)',
      borderWidth: 1,
      titleColor: '#ffffff',
      bodyColor: '#c7d2e0',
      padding: 10,
      cornerRadius: 8,
      displayColors: true,
      boxPadding: 4
    };
  }

  function grid() { return { color: C.grid, drawBorder: false }; }

  function ticks(size) { return { color: C.text, font: { size: size || 10.5 }, padding: 4 }; }

  function getCtx(id) {
    var el = document.getElementById(id);
    return el ? el.getContext('2d') : null;
  }

  function lineChart(canvasId, labels, datasets) {
    if (!available()) return null;
    var ctx = getCtx(canvasId);
    if (!ctx) return null;
    destroy(canvasId);
    var ds = datasets.map(function (d, i) {
      var color = d.color || [C.blue, C.teal, C.amber, C.violet, C.red, C.green][i % 6];
      return {
        label: d.label,
        data: d.data,
        borderColor: color,
        backgroundColor: color + '22',
        borderWidth: d.borderWidth === undefined ? 2 : d.borderWidth,
        borderDash: d.borderDash || [],
        pointRadius: d.pointRadius === undefined ? 0 : d.pointRadius,
        pointStyle: d.pointStyle || 'circle',
        pointBackgroundColor: color,
        pointBorderColor: color,
        pointHoverRadius: d.pointHoverRadius === undefined ? 4 : d.pointHoverRadius,
        tension: d.tension === undefined ? 0.3 : d.tension,
        spanGaps: d.spanGaps === undefined ? true : d.spanGaps,
        fill: false
      };
    });
    registry[canvasId] = new global.Chart(ctx, {
      type: 'line',
      data: { labels: labels, datasets: ds },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: tip()
        },
        scales: {
          x: { grid: grid(), ticks: Object.assign(ticks(), { maxRotation: 0, autoSkipPadding: 14 }), border: { display: false } },
          y: { grid: grid(), ticks: ticks(), border: { display: false } }
        }
      }
    });
    return registry[canvasId];
  }

  function donutChart(canvasId, items, cutout) {
    if (!available()) return null;
    var ctx = getCtx(canvasId);
    if (!ctx) return null;
    destroy(canvasId);
    registry[canvasId] = new global.Chart(ctx, {
      type: 'doughnut',
      data: {
        labels: items.map(function (i) { return i.label; }),
        datasets: [{
          data: items.map(function (i) { return i.value; }),
          backgroundColor: items.map(function (i) { return i.color; }),
          borderColor: '#171e28',
          borderWidth: 3,
          hoverOffset: 4
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: cutout || '66%',
        plugins: {
          legend: {
            display: true,
            position: 'bottom',
            labels: { color: C.text, boxWidth: 9, boxHeight: 9, usePointStyle: true, font: { size: 11 }, padding: 10 }
          },
          tooltip: tip()
        }
      }
    });
    return registry[canvasId];
  }

  function barChart(canvasId, labels, values, colors) {
    if (!available()) return null;
    var ctx = getCtx(canvasId);
    if (!ctx) return null;
    destroy(canvasId);
    registry[canvasId] = new global.Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: [{
          data: values,
          backgroundColor: colors || values.map(function (v) { return v >= 0 ? C.blue : C.red; }),
          borderRadius: 5,
          maxBarThickness: 26
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false }, tooltip: tip() },
        scales: {
          x: { grid: { display: false }, ticks: ticks(), border: { display: false } },
          y: { grid: grid(), ticks: ticks(), border: { display: false } }
        }
      }
    });
    return registry[canvasId];
  }

  /* 여러 계열 묶음 막대 (+/− 값 모두) */
  function groupBarChart(canvasId, labels, datasets) {
    if (!available()) return null;
    var ctx = getCtx(canvasId);
    if (!ctx) return null;
    destroy(canvasId);
    registry[canvasId] = new global.Chart(ctx, {
      type: 'bar',
      data: {
        labels: labels,
        datasets: datasets.map(function (d) {
          return { label: d.label, data: d.data, backgroundColor: d.color, borderRadius: 3, maxBarThickness: 18 };
        })
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { display: false }, tooltip: tip() },
        scales: {
          x: { grid: { display: false }, ticks: ticks(), border: { display: false } },
          y: { grid: grid(), ticks: ticks(), border: { display: false } }
        }
      }
    });
    return registry[canvasId];
  }

  global.MMCharts = {
    C: C,
    available: available,
    lineChart: lineChart,
    donutChart: donutChart,
    barChart: barChart,
    groupBarChart: groupBarChart,
    destroy: destroy,
    destroyAll: function () { Object.keys(registry).forEach(destroy); }
  };
})(window);
