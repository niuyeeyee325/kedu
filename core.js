/* 刻度 · core.js —— 纯逻辑，无 DOM，可在 node 里测试
 * 兼容 iOS 12 Safari：只用 ES2017 以内的语法
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) { module.exports = api; }
  else { root.Core = api; }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MIN = 60000;
  var DAY = 86400000;

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function startOfDay(ts) {
    var d = new Date(ts);
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function addDays(ts, n) {
    var d = new Date(ts);
    d.setDate(d.getDate() + n);
    return d.getTime();
  }

  function fmtTime(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function fmtDate(ts) {
    var d = new Date(ts);
    return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  function fmtDateFull(ts) {
    var d = new Date(ts);
    return d.getFullYear() + '年' + (d.getMonth() + 1) + '月' + d.getDate() + '日 周' + '日一二三四五六'.charAt(d.getDay());
  }

  function fmtDur(ms) {
    if (!(ms > 0)) { return '0分'; }
    var m = Math.round(ms / MIN);
    if (m < 1) { return '不到1分'; }
    if (m < 60) { return m + '分'; }
    var h = Math.floor(m / 60);
    var mm = m % 60;
    return mm ? (h + '小时' + mm + '分') : (h + '小时');
  }

  function sortEvents(list) {
    return list.slice().sort(function (a, b) {
      if (a.t !== b.t) { return a.t - b.t; }
      return String(a.id) < String(b.id) ? -1 : 1;
    });
  }

  /* 把「状态切换事件」切成某一天内的片段。
   * 事件只记录“从此刻起进入某状态”，时长由相邻事件相减得出。
   */
  function segmentsForDay(events, dayTs, now) {
    if (typeof now !== 'number') { now = Date.now(); }
    var ds = startOfDay(dayTs);
    var de = addDays(ds, 1);
    var list = sortEvents(events);
    var out = [];
    if (ds > now) { return out; }
    for (var i = 0; i < list.length; i++) {
      var s = list[i].t;
      var next = list[i + 1];
      var e;
      if (next) { e = next.t; }
      else { e = Math.max(now, s); }
      if (e <= ds || s >= de) { continue; }
      var cs = Math.max(s, ds);
      var ce = Math.min(e, de);
      if (ce <= cs) { continue; }
      out.push({
        id: list[i].id,
        cat: list[i].cat,
        title: list[i].title || '',
        start: cs,
        end: ce,
        realStart: s,
        realEnd: e,
        open: !next
      });
    }
    return out;
  }

  function summarize(segs) {
    var by = {};
    var total = 0;
    for (var i = 0; i < segs.length; i++) {
      var d = segs[i].end - segs[i].start;
      by[segs[i].cat] = (by[segs[i].cat] || 0) + d;
      total += d;
    }
    return { by: by, total: total };
  }

  function recentTitles(events, n) {
    n = n || 8;
    var seen = {};
    var out = [];
    for (var i = events.length - 1; i >= 0 && out.length < n; i--) {
      var t = (events[i].title || '').trim();
      if (!t || seen[t]) { continue; }
      seen[t] = 1;
      out.push(t);
    }
    return out;
  }

  /* 找出离 now 最近的、超过阈值的空档（用于“你刚才是不是睡了”的提示） */
  function findGap(events, now, thresholdMs) {
    if (!events.length) { return null; }
    thresholdMs = thresholdMs || 90 * MIN;
    var last = sortEvents(events).pop();
    if (now - last.t < thresholdMs) { return null; }
    return { from: last.t, to: now, ms: now - last.t, eventId: last.id };
  }

  function toHHMM(ts) {
    var d = new Date(ts);
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function parseHHMM(str) {
    var m = /^(\d{1,2})\s*:\s*(\d{1,2})$/.exec(String(str || '').trim());
    if (!m) { return null; }
    var h = parseInt(m[1], 10);
    var mi = parseInt(m[2], 10);
    if (h < 0 || h > 23 || mi < 0 || mi > 59) { return null; }
    return h * 60 + mi;
  }

  function atDayTime(dayTs, hhmm) {
    var d = new Date(startOfDay(dayTs));
    d.setMinutes(hhmm);
    return d.getTime();
  }

  return {
    MIN: MIN,
    DAY: DAY,
    pad2: pad2,
    startOfDay: startOfDay,
    addDays: addDays,
    fmtTime: fmtTime,
    fmtDate: fmtDate,
    fmtDateFull: fmtDateFull,
    fmtDur: fmtDur,
    sortEvents: sortEvents,
    segmentsForDay: segmentsForDay,
    summarize: summarize,
    recentTitles: recentTitles,
    findGap: findGap,
    toHHMM: toHHMM,
    parseHHMM: parseHHMM,
    atDayTime: atDayTime
  };
});
