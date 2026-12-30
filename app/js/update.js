'use strict';
/* 更新：アドレスは1つで、新しい版を公開すると、次に開いたときに裏で受け取り、自動で切り替わる。
   ほかのファイルが読み込めなくても動くように、いちばん最初に読み込む */
if ('serviceWorker' in navigator && window.isSecureContext) {
  let first = !navigator.serviceWorker.controller; // 初めて開いたときは、切り替えがいらない
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (first) { first = false; return; }
    const reload = () => {
      let working = false; // 撮影・送信・入力の途中では切り替えない
      try { working = S.busy || S.syncing || S.organize || S.mode === 'still' || S.sheets.length > 0 || S.saving.size > 0; } catch (e) { /* 起動に失敗しているときは、すぐ切り替える */ }
      if (working) setTimeout(reload, 2000); else location.reload();
    };
    reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' }).then(reg => {
    document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
  }).catch(() => {});
}
