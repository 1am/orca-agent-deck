/**
 * The two runtime calls behind an AI の残り key that switches Orca's Claude account (0.3.15). Nothing
 * else: no account is added, removed or signed in, and no setting is written.
 */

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
): Promise<ClaudeRunningSessionsPolicy | null> {
  try {
    const reply = obj(await client.call('settings.get', {}));
    const value = obj(reply?.['settings'])?.['claudeAccountSwitchRunningSessions'];
    const policy = value === 'keep' || value === 'ask' || value === 'restart' ? value : null;
    // The value of this one key only (never the rest of the settings).
    trace(`settings.get: running sessions=${policy ?? 'not published'}`);
    return policy;
  } catch (e) {
    trace(`settings.get: failed (${e instanceof Error ? e.name : 'error'})`);
    return null;
  }
}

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
