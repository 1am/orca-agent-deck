import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const script = readFileSync(
  new URL('../pl.1am.orca-agent-deck.sdPlugin/ui/pi.js', import.meta.url),
  'utf8',
);

/** Runs ui/pi.js against a fake socket; returns what `connect` (the app's entry point) makes of replies. */
function inspector(
  uuid: string,
  actionInfo: string | undefined,
  onReply: (m: unknown) => void = () => {},
) {
  const hint = { textContent: '' };
  const logged: string[] = [];
  const sockets: { onmessage?: (e: { data: string }) => void; sent: string[] }[] = [];
  class WebSocket {
    static OPEN = 1;
    readyState = 1;
    sent: string[] = [];
    onopen?: () => void;
    onmessage?: (e: { data: string }) => void;
    constructor() {
      sockets.push(this);
    }
    send(m: string) {
      this.sent.push(m);
    }
  }
  const win: Record<string, unknown> = {};
  runInNewContext(script, {
    window: win,
    WebSocket,
    setInterval,
    clearInterval,
    document: { getElementById: () => hint },
    console: { log: (m: string) => logged.push(m) },
  });
  const got = vi.fn(onReply);
  (win.connectPi as (t: string, f: (m: unknown) => void) => unknown)('state', got);
  (win.connectElgatoStreamDeckSocket as (...a: unknown[]) => void)(
    1,
    uuid,
    'register',
    '{}',
    actionInfo,
  );
  const reply = (context: string) =>
    sockets[0]!.onmessage!({
      data: JSON.stringify({
        event: 'sendToPropertyInspector',
        payload: { type: 'state', context, panes: [] },
      }),
    });
  const raw = (data: string) => sockets[0]!.onmessage!({ data });
  return { got, reply, raw, hint, logged };
}

describe('Property Inspector script', () => {
  it('takes a reply tagged with its uuid (OpenDeck)', () => {
    const { got, reply } = inspector('ctx-1', undefined);
    reply('ctx-1');
    expect(got).toHaveBeenCalledOnce();
  });

  it('takes a reply tagged with the action context when the app gives the inspector another uuid (Elgato)', () => {
    const { got, reply } = inspector('pi-uuid', JSON.stringify({ action: 'a', context: 'ctx-1' }));
    reply('ctx-1');
    expect(got).toHaveBeenCalledOnce();
  });

  it('drops a reply for another action', () => {
    const { got, reply } = inspector('pi-uuid', JSON.stringify({ context: 'ctx-1' }));
    reply('ctx-2');
    expect(got).not.toHaveBeenCalled();
  });

  it('logs why a frame was dropped', () => {
    const { got, raw, reply, logged } = inspector('pi-uuid', JSON.stringify({ context: 'ctx-1' }));
    raw(JSON.stringify({ event: 'didReceiveSettings' }));
    raw(JSON.stringify({ event: 'sendToPropertyInspector', payload: { type: 'checks' } }));
    reply('ctx-2');
    expect(got).not.toHaveBeenCalled();
    expect(logged).toHaveLength(3);
    expect(logged[0]).toContain('event didRec'); // an outside string is cut to 6 characters (0.3.13)
    expect(logged[1]).toContain('type checks, want state');
    expect(logged[2]).toMatch(
      /^pi: dropped frame \(context for another action \(2 known here\), \d+ chars\)$/,
    );
  });

  it('shows a reply that fails to render in the hint line instead of dropping it silently', () => {
    const { reply, hint, logged } = inspector('ctx-1', undefined, () => {
      throw new Error('boom');
    });
    reply('ctx-1');
    expect(hint.textContent).toBe('Inspector error: boom');
    expect(logged[0]).toContain('reply failed');
    expect(logged[0]).toBe('pi: reply failed: Error'); // the name, not the stack (it may quote data)
  });

  it('a log line never carries what a frame holds: no context, no payload, no parser quote (0.3.12)', () => {
    const long = 'AB6415F0-1234-4abc-9def-0123456789ab';
    const { got, raw, reply, logged, hint } = inspector(
      long,
      JSON.stringify({ context: long + '-action' }),
    );
    const other = long + '-other';
    // A frame for another action: the contexts are not logged (neither the frame's nor this PI's).
    reply(other);
    expect(got).not.toHaveBeenCalled();
    expect(logged.at(-1)).toBe(
      'pi: dropped frame (context for another action (2 known here), ' +
        String(
          JSON.stringify({
            event: 'sendToPropertyInspector',
            payload: { type: 'state', context: other, panes: [] },
          }),
        ).length +
        ' chars)',
    );
    // An event the PI does not want: its name cut to 6 characters, and the settings a didReceiveSettings carries are not logged.
    raw(
      JSON.stringify({
        event: 'didReceiveSettings',
        payload: { settings: { name: 'secret@example.test' } },
      }),
    );
    expect(logged.at(-1)).toMatch(/^pi: dropped frame \(event didRec, \d+ chars\)$/);
    // A reply of another type: its type name, not the list it carries.
    raw(
      JSON.stringify({
        event: 'sendToPropertyInspector',
        payload: { type: 'checks', context: long + '-action', checks: [{ reason: 'token=abc' }] },
      }),
    );
    expect(logged.at(-1)).toMatch(/^pi: dropped frame \(type checks, want state, \d+ chars\)$/);
    // An event or type that is not a plain word: its type only (a host would not send this, a test may).
    raw(JSON.stringify({ event: { context: other }, payload: { type: 'x y ' + other } }));
    expect(logged.at(-1)).toBe(
      'pi: dropped frame (event object, ' +
        String(JSON.stringify({ event: { context: other }, payload: { type: 'x y ' + other } }))
          .length +
        ' chars)',
    );
    // A frame that is not JSON: its length only (a parser's message quotes the text around the error).
    raw(
      '{"event":"sendToPropertyInspector","payload":{"context":"' +
        other +
        '","name":"secret@example.test"',
    );
    expect(logged.at(-1)).toMatch(/^pi: reply failed: frame is not JSON, \d+ chars$/);
    expect(hint.textContent).toBe('Inspector error: a reply was not valid JSON');
    expect(got).not.toHaveBeenCalled();
    for (const line of logged) {
      expect(line).not.toContain('AB6415F0');
      expect(line).not.toContain('example');
      expect(line).not.toContain('token');
      expect(line).not.toContain('secret');
    }
  });

  it('an id-shaped event or type is cut to its first 6 characters, never the whole value (0.3.13)', () => {
    const uuid = 'AB6415F0-1234-4abc-9def-0123456789ab';
    const { got, raw, logged } = inspector('pi-uuid', JSON.stringify({ context: 'ctx-1' }));
    raw(JSON.stringify({ event: uuid }));
    raw(
      JSON.stringify({
        event: 'sendToPropertyInspector',
        payload: { type: uuid, context: 'ctx-1' },
      }),
    );
    // A long token that is not a UUID is cut the same way.
    raw(JSON.stringify({ event: 'evt_' + 'x'.repeat(40) }));
    expect(logged).toHaveLength(3);
    expect(logged[0]).toMatch(/^pi: dropped frame \(event AB6415, \d+ chars\)$/);
    expect(logged[1]).toMatch(/^pi: dropped frame \(type AB6415, want state, \d+ chars\)$/);
    expect(logged[2]).toMatch(/^pi: dropped frame \(event evt_xx, \d+ chars\)$/);
    expect(got).not.toHaveBeenCalled();
    for (const line of logged) {
      expect(line).not.toContain(uuid.slice(6));
      expect(line).not.toContain('xxxxxxxx');
    }
  });
});
