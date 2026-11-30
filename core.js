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

  function dayKey(ts) {
    var d = new Date(startOfDay(ts));
    return '' + d.getFullYear() + pad2(d.getMonth() + 1) + pad2(d.getDate());
  }

  function overlap(a, b, cs, ce) {
    var s = Math.max(a, cs);
    var e = Math.min(b, ce);
    return e > s ? e - s : 0;
  }

  /* 国策判定。
   * p.check = { kind, arg }
   * ctx = { segs, dayTs, cutoff, isToday, manual }
   * 返回 { ok: true|false|null, label }，null 表示今天还没到判定时候。
   */
  function policyStatus(p, ctx) {
    var check = (p && p.check) || { kind: 'manual' };
    var segs = ctx.segs || [];
    var dayTs = ctx.dayTs;
    var cutoff = typeof ctx.cutoff === 'number' ? ctx.cutoff : dayTs + DAY;
    var isToday = !!ctx.isToday;
    var dayEnd = dayTs + DAY;
    var sum = summarize(segs);
    var by = sum.by;
    var i;

    switch (check.kind) {
      case 'manual':
        if (ctx.manual) { return { ok: true, label: '已打卡' }; }
        if (isToday) { return { ok: null, label: '待打卡' }; }
        return { ok: false, label: '没打卡' };

      case 'lie_before': {
        var t1 = atDayTime(dayTs, parseHHMM(check.arg) === null ? 1350 : parseHHMM(check.arg));
        var last = null;
        for (i = 0; i < segs.length; i++) {
          if (segs[i].cat === 'idle' && segs[i].start >= dayTs + 18 * 3600000) { last = segs[i]; }
        }
        if (last && last.start <= t1) { return { ok: true, label: fmtTime(last.start) + ' 躺下' }; }
        if (cutoff > t1) { return { ok: false, label: '还没躺下' }; }
        return { ok: null, label: '待判定' };
      }

      case 'no_video_after': {
        var t2 = atDayTime(dayTs, parseHHMM(check.arg) === null ? 1380 : parseHHMM(check.arg));
        var v = 0;
        for (i = 0; i < segs.length; i++) {
          if (segs[i].cat === 'video') { v += overlap(segs[i].start, segs[i].end, t2, dayEnd); }
        }
        if (v > 60000) { return { ok: false, label: '刷了 ' + fmtDur(v) }; }
        if (cutoff > t2) { return { ok: true, label: '守住了' }; }
        return { ok: null, label: '待判定' };
      }

      case 'wake_clear': {
        var n1 = parseInt(check.arg, 10);
        if (!(n1 > 0)) { n1 = 30; }
        var wake = null;
        for (i = 0; i < segs.length; i++) {
          if (segs[i].cat !== 'idle') { wake = segs[i].start; break; }
        }
        if (wake === null) { return { ok: null, label: '今天还没记录' }; }
        var until = wake + n1 * MIN;
        var bad = 0;
        for (i = 0; i < segs.length; i++) {
          var k = segs[i].cat;
          if (k === 'video' || k === 'game' || k === 'social') {
            bad += overlap(segs[i].start, segs[i].end, wake, until);
          }
        }
        if (bad > 60000) { return { ok: false, label: '起床后用了 ' + fmtDur(bad) }; }
        if (cutoff < until) { return { ok: null, label: '待判定' }; }
        return { ok: true, label: '守住了' };
      }

      case 'focus_min': {
        var n2 = parseInt(check.arg, 10);
        if (!(n2 > 0)) { n2 = 60; }
        var s = by.study || 0;
        var lab = fmtDur(s) + ' / ' + n2 + '分';
        if (s >= n2 * MIN) { return { ok: true, label: lab }; }
        if (cutoff >= dayEnd - 1) { return { ok: false, label: lab }; }
        return { ok: null, label: lab };
      }

      case 'video_max': {
        var n3 = parseInt(check.arg, 10);
        if (!(n3 >= 0)) { n3 = 60; }
        var vv = by.video || 0;
        var lab2 = fmtDur(vv) + ' / ' + n3 + '分';
        if (vv > n3 * MIN) { return { ok: false, label: lab2 }; }
        if (cutoff >= dayEnd - 1) { return { ok: true, label: lab2 }; }
        return { ok: null, label: lab2 };
      }

      default:
        return { ok: null, label: '未知规则' };
    }
  }

  /* 把扁平列表按 parent 拼成树，返回 [{p, depth}]，孤儿节点当根处理 */
  function buildTree(list) {
    var ids = {};
    var i;
    for (i = 0; i < list.length; i++) { ids[list[i].id] = 1; }
    var kids = {};
    for (i = 0; i < list.length; i++) {
      var pid = list[i].parent || '';
      if (pid && !ids[pid]) { pid = ''; }
      (kids[pid] = kids[pid] || []).push(list[i]);
    }
    var out = [];
    var guard = 0;
    (function walk(parent, depth) {
      var arr = kids[parent] || [];
      arr.sort(function (a, b) { return (a.created || 0) - (b.created || 0); });
      for (var j = 0; j < arr.length; j++) {
        if (guard++ > 500) { return; }
        out.push({ p: arr[j], depth: depth });
        if (depth < 5) { walk(arr[j].id, depth + 1); }
      }
    })('', 0);
    return out;
  }

  function descendantsOf(list, id) {
    var out = {};
    var changed = true;
    while (changed) {
      changed = false;
      for (var i = 0; i < list.length; i++) {
        var p = list[i];
        if (p.id === id) { continue; }
        var pid = p.parent || '';
        if (pid && (pid === id || out[pid]) && !out[p.id]) {
          out[p.id] = 1;
          changed = true;
        }
      }
    }
    return out;
  }

  /* 最近 N 天每天的总量，用于趋势图 */
  function dailyTotals(events, endDayTs, days, now) {
    if (typeof now !== 'number') { now = Date.now(); }
    var out = [];
    for (var i = days - 1; i >= 0; i--) {
      var day = startOfDay(addDays(endDayTs, -i));
      var segs = segmentsForDay(events, day, Math.max(now, day));
      var sum = summarize(segs);
      out.push({ day: day, by: sum.by, total: sum.total });
    }
    return out;
  }

  /* 连续有记录的天数：当天有「新记的一笔」才算。
   * 今天还没记不算断（昨天之前连续多少天就报多少天）。
   */
  function recordedStreak(events, todayTs) {
    var marked = {};
    for (var i = 0; i < events.length; i++) {
      marked[dayKey(events[i].t)] = 1;
    }
    var n = 0;
    for (var k = 0; k < 400; k++) {
      var day = startOfDay(addDays(todayTs, -k));
      if (marked[dayKey(day)]) { n++; }
      else if (k === 0) { continue; }
      else { break; }
    }
    return n;
  }

  /* 把国策树排成「列」：深度 = 列，同列内按遍历顺序排行 */
  function treeLayout(list) {
    var tree = buildTree(list);
    var rows = [];
    var byId = {};
    var i;
    for (i = 0; i < tree.length; i++) {
      var n = tree[i];
      if (!rows[n.depth]) { rows[n.depth] = []; }
      n.row = rows[n.depth].length;
      n.col = n.depth;
      rows[n.depth].push(n.p.id);
      byId[n.p.id] = n;
    }
    var edges = [];
    for (i = 0; i < tree.length; i++) {
      var pid = tree[i].p.parent || '';
      var par = byId[pid];
      if (par) {
        edges.push({
          from: pid,
          to: tree[i].p.id,
          x1: par.col, y1: par.row,
          x2: tree[i].col, y2: tree[i].row
        });
      }
    }
    var maxRow = 0;
    for (i = 0; i < rows.length; i++) {
      if (rows[i] && rows[i].length > maxRow) { maxRow = rows[i].length; }
    }
    return { nodes: tree, edges: edges, rows: maxRow, cols: rows.length };
  }

  /* 给某个页面挑一首曲子：没指定页面 = 全站通用；尽量不连着放同一首 */
  function pickTrackFor(tracks, page, lastId) {
    var pool = [];
    var i;
    for (i = 0; i < (tracks || []).length; i++) {
      var t = tracks[i];
      var ps = t.pages || [];
      if (!ps.length || ps.indexOf(page) >= 0) { pool.push(t); }
    }
    if (!pool.length) { return null; }
    if (pool.length > 1 && lastId) {
      var rest = [];
      for (i = 0; i < pool.length; i++) {
        if (pool[i].id !== lastId) { rest.push(pool[i]); }
      }
      if (rest.length) { pool = rest; }
    }
    return pool[Math.floor(Math.random() * pool.length)];
  }

  /* 复习间隔（天）：第一次成功半天后再看一遍，之后逐步拉开 */
  var MISTAKE_SPACE = [0.5, 1, 2, 4, 7, 15, 30, 60];

  function mistakeDueAt(reps, fromTs) {
    var i = Math.min(Math.max(reps, 0), MISTAKE_SPACE.length - 1);
    return fromTs + MISTAKE_SPACE[i] * DAY;
  }

  function isDue(m, now) {
    if (!m || m.state === 'done') { return false; }
    return (m.due || 0) <= now;
  }

  function sortMistakes(list, now) {
    return list.slice().sort(function (a, b) {
      var ad = a.state === 'done' ? 2 : (isDue(a, now) ? 0 : 1);
      var bd = b.state === 'done' ? 2 : (isDue(b, now) ? 0 : 1);
      if (ad !== bd) { return ad - bd; }
      if (ad === 0) { return (a.due || 0) - (b.due || 0); }
      return (b.created || 0) - (a.created || 0);
    });
  }

  /* 把一段以换行分隔的文本变成课程名列表 */
  function parseCourseList(text) {
    var lines = String(text || '').split(/[\r\n]+/);
    var out = [];
    var seen = {};
    for (var i = 0; i < lines.length; i++) {
      var s = lines[i].replace(/\s+/g, ' ').trim();
      if (!s) { continue; }
      s = s.slice(0, 60);
      if (seen[s]) { continue; }
      seen[s] = 1;
      out.push(s);
      if (out.length >= 200) { break; }
    }
    return out;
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
    atDayTime: atDayTime,
    dayKey: dayKey,
    policyStatus: policyStatus,
    buildTree: buildTree,
    descendantsOf: descendantsOf,
    treeLayout: treeLayout,
    dailyTotals: dailyTotals,
    recordedStreak: recordedStreak,
    MISTAKE_SPACE: MISTAKE_SPACE,
    mistakeDueAt: mistakeDueAt,
    isDue: isDue,
    sortMistakes: sortMistakes,
    parseCourseList: parseCourseList,
    pickTrackFor: pickTrackFor
  };
});
