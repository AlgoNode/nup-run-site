// Tabs (arrow keys move between them) and copy buttons.
const tabs = [...document.querySelectorAll('[role="tab"]')];
function select(tab) {
  for (const t of tabs) {
    const on = t === tab;
    t.setAttribute('aria-selected', String(on));
    t.tabIndex = on ? 0 : -1;
    document.getElementById(t.getAttribute('aria-controls')).hidden = !on;
  }
  tab.focus();
}
tabs.forEach((tab, i) => {
  tab.addEventListener('click', () => select(tab));
  tab.addEventListener('keydown', (e) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (step) select(tabs[(i + step + tabs.length) % tabs.length]);
  });
});
const ua = navigator.userAgent;
if (/Windows/.test(ua)) select(document.getElementById('t-windows'));
else if (/Mac OS X|Macintosh/.test(ua)) select(document.getElementById('t-macos'));
if (document.activeElement && document.activeElement.getAttribute('role') === 'tab') document.activeElement.blur();
for (const btn of document.querySelectorAll('.copy')) {
  btn.addEventListener('click', async () => {
    await navigator.clipboard.writeText(btn.previousElementSibling.textContent);
    btn.textContent = 'Copied';
    setTimeout(() => { btn.textContent = 'Copy'; }, 1500);
  });
}
