// 화면이 그려지기 전에 이 기기에 저장된 화면 설정(테마, 글자 크기, 움직임)을 적용합니다.
(function () {
  var settings = {};
  try { settings = JSON.parse(localStorage.getItem('oyd:settings') || '{}') || {}; } catch (e) { settings = {}; }
  var root = document.documentElement;
  var prefersDark = window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches;
  var reduce = window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches;
  var theme = settings.theme === 'dark' || (settings.theme !== 'light' && prefersDark) ? 'dark' : 'light';
  root.setAttribute('data-theme', theme);
  root.setAttribute('data-font', /^(s|m|l|xl)$/.test(settings.font) ? settings.font : 'm');
  root.setAttribute('data-motion', settings.motion === 'off' || (settings.motion !== 'on' && reduce) ? 'off' : 'on');
  var meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#1b1915' : '#f5f0e6');
})();
