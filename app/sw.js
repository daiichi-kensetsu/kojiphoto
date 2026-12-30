/* 電波がなくても開けるように、アプリのファイルを端末に入れておくサービスワーカー */
importScripts('js/version.js');
const PREFIX = 'kojiphoto-app-', CACHE = PREFIX + APP_VERSION;
const FILES = [
  './',
  './index.html',
  './style.css',
  './manifest.json',
  './icon.svg',
  './icon-192.png',
  './icon-512.png',
  './js/version.js',
  './js/update.js',
  './js/base.js',
  './js/ui.js',
  './js/project.js',
  './js/board.js',
  './js/camera.js',
  './js/photos.js',
  './js/viewer.js',
  './js/organize.js',
  './js/album.js',
  './js/export.js',
  './js/drive.js',
  './js/share.js',
  './js/move.js',
  './js/settings.js',
  './js/main.js',
];

// 新しい版のファイルをすべて受け取れたときだけ切り替える。1つでも失敗したら、今の版のまま使い続ける
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});

// 前の版のファイルを片付ける（v011までの、版ごとのフォルダのものには触れない）
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// 同じサイトのファイルだけを端末から返す（ドライブとの通信はそのまま通す）
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(caches.open(CACHE).then(c => c.match(req, { ignoreSearch: true })).then(hit => hit || fetch(req)));
});
