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

  var DEFAULT_CATS = [
    { id: 'study', name: '学习/工作', color: '#3b82f6' },
    { id: 'video', name: '视频', color: '#f97316' },
    { id: 'game', name: '游戏', color: '#8b5cf6' },
    { id: 'social', name: '社交', color: '#14b8a6' },
    { id: 'life', name: '生活杂事', color: '#94a3b8' },
    { id: 'idle', name: '睡觉/离开', color: '#475569' }
  ];

  var db = null;
  var view = 'today';
  var logDay = C.startOfDay(Date.now());
  var sheet = null;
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
    return { v: 1, cats: DEFAULT_CATS.slice(), events: [], created: Date.now() };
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

  /* ---------------- 渲染：记录 ---------------- */

  function renderLog() {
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
      created: db.created,
      exported: Date.now()
    });
  }

  function renderData() {
    var json = exportJSON();
    $('exportBox').value = json;
    var first = db.events.length ? db.events[0].t : 0;
    $('statCount').textContent = db.events.length + ' 条';
    $('statFrom').textContent = first ? C.fmtDate(first) : '—';
    $('statSize').textContent = humanSize(json);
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
      toast('合并完成，新增 ' + added + ' 条');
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
    else { renderData(); }
    var tabs = document.querySelectorAll('.tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].className = 'tab' + (tabs[i].getAttribute('data-view') === view ? ' on' : '');
    }
    var views = document.querySelectorAll('.view');
    for (var j = 0; j < views.length; j++) {
      views[j].className = 'view' + (views[j].id === 'view-' + view ? ' active' : '');
    }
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
    window.getSelection().removeAllRanges();
  }

  function shareExport() {
    if (navigator.share) {
      navigator.share({ title: '刻度备份', text: exportJSON() }).catch(function () {});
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
