// Shared by the Property Inspectors: socket setup plus context tagging.
// OpenDeck mounts a hidden PI per action; the plugin tags each reply with the action id it is for,
// and this PI keeps only replies of its own type that carry its own context.
// A reply the app drops (the inspector registered late, or `load` reached the plugin before the app announced the
// inspector) must not leave the inspector empty: it asks again every second until `isDone(payload)` holds.
window.connectPi = (replyType, onReply, isDone = () => true) => {
  let ws, uuid, timer;
  /** The ids a reply may be tagged with: the inspector's uuid and the action context (the app's two may differ). */
  const mine = new Set();
  let tries = 0;
  const send = (msg) =>
    ws.send(JSON.stringify({ event: 'sendToPlugin', context: uuid, payload: msg }));
  window.connectElgatoStreamDeckSocket = (port, id, registerEvent, _info, actionInfo) => {
    uuid = id;
    mine.add(id);
    try {
      const context = JSON.parse(actionInfo)?.context;
      if (context) mine.add(context);
    } catch {
      // no action info: the uuid is all there is
    }
    ws = new WebSocket('ws://127.0.0.1:' + port);
    ws.onopen = () => {
      ws.send(JSON.stringify({ event: registerEvent, uuid }));
      send({ type: 'load' });
      timer = setInterval(() => {
        if (++tries > 30 || ws.readyState !== WebSocket.OPEN) clearInterval(timer);
        else send({ type: 'load' });
      }, 1000);
    };
    ws.onmessage = (e) => {
      // Never fail silently: a dropped frame is logged with its reason, a failure shows in the hint line.
      const drop = (why) =>
        console.log('pi: dropped frame (' + why + '): ' + String(e.data).slice(0, 200));
      try {
        const m = JSON.parse(e.data);
        if (m.event !== 'sendToPropertyInspector') return drop('event ' + m.event);
        const type = m.payload?.type;
        if (type !== replyType && type !== 'appearance')
          return drop('type ' + type + ', want ' + replyType);
        if (!mine.has(m.payload.context))
          return drop('context ' + m.payload.context + ', mine ' + [...mine].join(' | '));
        // Every inspector has the Appearance group (`appearanceGroup`); its reply never counts as the inspector's own.
        if (type === 'appearance') return window.onPiAppearance?.(m.payload);
        if (isDone(m.payload)) clearInterval(timer);
        onReply(m.payload);
      } catch (err) {
        console.log('pi: reply failed: ' + (err?.stack ?? err));
        const hint = document.getElementById('hint');
        if (hint) hint.textContent = 'Inspector error: ' + (err?.message ?? err);
      }
    };
  };
  // The host app opens links for the inspector (`openUrl` is part of both hosts' inspector protocol).
  send.openUrl = (url) => ws.send(JSON.stringify({ event: 'openUrl', payload: { url } }));
  return send;
};

// The Appearance group (key theme, high contrast) in the element #appearance. The plugin stores the choice in its global
// settings (merged, so the slots cache stays) and repaints every key; the controls wait for its current values first.
window.appearanceGroup = (send) => {
  const root = document.getElementById('appearance');
  if (!root) return;
  root.innerHTML =
    '<style>' +
    '#appearance{margin-top:14px;padding-top:8px;border-top:1px solid #444}' +
    '#appearance h2{margin:0 0 6px;font-size:11px;font-weight:600;color:#9a9a9a;text-transform:uppercase;letter-spacing:.5px}' +
    '#appearance .field{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0}' +
    '#appearance select{width:60%;font:inherit;color:inherit;background:#3a3a3a;border:1px solid #555;border-radius:3px;padding:4px}' +
    '#appearance input{width:auto;margin:0}' +
    '#appearance .note{margin-top:6px;color:#9a9a9a}' +
    '</style>' +
    '<h2>Appearance</h2>' +
    '<label class="field" for="keyTheme">Key theme <select id="keyTheme" disabled>' +
    '<option value="classic">Classic</option><option value="graphite">Graphite</option>' +
    '<option value="jewel">Jewel</option></select></label>' +
    '<label class="field" for="highContrast">High contrast ' +
    '<input type="checkbox" id="highContrast" disabled /></label>' +
    '<div class="note">Applies to every Agent Deck key on all devices.</div>';
  const theme = document.getElementById('keyTheme');
  const hc = document.getElementById('highContrast');
  const push = () => send({ type: 'appearance', keyTheme: theme.value, highContrast: hc.checked });
  theme.onchange = push;
  hc.onchange = push;
  window.onPiAppearance = (m) => {
    theme.value = m.keyTheme;
    hc.checked = m.highContrast === true;
    theme.disabled = false;
    hc.disabled = false;
  };
};
