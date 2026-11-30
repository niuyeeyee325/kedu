/* 刻度 —— app.js
 * v0.1：状态机打点 + 今日时间轴 + 记录补改 + 数据导出
 * 目标设备：iPad mini 3 / iOS 12.5.7 / Safari 12
 */
(function () {
  'use strict';

  var C = window.Core;
  var MIN = C.MIN;
  var DAY = C.DAY;

  var STORE = 'kedu.v1';
  var APP_VERSION = 'v0.12.2';

  var DEFAULT_CATS = [
    { id: 'study', name: '网课', color: '#111111' },
    { id: 'meal', name: '吃饭', color: '#F2703A' },
    { id: 'idle', name: '睡觉', color: '#6F86A8' },
    { id: 'life', name: '其他', color: '#B4B9BD' }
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
  var view = 'home';
  var logDay = C.startOfDay(Date.now());
  var sheet = null;
  var polSheet = null;
  var catSheet = null;
  var courseSheet = null;
  var mkSheet = null;
  var mkFilter = 'due';
  var polView = 'tree';
  var polSel = '';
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
    return {
      v: 5, cats: DEFAULT_CATS.slice(), events: [],
      policies: [], checks: {}, courses: [], mistakes: [], music: [],
      settings: { catVer: 2 },
      created: Date.now()
    };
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
      if (!p.courses) { p.courses = []; }
      if (!p.mistakes) { p.mistakes = []; }
      if (!p.music) { p.music = []; }
      if (!p.settings) { p.settings = {}; }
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

  /* 老数据迁移：六分类 → 四分类（网课 / 吃饭 / 睡觉 / 其他） */
  function migrateCats() {
    if (db.settings && db.settings.catVer >= 2) { return; }
    var keep = { study: '网课', idle: '睡觉', life: '其他' };
    var colors = { study: '#111111', meal: '#F2703A', idle: '#6F86A8', life: '#B4B9BD' };
    var target = { study: 1, meal: 1, idle: 1, life: 1 };
    var have = {};
    var i;
    for (i = 0; i < db.cats.length; i++) {
      var c = db.cats[i];
      have[c.id] = true;
      if (keep[c.id]) { c.name = keep[c.id]; }
      c.archived = !target[c.id];
      if (colors[c.id]) { c.color = colors[c.id]; }
    }
    if (!have.meal) {
      db.cats.push({ id: 'meal', name: '吃饭', color: '#F2703A' });
    }
    // 引用已归档分类的国策改成手动，不然会永远显示"守住了"
    var changed = 0;
    for (i = 0; i < db.policies.length; i++) {
      var chk = db.policies[i].check;
      if (!chk || chk.kind === 'manual') { continue; }
      if (chk.kind === 'no_video_after' || chk.kind === 'video_max' || chk.kind === 'wake_clear') {
        db.policies[i].check = { kind: 'manual', arg: '' };
        changed++;
      }
    }
    if (!db.settings) { db.settings = {}; }
    db.settings.catVer = 2;
    saveNow();
    if (changed) {
      setTimeout(function () {
        toast('有 ' + changed + ' 条国策引用了已归档的分类，已改成手动打卡');
      }, 1200);
    }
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

    // 连着点同一个：两分钟内再点一次 = 撤销刚才那一下
    if (last && last.cat === catId && now - last.t < 120000) {
      db.events.pop();
      saveNow();
      renderAll();
      toast('撤销了刚才那一下');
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

  function clockStr(ms) {
    if (!(ms > 0)) { return '00:00'; }
    var s = Math.floor(ms / 1000);
    var h = Math.floor(s / 3600);
    var m = Math.floor((s % 3600) / 60);
    var ss = s % 60;
    return h ? (h + ':' + C.pad2(m) + ':' + C.pad2(ss)) : (C.pad2(m) + ':' + C.pad2(ss));
  }

  function polar(cx, cy, r, deg) {
    var a = (deg - 90) * Math.PI / 180;
    return { x: cx + r * Math.cos(a), y: cy + r * Math.sin(a) };
  }

  function arcD(cx, cy, r, d1, d2) {
    if (d2 - d1 >= 359.5) {
      var p0 = polar(cx, cy, r, 0);
      var p1 = polar(cx, cy, r, 180);
      return 'M' + p0.x.toFixed(2) + ' ' + p0.y.toFixed(2) +
             ' A' + r + ' ' + r + ' 0 1 1 ' + p1.x.toFixed(2) + ' ' + p1.y.toFixed(2) +
             ' A' + r + ' ' + r + ' 0 1 1 ' + p0.x.toFixed(2) + ' ' + p0.y.toFixed(2);
    }
    var a = polar(cx, cy, r, d1);
    var b = polar(cx, cy, r, d2);
    var large = (d2 - d1) > 180 ? 1 : 0;
    return 'M' + a.x.toFixed(2) + ' ' + a.y.toFixed(2) +
           ' A' + r + ' ' + r + ' 0 ' + large + ' 1 ' + b.x.toFixed(2) + ' ' + b.y.toFixed(2);
  }

  var H12 = 43200000;

  /* 把一段记录切成不超过 12 小时的碎片，各自映射到 0..360 */
  function arcPieces(startMs, endMs, dayStart) {
    var out = [];
    var t = startMs;
    var guard = 0;
    while (t < endMs && guard++ < 6) {
      var k = Math.floor((t - dayStart) / H12);
      var hs = dayStart + k * H12;
      var he = hs + H12;
      var e = Math.min(endMs, he);
      out.push({ s: (t - hs) / H12 * 360, e: (e - hs) / H12 * 360 });
      t = e;
    }
    return out;
  }

  function dialHTML(segs, now, today, last) {
    var cx = 170;
    var cy = 170;
    var R = 126;
    var i;

    // 24 格刻度，每 6 小时一根长的
    var ticks = '';
    for (i = 0; i < 24; i++) {
      var d = i * 15;
      var t1 = polar(cx, cy, R + 12, d);
      var t2 = polar(cx, cy, R + (i % 6 === 0 ? 26 : 19), d);
      ticks += '<line class="tick' + (i % 6 === 0 ? ' big' : '') + '" x1="' + t1.x.toFixed(1) +
               '" y1="' + t1.y.toFixed(1) + '" x2="' + t2.x.toFixed(1) +
               '" y2="' + t2.y.toFixed(1) + '"/>';
    }

    // 每段记录从自己的开始时刻画到结束，颜色用分类色
    var arcs = '';
    for (i = 0; i < segs.length; i++) {
      var s = segs[i];
      var d1 = (s.start - today) / DAY * 360;
      var d2 = (s.end - today) / DAY * 360;
      if (d2 - d1 < 0.25) { continue; }
      arcs += '<path class="arc"' + (s.open ? ' id="arcOpen"' : '') +
              ' d="' + arcD(cx, cy, R, d1, d2) +
              '" stroke="' + catOf(s.cat).color + '"/>';
    }

    // 0 / 6 / 12 / 18
    var labels = '';
    var marks = [[0, '0'], [6, '6'], [12, '12'], [18, '18']];
    for (i = 0; i < 4; i++) {
      var lp = polar(cx, cy, R + 42, marks[i][0] * 15);
      labels += '<text class="hlab" x="' + lp.x.toFixed(1) + '" y="' +
                (lp.y + 3).toFixed(1) + '">' + marks[i][1] + '</text>';
    }

    // 指针：真实时间在 24 小时里的位置
    var bj = new Date(now + 8 * 3600000);
    var hh = bj.getUTCHours();
    var mi = bj.getUTCMinutes();
    var ss = bj.getUTCSeconds();
    var degNow = (hh * 3600 + mi * 60 + ss) / 86400 * 360;
    var pin = polar(cx, cy, R - 30, degNow);
    var pout = polar(cx, cy, R + 34, degNow);

    var clock = C.pad2(hh) + ':' + C.pad2(mi) + ':' + C.pad2(ss);
    var bjDate = (bj.getUTCMonth() + 1) + '.' + bj.getUTCDate() +
                 ' 周' + '日一二三四五六'.charAt(bj.getUTCDay());

    var mid = '<div class="d-label">北京时间</div>' +
              '<b class="d-clock" id="dialClock">' + clock + '</b>' +
              '<div class="d-date">' + bjDate + '</div>';
    if (last) {
      var c = catOf(last.cat);
      mid += '<div class="d-now">' +
             '<span class="d-dot" style="background:' + c.color + '"></span>' +
             esc(c.name) + ' ' + clockStr(now - last.t) + '</div>';
    }

    return '<svg viewBox="-24 -24 388 388" class="dialsvg">' +
             '<circle class="ring" cx="' + cx + '" cy="' + cy + '" r="' + R + '"/>' +
             ticks + labels + arcs +
             '<line class="needle" id="needle" x1="' + pin.x.toFixed(1) + '" y1="' + pin.y.toFixed(1) +
             '" x2="' + pout.x.toFixed(1) + '" y2="' + pout.y.toFixed(1) + '"/>' +
             '<circle class="ndot" id="ndot" cx="' + pout.x.toFixed(1) +
             '" cy="' + pout.y.toFixed(1) + '" r="4"/>' +
           '</svg>' +
           '<div class="dial-mid">' + mid + '</div>';
  }

  /* 每秒：时钟、指针、正在记录那一段的弧线、干员卡计时 */
  function tickDial() {
    if (view !== 'home' || document.hidden) { return; }
    var now = Date.now();
    var today = C.startOfDay(now);
    var bj = new Date(now + 8 * 3600000);
    var hh = bj.getUTCHours();
    var mi = bj.getUTCMinutes();
    var ss = bj.getUTCSeconds();

    var clockEl = $('dialClock');
    if (clockEl) {
      clockEl.textContent = C.pad2(hh) + ':' + C.pad2(mi) + ':' + C.pad2(ss);
    }

    var deg = (hh * 3600 + mi * 60 + ss) / 86400 * 360;
    var cx = 170, cy = 170, R = 126;
    var pin = polar(cx, cy, R - 30, deg);
    var pout = polar(cx, cy, R + 34, deg);

    var ln = $('needle');
    if (ln) {
      ln.setAttribute('x1', pin.x.toFixed(1));
      ln.setAttribute('y1', pin.y.toFixed(1));
      ln.setAttribute('x2', pout.x.toFixed(1));
      ln.setAttribute('y2', pout.y.toFixed(1));
    }
    var dt = $('ndot');
    if (dt) {
      dt.setAttribute('cx', pout.x.toFixed(1));
      dt.setAttribute('cy', pout.y.toFixed(1));
    }

    // 正在记录的那段，弧线跟着指针一起长
    var arc = $('arcOpen');
    if (arc && db.events.length) {
      var lastEv = db.events[db.events.length - 1];
      var from = Math.max(lastEv.t, today);
      var d1 = (from - today) / DAY * 360;
      arc.setAttribute('d', arcD(cx, cy, R, d1, deg));
    }

    if (db.events.length) {
      var od = $('opDur');
      if (od) { od.textContent = clockStr(now - db.events[db.events.length - 1].t); }
    }
  }

  function renderHome() {
    var now = Date.now();
    var today = C.startOfDay(now);
    renderedDay = today;
    var segs = C.segmentsForDay(db.events, today, now);
    var sum = C.summarize(segs);
    var last = db.events.length ? db.events[db.events.length - 1] : null;
    var curCat = last ? last.cat : '';
    var i;

    var cols = '';
    for (i = 0; i < db.cats.length; i++) {
      var k = db.cats[i];
      if (k.archived) { continue; }
      cols += '<button class="catbtn' + (k.id === curCat ? ' on' : '') + '" data-cat="' + esc(k.id) + '">' +
                '<span class="cbar" style="background:' + k.color + '"></span>' +
                '<b>' + esc(k.name) + '</b>' +
              '</button>';
    }
    $('catCol').innerHTML = cols;

    if (last) {
      var c = catOf(last.cat);
      $('opCat').textContent = c.name;
      $('opCat').style.color = c.color;
      $('opDur').textContent = clockStr(now - last.t);
      $('opTitle').textContent = last.title || '';
    } else {
      $('opCat').textContent = '待机';
      $('opCat').style.color = '';
      $('opDur').textContent = '点左边开始';
      $('opTitle').textContent = '';
    }

    $('dial').innerHTML = dialHTML(segs, now, today, last);

    $('topRate').textContent = Math.round(sum.total / DAY * 100) + '%';
    var d = new Date(now);
    $('topDate').textContent = (d.getMonth() + 1) + '.' + d.getDate() +
                               ' 周' + '日一二三四五六'.charAt(d.getDay());

    $('navCourse').textContent = (db.courses || []).length + ' 门';

    var off = suspendedSet();
    var polAct = 0;
    var polDone = 0;
    for (i = 0; i < db.policies.length; i++) {
      if (off[db.policies[i].id]) { continue; }
      polAct++;
      if (policyStatusOn(db.policies[i], today, now).ok === true) { polDone++; }
    }
    $('navPolicy').textContent = polAct ? (polDone + ' / ' + polAct) : '还没建';

    var dueCnt = 0;
    for (i = 0; i < db.mistakes.length; i++) {
      if (C.isDue(db.mistakes[i], now)) { dueCnt++; }
    }
    $('navMistake').textContent = dueCnt ? (dueCnt + ' 道待复习') : '清空';
    $('navLog').textContent = sum.total ? C.fmtDur(sum.total) : '无记录';

    var foot = '<span class="f-label">TODAY</span>';
    var order = ['study', 'meal', 'idle', 'life'];
    for (i = 0; i < order.length; i++) {
      var ms = sum.by[order[i]] || 0;
      if (!ms) { continue; }
      var fc = catOf(order[i]);
      foot += '<span class="f-item"><i style="background:' + fc.color + '"></i>' +
              esc(fc.name) + ' <b>' + C.fmtDur(ms) + '</b></span>';
    }
    if (!sum.total) { foot += '<span class="f-item dim">还没有记录</span>'; }
    var leftMs = Math.max(0, now - today - sum.total);
    foot += '<span class="f-right">已记 ' + C.fmtDur(sum.total) + ' / 未记 ' + C.fmtDur(leftMs) + '</span>';
    $('homeFoot').innerHTML = foot;

    var gap = C.findGap(db.events, now, 90 * MIN);
    var banner = $('gapBanner');
    if (gap && gap.eventId !== gapSkipFor) {
      $('gapText').textContent = '距上次记录 ' + C.fmtDur(gap.ms) + '，这段是什么？';
      banner.hidden = false;
    } else {
      banner.hidden = true;
    }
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
           ' │ ' + C.fmtDur(s.end - s.start) + '</span></div>';
    }
    if (!h) { h = '<div class="empty">这一天没有记录</div>'; }
    $('logList').innerHTML = h;
  }

  /* ---------------- 渲染：国策 ---------------- */

  var NODE_W = 150;
  var NODE_H = 62;
  var GAP_X = 40;
  var GAP_Y = 14;

  function renderPolicies() {
    var now = Date.now();
    var today = C.startOfDay(now);
    var list = db.policies || [];
    var off = suspendedSet();
    var done = 0;
    var active = 0;
    var i;

    for (i = 0; i < list.length; i++) {
      if (off[list[i].id]) { continue; }
      active++;
      if (policyStatusOn(list[i], today, now).ok === true) { done++; }
    }
    $('polSummary').textContent = active
      ? ('今天 ' + done + ' / ' + active + ' 达成')
      : '还没有生效的国策';

    var treeOn = polView === 'tree';
    $('polTreeWrap').hidden = !treeOn;
    $('polList').hidden = treeOn;

    var tabs = document.querySelectorAll('#polViewTabs button');
    for (i = 0; i < tabs.length; i++) {
      tabs[i].className = tabs[i].getAttribute('data-polview') === polView ? 'on' : '';
    }

    if (treeOn) { renderPolicyTree(now, today, off); }
    else { renderPolicyList(now, today, off); }
  }

  var TN = 64;
  var TN_GX = 58;
  var TN_GY = 30;

  function renderPolicyTree(now, today, off) {
    var lay = C.treeLayout(db.policies || []);
    var box = $('polTree');

    if (!lay.nodes.length) {
      box.style.width = 'auto';
      box.style.height = 'auto';
      box.innerHTML = '<div class="tree-empty">还没有国策。<br>从一条「最烂的一天也能做到」的开始。</div>';
      renderPolicyDetail(now, today, off);
      return;
    }

    var W = lay.cols * TN + Math.max(0, lay.cols - 1) * TN_GX;
    var H = lay.rows * TN + Math.max(0, lay.rows - 1) * TN_GY;

    var guides = '';
    for (var g = 1; g < lay.cols; g++) {
      guides += '<div class="tguide" style="left:' +
                (g * (TN + TN_GX) - TN_GX / 2) + 'px"></div>';
    }

    var wires = '';
    for (var e = 0; e < lay.edges.length; e++) {
      var ed = lay.edges[e];
      var x1 = ed.x1 * (TN + TN_GX) + TN / 2;
      var y1 = ed.y1 * (TN + TN_GY) + TN;
      var x2 = ed.x2 * (TN + TN_GX) + TN / 2;
      var y2 = ed.y2 * (TN + TN_GY);
      var d;
      if (Math.abs(x1 - x2) < 1) {
        d = 'M' + x1 + ' ' + y1 + ' V' + y2;
      } else {
        var mid = y1 + Math.max(14, (y2 - y1) / 2);
        d = 'M' + x1 + ' ' + y1 + ' V' + mid + ' H' + x2 + ' V' + y2;
      }
      wires += '<path class="' + (off[ed.to] ? 'off' : '') + '" d="' + d + '"/>';
    }

    var h = '<svg class="tsvg" width="' + W + '" height="' + H + '">' + wires + '</svg>' + guides;

    for (var i = 0; i < lay.nodes.length; i++) {
      var n = lay.nodes[i];
      var p = n.p;
      var isOff = !!off[p.id];
      var st = isOff ? { ok: null } : policyStatusOn(p, today, now);
      var cls = 'tn' + (isOff ? ' off' : '') + (p.id === polSel ? ' sel' : '');
      var tick = (!isOff && st.ok === true) ? '<span class="tick">✓</span>' : '';
      var x = n.col * (TN + TN_GX);
      var y = n.row * (TN + TN_GY);
      h += '<div class="' + cls + '" data-tn="' + esc(p.id) + '"' +
           ' style="left:' + x + 'px;top:' + y + 'px;width:' + TN + 'px;height:' + TN + 'px">' +
             '<i>' + esc((p.title || '?').charAt(0)) + '</i>' + tick +
           '</div>';
    }

    box.style.width = W + 'px';
    box.style.height = H + 'px';
    box.innerHTML = h;
    renderPolicyDetail(now, today, off);
  }

  function ruleText(p) {
    var chk = (p && p.check) || { kind: 'manual' };
    switch (chk.kind) {
      case 'lie_before': return chk.arg + ' 前进入「睡觉」';
      case 'no_video_after': return chk.arg + ' 之后不刷视频';
      case 'wake_clear': return '起床后 ' + chk.arg + ' 分钟内不碰手机';
      case 'focus_min': return '「网课」累计 ≥ ' + chk.arg + ' 分钟';
      case 'video_max': return '「视频」累计 ≤ ' + chk.arg + ' 分钟';
      default: return '手动打卡';
    }
  }

  function renderPolicyDetail(now, today, off) {
    var box = $('polDetail');
    if (!box) { return; }
    var p = polSel ? findPolicy(polSel) : null;
    if (!p) {
      box.innerHTML = '<div class="pd-k">// NODE</div>' +
        '<p class="pd-hint">点树上的方块看详情。<br>' +
        '黄块 = 生效中，白块 = 已熄灭；右下角黑点是「今天做到了」。</p>';
      return;
    }
    var isOff = !!off[p.id];
    var st = isOff ? { ok: null, label: '已熄灭' } : policyStatusOn(p, today, now);
    var color = st.ok === true ? '#161616' : (st.ok === false ? '#D8B300' : '#C2C2BC');
    var days = '';
    for (var d = 6; d >= 0; d--) {
      var day = C.addDays(today, -d);
      var s2 = isOff ? { ok: null } : policyStatusOn(p, day, now);
      days += '<i class="' + (s2.ok === true ? 'ok' : (s2.ok === false ? 'ng' : '')) + '"></i>';
    }
    var btn = '';
    if (!isOff && p.check && p.check.kind === 'manual') {
      btn = '<button class="btn" data-tndone="' + esc(p.id) + '">' +
            (st.ok === true ? '取消打卡' : '打卡') + '</button>';
    }
    box.innerHTML =
      '<div class="pd-k">// NODE</div>' +
      '<div class="pd-title">' + esc(p.title) + '</div>' +
      '<p class="pd-rule">判定：' + esc(ruleText(p)) + '</p>' +
      (p.why ? '<p class="pd-rule">' + esc(p.why) + '</p>' : '') +
      '<div class="pd-stat"><i style="background:' + color + '"></i>' +
        esc(st.label || '待判定') + '</div>' +
      '<div class="pd-days">' + days + '</div>' +
      '<div class="pd-actions">' + btn +
        '<button class="btn" data-tnedit="' + esc(p.id) + '">编辑</button>' +
        '<button class="btn danger" data-tnoff="' + esc(p.id) + '">' +
          (isOff ? '点亮' : '熄灭') + '</button>' +
      '</div>' +
      '<p class="pd-hint">熄灭只变灰，记录一条不删；点亮后子国策一起恢复。</p>';
  }

  function renderPolicyList(now, today, off) {
    var tree = C.buildTree(db.policies || []);
    var h = '';

    for (var i = 0; i < tree.length; i++) {
      var p = tree[i].p;
      var depth = tree[i].depth;
      var isOff = !!off[p.id];
      var st = isOff ? { ok: null, label: '已熄灭' } : policyStatusOn(p, today, now);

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
  }

  /* ---------------- 随机贴纸 ---------------- */

  var STICKER_COUNT = 98;
  var warmStarted = false;

  // 文件名是连续的 s000.gif … s097.gif，直接算出来，不需要清单文件
  function stickerList() {
    if (window.STICKERS && window.STICKERS.length) { return window.STICKERS; }
    var out = [];
    for (var i = 0; i < STICKER_COUNT; i++) {
      var n = '' + i;
      while (n.length < 3) { n = '0' + n; }
      out.push('s' + n + '.gif');
    }
    return out;
  }

  function stickersOn() {
    return !(db.settings && db.settings.stickers === false);
  }

  function applyChrome() {
    var s = db ? stickersOn() : false;
    document.body.className = s ? 'show-sticker' : '';
  }

  function pickSticker(tries) {
    var box = $('mascot');
    if (!box) { return; }
    var list = stickerList();
    if (!stickersOn() || !list.length) {
      box.innerHTML = '';
      box.removeAttribute('data-sticker');
      return;
    }
    var cur = box.getAttribute('data-sticker') || '';
    var next = cur;
    var guard = 0;
    while (next === cur && guard++ < 12) {
      next = list[Math.floor(Math.random() * list.length)];
    }
    var img = new Image();
    img.alt = '';
    // 只有真的加载成功了才开始预热，免得贴纸没传上去时白跑 98 个请求
    img.onload = function () {
      if (!warmStarted) {
        warmStarted = true;
        warmStickers();
      }
    };
    img.onerror = function () {
      box.removeAttribute('data-sticker');
      box.innerHTML = '';
      // 没传上去的那张就换一张，最多试三次
      if ((tries || 0) < 3) {
        setTimeout(function () { pickSticker((tries || 0) + 1); }, 60);
      }
    };
    img.src = 'stickers/' + next;
    box.setAttribute('data-sticker', next);
    box.innerHTML = '';
    box.appendChild(img);
  }

  // 联网时慢慢把表情包都过一遍，让离线也能随机到
  function warmStickers() {
    var list = stickerList();
    if (!list.length || !navigator.onLine) { return; }
    var i = 0;
    function step() {
      if (i >= list.length) { return; }
      var src = 'stickers/' + list[i++];
      fetch(src).then(function () {
        setTimeout(step, 100);
      }).catch(function () {
        setTimeout(step, 800);
      });
    }
    setTimeout(step, 3000);
  }

  function setStickers(on) {
    if (!db.settings) { db.settings = {}; }
    db.settings.stickers = on;
    saveNow();
    applyChrome();
    pickSticker();
    renderSettings();
    toast(on ? '贴纸开着' : '贴纸关掉了');
  }

  /* ---------------- 音乐 ---------------- */

  var PAGES = [
    { id: 'home', name: '主页' },
    { id: 'log', name: '记录' },
    { id: 'policy', name: '国策' },
    { id: 'mistake', name: '错题' },
    { id: 'course', name: '课程库' },
    { id: 'settings', name: '设置' }
  ];

  var bgmEl = null;
  var bgmUrl = '';
  var bgmTrackId = '';
  var musicSheet = null;
  var musicStarted = false;

  function musicOn() { return !!(db.settings && db.settings.music); }

  function pageName(id) {
    for (var i = 0; i < PAGES.length; i++) {
      if (PAGES[i].id === id) { return PAGES[i].name; }
    }
    return id;
  }

  function openMusicCache() {
    if (!window.caches) { return Promise.reject(new Error('no cache api')); }
    return window.caches.open('kedu-music');
  }

  function guessAudioMime(name) {
    var ext = String(name || '').toLowerCase().replace(/^.*\./, '');
    var map = {
      mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac',
      wav: 'audio/wav', flac: 'audio/flac', ogg: 'audio/ogg', opus: 'audio/ogg'
    };
    return map[ext] || 'audio/mpeg';
  }

  function addMusicFiles(files) {
    if (!files || !files.length) { return; }
    var list = [];
    for (var i = 0; i < files.length; i++) { list.push(files[i]); }
    openMusicCache().then(function (c) {
      var chain = Promise.resolve();
      list.forEach(function (f) {
        chain = chain.then(function () {
          var id = 'm' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
          var body = new Response(f, { headers: { 'Content-Type': f.type || guessAudioMime(f.name) } });
          return c.put('music/' + id, body).then(function () {
            if (!db.music) { db.music = []; }
            db.music.push({ id: id, name: f.name, size: f.size || 0, pages: [] });
          });
        });
      });
      return chain;
    }).then(function () {
      saveNow();
      renderMusic();
      toast('加了 ' + list.length + ' 首');
      // 已经开着音乐的话，直接放一首试试
      if (musicOn()) { playForPage(view, true); }
    }).catch(function () {
      toast('存不下，可能空间不够');
    });
  }

  function removeMusic(id) {
    var list = db.music || [];
    db.music = list.filter(function (t) { return t.id !== id; });
    openMusicCache().then(function (c) { return c.delete('music/' + id); }).catch(function () {});
    if (bgmTrackId === id) { stopBgm(); }
    saveNow();
    renderMusic();
    toast('删掉了');
  }

  // 清掉那些音频已经不在缓存里的曲目（比如被系统清过）
  function pruneMusic() {
    var list = db.music || [];
    if (!list.length || !window.caches) { return; }
    openMusicCache().then(function (c) {
      var dead = [];
      var chain = Promise.resolve();
      list.forEach(function (t) {
        chain = chain.then(function () {
          return c.match('music/' + t.id).then(function (r) {
            if (!r) { dead.push(t.id); }
          });
        });
      });
      return chain.then(function () {
        if (!dead.length) { return; }
        db.music = db.music.filter(function (t) { return dead.indexOf(t.id) < 0; });
        saveNow();
        renderMusic();
        toast('清掉了 ' + dead.length + ' 条失效曲目，重新添加一次就好');
      });
    }).catch(function () {});
  }

  function renderMusic() {
    var box = $('musicList');
    if (!box) { return; }
    var list = db.music || [];
    var h = '';
    for (var i = 0; i < list.length; i++) {
      var t = list[i];
      var ps = [];
      for (var j = 0; j < (t.pages || []).length; j++) { ps.push(pageName(t.pages[j])); }
      h += '<div class="row tap" data-music="' + esc(t.id) + '">' +
             '<span class="idx">' + (i < 9 ? '0' : '') + (i + 1) + '</span>' +
             '<span class="row-main"><b>' + esc(String(t.name).replace(/\.[^.]+$/, '')) + '</b>' +
             '<em>' + (Math.round((t.size || 0) / 104857.6) / 10) + ' MB │ ' +
             (ps.length ? ps.join('、') : '全站') + '</em></span>' +
             '<span class="row-time">' + (t.id === bgmTrackId && musicOn() ? '▶' : '') + '</span>' +
           '</div>';
    }
    if (!h) {
      h = '<div class="empty">还没有音乐。点下面添加，文件只存在本机。</div>';
    }
    var nowLine = '';
    if (bgmTrackId && musicOn()) {
      for (i = 0; i < list.length; i++) {
        if (list[i].id === bgmTrackId) {
          nowLine = '<div class="row"><span class="row-main"><b>▶ 正在播放</b><em>' +
                    esc(String(list[i].name).replace(/\.[^.]+$/, '')) + '</em></span></div>';
        }
      }
    }
    box.innerHTML = nowLine + h;

    var btn = $('bgmBtn');
    if (btn) {
      btn.hidden = !list.length;
      btn.className = 'bgmbtn' + (musicOn() && list.length ? ' on' : '');
    }
  }

  function openMusicSheet(id) {
    var t = null;
    for (var i = 0; i < (db.music || []).length; i++) {
      if (db.music[i].id === id) { t = db.music[i]; }
    }
    if (!t) { return; }
    musicSheet = { id: id };
    if (!t.pages) { t.pages = []; }
    var chips = '';
    for (var j = 0; j < PAGES.length; j++) {
      var on = t.pages.indexOf(PAGES[j].id) >= 0;
      chips += '<button class="chip' + (on ? ' on' : '') + '" data-mpage="' +
               PAGES[j].id + '">' + PAGES[j].name + '</button>';
    }
    var el = $('sheet');
    el.innerHTML =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<h3>曲目</h3>' +
        '<p class="pd-title" style="font-size:16px">' + esc(String(t.name).replace(/\.[^.]+$/, '')) + '</p>' +
        '<div class="label">在哪些页面播放</div>' +
        '<div class="chips" id="mPages">' + chips + '</div>' +
        '<p class="hint tiny">一首都圈就是全站通用。切到别的页面时，如果当前这首不在那个页面的池子里，会自动换一首。</p>' +
        '<div class="sheet-actions">' +
          '<button class="btn danger" id="mDel">删除</button>' +
          '<button class="btn" data-close="1">关闭</button>' +
        '</div>' +
      '</div>';
    el.className = 'sheet';
    void el.offsetHeight;
    el.className = 'sheet open';
    el.onclick = function (e) {
      var e2 = e.target;
      if (!e2 || !e2.closest) { return; }
      if (e2.getAttribute && e2.getAttribute('data-close')) { closeMusicSheet(); return; }
      var mp = e2.closest('[data-mpage]');
      if (mp && musicSheet) {
        var pid = mp.getAttribute('data-mpage');
        var cur = null;
        for (var k = 0; k < db.music.length; k++) {
          if (db.music[k].id === musicSheet.id) { cur = db.music[k]; }
        }
        if (!cur) { return; }
        var idx = cur.pages.indexOf(pid);
        if (idx >= 0) { cur.pages.splice(idx, 1); }
        else { cur.pages.push(pid); }
        saveNow();
        var all = el.querySelectorAll('#mPages .chip');
        for (var m = 0; m < all.length; m++) {
          all[m].className = 'chip' +
            (cur.pages.indexOf(all[m].getAttribute('data-mpage')) >= 0 ? ' on' : '');
        }
        renderMusic();
        return;
      }
      if (e2.id === 'mDel' || (e2.closest && e2.closest('#mDel'))) {
        removeMusic(musicSheet.id);
        closeMusicSheet();
      }
    };
  }

  function closeMusicSheet() {
    var el = $('sheet');
    el.className = 'sheet';
    musicSheet = null;
    setTimeout(function () { if (!musicSheet) { el.innerHTML = ''; } }, 260);
  }

  function ensureAudio() {
    if (bgmEl) { return bgmEl; }
    if (!document.createElement) { return null; }
    bgmEl = document.createElement('audio');
    bgmEl.setAttribute('playsinline', '');
    bgmEl.addEventListener('ended', function () { playForPage(view, true); });
    bgmEl.addEventListener('error', function () {
      if (bgmEl.getAttribute('src')) { toast('这个文件放不了，换一首或换个格式'); }
    });
    document.body.appendChild(bgmEl);
    return bgmEl;
  }

  /* iOS 只在用户手势里允许第一次播放。
   * 先用手势播一段 1 帧的静音，把这个 <audio> "解锁"，
   * 之后异步换 src 再 play() 就不会被拦了。 */
  function unlockAudio() {
    var a = ensureAudio();
    if (!a || a.getAttribute('data-unlocked')) { return; }
    a.setAttribute('data-unlocked', '1');
    a.volume = 0;
    a.src = 'data:audio/wav;base64,UklGRiQAAABXQVZFZm10IBAAAAABAAEARKwAAIhYAQACABAAZGF0YQAAAAA=';
    var p = a.play();
    if (p && p.then) {
      p.then(function () {
        a.pause();
        a.volume = 1;
        a.removeAttribute('src');
      }).catch(function () {
        a.volume = 1;
        a.removeAttribute('data-unlocked');
      });
    }
  }

  function stopBgm() {
    if (bgmEl) { try { bgmEl.pause(); } catch (e) {} }
    if (bgmUrl && window.URL && URL.revokeObjectURL) { URL.revokeObjectURL(bgmUrl); }
    bgmUrl = '';
    bgmTrackId = '';
    renderMusic();
  }

  function playForPage(page, force) {
    if (!musicOn()) { return; }
    var list = db.music || [];
    if (!list.length) { return; }

    if (!force && bgmTrackId) {
      var cur = null;
      for (var i = 0; i < list.length; i++) { if (list[i].id === bgmTrackId) { cur = list[i]; } }
      if (cur) {
        var ps = cur.pages || [];
        if (!ps.length || ps.indexOf(page) >= 0) { return; }
      }
    }

    var pick = C.pickTrackFor(list, page, force ? bgmTrackId : '');
    if (!pick) { stopBgm(); return; }

    var a = ensureAudio();
    if (!a) { return; }

    openMusicCache().then(function (c) {
      return c.match('music/' + pick.id);
    }).then(function (res) {
      if (!res) { toast('音频没找到，重新添加一次'); return null; }
      return res.blob();
    }).then(function (blob) {
      if (!blob) { return; }
      if (bgmUrl && window.URL && URL.revokeObjectURL) { URL.revokeObjectURL(bgmUrl); }
      bgmUrl = URL.createObjectURL(blob);
      bgmTrackId = pick.id;
      a.src = bgmUrl;
      a.volume = 1;
      var p = a.play();
      if (p && p.catch) {
        p.catch(function (err) {
          toast('放不出来：' + ((err && err.name) || '未知原因'));
        });
      }
      renderMusic();
    }).catch(function (e) {
      toast('播放出错：' + ((e && e.message) || ''));
    });
  }

  function toggleMusic() {
    if (!db.settings) { db.settings = {}; }
    var on = !db.settings.music;
    db.settings.music = on;
    saveNow();
    if (on) {
      unlockAudio();
      if (!(db.music || []).length) {
        toast('还没加音乐，先点下面「添加音乐」');
      } else {
        playForPage(view, true);
        toast('音乐开');
      }
    } else {
      stopBgm();
      toast('音乐关');
    }
    renderMusic();
  }

  /* ---------------- 课程库 ---------------- */

  function findCourse(id) {
    var list = db.courses || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { return list[i]; }
    }
    return null;
  }

  // 从干员卡点开：选一门课挂到当前状态
  function openCoursePicker() {
    var courses = (db.courses || []).slice().sort(function (a, b) {
      return (b.used || 0) - (a.used || 0);
    });
    var last = db.events.length ? db.events[db.events.length - 1] : null;
    var rows = '';
    if (last && last.title) {
      rows += '<div class="row tap" data-courseclear="1">' +
                '<span class="row-main"><b>清除当前标题</b><em>' + esc(last.title) + '</em></span>' +
              '</div>';
    }
    for (var i = 0; i < courses.length && i < 40; i++) {
      var on = (last && last.title === courses[i].name) ? ' style="color:#E8FF3E"' : '';
      rows += '<div class="row tap" data-course="' + esc(courses[i].id) + '">' +
                '<span class="row-main"><b' + on + '>' + esc(courses[i].name) + '</b>' +
                '<em>' + (courses[i].used ? '上次 ' + C.fmtDate(courses[i].used) : '还没用过') + '</em></span>' +
              '</div>';
    }
    if (!rows) {
      rows = '<div class="empty">课程库是空的<br>去「课程库」先加几门</div>';
    }
    courseSheet = { mode: 'pick', oldId: '' };
    var el = $('sheet');
    el.innerHTML =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<div class="grip"></div>' +
        '<h3>挂一门课</h3>' +
        '<div class="list">' + rows + '</div>' +
        '<div class="sheet-actions">' +
          '<button class="btn" data-close="1">关闭</button>' +
        '</div>' +
      '</div>';
    el.className = 'sheet';
    void el.offsetHeight;
    el.className = 'sheet open';
    el.onclick = function (e) {
      var t = e.target;
      if (!t || !t.closest) { return; }
      if (t.getAttribute && t.getAttribute('data-close')) { closeCourseSheet(); return; }
      var cc = t.closest('[data-course]');
      if (cc) { attachCourse(cc.getAttribute('data-course')); closeCourseSheet(); return; }
      var cl = t.closest('[data-courseclear]');
      if (cl) {
        if (db.events.length) {
          db.events[db.events.length - 1].title = '';
          saveNow();
          renderAll();
        }
        closeCourseSheet();
      }
    };
  }

  function renderCourses() {
    var q = ($('courseSearch') && $('courseSearch').value || '').trim().toLowerCase();
    var list = db.courses || [];
    var h = '';
    var shown = 0;
    for (var i = 0; i < list.length; i++) {
      var c = list[i];
      if (q && c.name.toLowerCase().indexOf(q) < 0) { continue; }
      shown++;
      var n = 0;
      for (var j = 0; j < db.events.length; j++) {
        if (db.events[j].title === c.name) { n++; }
      }
      h += '<div class="row tap" data-courserow="' + esc(c.id) + '">' +
             '<span class="idx">' + (shown < 10 ? '0' + shown : shown) + '</span>' +
             '<span class="row-main"><b>' + esc(c.name) + '</b>' +
             '<em>' + (c.used ? '上次 ' + C.fmtDate(c.used) : '还没用过') +
             (n ? ' │ 挂了 ' + n + ' 次' : '') + '</em></span>' +
             '<span class="row-time">›</span></div>';
    }
    if (!shown) {
      h = '<div class="empty">' + (q ? '没搜到' : '还没有课程，先加几门') + '</div>';
    }
    $('courseList').innerHTML = h;
  }

  function attachCourse(id) {
    var c = findCourse(id);
    if (!c || !db.events.length) { return; }
    var last = db.events[db.events.length - 1];
    if (last.title === c.name) {
      last.title = '';
      toast('已取消');
    } else {
      last.title = c.name;
      c.used = Date.now();
      toast('挂上了：' + c.name);
    }
    saveNow();
    renderAll();
  }

  function openCourseSheet(c) {
    var isNew = !c;
    var cur = c || { id: '', name: '' };
    courseSheet = { mode: isNew ? 'new' : 'edit', oldId: cur.id };

    var html =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<div class="grip"></div>' +
        '<h3>' + (isNew ? '新增课程' : '编辑课程') + '</h3>' +
        '<div class="label">名字</div>' +
        '<input id="courseName" type="text" maxlength="60" placeholder="例如：线代 第3讲" value="' + esc(cur.name) + '">' +
        '<div class="sheet-actions">' +
          (isNew ? '' : '<button class="btn danger" id="courseDel">删除</button>') +
          '<button class="btn" data-close="1">取消</button>' +
          '<button class="btn primary" id="courseSave">保存</button>' +
        '</div>' +
        (isNew ? '' : '<p class="hint tiny">删除只影响课程库，已经记在时间轴上的标题不会变。</p>') +
      '</div>';

    var el = $('sheet');
    el.innerHTML = html;
    el.className = 'sheet';
    void el.offsetHeight;
    el.className = 'sheet open';
    bindCourseSheet();
  }

  function openBulkSheet() {
    courseSheet = { mode: 'bulk', oldId: '' };
    var html =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<div class="grip"></div>' +
        '<h3>批量添加课程</h3>' +
        '<p class="hint" style="margin:0 0 8px">一行一个。可以直接从电脑上复制文件名，通过 QQ 发到 iPad 再粘进来。<br>重复的会自动跳过，最多 200 条。</p>' +
        '<textarea id="bulkText" rows="8" placeholder="线代 第1讲&#10;线代 第2讲&#10;概率论 第3章"></textarea>' +
        '<div class="sheet-actions">' +
          '<button class="btn" data-close="1">取消</button>' +
          '<button class="btn primary" id="bulkGo">导入</button>' +
        '</div>' +
      '</div>';
    var el = $('sheet');
    el.innerHTML = html;
    el.className = 'sheet';
    void el.offsetHeight;
    el.className = 'sheet open';
    bindCourseSheet();
  }

  function closeCourseSheet() {
    var el = $('sheet');
    el.className = 'sheet';
    courseSheet = null;
    setTimeout(function () { if (!courseSheet) { el.innerHTML = ''; } }, 260);
  }

  function saveCourse() {
    if (!courseSheet) { return; }
    var name = ($('courseName').value || '').replace(/\s+/g, ' ').trim().slice(0, 60);
    if (!name) { toast('给它起个名字'); return; }
    if (courseSheet.mode === 'new') {
      db.courses.push({ id: 'k' + Date.now().toString(36).slice(-5), name: name, created: Date.now(), used: 0 });
    } else {
      for (var i = 0; i < db.courses.length; i++) {
        if (db.courses[i].id === courseSheet.oldId) { db.courses[i].name = name; }
      }
    }
    saveNow();
    closeCourseSheet();
    renderAll();
    toast('已保存');
  }

  function deleteCourse() {
    if (!courseSheet) { return; }
    var id = courseSheet.oldId;
    if (!window.confirm('从课程库里删掉这一门？')) { return; }
    db.courses = db.courses.filter(function (c) { return c.id !== id; });
    saveNow();
    closeCourseSheet();
    renderAll();
    toast('已删除');
  }

  function importBulk() {
    var names = C.parseCourseList($('bulkText').value);
    if (!names.length) { toast('没读到内容'); return; }
    var have = {};
    for (var i = 0; i < db.courses.length; i++) { have[db.courses[i].name] = 1; }
    var added = 0;
    for (var j = 0; j < names.length; j++) {
      if (have[names[j]]) { continue; }
      db.courses.push({
        id: 'k' + Date.now().toString(36).slice(-5) + j,
        name: names[j],
        created: Date.now(),
        used: 0
      });
      have[names[j]] = 1;
      added++;
    }
    saveNow();
    closeCourseSheet();
    renderAll();
    toast(added ? ('加了 ' + added + ' 门课') : '都已经有了');
  }

  function bindCourseSheet() {
    var el = $('sheet');
    el.onclick = function (e) {
      var t = e.target;
      if (!t || !t.closest) { return; }
      if (t.getAttribute && t.getAttribute('data-close')) { closeCourseSheet(); return; }
      var b = t.closest('button');
      if (!b) { return; }
      if (b.id === 'courseSave') { saveCourse(); return; }
      if (b.id === 'courseDel') { deleteCourse(); return; }
      if (b.id === 'bulkGo') { importBulk(); return; }
    };
  }

  /* ---------------- 错题本 ---------------- */

  function findMistake(id) {
    var list = db.mistakes || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i].id === id) { return list[i]; }
    }
    return null;
  }

  function dueLabel(m, now) {
    if (!m) { return ''; }
    if (m.state === 'done') { return '已掌握'; }
    var d = m.due || 0;
    if (d <= now) { return '该看了'; }
    var days = Math.ceil((d - now) / C.DAY);
    if (days <= 0) { return '今天'; }
    if (days === 1) { return '明天'; }
    return days + ' 天后';
  }

  function renderMistakes() {
    var now = Date.now();
    var all = db.mistakes || [];
    var list = C.sortMistakes(all, now);
    var due = 0;
    for (var i = 0; i < all.length; i++) {
      if (C.isDue(all[i], now)) { due++; }
    }
    $('mkSummary').textContent = due ? ('今天要复习 ' + due + ' 道') : '今天没有要复习的';

    var h = '';
    var shown = 0;
    for (var j = 0; j < list.length; j++) {
      var m = list[j];
      if (mkFilter === 'due' && !C.isDue(m, now)) { continue; }
      if (mkFilter === 'done' && m.state !== 'done') { continue; }
      shown++;
      h += '<div class="row tap" data-mk="' + esc(m.id) + '">' +
             '<span class="idx">' + (shown < 10 ? '0' + shown : shown) + '</span>' +
             '<span class="mk-subject">' + esc(m.subject || '未分科') + '</span>' +
             '<span class="row-main"><b>' + esc(m.q) + '</b>' +
             (m.why ? '<em>' + esc(m.why) + '</em>' : '') + '</span>' +
             '<span class="row-time">' + (m.reps ? m.reps + '次 │ ' : '') + dueLabel(m, now) + '</span>' +
           '</div>';
    }
    if (!shown) {
      h = '<div class="empty">' + (mkFilter === 'due' ? '今天没有要复习的' : '这里还是空的') + '</div>';
    }
    $('mkList').innerHTML = h;

    var bs = document.querySelectorAll('#mkFilter button');
    for (var k = 0; k < bs.length; k++) {
      bs[k].className = bs[k].getAttribute('data-mkfilter') === mkFilter ? 'on' : '';
    }
  }

  function openMistakeSheet(m) {
    var isNew = !m;
    var cur = m || { id: '', subject: '', q: '', why: '', reps: 0, due: 0 };
    mkSheet = { mode: isNew ? 'new' : 'edit', oldId: cur.id };

    var subs = {};
    for (var i = 0; i < (db.mistakes || []).length; i++) {
      var s = db.mistakes[i].subject;
      if (s) { subs[s] = 1; }
    }
    var chips = '';
    for (var key in subs) {
      if (!subs.hasOwnProperty(key)) { continue; }
      chips += '<button class="chip small" data-subject="' + esc(key) + '">' + esc(key) + '</button>';
    }

    var info = '';
    if (!isNew) {
      info = '<p class="hint tiny">复习过 ' + (cur.reps || 0) + ' 次 │ 下次 ' + dueLabel(cur, Date.now()) + '</p>';
    }

    var html =
      '<div class="sheet-mask" data-close="1"></div>' +
      '<div class="sheet-panel">' +
        '<div class="grip"></div>' +
        '<h3>' + (isNew ? '记一道错题' : '这道错题') + '</h3>' +
        '<div class="label">题号 / 题目</div>' +
        '<input id="mkQ" type="text" maxlength="80" placeholder="例如：线代 3.2 例5" value="' + esc(cur.q) + '">' +
        '<div class="label">错在哪（可选）</div>' +
        '<input id="mkWhy" type="text" maxlength="80" placeholder="例如：转置符号搞反" value="' + esc(cur.why) + '">' +
        '<div class="label">科目</div>' +
        '<input id="mkSubject" type="text" maxlength="8" placeholder="例如：线代" value="' + esc(cur.subject) + '">' +
        (chips ? '<div class="chips small-chips">' + chips + '</div>' : '') +
        info +
        (isNew ? '' :
          '<div class="review-actions">' +
            '<button class="btn" id="mkAgain">还是不会</button>' +
            '<button class="btn primary" id="mkGood">记住了</button>' +
          '</div>') +
        '<div class="sheet-actions">' +
          (isNew ? '' : '<button class="btn danger" id="mkDel">删除</button>') +
          '<button class="btn" data-close="1">取消</button>' +
          '<button class="btn primary" id="mkSave">保存</button>' +
        '</div>' +
      '</div>';

    var el = $('sheet');
    el.innerHTML = html;
    el.className = 'sheet';
    void el.offsetHeight;
    el.className = 'sheet open';
    bindMkSheet();
  }

  function closeMkSheet() {
    var el = $('sheet');
    el.className = 'sheet';
    mkSheet = null;
    setTimeout(function () { if (!mkSheet) { el.innerHTML = ''; } }, 260);
  }

  function saveMistake() {
    if (!mkSheet) { return; }
    var q = ($('mkQ').value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    if (!q) { toast('至少写个题号'); return; }
    var why = ($('mkWhy').value || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    var subject = ($('mkSubject').value || '').replace(/\s+/g, ' ').trim().slice(0, 8);
    var now = Date.now();

    if (mkSheet.mode === 'new') {
      db.mistakes.push({
        id: 'm' + now.toString(36) + Math.random().toString(36).slice(2, 4),
        subject: subject,
        q: q,
        why: why,
        created: now,
        reps: 0,
        due: now,
        lastAt: 0,
        state: 'open'
      });
    } else {
      var m = findMistake(mkSheet.oldId);
      if (!m) { closeMkSheet(); return; }
      m.q = q;
      m.why = why;
      m.subject = subject;
    }
    saveNow();
    closeMkSheet();
    renderMistakes();
    toast('已保存');
  }

  function deleteMistake() {
    if (!mkSheet) { return; }
    if (!window.confirm('删掉这道错题？')) { return; }
    var id = mkSheet.oldId;
    db.mistakes = db.mistakes.filter(function (m) { return m.id !== id; });
    saveNow();
    closeMkSheet();
    renderMistakes();
    toast('已删除');
  }

  function reviewMistake(good) {
    if (!mkSheet) { return; }
    var m = findMistake(mkSheet.oldId);
    if (!m) { return; }
    var now = Date.now();
    if (good) {
      m.reps = (m.reps || 0) + 1;
      m.lastAt = now;
      if (m.reps >= 8) {
        m.state = 'done';
        m.due = now;
        toast('八次都记住了，收进「已掌握」');
      } else {
        m.due = C.mistakeDueAt(m.reps, now);
        toast('下次 ' + dueLabel(m, now));
      }
    } else {
      m.reps = 0;
      m.lastAt = now;
      m.due = now;
      toast('打回重来，一会儿再看一遍');
    }
    saveNow();
    closeMkSheet();
    renderMistakes();
  }

  function bindMkSheet() {
    var el = $('sheet');
    el.onclick = function (e) {
      var t = e.target;
      if (!t || !t.closest) { return; }
      if (t.getAttribute && t.getAttribute('data-close')) { closeMkSheet(); return; }

      var sj = t.closest('[data-subject]');
      if (sj) { $('mkSubject').value = sj.getAttribute('data-subject'); return; }

      var b = t.closest('button');
      if (!b) { return; }
      if (b.id === 'mkSave') { saveMistake(); return; }
      if (b.id === 'mkDel') { deleteMistake(); return; }
      if (b.id === 'mkGood') { reviewMistake(true); return; }
      if (b.id === 'mkAgain') { reviewMistake(false); return; }
    };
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
             '<em>' + (c.archived ? '已归档 │ ' : '') + n + ' 条记录</em></span>' +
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
      courses: db.courses || [],
      mistakes: db.mistakes || [],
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

  function renderSettings() {
    var json = exportJSON();
    $('exportBox').value = json;
    var first = db.events.length ? db.events[0].t : 0;
    $('statCount').textContent = db.events.length + ' 条';
    $('statFrom').textContent = first ? C.fmtDate(first) : '—';
    $('statSize').textContent = humanSize(json);
    $('verText').textContent = '刻度 ' + APP_VERSION + ' │ 数据只存在这台设备，不上传任何服务器';

    renderCatManager();
    renderCourses();
    renderMusic();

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

    var stt = $('stickerState');
    if (stt) { stt.textContent = stickersOn() ? '开' : '关'; }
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

    var pid = polSheet.oldId;
    if (polSheet.mode === 'new') {
      pid = 'p' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5);
      db.policies.push({
        id: pid,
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
    polSel = pid;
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
    if (polSel === p.id || banned[polSel]) { polSel = ''; }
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
      db.courses = p.courses || [];
      db.mistakes = p.mistakes || [];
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
      if (p.courses && p.courses.length) {
        var haveC = {};
        for (var a1 = 0; a1 < db.courses.length; a1++) { haveC[db.courses[a1].id] = 1; }
        for (var a2 = 0; a2 < p.courses.length; a2++) {
          if (!haveC[p.courses[a2].id]) { db.courses.push(p.courses[a2]); }
        }
      }
      if (p.mistakes && p.mistakes.length) {
        var haveM = {};
        for (var b1 = 0; b1 < db.mistakes.length; b1++) { haveM[db.mistakes[b1].id] = 1; }
        for (var b2 = 0; b2 < p.mistakes.length; b2++) {
          if (!haveM[p.mistakes[b2].id]) { db.mistakes.push(p.mistakes[b2]); }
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
    renderMusic();
    if (view === 'home') { renderHome(); }
    else if (view === 'log') { renderLog(); }
    else if (view === 'policy') { renderPolicies(); }
    else if (view === 'mistake') { renderMistakes(); }
    else if (view === 'course') { renderCourses(); }
    else { renderSettings(); }

    var views = document.querySelectorAll('.view');
    for (var j = 0; j < views.length; j++) {
      views[j].className = 'view' + (views[j].id === 'view-' + view ? ' active' : '');
    }
  }

  function go(v) {
    view = v;
    if (v === 'log') { logDay = C.startOfDay(Date.now()); }
    renderAll();
    playForPage(v);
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

      hit = t.closest('[data-go]');
      if (hit) { go(hit.getAttribute('data-go')); return; }

      hit = t.closest('[data-gap]');
      if (hit) {
        var gap = C.findGap(db.events, Date.now(), 90 * MIN);
        if (!gap) { return; }
        if (hit.getAttribute('data-gap') === 'skip') {
          gapSkipFor = gap.eventId;
          renderHome();
        } else {
          openSheet({ mode: 'new', t: gap.from, cat: 'idle' });
          toast('把时间改成你真正停下的时刻');
        }
        return;
      }

      hit = t.closest('[data-tn]');
      if (hit) { polSel = hit.getAttribute('data-tn'); renderPolicies(); return; }

      hit = t.closest('[data-tnedit]');
      if (hit) {
        var pe = findPolicy(hit.getAttribute('data-tnedit'));
        if (pe) { openPolicySheet(pe); }
        return;
      }

      hit = t.closest('[data-tnoff]');
      if (hit) {
        var pf = findPolicy(hit.getAttribute('data-tnoff'));
        if (pf) {
          pf.state = pf.state === 'off' ? 'active' : 'off';
          saveNow();
          renderPolicies();
          toast(pf.state === 'off' ? '已熄灭，子国策一起变灰' : '已点亮');
        }
        return;
      }

      hit = t.closest('[data-tndone]');
      if (hit) { toggleCheck(hit.getAttribute('data-tndone')); return; }

      hit = t.closest('[data-check]');
      if (hit) { toggleCheck(hit.getAttribute('data-check')); return; }

      hit = t.closest('[data-pol]');
      if (hit) {
        var pol = findPolicy(hit.getAttribute('data-pol'));
        if (pol) { openPolicySheet(pol); }
        return;
      }

      hit = t.closest('[data-course]');
      if (hit) { attachCourse(hit.getAttribute('data-course')); return; }

      hit = t.closest('[data-music]');
      if (hit) { openMusicSheet(hit.getAttribute('data-music')); return; }

      hit = t.closest('[data-sticker-toggle]');
      if (hit) { setStickers(!stickersOn()); return; }


      if (t.closest('#opCard')) { openCoursePicker(); return; }

      hit = t.closest('[data-polview]');
      if (hit) {
        polView = hit.getAttribute('data-polview');
        renderPolicies();
        return;
      }

      hit = t.closest('[data-courserow]');
      if (hit) {
        var kc = findCourse(hit.getAttribute('data-courserow'));
        if (kc) { openCourseSheet(kc); }
        return;
      }

      hit = t.closest('[data-mkfilter]');
      if (hit) {
        mkFilter = hit.getAttribute('data-mkfilter');
        renderMistakes();
        return;
      }

      hit = t.closest('[data-mk]');
      if (hit) {
        var mm = findMistake(hit.getAttribute('data-mk'));
        if (mm) { openMistakeSheet(mm); }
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
        case 'musicAdd': {
          var mf = $('musicFile');
          if (mf) { mf.click(); }
          break;
        }
        case 'bgmBtn': toggleMusic(); break;
        case 'catAdd': openCatSheet(null); break;
        case 'courseAdd': openCourseSheet(null); break;
        case 'courseBulk': openBulkSheet(); break;
        case 'mkAdd': openMistakeSheet(null); break;
        case 'copyExport': copyExport(); break;
        case 'shareExport': shareExport(); break;
        case 'clearAll': clearAll(); break;
        case 'importPaste': importText($('importBox').value, 'merge'); break;
        case 'importReplacePaste': importText($('importBox').value, 'replace'); break;
      }
    });

    var cs = $('courseSearch');
    if (cs) { cs.addEventListener('input', renderCourses); }

    var mfl = $('musicFile');
    if (mfl) {
      mfl.addEventListener('change', function (e) {
        addMusicFiles(e.target.files);
        e.target.value = '';
      });
    }

    // 第一次触摸：解锁 audio，有机会就起播（iOS 要求先有手势）
    document.addEventListener('touchstart', function () {
      unlockAudio();
      if (musicStarted) { return; }
      musicStarted = true;
      if (musicOn()) { setTimeout(function () { playForPage(view); }, 60); }
    }, { passive: true });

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
        if (view === 'home') { renderHome(); }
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

  /* ---------------- 背景视差 ---------------- */

  function initParallax() {
    var far = $('bgFar');
    var near = $('bgNear');
    if (!far || !near) { return; }

    var gx = 0, gy = 0;      // 陀螺仪
    var dy = 0;              // 手指拖动
    var sc = 0;              // 滚动
    var cx = 0, cy = 0;      // 当前（缓动后）
    var raf = 0;
    var gyroOn = false;

    function clamp(v, m) { return v < -m ? -m : (v > m ? m : v); }
    function targetX() { return clamp(gx + dy, 46); }
    function targetY() { return clamp(gy + sc, 34); }

    function paint() {
      far.style.transform = 'translate3d(' + (cx * 0.6).toFixed(1) + 'px,' + (cy * 0.6).toFixed(1) + 'px,0)';
      near.style.transform = 'translate3d(' + (cx * 1.5).toFixed(1) + 'px,' + (cy * 1.5).toFixed(1) + 'px,0)';
    }

    function loop() {
      raf = 0;
      var tx = targetX();
      var ty = targetY();
      cx += (tx - cx) * 0.18;
      cy += (ty - cy) * 0.18;
      paint();
      if (Math.abs(tx - cx) > 0.2 || Math.abs(ty - cy) > 0.2) {
        raf = requestAnimationFrame(loop);
      }
    }
    function kick() {
      if (!raf) { raf = requestAnimationFrame(loop); }
    }

    /* iOS 12.2 起：必须由用户手势申请陀螺仪权限，否则 deviceorientation 永远不来 */
    function startGyro() {
      if (gyroOn) { return; }
      gyroOn = true;
      var base = null;
      window.addEventListener('deviceorientation', function (e) {
        if (e.beta == null || e.gamma == null) { return; }
        if (!base) { base = { b: e.beta, g: e.gamma }; return; }
        gx = clamp((e.gamma - base.g) * 2.0, 46);
        gy = clamp((e.beta - base.b) * 1.2, 34);
        kick();
      }, false);
    }

    function askMotion() {
      if (typeof DeviceOrientationEvent !== 'undefined' &&
          typeof DeviceOrientationEvent.requestPermission === 'function') {
        DeviceOrientationEvent.requestPermission().then(function (r) {
          if (r === 'granted') {
            startGyro();
          } else {
            toast('没拿到陀螺仪权限，去 设置 → Safari → 动作与方向访问');
          }
        }).catch(function () {
          toast('没拿到陀螺仪权限，去 设置 → Safari → 动作与方向访问');
        });
      } else {
        startGyro();
      }
    }

    // 第一次触摸时申请（必须在手势里）
    document.addEventListener('touchstart', function () {
      askMotion();
    }, { passive: true });

    // 滚动
    document.addEventListener('scroll', function (e) {
      var t = e.target;
      if (!t || !t.className) { return; }
      if (String(t.className).indexOf('view') < 0) { return; }
      sc = clamp((t.scrollTop || 0) * 0.16, 34);
      kick();
    }, true);

    // 拖动
    var sx0 = 0, dragging = false;
    document.addEventListener('touchstart', function (e) {
      if (e.touches.length !== 1) { return; }
      dragging = true;
      sx0 = e.touches[0].clientX;
    }, { passive: true });

    document.addEventListener('touchmove', function (e) {
      if (!dragging || e.touches.length !== 1) { return; }
      dy = clamp((e.touches[0].clientX - sx0) * 0.35, 20);
      kick();
    }, { passive: true });

    function reset() {
      if (!dragging) { return; }
      dragging = false;
      dy = 0;
      kick();
    }
    document.addEventListener('touchend', reset, { passive: true });
    document.addEventListener('touchcancel', reset, { passive: true });
  }

  /* ---------------- 启动 ---------------- */

  function init() {
    db = load();
    sortInPlace();

    // 兼容旧数据
    if (!db.cats || !db.cats.length) { db.cats = DEFAULT_CATS.slice(); }
    if (!db.policies) { db.policies = []; }
    if (!db.checks) { db.checks = {}; }
    if (!db.courses) { db.courses = []; }
    if (!db.mistakes) { db.mistakes = []; }
    if (!db.music) { db.music = []; }
    if (!db.settings) { db.settings = {}; }
    migrateCats();

    var mb = $('mascot');
    if (mb) { mb.innerHTML = ''; }
    applyChrome();
    pickSticker();

    bind();
    renderAll();
    initParallax();
    setTimeout(pruneMusic, 1800);

    tickTimer = setInterval(function () {
      if (document.hidden) { return; }
      if (sheet) { return; }
      tickDial();
    }, 1000);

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
