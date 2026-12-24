/* 工事写真 v009 — オフラインで動かすためのサービスワーカー */
const CACHE = 'kojiphoto-v009';
const FILES = ['./', './index.html', './style.css', './app.js', './manifest.json', './icon.svg', './icon-192.png', './icon-512.png'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

// 他の版（v007など）のキャッシュは消さない（版ごとにフォルダが分かれ、同じドメインで共存するため）
self.addEventListener('activate', e => {
  e.waitUntil(self.clients.claim());
});

// 同じサイトのファイルだけをキャッシュから返す（バックアップ先のGoogleへの通信はそのまま通す）
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  e.respondWith(
    caches.match(req, { ignoreSearch: true }).then(hit => hit || fetch(req).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match('./index.html')))
  );
});
