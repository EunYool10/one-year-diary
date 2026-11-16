(() => {
  const CHECK_EVERY_MS = 30 * 60_000;
  let baseline = '';
  let checking = false;

  function offerUpdate() {
    if (document.getElementById('app-update-notice')) return;
    const notice = document.createElement('aside');
    notice.id = 'app-update-notice';
    notice.setAttribute('role', 'status');
    notice.style.cssText = 'position:fixed;z-index:2147483647;inset:auto 16px 16px;margin:auto;max-width:560px;padding:14px 16px;border:1px solid #9aac9d;border-radius:14px;background:#fbfaf6;color:#2f3a35;box-shadow:0 12px 40px #0003;display:flex;align-items:center;gap:12px;font:14px/1.5 system-ui,sans-serif';
    const text = document.createElement('span');
    text.textContent = '새 버전이 준비됐어요.';
    text.style.flex = '1';
    const update = document.createElement('button');
    update.type = 'button';
    update.textContent = '지금 업데이트';
    update.addEventListener('click', () => window.location.reload());
    const later = document.createElement('button');
    later.type = 'button';
    later.textContent = '나중에';
    later.className = 'secondary';
    later.addEventListener('click', () => notice.remove());
    notice.append(text, update, later);
    document.body.append(notice);
  }

  async function check() {
    if (checking || document.visibilityState === 'hidden') return;
    checking = true;
    try {
      const url = new URL(window.location.href);
      url.searchParams.set('__app_update_check', String(Date.now()));
      const response = await fetch(url, { cache: 'no-store', headers: { Accept: 'text/html' } });
      if (!response.ok) return;
      const html = await response.text();
      if (!baseline) baseline = html;
      else if (html !== baseline) offerUpdate();
    } catch {
      // Updates are checked again after the next network or foreground event.
    } finally {
      checking = false;
    }
  }

  void check();
  window.setInterval(() => void check(), CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void check();
  });
})();
