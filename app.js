/* 刻度 · app.js
 * v0.1：状态机打点 + 今日时间轴 + 记录补改 + 数据导出
 * 目标设备：iPad mini 3 / iOS 12.5.7 / Safari 12
 */
(function () {
  'use strict';

  var C = window.Core;
  var MIN = C.MIN;
  var DAY = C.DAY;

  var STORE = 'kedu.v1';
  var APP_VERSION = 'v0.3';

  var DEFAULT_CATS = [
    { id: 'study', name: '学习/工作', color: '#3b82f6' },
    { id: 'video', name: '视频', color: '#f97316' },
    { id: 'game', name: '游戏', color: '#8b5cf6' },
    { id: 'social', name: '社交', color: '#14b8a6' },
    { id: 'life', name: '生活杂事', color: '#94a3b8' },
    { id: 'idle', name: '睡觉/离开', color: '#475569' }
  ];

  var POLICY_TYPES = [
    { id: 'manual', name: '手动打卡', arg: 'none', def: '',
      hint: '每天自己点一下「做到」。' },
    { id: 'lie_before', name: '睡前放下手机', arg: 'time', def: '23:30',
      hint: '在设定时间之前已经进入「睡觉/离开」，就自动算做到。' },
    { id: 'no_video_after', name: '晚上不刷视频', arg: 'time', def: '22:30',
      hint: '这个时间之后没有「视频」记录，就自动算做到。' },
    { id: 'wake_clear', name: '起床后不碰手机', arg: 'min', def: '30',
      hint: '当天第一段记录之后的 N 分钟内，没有视频/游戏/社交。' },
    { id: 'focus_min', name: '今天专注够', arg: 'min', def: '120',
      hint: '「学习/工作」当天累计达到 N 分钟。' },
    { id: 'video_max', name: '今天刷得少', arg: 'min', def: '60',
      hint: '「视频」当天累计不超过 N 分钟。' }
  ];

  var db = null;
  var view = 'today';
  var logDay = C.startOfDay(Date.now());
  var sheet = null;
  var polSheet = null;
  var catSheet = null;
  var trendRange = 7;
  var gapSkipFor = '';
  var renderedDay = 0;
  var tickTimer = 0;

  function $(id) { return document.getElementById(id); }

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function uid() {
    return 'e' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
  }

  var toastTimer = 0;
  function toast(msg) {
    var t = $('toast');
    if (!t) { return; }
    t.textContent = msg;
    t.className = 'toast show';
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.className = 'toast'; }, 2200);
  }

  /* ---------------- 存储 ---------------- */

  function blankDB() {
    return { v: 2, cats: DEFAULT_CATS.slice(), events: [], policies: [], checks: {}, created: Date.now() };
  }

  function load() {
    var raw = null;
    try { raw = localStorage.getItem(STORE); } catch (e) { raw = null; }
    if (!raw) { return blankDB(); }
    try {
      var p = JSON.parse(raw);
      if (!p || !p.events || !p.events.length) {
        if (p && p.cats && p.cats.length) { p.events = p.events || []; return p; }
        return blankDB();
      }
      if (!p.cats || !p.cats.length) { p.cats = DEFAULT_CATS.slice(); }
      if (!p.policies) { p.policies = []; }
      if (!p.checks) { p.checks = {}; }
      return p;
    } catch (e) {
      return blankDB();
    }
  }

  function flush() {
    try {
      localStorage.setItem(STORE, JSON.stringify(db));
    } catch (e) {
      toast('保存失败，存储可能已满，请先去「数据」导出备份');
    }
  }

  var saveTimer = 0;
  function saveNow() {
    clearTimeout(saveTimer);
    saveTimer = 0;
    flush();
  }
  function saveSoon() {
    if (saveTimer) { return; }
    saveTimer = setTimeout(function () { saveTimer = 0; flush(); }, 250);
  }

  function sortInPlace() {
    db.events = C.sortEvents(db.events);
  }

  function catOf(id) {
    for (var i = 0; i < db.cats.length; i++) {
      if (db.cats[i].id === id) { return db.cats[i]; }
    }
    return { id: id, name: id || '未分类', color: '#999' };
  }

  /* ---------------- 国策 ---------------- */

  function policyTypeOf(kind) {
    for (var i = 0; i < POLICY_TYPES.length; i++) {
      if (POLICY_TYPES[i].id === kind) { return POLICY_TYPES[i]; }
    }
    return POLICY_TYPES[0];
  }

  function findPolicy(id) {
    var list = db.policies || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { return list[i]; }
    }
    return null;
  }

  function checkKey(pid, dayTs) {
    return pid + ':' + C.dayKey(dayTs);
  }

  // 判断某天国策的状态；今天用「现在」作为截止点，过去的用当天结束
  function policyStatusOn(p, dayTs, now) {
    var today = C.startOfDay(now);
    var isToday = today === dayTs;
    var cutoff = isToday ? now : C.addDays(dayTs, 1);
    var segs = C.segmentsForDay(db.events, dayTs, cutoff);
    return C.policyStatus(p, {
      segs: segs,
      dayTs: dayTs,
      cutoff: cutoff,
      isToday: isToday,
      manual: !!db.checks[checkKey(p.id, dayTs)]
    });
  }

  // 任何一级父节点被熄灭，自己就视为熄灭（软回滚：不删、只变灰）
  function suspendedSet() {
    var off = {};
    var list = db.policies || [];
    var byId = {};
    var i;
    for (i = 0; i < list.length; i++) { byId[list[i].id] = list[i]; }
    for (i = 0; i < list.length; i++) {
      var cur = list[i];
      var guard = 0;
      while (cur && guard++ < 20) {
        if (cur.state === 'off') { off[list[i].id] = 1; break; }
        cur = cur.parent ? byId[cur.parent] : null;
      }
    }
    return off;
  }

  /* ---------------- 动作 ---------------- */

  function startState(catId) {
    var now = Date.now();
    var last = db.events.length ? db.events[db.events.length - 1] : null;
    if (last && last.cat === catId && now - last.t < 60000) {
      toast('已经在「' + catOf(catId).name + '」里了');
      return;
    }
    var t = now;
    // 保证严格递增，避免同一毫秒的两次切换产生零长度片段
    if (last && t <= last.t) { t = last.t + 1000; }
    db.events.push({ id: uid(), t: t, cat: catId, title: '' });
    sortInPlace();
    saveNow();
    gapSkipFor = '';
    renderAll();
  }

  function findEvent(id) {
    for (var i = 0; i < db.events.length; i++) {
      if (db.events[i].id === id) { return db.events[i]; }
    }
    return null;
  }

  function saveSheet() {
    if (!sheet) { return; }
    var hhmm = C.parseHHMM($('sheetTime').value);
    if (hhmm === null) { toast('时间要写成 09:30 这样'); return; }
    var t = C.atDayTime(sheet.baseDay, hhmm);
    var now = Date.now();
    if (t > now + 60000) { toast('不能记到未来'); return; }

    // 保证时间顺序：夹在前后两条记录之间
    var prev = null;
    var next = null;
    for (var i = 0; i < db.events.length; i++) {
      var e = db.events[i];
      if (e.id === sheet.id) { continue; }
      if (e.t <= t && (!prev || e.t > prev.t)) { prev = e; }
      if (e.t > t && (!next || e.t < next.t)) { next = e; }
    }
    var clamped = false;
    if (prev && t <= prev.t + 30000) { t = prev.t + 30000; clamped = true; }
    if (next && t >= next.t - 30000) { t = next.t - 30000; clamped = true; }

    var title = ($('sheetTitle').value || '').replace(/\s+/g, ' ').trim().slice(0, 60);

    if (sheet.mode === 'new') {
      db.events.push({ id: uid(), t: t, cat: sheet.cat, title: title });
    } else {
      var ev = findEvent(sheet.id);
      if (!ev) { closeSheet(); return; }
      ev.t = t;
      ev.cat = sheet.cat;
      ev.title = title;
    }
    sortInPlace();
    saveNow();
    closeSheet();
    renderAll();
    toast(clamped ? '已限制在前后记录之间' : '已保存');
  }

  function deleteSheet() {
    if (!sheet || sheet.mode !== 'edit') { return; }
    if (!window.confirm('删除这一段？删除后，这段时间会并入上一段。')) { return; }
    db.events = db.events.filter(function (e) { return e.id !== sheet.id; });
    saveNow();
    closeSheet();
    renderAll();
    toast('已删除');
  }

  /* ---------------- 渲染：今天 ---------------- */

  function renderToday() {
    var now = Date.now();
    var today = C.startOfDay(now);
    renderedDay = today;
    var segs = C.segmentsForDay(db.events, today, now);
    var sum = C.summarize(segs);
    var last = db.events.length ? db.events[db.events.length - 1] : null;
    var curCat = last ? last.cat : '';

    // 当前状态
    var nowCat = $('nowCat');
    var nowDur = $('nowDur');
    var nowTitle = $('nowTitle');
    var card = $('nowCard');
    if (last) {
      var c = catOf(last.cat);
      nowCat.textContent = c.name;
      nowCat.style.color = c.color;
      nowDur.textContent = '已持续 ' + C.fmtDur(now - last.t);
      nowTitle.textContent = last.title || '';
      card.setAttribute('data-id', last.id);
      card.className = 'now-card tap';
    } else {
      nowCat.textContent = '还没有记录';
      nowCat.style.color = '#8a8a8e';
      nowDur.textContent = '点下面任意一个按钮开始';
      nowTitle.textContent = '';
      card.removeAttribute('data-id');
      card.className = 'now-card';
    }

    // 分类按钮
    var grid = $('catGrid');
    var gh = '';
    for (var i = 0; i < db.cats.length; i++) {
      var k = db.cats[i];
      gh += '<button class="cat-btn' + (k.id === curCat ? ' on' : '') + '" data-cat="' + esc(k.id) + '">' +
            '<span class="dot" style="background:' + k.color + '"></span>' +
            '<span class="cat-name">' + esc(k.name) + '</span></button>';
    }
    grid.innerHTML = gh;

    // 时间轴
    var track = $('track');
    var th = '';
    for (var j = 0; j < segs.length; j++) {
      var s = segs[j];
      var left = (s.start - today) / DAY * 100;
      var w = (s.end - s.start) / DAY * 100;
      var col = catOf(s.cat).color;
      th += '<div class="seg' + (s.open ? ' open' : '') + '" data-id="' + esc(s.id) + '"' +
            ' style="left:' + left.toFixed(3) + '%;width:' + w.toFixed(3) + '%;background:' + col + '"></div>';
    }
    th += '<div class="nowline" style="left:' + ((now - today) / DAY * 100).toFixed(3) + '%"></div>';
    track.innerHTML = th;

    // 今日合计
    var rows = [];
    for (var id in sum.by) {
      if (!sum.by.hasOwnProperty(id)) { continue; }
      rows.push({ id: id, ms: sum.by[id] });
    }
    rows.sort(function (a, b) { return b.ms - a.ms; });
    var maxMs = rows.length ? rows[0].ms : 1;
    var bh = '';
    for (var r = 0; r < rows.length; r++) {
      var cc = catOf(rows[r].id);
      bh += '<div class="bar-row">' +
            '<span class="bar-name">' + esc(cc.name) + '</span>' +
            '<span class="bar-track"><i style="width:' + Math.max(2, rows[r].ms / maxMs * 100).toFixed(1) + '%;background:' + cc.color + '"></i></span>' +
            '<span class="bar-val">' + C.fmtDur(rows[r].ms) + '</span></div>';
    }
    if (!bh) { bh = '<div class="empty">今天还没有记录</div>'; }
    $('todayBars').innerHTML = bh;

    var recorded = sum.total;
    var left2 = now - today - recorded;
    $('todayTotal').textContent = '已记录 ' + C.fmtDur(recorded) + ' · 未记录 ' + C.fmtDur(Math.max(0, left2));

    // 空档提示
    var gap = C.findGap(db.events, now, 90 * MIN);
    var banner = $('gapBanner');
    if (gap && gap.eventId !== gapSkipFor) {
      $('gapText').textContent = '距上次记录已经 ' + C.fmtDur(gap.ms) + '，这段是什么？';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }

    // 最近记录
    var rl = '';
    for (var n = segs.length - 1, shown = 0; n >= 0 && shown < 8; n--, shown++) {
      var sg = segs[n];
      var cg = catOf(sg.cat);
      rl += '<div class="row tap" data-id="' + esc(sg.id) + '">' +
            '<span class="dot" style="background:' + cg.color + '"></span>' +
            '<span class="row-main"><b>' + esc(cg.name) + '</b>' +
            (sg.title ? '<em>' + esc(sg.title) + '</em>' : '') + '</span>' +
            '<span class="row-time">' + C.fmtTime(sg.start) + '–' + C.fmtTime(sg.end) +
            ' · ' + C.fmtDur(sg.end - sg.start) + '</span></div>';
    }
    if (!rl) { rl = '<div class="empty">还没有记录。点上面的按钮就能开始。</div>'; }
    $('recentList').innerHTML = rl;
  }

  function updateNowOnly() {
    if (view !== 'today') { return; }
    var today = C.startOfDay(Date.now());
    if (today !== renderedDay) { renderToday(); return; }
    var last = db.events.length ? db.events[db.events.length - 1] : null;
    if (!last) { return; }
    var dur = $('nowDur');
    if (dur) { dur.textContent = '已持续 ' + C.fmtDur(Date.now() - last.t); }
    var seg = document.querySelector('.seg.open');
    if (seg) {
      var start = Math.max(last.t, C.startOfDay(Date.now()));
      var w = (Date.now() - start) / DAY * 100;
      if (w > 0) { seg.style.width = w.toFixed(3) + '%'; }
    }
    var nl = document.querySelector('.nowline');
    if (nl) { nl.style.left = ((Date.now() - C.startOfDay(Date.now())) / DAY * 100).toFixed(3) + '%'; }
  }

  /* ---------------- 渲染：趋势 ---------------- */

  function renderTrend() {
    var now = Date.now();
    var today = C.startOfDay(now);
    var days = C.dailyTotals(db.events, today, trendRange, now);
    var i, j;

    var max = 4 * 3600000;
    for (i = 0; i < days.length; i++) { if (days[i].total > max) { max = days[i].total; } }

    var H = 108;
    var cols = '';
    var cats = db.cats;
    for (i = 0; i < days.length; i++) {
      var d = days[i];
      var stack = '';
      for (j = 0; j < cats.length; j++) {
        var ms = d.by[cats[j].id] || 0;
        if (ms <= 0) { continue; }
        var hh = Math.max(2, ms / max * H);
        stack += '<i style="height:' + hh.toFixed(1) + 'px;background:' + cats[j].color + '"></i>';
      }
      var showLab = trendRange <= 7 || (i % 5 === 0) || i === days.length - 1;
      var lab = showLab ? String(new Date(d.day).getDate()) : '';
      cols += '<div class="tcol' + (d.day === today ? ' today' : '') + '" data-day="' + d.day + '">' +
                '<div class="tstack">' + stack + '</div>' +
                '<span class="tlab">' + lab + '</span>' +
              '</div>';
    }
    $('trendChart').innerHTML = cols;

    var legend = '';
    for (j = 0; j < cats.length; j++) {
      var used = 0;
      for (i = 0; i < days.length; i++) { used += days[i].by[cats[j].id] || 0; }
      if (used <= 0) { continue; }
      legend += '<span class="lg"><i style="background:' + cats[j].color + '"></i>' + esc(cats[j].name) + '</span>';
    }
    $('trendLegend').innerHTML = legend;

    var sumStudy = 0, sumVideo = 0, recorded = 0;
    for (i = 0; i < days.length; i++) {
      sumStudy += days[i].by.study || 0;
      sumVideo += days[i].by.video || 0;
      if (days[i].total > 60000) { recorded++; }
    }
    var st = '';
    st += '<div><b>' + C.fmtDur(sumStudy / days.length) + '</b><em>日均学习</em></div>';
    st += '<div><b>' + C.fmtDur(sumVideo / days.length) + '</b><em>日均视频</em></div>';
    st += '<div><b>' + recorded + '/' + days.length + '</b><em>有记录的天</em></div>';
    st += '<div><b>' + C.recordedStreak(db.events, today) + ' 天</b><em>连续记录</em></div>';
    $('trendStats').innerHTML = st;

    var rbs = document.querySelectorAll('#trendRange button');
    for (i = 0; i < rbs.length; i++) {
      rbs[i].className = (parseInt(rbs[i].getAttribute('data-range'), 10) === trendRange) ? 'on' : '';
    }
  }

  /* ---------------- 渲染：记录 ---------------- */

  function renderLog() {
    renderTrend();
    var isToday = logDay === C.startOfDay(Date.now());
    $('logDate').textContent = C.fmtDateFull(logDay);
    $('logTodayBtn').hidden = isToday;

    var segs = C.segmentsForDay(db.events, logDay, Date.now());
    var sum = C.summarize(segs);
    $('logTotal').textContent = '已记录 ' + C.fmtDur(sum.total);

    var h = '';
    for (var i = segs.length - 1; i >= 0; i--) {
      var s = segs[i];
      var c = catOf(s.cat);
      var long = (s.end - s.start) > 5 * 3600000 ? '<span class="warn">长段</span>' : '';
      h += '<div class="row tap" data-id="' + esc(s.id) + '">' +
           '<span class="dot" style="background:' + c.color + '"></span>' +
           '<span class="row-main"><b>' + esc(c.name) + '</b>' +
           (s.title ? '<em>' + esc(s.title) + '</em>' : '') + long + '</span>' +
           '<span class="row-time">' + C.fmtTime(s.start) + '–' + C.fmtTime(s.end) +
           ' · ' + C.fmtDur(s.end - s.start) + '</span></div>';
    }
    if (!h) { h = '<div class="empty">这一天没有记录</div>'; }
    $('logList').innerHTML = h;
  }

  /* ---------------- 渲染：国策 ---------------- */

  function renderPolicies() {
    var now = Date.now();
    var today = C.startOfDay(now);
    var list = db.policies || [];
    var tree = C.buildTree(list);
    var off = suspendedSet();
    var done = 0;
    var active = 0;
    var h = '';

    for (var i = 0; i < tree.length; i++) {
      var p = tree[i].p;
      var depth = tree[i].depth;
      var isOff = !!off[p.id];
      var st = isOff ? { ok: null, label: '已熄灭' } : policyStatusOn(p, today, now);
      if (!isOff) {
        active++;
        if (st.ok === true) { done++; }
      }

      var days = '';
      var born = p.created ? C.startOfDay(p.created) : 0;
      for (var d = 6; d >= 0; d--) {
        var day = C.addDays(today, -d);
        var cls;
        if (born && day < born) {
          cls = 'wait';           // 这条国策还没诞生，不算失败
        } else {
          var s2 = isOff ? { ok: null } : policyStatusOn(p, day, now);
          cls = s2.ok === true ? 'ok' : (s2.ok === false ? 'ng' : 'wait');
        }
        days += '<i class="pd pd-' + cls + '"></i>';
      }

      var cls2 = isOff ? 'st-off' : (st.ok === true ? 'st-ok' : (st.ok === false ? 'st-ng' : 'st-wait'));
      var btn = '';
      if (!isOff && p.check && p.check.kind === 'manual') {
        btn = '<button class="pol-check' + (st.ok === true ? ' done' : '') + '" data-check="' + esc(p.id) + '">' +
              (st.ok === true ? '✓ 已打卡' : '打卡') + '</button>';
      }

      h += '<div class="pol-row' + (isOff ? ' off' : '') + '" data-pol="' + esc(p.id) + '"' +
           ' style="margin-left:' + (depth * 16) + 'px">' +
             '<div class="pol-top">' +
               '<span class="pol-dot ' + cls2 + '"></span>' +
               '<span class="pol-title">' + esc(p.title) + '</span>' +
               '<span class="pol-days">' + days + '</span>' +
             '</div>' +
             '<div class="pol-sub"><span>' + esc(st.label) + '</span>' + btn + '</div>' +
           '</div>';
    }

    if (!h) {
      h = '<div class="empty">还没有国策。<br>从一条「最烂的一天也能做到」的开始。</div>';
    }
    $('polList').innerHTML = h;
    $('polSummary').textContent = active ? ('今天 ' + done + ' / ' + active + ' 达成') : '还没有生效的国策';
  }

  /* ---------------- 分类管理 ---------------- */

  var CAT_COLORS = ['#3b82f6', '#f97316', '#8b5cf6', '#14b8a6', '#94a3b8',
                    '#475569', '#ef4444', '#eab308', '#0ea5e9', '#ec4899'];

  function catUsage() {
    var m = {};
    for (var i = 0; i < db.events.length; i++) {
      var k = db.events[i].cat;
      m[k] = (m[k] || 0) + 1;
    }
    return m;
  }

  function renderCatManager() {
    var use = catUsage();
    var h = '';
    for (var i = 0; i < db.cats.length; i++) {
      var c = db.cats[i];
      var n = use[c.id] || 0;
      h += '<div class="row tap' + (c.archived ? ' dim' : '') + '" data-catrow="' + esc(c.id) + '">' +
             '<span class="dot" style="background:' + c.color + '"></span>' +
             '<span class="row-main"><b>' + esc(c.name) + '</b>' +
             '<em>' + (c.archived ? '已归档 · ' : '') + n + ' 条记录</em></span>' +
             '<span class="row-time">›</span>' +
           '</div>';
    }
    $('catManager').innerHTML = h || '<div class="empty">还没有分类</div>';
  }

  function openCatSheet(c) {
    var isNew = !c;
    var cur = c || { id: '', name: '', color: CAT_COLORS[db.cats.length % CAT_COLORS.length], archived: false };
    catSheet = { mode: isNew ? 'new' : 'edit', oldId: cur.id, color: cur.color || CAT_COLORS[0] };

    var sw = '';
    for (var i = 0; i < CAT_COLORS.length; i++) {
      sw += '<button class="swatch' + (CAT_COLORS[i] === catSheet.color ? ' on' : '') +
            '" data-color="' + CAT_COLORS[i] + '" style="background:' + CAT_COLORS[i] + '"></button>';
    }

    var use = catUsage();
    var n = isNew ? 0 : (use[cur.id] || 0);
    var idx = -1;
    for (var j = 0; j < db.cats.length; j++) {
      if (db.cats[j].id === cur.id) { idx = j; }
    }

    var tail = '';
    if (!isNew) {
      if (cur.archived) {
        tail = '<button class="btn" id="catRestore">恢复</button>';
      } else if (n > 0) {
        tail = '<button class="btn" id="catArchive">归档</button>';
      } else {
        tail = '<button class="btn danger" id="catDelete">删除</button>';
      }
    }

    var note = '';
    if (!isNew) {
      note = cur.archived
        ? '归档中，不出现在按钮里。恢复后回到按钮栏。'
        : (n > 0
            ? '归档后不再出现在按钮里，这 ' + n + ' 条记录照旧显示原来的名字。'
            : '这个分类还没有任何记录，可以放心删除。');
    }

    var html =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<div class="grip"></div>' +
        '<h3>' + (isNew ? '新增分类' : '编辑分类') + '</h3>' +
        '<div class="label">名字</div>' +
        '<input id="catName" type="text" maxlength="8" placeholder="例如：网课" value="' + esc(cur.name) + '">' +
        '<div class="label">颜色</div>' +
        '<div class="swatches" id="catColors">' + sw + '</div>' +
        (isNew ? '' :
          '<div class="row2">' +
            '<button class="mini" id="catUp"' + (idx <= 0 ? ' disabled' : '') + '>↑ 上移</button>' +
            '<button class="mini" id="catDown"' + (idx >= db.cats.length - 1 ? ' disabled' : '') + '>↓ 下移</button>' +
          '</div>') +
        '<div class="sheet-actions">' + tail +
          '<button class="btn" data-close="1">取消</button>' +
          '<button class="btn primary" id="catSave">保存</button>' +
        '</div>' +
        (note ? '<p class="hint tiny">' + note + '</p>' : '') +
      '</div>';

    var el = $('sheet');
    var wasOpen = el.className.indexOf('open') >= 0;
    el.innerHTML = html;
    if (!wasOpen) {
      el.className = 'sheet';
      void el.offsetHeight;
    }
    el.className = 'sheet open';
    bindCatSheet();
  }

  function closeCatSheet() {
    var el = $('sheet');
    el.className = 'sheet';
    catSheet = null;
    setTimeout(function () { if (!catSheet) { el.innerHTML = ''; } }, 260);
  }

  function catIndex(id) {
    for (var i = 0; i < db.cats.length; i++) {
      if (db.cats[i].id === id) { return i; }
    }
    return -1;
  }

  function saveCat() {
    if (!catSheet) { return; }
    var name = ($('catName').value || '').replace(/\s+/g, ' ').trim().slice(0, 8);
    if (!name) { toast('给它起个名字'); return; }
    if (catSheet.mode === 'new') {
      db.cats.push({
        id: 'c' + Date.now().toString(36).slice(-5),
        name: name,
        color: catSheet.color
      });
    } else {
      var i = catIndex(catSheet.oldId);
      if (i >= 0) {
        db.cats[i].name = name;
        db.cats[i].color = catSheet.color;
      }
    }
    saveNow();
    closeCatSheet();
    renderAll();
    toast('已保存');
  }

  function moveCat(dir) {
    if (!catSheet) { return; }
    var i = catIndex(catSheet.oldId);
    var j = i + dir;
    if (i < 0 || j < 0 || j >= db.cats.length) { return; }
    var tmp = db.cats[i];
    db.cats[i] = db.cats[j];
    db.cats[j] = tmp;
    saveNow();
    openCatSheet(db.cats[j]);
  }

  function archiveCat(on) {
    if (!catSheet) { return; }
    var i = catIndex(catSheet.oldId);
    if (i < 0) { return; }
    db.cats[i].archived = on ? true : false;
    saveNow();
    closeCatSheet();
    renderAll();
    toast(on ? '已归档' : '已恢复');
  }

  function deleteCat() {
    if (!catSheet) { return; }
    var i = catIndex(catSheet.oldId);
    if (i < 0) { return; }
    db.cats.splice(i, 1);
    saveNow();
    closeCatSheet();
    renderAll();
    toast('已删除');
  }

  function bindCatSheet() {
    var el = $('sheet');
    el.onclick = function (e) {
      var t = e.target;
      if (!t || !t.closest) { return; }
      if (t.getAttribute && t.getAttribute('data-close')) { closeCatSheet(); return; }

      var sw = t.closest('[data-color]');
      if (sw && catSheet) {
        catSheet.color = sw.getAttribute('data-color');
        var all = el.querySelectorAll('#catColors .swatch');
        for (var i = 0; i < all.length; i++) {
          all[i].className = 'swatch' + (all[i].getAttribute('data-color') === catSheet.color ? ' on' : '');
        }
        return;
      }

      var b = t.closest('button');
      if (!b) { return; }
      if (b.id === 'catSave') { saveCat(); return; }
      if (b.id === 'catUp') { moveCat(-1); return; }
      if (b.id === 'catDown') { moveCat(1); return; }
      if (b.id === 'catArchive') { archiveCat(true); return; }
      if (b.id === 'catRestore') { archiveCat(false); return; }
      if (b.id === 'catDelete') { deleteCat(); return; }
    };
  }

  /* ---------------- 渲染：数据 ---------------- */

  function humanSize(str) {
    var b = str.length;
    if (b < 1024) { return b + ' 字符'; }
    if (b < 1024 * 1024) { return (b / 1024).toFixed(1) + ' KB'; }
    return (b / 1024 / 1024).toFixed(2) + ' MB';
  }

  function exportJSON() {
    return JSON.stringify({
      app: 'kedu',
      v: db.v,
      cats: db.cats,
      events: db.events,
      policies: db.policies || [],
      checks: db.checks || {},
      created: db.created,
      exported: Date.now()
    });
  }

  function needBackup() {
    if (!db.events.length) { return false; }
    var last = db.lastExport || 0;
    return !last || Date.now() - last > 7 * 86400000;
  }

  function markExported() {
    db.lastExport = Date.now();
    saveSoon();
  }

  function renderData() {
    var json = exportJSON();
    $('exportBox').value = json;
    var first = db.events.length ? db.events[0].t : 0;
    $('statCount').textContent = db.events.length + ' 条';
    $('statFrom').textContent = first ? C.fmtDate(first) : '—';
    $('statSize').textContent = humanSize(json);
    $('verText').textContent = '刻度 ' + APP_VERSION + ' · 数据只存在这台设备，不上传任何服务器';

    renderCatManager();

    var bar = $('backupBar');
    var last = db.lastExport || 0;
    if (needBackup()) {
      bar.hidden = false;
      bar.textContent = last
        ? '距上次备份已经 ' + Math.floor((Date.now() - last) / 86400000) + ' 天，建议现在导出一份'
        : '还没有备份过。设备上的数据一旦被清就找不回来，建议现在导出一份';
    } else {
      bar.hidden = true;
    }
  }

  /* ---------------- 面板 ---------------- */

  function openSheet(opts) {
    sheet = {
      mode: opts.mode,
      id: opts.id || '',
      baseDay: C.startOfDay(opts.t || Date.now()),
      t: opts.t || Date.now(),
      cat: opts.cat || 'study'
    };
    if (opts.cat) { sheet.cat = opts.cat; }

    var cats = '';
    for (var i = 0; i < db.cats.length; i++) {
      var c = db.cats[i];
      cats += '<button class="chip' + (c.id === sheet.cat ? ' on' : '') + '" data-sheetcat="' + esc(c.id) + '">' +
              '<span class="dot" style="background:' + c.color + '"></span>' + esc(c.name) + '</button>';
    }

    var titles = C.recentTitles(db.events, 6);
    var th = '';
    for (var j = 0; j < titles.length; j++) {
      th += '<button class="chip small" data-title="' + esc(titles[j]) + '">' + esc(titles[j]) + '</button>';
    }

    var html =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<div class="grip"></div>' +
        '<h3>' + (sheet.mode === 'new' ? '补记一段' : '编辑这一段') + '</h3>' +
        '<div class="label">类别</div>' +
        '<div class="chips" id="sheetCats">' + cats + '</div>' +
        '<div class="label">开始时间</div>' +
        '<div class="time-row">' +
          '<input id="sheetTime" type="time" value="' + C.toHHMM(sheet.t) + '">' +
          '<button class="mini" data-adj="-60">−1h</button>' +
          '<button class="mini" data-adj="-10">−10</button>' +
          '<button class="mini" data-adj="10">+10</button>' +
          '<button class="mini" data-adj="60">+1h</button>' +
        '</div>' +
        '<div class="label">标题（可不填）</div>' +
        '<input id="sheetTitle" type="text" maxlength="60" placeholder="在看什么 / 在做什么" value="' + esc(opts.title || '') + '">' +
        (th ? '<div class="chips small-chips" id="recentTitles">' + th + '</div>' : '') +
        '<div class="sheet-actions">' +
          (sheet.mode === 'edit' ? '<button class="btn danger" id="sheetDel">删除</button>' : '') +
          '<button class="btn" data-close="1">取消</button>' +
          '<button class="btn primary" id="sheetSave">保存</button>' +
        '</div>' +
      '</div>';

    var el = $('sheet');
    el.innerHTML = html;
    el.className = 'sheet';
    // 先让浏览器认下初始位置，再加 open 才会有滑入动画
    void el.offsetHeight;
    el.className = 'sheet open';
    bindSheet();
  }

  function closeSheet() {
    var el = $('sheet');
    el.className = 'sheet';
    sheet = null;
    setTimeout(function () { if (!sheet) { el.innerHTML = ''; } }, 260);
  }

  function bindSheet() {
    var el = $('sheet');
    el.onclick = function (e) {
      var t = e.target;
      if (!t || !t.closest) { return; }
      if (t.getAttribute && t.getAttribute('data-close')) { closeSheet(); return; }

      var sc = t.closest('[data-sheetcat]');
      if (sc && sheet) {
        sheet.cat = sc.getAttribute('data-sheetcat');
        var all = el.querySelectorAll('#sheetCats .chip');
        for (var i = 0; i < all.length; i++) {
          all[i].className = 'chip' + (all[i].getAttribute('data-sheetcat') === sheet.cat ? ' on' : '');
        }
        return;
      }

      var adj = t.closest('[data-adj]');
      if (adj) {
        var inp = $('sheetTime');
        var cur = C.parseHHMM(inp.value);
        if (cur === null) { cur = 12 * 60; }
        var nv = cur + parseInt(adj.getAttribute('data-adj'), 10);
        nv = Math.max(0, Math.min(23 * 60 + 59, nv));
        inp.value = C.pad2(Math.floor(nv / 60)) + ':' + C.pad2(nv % 60);
        return;
      }

      var ti = t.closest('[data-title]');
      if (ti) { $('sheetTitle').value = ti.getAttribute('data-title'); return; }

      var b = t.closest('button');
      if (!b) { return; }
      if (b.id === 'sheetSave') { saveSheet(); return; }
      if (b.id === 'sheetDel') { deleteSheet(); return; }
    };
  }

  /* ---------------- 国策面板 ---------------- */

  function argHTML(type, val) {
    var v = val || type.def || '';
    if (type.arg === 'time') {
      return '<input id="polArg" type="time" value="' + esc(v) + '">';
    }
    if (type.arg === 'min') {
      return '<input id="polArg" type="number" inputmode="numeric" min="1" max="1440" value="' + esc(v) + '">';
    }
    return '<input id="polArg" type="hidden" value="">';
  }

  function refreshPolArg() {
    if (!polSheet) { return; }
    var type = policyTypeOf(polSheet.kind);
    $('polArgWrap').innerHTML = argHTML(type, '');
    $('polHint').textContent = type.hint;
    var chips = document.querySelectorAll('#polTypes .chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].className = 'chip' + (chips[i].getAttribute('data-ptype') === polSheet.kind ? ' on' : '');
    }
  }

  function openPolicySheet(p) {
    var isNew = !p;
    var cur = p || { id: '', parent: '', title: '', why: '', check: { kind: 'manual', arg: '' }, state: 'active' };
    polSheet = {
      mode: isNew ? 'new' : 'edit',
      oldId: cur.id,
      kind: (cur.check && cur.check.kind) || 'manual'
    };

    var types = '';
    for (var i = 0; i < POLICY_TYPES.length; i++) {
      var t = POLICY_TYPES[i];
      types += '<button class="chip' + (t.id === polSheet.kind ? ' on' : '') + '" data-ptype="' + t.id + '">' + t.name + '</button>';
    }

    var banned = cur.id ? C.descendantsOf(db.policies || [], cur.id) : {};
    var opts = '<option value="">（不挂在别的国策下面）</option>';
    var tree = C.buildTree(db.policies || []);
    for (var j = 0; j < tree.length; j++) {
      var q = tree[j].p;
      if (q.id === cur.id || banned[q.id]) { continue; }
      var pad = '';
      for (var k = 0; k < tree[j].depth; k++) { pad += '\u3000'; }
      opts += '<option value="' + esc(q.id) + '"' + (cur.parent === q.id ? ' selected' : '') + '>' + pad + esc(q.title) + '</option>';
    }

    var type = policyTypeOf(polSheet.kind);
    var html =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<div class="grip"></div>' +
        '<h3>' + (isNew ? '新增国策' : '编辑国策') + '</h3>' +
        '<div class="label">这条国策是什么</div>' +
        '<input id="polTitle" type="text" maxlength="40" placeholder="例如：起床 30 分钟不碰手机" value="' + esc(cur.title) + '">' +
        '<div class="label">为什么要有它（可选）</div>' +
        '<input id="polWhy" type="text" maxlength="60" placeholder="一句话，写给以后的自己看" value="' + esc(cur.why || '') + '">' +
        '<div class="label">怎么算做到</div>' +
        '<div class="chips" id="polTypes">' + types + '</div>' +
        '<p class="hint" id="polHint">' + type.hint + '</p>' +
        '<div id="polArgWrap">' + argHTML(type, cur.check && cur.check.arg) + '</div>' +
        '<div class="label">挂在谁下面（可选，用来搭国策树）</div>' +
        '<select id="polParent">' + opts + '</select>' +
        (isNew ? '' : '<button class="btn wide" id="polToggle">' + (cur.state === 'off' ? '重新点亮' : '熄灭这条（子国策一起变灰）') + '</button>') +
        '<div class="sheet-actions">' +
          (isNew ? '' : '<button class="btn danger" id="polDel">删除</button>') +
          '<button class="btn" data-close="1">取消</button>' +
          '<button class="btn primary" id="polSave">保存</button>' +
        '</div>' +
      '</div>';

    var el = $('sheet');
    el.innerHTML = html;
    el.className = 'sheet';
    void el.offsetHeight;
    el.className = 'sheet open';
    bindPolicySheet();
  }

  function closePolSheet() {
    var el = $('sheet');
    el.className = 'sheet';
    polSheet = null;
    setTimeout(function () { if (!polSheet) { el.innerHTML = ''; } }, 260);
  }

  function savePolicy() {
    if (!polSheet) { return; }
    var title = ($('polTitle').value || '').replace(/\s+/g, ' ').trim();
    if (!title) { toast('先给它起个名字'); return; }
    var type = policyTypeOf(polSheet.kind);
    var arg = '';
    if (type.arg === 'time') {
      var m = C.parseHHMM($('polArg').value);
      if (m === null) { toast('时间写成 23:30 这样'); return; }
      arg = C.pad2(Math.floor(m / 60)) + ':' + C.pad2(m % 60);
    } else if (type.arg === 'min') {
      var n = parseInt($('polArg').value, 10);
      if (!(n > 0) || n > 1440) { toast('分钟数填 1–1440'); return; }
      arg = String(n);
    }
    var parent = $('polParent').value || '';
    var why = ($('polWhy').value || '').replace(/\s+/g, ' ').trim().slice(0, 60);

    if (polSheet.mode === 'new') {
      db.policies.push({
        id: 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
        parent: parent,
        title: title,
        why: why,
        check: { kind: polSheet.kind, arg: arg },
        created: Date.now(),
        state: 'active'
      });
    } else {
      var p = findPolicy(polSheet.oldId);
      if (!p) { closePolSheet(); return; }
      p.title = title;
      p.why = why;
      p.parent = parent;
      p.check = { kind: polSheet.kind, arg: arg };
    }
    saveNow();
    closePolSheet();
    renderPolicies();
    toast('已保存');
  }

  function deletePolicy() {
    if (!polSheet) { return; }
    var p = findPolicy(polSheet.oldId);
    if (!p) { closePolSheet(); return; }
    var banned = C.descendantsOf(db.policies, p.id);
    var n = 1;
    for (var k in banned) { if (banned.hasOwnProperty(k)) { n++; } }
    var msg = n > 1 ? ('删除这条？它下面的 ' + (n - 1) + ' 条子国策也会一起删掉。') : '删除这条国策？';
    if (!window.confirm(msg)) { return; }
    db.policies = db.policies.filter(function (q) { return q.id !== p.id && !banned[q.id]; });
    saveNow();
    closePolSheet();
    renderPolicies();
    toast('已删除');
  }

  function togglePolicy() {
    if (!polSheet) { return; }
    var p = findPolicy(polSheet.oldId);
    if (!p) { return; }
    p.state = p.state === 'off' ? 'active' : 'off';
    saveNow();
    closePolSheet();
    renderPolicies();
    toast(p.state === 'off' ? '已熄灭，子国策一起变灰（记录都还在）' : '已重新点亮');
  }

  function bindPolicySheet() {
    var el = $('sheet');
    el.onclick = function (e) {
      var t = e.target;
      if (!t || !t.closest) { return; }
      if (t.getAttribute && t.getAttribute('data-close')) { closePolSheet(); return; }

      var pt = t.closest('[data-ptype]');
      if (pt && polSheet) {
        polSheet.kind = pt.getAttribute('data-ptype');
        refreshPolArg();
        return;
      }

      var b = t.closest('button');
      if (!b) { return; }
      if (b.id === 'polSave') { savePolicy(); return; }
      if (b.id === 'polDel') { deletePolicy(); return; }
      if (b.id === 'polToggle') { togglePolicy(); return; }
    };
  }

  function toggleCheck(pid) {
    var key = checkKey(pid, C.startOfDay(Date.now()));
    if (db.checks[key]) { delete db.checks[key]; }
    else { db.checks[key] = 1; }
    saveNow();
    renderPolicies();
  }

  /* ---------------- 导入导出 ---------------- */

  function importText(text, mode) {
    var p;
    try { p = JSON.parse(text); } catch (e) { toast('不是合法的备份文件'); return false; }
    if (!p || !p.events || !p.events.length) { toast('备份里没有记录'); return false; }

    var incoming = p.events.filter(function (e) { return e && typeof e.t === 'number' && e.cat; });
    if (!incoming.length) { toast('备份里没有可用的记录'); return false; }

    if (mode === 'replace') {
      if (!window.confirm('用备份完全覆盖当前数据？当前的 ' + db.events.length + ' 条记录会被清掉。')) { return false; }
      db.events = incoming;
      if (p.cats && p.cats.length) { db.cats = p.cats; }
      db.policies = p.policies || [];
      db.checks = p.checks || {};
    } else {
      var have = {};
      for (var i = 0; i < db.events.length; i++) { have[db.events[i].id] = 1; }
      var added = 0;
      for (var j = 0; j < incoming.length; j++) {
        if (!have[incoming[j].id]) {
          db.events.push(incoming[j]);
          have[incoming[j].id] = 1;
          added++;
        }
      }
      if (p.policies && p.policies.length) {
        var haveP = {};
        for (var m = 0; m < db.policies.length; m++) { haveP[db.policies[m].id] = 1; }
        for (var n = 0; n < p.policies.length; n++) {
          if (!haveP[p.policies[n].id]) { db.policies.push(p.policies[n]); }
        }
      }
      if (p.checks) {
        for (var kk in p.checks) {
          if (p.checks.hasOwnProperty(kk)) { db.checks[kk] = p.checks[kk]; }
        }
      }
      toast('合并完成，新增 ' + added + ' 条记录');
    }
    sortInPlace();
    saveNow();
    renderAll();
    return true;
  }

  /* ---------------- 视图切换 ---------------- */

  function renderAll() {
    if (view === 'today') { renderToday(); }
    else if (view === 'log') { renderLog(); }
    else if (view === 'policy') { renderPolicies(); }
    else { renderData(); }
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].className = 'tab' + (tabs[i].getAttribute('data-view') === view ? ' on' : '');
    }
    var views = document.querySelectorAll('.view');
    for (var j = 0; j < views.length; j++) {
      views[j].className = 'view' + (views[j].id === 'view-' + view ? ' active' : '');
    }
    var badge = $('tabBadge');
    if (badge) { badge.hidden = !needBackup(); }
  }

  function go(v) {
    view = v;
    if (v === 'log') { logDay = C.startOfDay(Date.now()); }
    renderAll();
    var act = document.querySelector('.view.active');
    if (act) { act.scrollTop = 0; }
  }

  /* ---------------- 绑定 ---------------- */

  function bind() {
    document.addEventListener('click', function (e) {
      var t = e.target;
      if (!t || !t.closest) { return; }
      if (t.closest('#sheet')) { return; }   // 面板内交给 bindSheet

      var hit = t.closest('[data-cat]');
      if (hit) { startState(hit.getAttribute('data-cat')); return; }

      hit = t.closest('[data-view]');
      if (hit) { go(hit.getAttribute('data-view')); return; }

      hit = t.closest('[data-gap]');
      if (hit) {
        var gap = C.findGap(db.events, Date.now(), 90 * MIN);
        if (!gap) { return; }
        if (hit.getAttribute('data-gap') === 'skip') {
          gapSkipFor = gap.eventId;
          renderToday();
        } else {
          openSheet({ mode: 'new', t: gap.from, cat: 'idle' });
          toast('把时间改成你真正停下的时刻');
        }
        return;
      }

      hit = t.closest('[data-check]');
      if (hit) { toggleCheck(hit.getAttribute('data-check')); return; }

      hit = t.closest('[data-pol]');
      if (hit) {
        var pol = findPolicy(hit.getAttribute('data-pol'));
        if (pol) { openPolicySheet(pol); }
        return;
      }

      hit = t.closest('[data-catrow]');
      if (hit) {
        var ci = catIndex(hit.getAttribute('data-catrow'));
        if (ci >= 0) { openCatSheet(db.cats[ci]); }
        return;
      }

      hit = t.closest('[data-range]');
      if (hit) {
        trendRange = parseInt(hit.getAttribute('data-range'), 10) || 7;
        renderTrend();
        return;
      }

      hit = t.closest('[data-day]');
      if (hit) {
        logDay = parseInt(hit.getAttribute('data-day'), 10);
        renderLog();
        return;
      }

      hit = t.closest('[data-id]');
      if (hit) {
        var ev = findEvent(hit.getAttribute('data-id'));
        if (ev) { openSheet({ mode: 'edit', id: ev.id, t: ev.t, cat: ev.cat, title: ev.title || '' }); }
        return;
      }

      switch (t.id) {
        case 'logPrev': logDay = C.addDays(logDay, -1); renderLog(); break;
        case 'logNext': {
          if (logDay < C.startOfDay(Date.now())) { logDay = C.addDays(logDay, 1); renderLog(); }
          break;
        }
        case 'logTodayBtn': logDay = C.startOfDay(Date.now()); renderLog(); break;
        case 'logAdd': {
          var base = logDay === C.startOfDay(Date.now()) ? Date.now() : logDay + 12 * 3600000;
          openSheet({ mode: 'new', t: base, cat: 'study' });
          break;
        }
        case 'polAdd': openPolicySheet(null); break;
        case 'catAdd': openCatSheet(null); break;
        case 'copyExport': copyExport(); break;
        case 'shareExport': shareExport(); break;
        case 'clearAll': clearAll(); break;
        case 'importPaste': importText($('importBox').value, 'merge'); break;
        case 'importReplacePaste': importText($('importBox').value, 'replace'); break;
      }
    });

    $('importFile').addEventListener('change', function (e) {
      var f = e.target.files && e.target.files[0];
      if (!f) { return; }
      var r = new FileReader();
      r.onload = function () {
        importText(String(r.result), 'merge');
        e.target.value = '';
      };
      r.readAsText(f);
    });

    document.addEventListener('visibilitychange', function () {
      if (!document.hidden) {
        if (view === 'today') { renderToday(); }
        else if (view === 'log') { renderLog(); }
      } else {
        saveNow();
      }
    });

    window.addEventListener('pagehide', saveNow);
  }

  function copyExport() {
    var ta = $('exportBox');
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, 999999);
    var ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    toast(ok ? '已复制到剪贴板' : '复制失败，请长按全选后手动复制');
    if (ok) { markExported(); }
    window.getSelection().removeAllRanges();
  }

  function shareExport() {
    if (navigator.share) {
      navigator.share({ title: '刻度备份', text: exportJSON() }).then(function () {
        markExported();
      }).catch(function () {});
    } else {
      toast('这台设备不支持系统分享，请用复制');
    }
  }

  function clearAll() {
    if (!window.confirm('清空所有记录？这个操作不可撤销，建议先导出备份。')) { return; }
    if (!window.confirm('真的确定清空吗？')) { return; }
    db = blankDB();
    saveNow();
    renderAll();
    toast('已清空');
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    db = load();
    sortInPlace();

    // 兼容旧数据
    if (!db.cats || !db.cats.length) { db.cats = DEFAULT_CATS.slice(); }
    if (!db.policies) { db.policies = []; }
    if (!db.checks) { db.checks = {}; }

    bind();
    renderAll();

    tickTimer = setInterval(function () {
      if (document.hidden) { return; }
      if (sheet) { return; }
      if (view === 'today') { updateNowOnly(); }
    }, 20000);

    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('sw.js').catch(function () {});
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
