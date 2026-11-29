import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { WebSocket } from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readDiscovery } from './discovery.ts';
import { PROTOCOL_VERSION, parseFromB } from './protocol.ts';
import { BridgeServer, authMac } from './server.ts';
import { WorkspaceOpener } from './workspace-opener.ts';

let dir: string;
let server: BridgeServer;
let opener: WorkspaceOpener;
const logs: string[] = [];

/** A plugin A on the real server: proves the token, says hello with `minor`; `onFrame` sees every frame B sends. */
async function fakeA(minor: number | undefined, onFrame: (m: Record<string, unknown>) => void) {
  const d = (await readDiscovery(join(dir, 'bridge.json')))!;
  const ws = new WebSocket(`ws://127.0.0.1:${d.port}`);
  ws.on('error', () => {});
  const frames: Record<string, unknown>[] = [];
  ws.on('message', (raw) => {
    const m = JSON.parse(String(raw)) as Record<string, unknown>;
    frames.push(m);
    if (m['type'] === 'challenge') {
      ws.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'auth',
          nonce: 'a'.repeat(32),
          mac: authMac(d.token, String(m['nonce']), 'a'.repeat(32)),
        }),
      );
    } else if (m['type'] === 'proof') {
      ws.send(
        JSON.stringify({
          v: PROTOCOL_VERSION,
          type: 'hello',
          orcaVersion: '1.4.251',
          pluginVersion: '0.3.14',
          ...(minor !== undefined ? { minor } : {}),
        }),
      );
    } else if (m['type'] === 'openWorkspace') onFrame(m);
  });
  await new Promise<void>((r) => ws.once('open', () => r()));
  await new Promise<void>((r) => setTimeout(r, 50));
  return {
    ws,
    frames,
    /** What B sent after the handshake, parsed as B -> A frames. */
    requests: () =>
      frames
        .filter(
          (m) => m['type'] !== 'challenge' && m['type'] !== 'proof' && m['type'] !== 'helloAck',
        )
        .map((m) => parseFromB(m)),
    answer: (requestId: unknown, r: object) =>
      ws.send(
        JSON.stringify({ v: PROTOCOL_VERSION, type: 'openWorkspaceResult', requestId, ...r }),
      ),
    close: () => ws.close(),
  };
}

const until = async (fn: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 5));
  }
};

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'opener-'));
  logs.length = 0;
  server = new BridgeServer({ discoveryPath: join(dir, 'bridge.json'), ports: [0] });
  await server.start();
  opener = new WorkspaceOpener(server, 200, (m) => logs.push(m));
});
afterEach(async () => {
  await server.stop();
  await rm(dir, { recursive: true, force: true });
});

describe('WorkspaceOpener (B side of minor 6)', () => {
  it('with no A connected: no-a, and nothing is sent', async () => {
    expect(await opener.open('fw-1')).toEqual({ ok: false, reason: 'no-a' });
    expect(server.connection).toBeNull();
  });

  it('with an A of minor 5 or none (v0.2.x): old-a, the frame is never sent', async () => {
    for (const minor of [5, 0, undefined]) {
      const a = await fakeA(minor, () => {
        throw new Error('an old A must not be asked');
      });
      await until(() => server.connection !== null);
      expect(await opener.open('fw-1')).toEqual({ ok: false, reason: 'old-a' });
      expect(a.requests()).toEqual([]);
      a.close();
      await until(() => server.connection === null);
    }
  });

  it('with an A of minor 6: sends openWorkspace with folder:<id>, resolves ok on the answer', async () => {
    const a = await fakeA(6, (m) => {
      if (m['type'] === 'openWorkspace') a.answer(m['requestId'], { ok: true });
    });
    await until(() => server.connection?.minor === 6);
    expect(await opener.open('fw-1')).toEqual({ ok: true });
    expect(a.requests()).toEqual([
      {
        v: 1,
        type: 'openWorkspace',
        requestId: expect.stringMatching(/^[0-9a-f]{16}$/),
        workspaceId: 'folder:fw-1',
      },
    ]);
    a.close();
  });

  it('maps the reasons A can answer', async () => {
    const a = await fakeA(6, (m) => {
      if (m['type'] !== 'openWorkspace') return;
      a.answer(m['requestId'], { ok: false, reason: 'refused' });
    });
    await until(() => server.connection !== null);
    expect(await opener.open('fw-1')).toEqual({ ok: false, reason: 'refused' });
    a.close();
    const b = await fakeA(6, (m) => {
      if (m['type'] === 'openWorkspace')
        b.answer(m['requestId'], { ok: false, reason: 'unavailable' });
    });
    await until(() => server.connection !== null);
    expect(await opener.open('fw-1')).toEqual({ ok: false, reason: 'unavailable' });
    b.close();
  });

  it('an answer for another request is ignored; two presses get their own answers', async () => {
    const a = await fakeA(6, (m) => {
      if (m['type'] !== 'openWorkspace') return;
      if (m['workspaceId'] === 'folder:fw-1') a.answer('not-mine', { ok: true });
      else a.answer(m['requestId'], { ok: true });
    });
    await until(() => server.connection !== null);
    const first = opener.open('fw-1');
    const second = opener.open('fw-2');
    expect(await second).toEqual({ ok: true });
    expect(await first).toEqual({ ok: false, reason: 'timeout' });
    expect(logs).toEqual(['open workspace: no answer from A']);
    a.close();
  });

  it('a silent A: timeout, logged, and the wait is forgotten', async () => {
    const a = await fakeA(6, () => {});
    await until(() => server.connection !== null);
    const t0 = Date.now();
    expect(await opener.open('fw-1')).toEqual({ ok: false, reason: 'timeout' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(150);
    expect(logs).toEqual(['open workspace: no answer from A']);
    // The late answer finds no waiter and changes nothing.
    const first = a.requests()[0]!;
    expect(first.type).toBe('openWorkspace');
    a.answer(first.type === 'openWorkspace' ? first.requestId : '', { ok: true });
    expect(await opener.open('fw-1')).toEqual({ ok: false, reason: 'timeout' });
    a.close();
  });

  it('A going away before it answers: no-a at once', async () => {
    const a = await fakeA(6, () => {});
    await until(() => server.connection !== null);
    const pending = opener.open('fw-1');
    await until(() => a.requests().length === 1);
    a.ws.terminate();
    expect(await pending).toEqual({ ok: false, reason: 'no-a' });
  });

  it('an id that is not a folder workspace id is refused without asking A', async () => {
    const a = await fakeA(6, () => {
      throw new Error('must not be asked');
    });
    await until(() => server.connection !== null);
    for (const bad of ['', 'a b', 'id:folder:x', 'x:y', null, undefined, 7, 'f'.repeat(201)])
      expect(await opener.open(bad)).toEqual({ ok: false, reason: 'refused' });
    expect(a.requests()).toEqual([]);
    a.close();
  });
});
