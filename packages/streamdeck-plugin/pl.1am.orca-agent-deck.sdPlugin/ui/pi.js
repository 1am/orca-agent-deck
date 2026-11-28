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
      // The log says what kind of frame and why it was dropped, and how long it was, never what it
      // carries (0.3.12): a frame holds whole action contexts, and a payload may hold titles and text.
      // A name is logged only when it is a short plain word (an event or type name): anything that
      // looks like an id (a UUID, a long token) is cut to its first 6 characters, else its type
      // (0.3.13).
      const word = (v) => {
        if (typeof v !== 'string') return typeof v;
        return /^[A-Za-z][A-Za-z0-9_-]*$/.test(v) ? v.slice(0, 6) : typeof v;
      };
      const size = () => String(e.data).length + ' chars';
      const drop = (why) => console.log('pi: dropped frame (' + why + ', ' + size() + ')');
      try {
        const m = JSON.parse(e.data);
        if (m.event !== 'sendToPropertyInspector') return drop('event ' + word(m.event));
        if (m.payload?.type !== replyType)
          return drop('type ' + word(m.payload?.type) + ', want ' + replyType);
        if (!mine.has(m.payload.context))
          return drop('context for another action (' + mine.size + ' known here)');
        if (isDone(m.payload)) clearInterval(timer);
        onReply(m.payload);
      } catch (err) {
        // A frame that is not JSON is said by its length only (a parser's message quotes its content).
        const parse = err instanceof SyntaxError;
        console.log(
          parse
            ? 'pi: reply failed: frame is not JSON, ' + size()
            : 'pi: reply failed: ' + (err?.name ?? 'Error'),
        );
        const hint = document.getElementById('hint');
        if (hint)
          hint.textContent = parse
            ? 'Inspector error: a reply was not valid JSON'
            : 'Inspector error: ' + (err?.message ?? err);
      }
    };
  };
  // The host app opens links for the inspector (`openUrl` is part of both hosts' inspector protocol).
  send.openUrl = (url) => ws.send(JSON.stringify({ event: 'openUrl', payload: { url } }));
  // Saves an action's settings (the app keeps them with the profile and sends them to the plugin).
  send.setSettings = (payload) =>
    ws.send(JSON.stringify({ event: 'setSettings', context: uuid, payload }));
  return send;
};
