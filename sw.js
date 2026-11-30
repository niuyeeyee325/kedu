/* 刻度 · sw.js
 * 策略：network-first（3 秒超时回退缓存）
 * 这样以后更新，只要联网打开一次就是最新，不会再被旧缓存卡住。
 * 每次发版只需把 CACHE 的版本号加一。
 */
var CACHE = 'kedu-v28';

var ASSETS = [
  './',
  './index.html',
  './style.css',
  './core.js',
  './app.js',
  './manifest.webmanifest',
  './icon-180.png',
  './bg.jpg',
  './icon-192.png'
];

self.addEventListener('install', function (e) {
  e.waitUntil(
    caches.open(CACHE).then(function (c) {
      // 逐个加，缺一个不影响其它
      return Promise.all(ASSETS.map(function (u) {
        return c.add(u).catch(function () { return null; });
      }));
    }).then(function () {
      return self.skipWaiting();
    })
  );
});

self.addEventListener('activate', function (e) {
  e.waitUntil(
    caches.keys().then(function (keys) {
      return Promise.all(keys.map(function (k) {
        // 只清自己的版本缓存；kedu-music 存的是用户本地音乐，绝不能删
        if (k === CACHE || k === 'kedu-music') { return null; }
        if (k.indexOf('kedu-') === 0) { return caches.delete(k); }
        return null;
      }));
    }).then(function () {
      return self.clients.claim();
    })
  );
});

function timeout(ms) {
  return new Promise(function (resolve, reject) {
    setTimeout(function () { reject(new Error('timeout')); }, ms);
  });
}

self.addEventListener('fetch', function (e) {
  var req = e.request;
  if (req.method !== 'GET') { return; }

  e.respondWith(
    Promise.race([fetch(req), timeout(3000)]).then(function (res) {
      if (res && res.ok) {
        var copy = res.clone();
        caches.open(CACHE).then(function (c) { c.put(req, copy); });
      }
      return res;
    }).catch(function () {
      return caches.match(req).then(function (hit) {
        if (hit) { return hit; }
        if (req.mode === 'navigate') {
          return caches.match('./index.html', { ignoreSearch: true });
        }
        return new Response('', { status: 504, statusText: 'offline' });
      });
    })
  );
});
