// Applied before first paint to avoid a light/dark flash.
// Preference: localStorage "openkanban-theme" (light | dark), otherwise the OS setting.
(function () {
  try {
    var stored = localStorage.getItem('openkanban-theme');
    var dark = stored ? stored === 'dark' : window.matchMedia('(prefers-color-scheme: dark)').matches;
    var el = document.documentElement;
    el.classList.toggle('dark', dark);
    el.style.colorScheme = dark ? 'dark' : 'light';
  } catch (err) {
    /* ignore storage access errors */
  }
})();
