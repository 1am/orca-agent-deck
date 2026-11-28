// Measures the Pane inspector's list labels in headless Chrome, in the real list (0.3.12).
// The native list draws an optgroup label in bold and cuts it at its right edge with no sign, so a
// DOM assertion cannot see a cut; this asks the browser for the width of every label as the list
// draws it (canvas, the list's own font, bold) and for the room the list has for it (its inner width
// less the left inset of a row, measured once in headless Chrome: 7 px, and 1 px at the right).
// usage: node scripts/pi-label-fit.mjs <sdPlugin dir> [--out <png>] [--panes <json>]
//   prints JSON: { clientWidth, room, font, labels: [{ label, width, fits }] }
// Exit code 1 when a label is wider than the room.
/* global process, console */
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const args = process.argv.slice(2);
const src = resolve(args[0]);
const flag = (name) => {
  const i = args.indexOf(`--${name}`);
  return i > 0 ? args[i + 1] : undefined;
};
const out = flag('out');
const panes = flag('panes')
  ? JSON.parse(flag('panes'))
  : [
      ['t:1', 'working', 'claude', 'cli', 'fix footer width', 'orca-agent-deck', 'local'],
      ['t:2', 'needs_input', 'codex', 'cli', 'account fix', 'stablyai-orca', 'local'],
      ['t:3', 'done', 'claude', 'agent', 'review', 'orca-agent-deck', 'local'],
      ['t:4', 'idle', 'shell', 'zsh', 'zsh', 'dotfiles', 'remote-host'],
      ['t:5', 'working', 'grok', 'agent', 'draft issue', 'stablyai-orca', 'local'],
      ['t:6', 'exited', 'claude', 'cli', 'old build', 'tools', 'local'],
    ].map(([paneKey, state, agent, tab, title, repo, host], i) => ({
      paneKey,
      state,
      agent,
      tab,
      title,
      repo,
      host,
      branch: i % 2 ? 'main' : 'wip/20261128-agent-deck-v034',
      onKey: i < 3 ? `1-${i + 1}` : undefined,
    }));
const chrome = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const dir = join(tmpdir(), 'agent-deck-pi-label-fit');
mkdirSync(dir, { recursive: true });
copyFileSync(join(src, 'ui', 'pane.html'), join(dir, 'pane.html'));
const payload = {
  type: 'state',
  panes,
  config: { mode: 'pinned', paneKey: 't:2', autofill: true },
};
writeFileSync(
  join(dir, 'pi.js'),
  `window.connectPi = (replyType, onReply) => {
     try { onReply(${JSON.stringify(payload)}); } catch (e) { window.__err = (e && e.stack) || String(e); }
     const send = () => {};
     send.setSettings = () => {};
     return send;
   };`,
);
writeFileSync(
  join(dir, 'wrap.html'),
  `<!doctype html><html><head><meta charset="utf-8"><style>
     html,body{margin:0;background:#ff00ff}iframe{display:block;border:0;width:260px;height:600px}
     </style></head><body><iframe id="f" src="pane.html"></iframe>
     <script>
     const f = document.getElementById('f');
     f.onload = () => setTimeout(() => {
       const w = f.contentWindow, d = f.contentDocument;
       let sel;
       try { sel = d.getElementById('pane'); } catch (e) { document.title = 'M ' + JSON.stringify({ error: String(e) }); return; }
       if (!sel) { document.title = 'M ' + JSON.stringify({ error: 'no list', html: d.body.innerHTML.slice(0, 300) }); return; }
       const cs = w.getComputedStyle(sel);
       const ctx = d.createElement('canvas').getContext('2d');
       ctx.font = 'bold ' + cs.fontSize + ' ' + cs.fontFamily;
       const room = sel.clientWidth - 7 - 1;
       const labels = [...sel.querySelectorAll('optgroup')].map((g) => ({
         label: g.label, width: ctx.measureText(g.label).width, fits: ctx.measureText(g.label).width <= room,
       }));
       document.title = 'M ' + JSON.stringify({ err: w.__err, clientWidth: sel.clientWidth, room, font: ctx.font, labels });
       const h = d.documentElement.scrollHeight;
       f.style.height = h + 'px';
       window.__h = h;
     }, 300);
     </script></body></html>`,
);
const base = [
  '--headless=new',
  '--disable-gpu',
  '--hide-scrollbars',
  '--allow-file-access-from-files',
  `--user-data-dir=${join(dir, 'prof')}`,
];
const res = spawnSync(
  chrome,
  [
    ...base,
    '--window-size=600,700',
    '--dump-dom',
    '--virtual-time-budget=3000',
    `file://${join(dir, 'wrap.html')}`,
  ],
  { encoding: 'utf8', timeout: 60000 },
);
const m = /<title>M (.*)<\/title>/.exec(res.stdout ?? '');
if (!m) {
  console.error((res.stderr ?? '').slice(-500) || (res.stdout ?? '').slice(0, 300));
  process.exit(2);
}
const r = JSON.parse(
  m[1]
    .replaceAll('&quot;', '"')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&'),
);
if (out) {
  const shot = spawnSync(
    chrome,
    [
      ...base,
      '--force-device-scale-factor=3',
      `--window-size=274,${r.labels.length * 20 + 120}`,
      '--screenshot=' + resolve(out),
      '--virtual-time-budget=3000',
      `file://${join(dir, 'wrap.html')}`,
    ],
    { encoding: 'utf8', timeout: 60000 },
  );
  r.png = shot.status === 0;
}
console.log(JSON.stringify(r, null, 1));
process.exit(r.labels.every((l) => l.fits) ? 0 : 1);
