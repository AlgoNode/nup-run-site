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
// Approved installer digests, read live from the installer registry on a public node, compared with the file served.
const install = document.getElementById('install');
const { algod, registry, site } = install.dataset;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const json = async (url) => { const r = await fetch(url, { cache: 'no-store' }); if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); };
const approvals = {};
const approved = (file) => (approvals[file] ??= Promise.all([
  json(`${algod}/v2/applications/${registry}/box?name=str:${file}`),
  fetch(`${site}/${file}`, { cache: 'no-store' }).then((r) => r.ok ? r.arrayBuffer() : Promise.reject(new Error(`HTTP ${r.status}`)))
    .then((b) => crypto.subtle.digest('SHA-256', b)).then(hex),
]).then(([box, served]) => {
  const digest = atob(box.value);
  if (!/^[0-9a-f]{64}$/.test(digest)) throw new Error('no approved digest');
  return { digest, round: box.round, served };
}));
if (/^[0-9]+$/.test(registry || '')) {
  for (const el of document.querySelectorAll('.approved[data-file]')) {
    el.hidden = false;
    const state = el.querySelector('.state');
    approved(el.dataset.file).then(({ digest, round, served }) => {
      el.querySelector('.hash').textContent = digest;
      const ok = served === digest;
      state.className = `state ${ok ? 'ok' : 'bad'}`;
      state.textContent = ok ? `round ${round}, matches the file nup.run serves` : `round ${round}, DIFFERS from the file nup.run serves (${served.slice(0, 12)}…): do not run the quick install`;
    }, (e) => { state.className = 'state bad'; state.textContent = `could not read it from ${new URL(algod).host}: ${e.message}`; });
  }
}
