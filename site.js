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
// What the verified commands run, read live from the public algod RPC only (no other endpoint): the gate's
// install.sh / install.ps1 boxes, and the installer registry's approved digests for the registry check.
const install = document.getElementById('install');
const { algod, gate, registry } = install.dataset;
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const reads = {};
const box = (app, name) => (reads[`${app}/${name}`] ??= fetch(`${algod}/v2/applications/${app}/box?name=str:${name}`, { cache: 'no-store' })
  .then(async (r) => {
    if (r.status === 404) return null;
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const b = await r.json();
    return { bytes: Uint8Array.from(atob(b.value), (c) => c.charCodeAt(0)), round: b.round };
  }));
const failed = (state) => (e) => { state.className = 'state bad'; state.textContent = `could not read it from ${new URL(algod).host}: ${e.message}`; };
if (/^[0-9]+$/.test(gate || '')) {
  for (const el of document.querySelectorAll('.onchain[data-box]')) {
    el.hidden = false;
    const state = el.querySelector('.state');
    box(gate, el.dataset.box).then(async (b) => {
      if (!b) { state.className = 'state bad'; state.textContent = 'not set yet: the verified command runs nothing until the admins vote the scripts in'; return; }
      el.querySelector('.hash').textContent = `sha256 ${hex(await crypto.subtle.digest('SHA-256', b.bytes))}`;
      // goal prints str: (and the command runs it) only for one line of printable ASCII.
      const printable = b.bytes.every((c) => c >= 0x20 && c < 0x7f);
      el.querySelector('.script').textContent = new TextDecoder().decode(b.bytes);
      state.className = `state ${printable ? 'ok' : 'bad'}`;
      state.textContent = printable ? `round ${b.round}, ${b.bytes.length} bytes` : `round ${b.round}: not printable, goal shows it as b64: and the command runs nothing`;
    }, failed(state));
  }
}
if (/^[0-9]+$/.test(registry || '')) {
  for (const el of document.querySelectorAll('.approved[data-file]')) {
    el.hidden = false;
    const state = el.querySelector('.state');
    box(registry, el.dataset.file).then((b) => {
      const digest = b && new TextDecoder().decode(b.bytes);
      if (!digest || !/^[0-9a-f]{64}$/.test(digest)) throw new Error('no approved digest');
      el.querySelector('.hash').textContent = digest;
      state.className = 'state ok';
      state.textContent = `round ${b.round}; the registry check compares it with the file it downloads`;
    }, failed(state));
  }
}
