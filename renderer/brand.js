(() => {
  const button = document.getElementById('theme-toggle');
  function apply(theme) {
    document.documentElement.dataset.theme = theme;
    button.textContent = theme === 'dark' ? 'Light' : 'Dark';
    button.setAttribute('aria-label', `Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`);
  }
  window.cue.settingsGet().then(settings => apply(settings.theme === 'dark' ? 'dark' : 'light')).catch(() => apply('light'));
  button.onclick = async () => {
    const before = document.documentElement.dataset.theme;
    apply(before === 'dark' ? 'light' : 'dark'); button.disabled = true;
    try { await window.cue.settingsSet({ theme: document.documentElement.dataset.theme }); }
    catch { apply(before); button.title = 'Theme could not be saved. Try again.'; }
    finally { button.disabled = false; }
  };
  // Give existing icon-only controls and inputs explicit accessible names.
  document.querySelectorAll('button[title]').forEach(el => { if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', el.title); });
  document.querySelectorAll('.s-field input').forEach(el => { if (!el.getAttribute('aria-label')) el.setAttribute('aria-label', el.closest('.s-field').querySelector('span')?.textContent || el.id); });
  document.getElementById('input').setAttribute('aria-label', 'Ask the meeting assistant');
})();
