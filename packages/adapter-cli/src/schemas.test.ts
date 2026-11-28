import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import {
  hostListResponse,
  takeSchemaIssues,
  terminalListResponse,
  worktreePsResponse,
} from './schemas.ts';

const fx = (n: string): unknown => JSON.parse(readFileSync(`test/fixtures/orca/${n}`, 'utf8'));

it('parses terminal list fixture', () => {
  const r = terminalListResponse.parse(fx('terminal-list.json'));
  expect(r.result.terminals.length).toBeGreaterThan(0);
  expect(r.result.terminals[0]?.executionHostId).toBe('local');
});

it('reads the exit cause as Orca 1.4.279 lists it, an object, without dropping the terminal', () => {
  takeSchemaIssues();
  const r = terminalListResponse.parse(
    listOf([
      terminalEntry({ handle: 'h-exit-1', exitCause: { kind: 'exited', exitCode: 1 } }),
      terminalEntry({ handle: 'h-exit-0', exitCause: { kind: 'exited', exitCode: 0 } }),
      terminalEntry({ handle: 'h-sig', exitCause: { kind: 'signaled', signal: 'SIGKILL' } }),
      terminalEntry({ handle: 'h-closed', exitCause: { kind: 'operator_close' } }),
      terminalEntry({
        handle: 'h-unknown',
        exitCause: { kind: 'unknown', reason: 'cause_unreported' },
      }),
      terminalEntry({ handle: 'h-exit-null', exitCause: { kind: 'exited', exitCode: null } }),
      terminalEntry({ handle: 'h-new-kind', exitCause: { kind: 'something_new' } }),
      terminalEntry({ handle: 'h-null', exitCause: null }),
      // An earlier Orca sent the three strings; they still read the same.
      terminalEntry({ handle: 'h-old-crash', exitCause: 'crash' }),
      terminalEntry({ handle: 'h-old-clean', exitCause: 'clean' }),
      terminalEntry({ handle: 'h-missing' }),
      // The object may carry fields this adapter does not know.
      terminalEntry({
        handle: 'h-extra',
        exitCause: { kind: 'exited', exitCode: 3, initialOutputDiagnostic: { hint: 'x' } },
      }),
    ]),
  );
  const byHandle = new Map(r.result.terminals.map((t) => [t.handle, t.exitCause]));
  expect(byHandle.get('h-exit-1')).toBe('nonzero');
  expect(byHandle.get('h-exit-0')).toBe('clean');
  expect(byHandle.get('h-sig')).toBe('crash');
  expect(byHandle.get('h-closed')).toBeNull();
  expect(byHandle.get('h-unknown')).toBeNull();
  expect(byHandle.get('h-exit-null')).toBe('nonzero');
  expect(byHandle.get('h-new-kind')).toBeNull();
  expect(byHandle.get('h-null')).toBeNull();
  expect(byHandle.get('h-old-crash')).toBe('crash');
  expect(byHandle.get('h-old-clean')).toBe('clean');
  expect(byHandle.get('h-missing')).toBeNull();
  expect(byHandle.get('h-extra')).toBe('nonzero');
  // Nothing was dropped: every listed terminal reached the deck.
  expect(r.result.terminals).toHaveLength(12);
  expect(takeSchemaIssues()).toEqual([]);
});

/** Every terminal of the current `orca terminal list` fixture has a readable exit cause. */
it('the terminal list fixture keeps every terminal', () => {
  takeSchemaIssues();
  const raw = fx('terminal-list.json') as { result: { terminals: unknown[] } };
  const r = terminalListResponse.parse(raw);
  expect(r.result.terminals).toHaveLength(raw.result.terminals.length);
  expect(takeSchemaIssues()).toEqual([]);
});

it('keeps every terminal of a 1.4.279 listing: the four with an object exitCause are not dropped', () => {
  // Captured from Orca 1.4.279 (handles, ids, titles and paths replaced). 0.3.5 dropped the four
  // terminals that carry `{kind: 'operator_close'}` (log: `exitCause invalid_type`), so the PI
  // offered fewer panes than Orca has.
  takeSchemaIssues();
  const raw = fx('terminal-list-1.4.279.json') as {
    result: { terminals: { exitCause: unknown }[]; totalCount: number };
  };
  const r = terminalListResponse.parse(raw);
  expect(r.result.terminals).toHaveLength(raw.result.terminals.length);
  expect(r.result.terminals).toHaveLength(raw.result.totalCount);
  expect(r.result.terminals.filter((t) => t.exitCause === 'crash')).toHaveLength(0);
  // The four operator_close causes read as null, as do the nine that carry none.
  expect(r.result.terminals.filter((t) => t.exitCause === null)).toHaveLength(13);
  expect(raw.result.terminals.filter((t) => t.exitCause != null)).toHaveLength(4);
  expect(takeSchemaIssues()).toEqual([]);
});

it('parses worktree ps fixture', () => {
  const r = worktreePsResponse.parse(fx('worktree-ps.json'));
  expect(r.result.worktrees[0]?.agents[0]?.paneKey).toContain(':');
});

it('tolerates unknown extra fields', () => {
  const r = hostListResponse.parse({
    ok: true,
    brandNew: 1,
    result: { hosts: [{ id: 'local', kind: 'local', name: 'x', extra: true }], more: 1 },
  });
  expect(r.result.hosts).toHaveLength(1);
});

it('rejects wrong types', () => {
  expect(hostListResponse.safeParse({ ok: true, result: { hosts: [{ id: 1 }] } }).success).toBe(
    false,
  );
});

const terminalEntry = (over: Record<string, unknown> = {}) => ({
  handle: 'term_1',
  worktreeId: 'w1',
  tabId: 't1',
  leafId: 'l1',
  connected: true,
  ...over,
});
const listOf = (terminals: unknown[]) => ({ ok: true, result: { terminals } });

it('reads a plain shell terminal Orca describes with null fields (issue #6)', () => {
  const r = terminalListResponse.parse(
    listOf([
      terminalEntry({
        title: null,
        agentIdentity: null,
        lastOutputAt: null,
        executionHostId: null,
      }),
    ]),
  );
  expect(r.result.terminals[0]).toMatchObject({ title: '', executionHostId: 'local' });
});

it('normalises null for the host scope, worktree host and agents, and an interrupted flag', () => {
  const r = worktreePsResponse.parse({
    ok: true,
    result: {
      worktrees: [
        { worktreeId: 'w1', hostId: null, agents: null },
        {
          worktreeId: 'w2',
          agents: [{ paneKey: 't:l', state: 'done', stateStartedAt: 1, interrupted: null }],
        },
      ],
      hostScope: { hostIds: null, omittedHostIds: null },
    },
  });
  expect(r.result.worktrees[0]).toMatchObject({ hostId: 'local', agents: [] });
  expect(r.result.worktrees[1]?.agents[0]?.interrupted).toBe(false);
  expect(r.result.hostScope).toEqual({ hostIds: [], omittedHostIds: [] });
});

it('skips a malformed terminal and keeps the good ones, naming the issue without content', () => {
  takeSchemaIssues();
  const r = terminalListResponse.parse(
    listOf([
      terminalEntry({ handle: 'good_1' }),
      terminalEntry({ handle: 'bad_1', tabId: 5, preview: 'secret text' }),
      terminalEntry({ handle: 'good_2' }),
    ]),
  );
  expect(r.result.terminals.map((t) => t.handle)).toEqual(['good_1', 'good_2']);
  expect(takeSchemaIssues()).toEqual(['terminals[1] (bad_1): tabId invalid_type']);
  expect(takeSchemaIssues()).toEqual([]);
});

it('a skipped item is named by the first 6 characters of its id, never the whole id (0.3.12)', () => {
  // A real handle / worktreeId / paneKey is long; the issue line goes to the plugin log through `diag`.
  const handle = 'term_01JF8Z3K4M5P6Q7R8S9T0UV1WXYZ';
  const paneKey = 'tab_01JF8Z3K4M5P6Q7R8S9T0UV1WXYZ:leaf_01JF8Z3K4M5P6Q7R8S9T0UV1WX';
  takeSchemaIssues();
  const r = worktreePsResponse.parse({
    ok: true,
    result: {
      worktrees: [
        {
          worktreeId: 'wt_01JF8Z3K4M5P6Q7R8S9T0UV1WXYZ',
          agents: [
            { paneKey, state: 'done', stateStartedAt: 1 },
            { paneKey: 'a:1', state: 'done' },
          ],
        },
        { worktreeId: 5, agents: [] },
      ],
      hostScope: { hostIds: null, omittedHostIds: null },
    },
  });
  const issues = takeSchemaIssues();
  expect(issues).toEqual([
    'agents[1] (a:1): stateStartedAt invalid_type',
    'worktrees[1] (5): worktreeId invalid_type',
  ]);
  expect(JSON.stringify(r)).toContain(paneKey); // the good item keeps its whole id, as before
  terminalListResponse.parse(
    listOf([
      terminalEntry({ handle, tabId: 5, preview: 'secret text' }),
      terminalEntry({ handle: { nested: 'object' }, leafId: 5 }),
    ]),
  );
  const terms = takeSchemaIssues();
  expect(terms).toEqual([
    `terminals[0] (${handle.slice(0, 6)}): tabId invalid_type`,
    // An id that is not a string or a number names nothing (zod's path and code only, as ever).
    'terminals[1]: handle invalid_type; leafId invalid_type',
  ]);
  for (const line of [...issues, ...terms]) {
    expect(line).not.toContain('8Z3K4M5P6Q7R8S9T0UV1WXYZ');
    expect(line).not.toContain('secret');
    expect(line).not.toContain('nested');
  }
});

it('skips a malformed agent entry without dropping its worktree or the other agents', () => {
  takeSchemaIssues();
  const r = worktreePsResponse.parse({
    ok: true,
    result: {
      worktrees: [
        {
          worktreeId: 'w1',
          agents: [
            { paneKey: 'a:1', state: 'done', stateStartedAt: 1 },
            { paneKey: 'b:1', state: 'done', stateStartedAt: 'x', lastAssistantMessage: 'hi' },
          ],
        },
        { branch: 'no id' },
      ],
    },
  });
  expect(r.result.worktrees).toHaveLength(1);
  expect(r.result.worktrees[0]?.agents.map((a) => a.paneKey)).toEqual(['a:1']);
  expect(takeSchemaIssues()).toEqual([
    'agents[1] (b:1): stateStartedAt invalid_type',
    'worktrees[1]: worktreeId invalid_type',
  ]);
});
