/**
 * The two runtime calls behind an AI の残り key that switches Orca's Claude account (0.3.15). Nothing
 * else: no account is added, removed or signed in, and no setting is written. 0.3.16 adds one read
 * of the file Orca keeps that setting in (below), for the one key the runtime does not publish.
 */
import { homedir } from 'node:os';
import { execFile as nodeExecFile } from 'node:child_process';
import { access, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** What Orca does with running Claude terminals when its account switches. */
export type ClaudeRunningSessionsPolicy = 'ask' | 'restart' | 'keep';

/** Every step of the switch, for the log: one line each (what was asked, what came back). */
export type AccountSwitchTrace = (step: string, detail?: string) => void;

interface ClientLike {
  call(method: string, params: Record<string, unknown>): Promise<unknown>;
}

const obj = (v: unknown): Record<string, unknown> | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/**
 * Orca's setting「When you switch accounts while Claude is running in terminals」, read from
 * `settings.get`. Only that one key is looked at; the rest of the reply (Orca's whole client settings)
 * is dropped at once and never logged. `null` when the runtime could not be read or the reply does not
 * carry the key (the Orca 1.4.214 source does not publish it over the runtime socket: the host-owned
 * settings projection has no such field, host-owned-settings.ts:6-23; the installed 1.4.281 does not
 * either, verify-cd §2), so `null` means "not known here", never "ask". A failed call is the same
 * `null` (one log line with the error's name): the caller decides what "not known" allows — 0.3.15
 * switches then only on the user's inspector confirmation (`quota.ts`, `SWITCH_WHEN_POLICY_UNKNOWN`).
 */
export async function readClaudeRunningSessionsPolicy(
  client: ClientLike,
  trace: AccountSwitchTrace = () => {},
  fileReader?: () => Promise<RunningSessionsPolicyRead>,
): Promise<RunningSessionsPolicyRead> {
  let rpcPolicy: ClaudeRunningSessionsPolicy | null = null;
  try {
    const reply = obj(await client.call('settings.get', {}));
    const value = obj(reply?.['settings'])?.['claudeAccountSwitchRunningSessions'];
    const policy = value === 'keep' || value === 'ask' || value === 'restart' ? value : null;
    // The value of this one key only (never the rest of the settings).
    trace(`settings.get: running sessions=${policy ?? 'not published'}`);
    rpcPolicy = policy;
  } catch (e) {
    trace(`settings.get: failed (${e instanceof Error ? e.name : 'error'})`);
    rpcPolicy = null;
  }
  // The runtime said it: that wins, whatever it said (keep, ask or restart).
  if (rpcPolicy !== null) return { policy: rpcPolicy, source: 'rpc' };
  // Not published (or the call failed): the file, when a reader was given. A failed call is not
  // "the file is right": a file that says keep is read as keep all the same, for it is Orca's own
  // setting and not the runtime's word about it.
  if (!fileReader) return { policy: null, source: 'none' };
  try {
    return await fileReader();
  } catch {
    return { policy: null, source: 'none', reason: 'exit' };
  }
}

/** The real file reader: the pieces of Node the plugin has (see `readClaudeRunningSessionsPolicyFile`). */
export const runningSessionsPolicyFileReader = (o?: {
  userDataPath?: string;
  timeoutMs?: number;
}): (() => Promise<RunningSessionsPolicyRead>) => {
  const userDataPath = o?.userDataPath ?? defaultOrcaUserDataPath();
  return () =>
    readClaudeRunningSessionsPolicyFile({
      execFile: (file, args, opts) =>
        new Promise((resolve, reject) =>
          nodeExecFile(file, args, opts, (err, stdout, stderr) =>
            err ? reject(err) : resolve({ stdout, stderr }),
          ),
        ),
      readFile,
      fileExists: (path) =>
        access(path).then(
          () => true,
          () => false,
        ),
      userDataPath,
      timeoutMs: o?.timeoutMs,
    });
};

/**
 * Switches Orca's Claude account to `accountId` (by id, never by position): `accounts.selectClaude`
 * with `runningSessions: 'keep'`, so the host restarts none of the running Claude terminals it holds
 * itself (Orca source: claude-running-pane-account-move.ts:118-121 plans nothing under keep). A
 * desktop window follows its own setting for the terminals it holds: "Never restart" keeps them,
 * "Ask" (the default) or "Always restart" restarts those of the previous account, with no dialog for a
 * switch made elsewhere (see the report). Orca itself
 * refuses an account whose folder needs a sign-in or holds another login. Resolves to the active
 * account id Orca reports after the switch, or to null when the call failed (nothing is thrown).
 */
export async function selectClaudeAccount(
  client: ClientLike,
  accountId: string,
  trace: AccountSwitchTrace = () => {},
): Promise<{ ok: true; activeAccountId: string | null } | { ok: false; error: string }> {
  try {
    const reply = obj(
      await client.call('accounts.selectClaude', { accountId, runningSessions: 'keep' }),
    );
    const active = typeof reply?.['activeAccountId'] === 'string' ? reply['activeAccountId'] : null;
    trace(`accounts.selectClaude: ok active=${active ? active.slice(0, 6) : 'none'}`);
    return { ok: true, activeAccountId: active };
  } catch (e) {
    trace(`accounts.selectClaude: failed (${e instanceof Error ? e.name : 'error'})`);
    return { ok: false, error: e instanceof Error ? e.name : 'error' };
  }
}

/** How the policy was got: `rpc` from `settings.get`, `file` from Orca's settings file, `none` not known. */
export type RunningSessionsPolicySource = 'rpc' | 'file' | 'none';

/** Why the file could not be read (one short word for the log; never a path or a value). */
export type RunningSessionsPolicyFileReason =
  'spawn_failed' | 'exit' | 'timeout' | 'bad_value' | 'no_file' | 'no_profile';

/** The policy and where it came from; `reason` is set only when `policy` is null and the source is not `rpc`. */
export type RunningSessionsPolicyRead = {
  policy: ClaudeRunningSessionsPolicy | null;
  source: RunningSessionsPolicySource;
  reason?: RunningSessionsPolicyFileReason;
};

/** What the file reader needs to spawn a process with: the shape of `node:child_process`'s `execFile`. */
export type FileExec = (
  file: string,
  args: string[],
  opts: { timeout: number; encoding: 'utf8'; maxBuffer: number },
) => Promise<{ stdout: string; stderr: string }>;

/**
 * The policy first from `settings.get`, else — when the runtime does not publish the key (the Orca
 * 1.4.214 source does not, see above) — from the file Orca keeps its settings in (0.3.16,
 * verify-0316 §3 item 5). That file is SQLite: `<userData>/profiles/<activeProfileId>/profile-state.db`
 * (profile-state-storage-paths.ts), table `profile_state_documents`, row `domain = 'settings'`, a
 * JSON `payload` with the key `claudeAccountSwitchRunningSessions` (global-settings-base.ts). The
 * active profile is read from `<userData>/orca-profile-index.json` (`activeProfileId`; no other
 * key is looked at). The database is read with `/usr/bin/sqlite3` by absolute path, no shell, a
 * read-only URI, and one query that takes that one value out; nothing else of the payload is
 * printed, logged or kept. The plugin never writes to an Orca file. Every way this can fail —
 * no spawn, a non-zero exit, the 2 s timeout, an id that is not one safe path segment, a value
 * outside the three (read strictly; only sqlite3's one trailing newline is dropped), no file, no
 * profile — is `null` (the caller then needs the inspector's mark, as before).
 */
export const SQLITE3_BIN = '/usr/bin/sqlite3';
export const POLICY_FILE_TIMEOUT_MS = 2000;

/** Orca's user data directory, as `defaultMetaPath` finds the runtime file's (same root). */
export function defaultOrcaUserDataPath(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  home: string = homedir(),
): string {
  if (platform === 'darwin') return join(home, 'Library/Application Support/orca');
  if (platform === 'win32') return join(env['APPDATA'] || join(home, 'AppData/Roaming'), 'orca');
  return join(env['XDG_CONFIG_HOME'] || join(home, '.config'), 'orca');
}

export const orcaProfileIndexPath = (userDataPath: string): string =>
  join(userDataPath, 'orca-profile-index.json');
export const orcaProfileStateDbPath = (userDataPath: string, profileId: string): string =>
  join(userDataPath, 'profiles', profileId, 'profile-state.db');

/** An id of Orca's profile index, as Orca validates it (profile-index-store.ts `isProfileSummary`). */
export const ORCA_PROFILE_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;

/** The one query: the value of the one key of the `settings` row. */
export const POLICY_FILE_QUERY =
  "SELECT json_extract(payload, '$.claudeAccountSwitchRunningSessions') FROM profile_state_documents WHERE domain = 'settings'";

const isPolicy = (v: unknown): v is ClaudeRunningSessionsPolicy =>
  v === 'keep' || v === 'ask' || v === 'restart';

/**
 * Reads the policy from Orca's settings file (see `SQLITE3_BIN`'s note). `execFile` is injected
 * (the real one is `node:child_process`'s; the tests give a fake) as are the two file reads, so
 * nothing real is touched by a test. Resolves, never throws. The real pieces:
 * `execFile` of `node:child_process`, `readFile` of `node:fs/promises`, and `fileExists` as
 * `access(path).then(() => true, () => false)`.
 */
export async function readClaudeRunningSessionsPolicyFile(o: {
  execFile: FileExec;
  readFile: (path: string, encoding: 'utf8') => Promise<string>;
  fileExists: (path: string) => Promise<boolean>;
  userDataPath: string;
  timeoutMs?: number;
}): Promise<RunningSessionsPolicyRead> {
  const none = (reason: RunningSessionsPolicyFileReason): RunningSessionsPolicyRead => ({
    policy: null,
    source: 'none',
    reason,
  });
  // 1. The active profile (the one id only of the index; nothing else of it is kept).
  let profileId: string | null = null;
  try {
    const index = JSON.parse(await o.readFile(orcaProfileIndexPath(o.userDataPath), 'utf8')) as {
      activeProfileId?: unknown;
      profiles?: Array<{ id?: unknown }>;
    };
    // As Orca reads its own index (profile-index-store.ts): the active id must be one of the
    // listed, and it is one path segment: `[A-Za-z0-9][A-Za-z0-9_-]{0,127}` and nothing else, so
    // no `/`, `\`, `..` or NUL can reach the database path (verify-0316b #6).
    const id = index.activeProfileId;
    profileId =
      typeof id === 'string' &&
      ORCA_PROFILE_ID.test(id) &&
      Array.isArray(index.profiles) &&
      index.profiles.some((p) => p?.['id'] === id)
        ? id
        : null;
  } catch {
    return none('no_profile');
  }
  if (profileId === null) return none('no_profile');
  const dbPath = orcaProfileStateDbPath(o.userDataPath, profileId);
  // 2. The database file must be there (no spawn when it is not).
  try {
    if (!(await o.fileExists(dbPath))) return none('no_file');
  } catch {
    return none('no_file');
  }
  // 3. The query, read-only, no shell, bounded in time and in output.
  let out: { stdout: string; stderr: string };
  try {
    out = await o.execFile(
      SQLITE3_BIN,
      ['-readonly', `file:${dbPath}?mode=ro`, POLICY_FILE_QUERY],
      {
        timeout: o.timeoutMs ?? POLICY_FILE_TIMEOUT_MS,
        encoding: 'utf8',
        maxBuffer: 64 * 1024,
      },
    );
  } catch (e) {
    // `execFile` answers a timeout with `killed` (and ETIMEDOUT), a process that could not be
    // started with a string code (ENOENT …), a process that ran with its numeric exit code.
    const err = e as { killed?: boolean; code?: string | number };
    if (err.killed || err.code === 'ETIMEDOUT') return none('timeout');
    if (typeof err.code === 'string') return none('spawn_failed');
    return none('exit');
  }
  // sqlite3 ends its one line with one newline; that one is dropped, nothing else is: the value
  // must be exactly keep, ask or restart (verify-0316b #1b: ` keep `, a tab, a second newline, a
  // CR, another case or an empty answer are not a value Orca set).
  const value = out.stdout.endsWith('\n') ? out.stdout.slice(0, -1) : out.stdout;
  if (!isPolicy(value)) return none('bad_value');
  return { policy: value, source: 'file' };
}
