# Changelog

All notable changes to this project are documented here. Format: [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), versioning: [SemVer](https://semver.org/).

## [0.3.18] - unreleased

### Fixed

- **Every Claude account in Orca's list is kept.** A list of five or more was cut to the first four and marked truncated, so the account in fifth place had no numbers and its key was not pointed again. The list is no longer cut. A read that is truncated for some other reason is still not used to point a key again. Legacy keys that store only a number still use positions 1..4. Only the Stream Deck plugin (B) changes.

## [0.3.17] - unreleased

- Claude アカウントキーごとに、通常版 Chrome のプロファイルを選べます。既定はオフです。オンにすると Orca の切り替えを確認した後に開きます。対象が使用中なら 1 回の押下で開きます。
- 短い名前が先頭一致する行が複数あっても、同じアカウントだと照合できた行は 1 件として扱います。

## [0.3.16] - unreleased

Two fixes of the Stream Deck plugin (B) found by the non-author verification of 0.3.15 (verify-cw: §3.3 medium, §5.2 low), and one addition asked by the owner through the Orca Bots relay (「STREAM DECKは修正せよ」): the user should not have to pick accounts again in the inspector — the plugin does it. **Only B changes (0.3.15 → 0.3.16); the Orca plugin (A) keeps its code** (its `orca-plugin.json` version string follows the repo's version, as every release). UUIDs are unchanged.

### Fixed

- **The stops of a Claude account key do not lapse after a failed read (verify-cw §3.3).** When the account list could not be re-read (Orca down, the CLI failed), the keys show the last good values for two minutes and a press inside that time read nothing (`reused`). 0.3.15 judged the four stops — id not in the list, matched by name, name and account differ, Orca's `identityMismatch` — on the fresh list only, so while there was none a key whose id was not in the list was armed on the first press and called `settings.get` / `accounts.selectClaude` on the second. Now (a) the stops are judged on the latest list, or on the last good one while the latest read failed (`quotaView`: `guard = fresh ?? last`; an id that list does not have stays「アカウント不在」), and (b) while the last read failed and no new list came since (`QuotaCache.degraded`), a Claude key is **not armed and calls nothing**: ✗「切り替えず / 一覧を読めず」on both presses, also when it was armed before the failure. The four stops come first and keep their own words (missing id →「アカウントなし」, by name →「設定を確認 / PI で選び直す」, name or identity differ →「ずれ」). The display (numbers, the stale clock) is as before. The log: `switch: not (account list not re-read since the failure)`. The verifier's independent test (verify-cw `independent-quota-repress.test.ts`) went from `armedAfterFailedRead: true, methods: [settings.get, accounts.selectClaude]` to `armedAfterFailedRead: false, methods: []`.
- **The inspector stays within 200 px with the by-name stamp (verify-cw §5.2).** The stamp of a key shown by name was 205 px at 260 px (headless Chrome) with「使用中」or the stale note; its sentence is shortened (「id 不在のため同名で表示 · 切り替えません ·」). Now 179 px (Claude), 192 px (missing, mismatch stamp, by-name stamp — with「使用中」or stale too), 88 px (Codex).

### Added

- **A Claude key is pointed at the account its name names (0.3.16).** The inspector takes 6 characters of a name, so the keys of today's deck held ids that were not in Orca's list (`renota`) or named another account than their name (`flux`, `dev`), and `masa` (the id of `masa.stage1`) was「ずれ」on every press. After a **fresh successful read of the list only** (never after a failed read, never inside the two-minute reuse) each Claude key whose saved `accountId` is not in the list (`missing`) or whose name points at another account than its id (`mismatch`) is pointed at the one account its name points at: (i) exactly one account whose local part is the name; else (ii) the name is 6 characters or fewer and exactly one account's local part begins with it. 0 or 2+ matches, an empty name, a row without an id: nothing is written and the key keeps its stops. The write is the SDK's `setSettings` on that key with the `accountId` (and the `account` number when the stored settings have one) changed and the name as it was — the app keeps it with the profile; ProfilesV3 is not written, Orca is not called (not a switch), the switch conditions (two presses, policy `keep` or the confirmation) are unchanged, Codex and Grok keys are not touched. A key that appears while the latest list already says it is to be pointed again gets one fresh read at once instead of waiting for the next due one. **The name-mismatch mark follows the same rule:** the saved name must point at the account it shows (the whole local part, or its beginning when 6 characters or fewer and that beginning names one account only), so `masa` → `masa.stage1` is not「ずれ」any more and `ma` (→ `masa.stage1` and `mark`) still is; `flux` with the id of `renota2021` is pointed at `flux` when the list has it, and stays「ずれ」when it has not. The by-name display of 0.3.15 (numbers of the account found by name, marked) uses the same matcher and is now what a key shows until the next fresh read points it (for instance when the app brings an old id back while the list cannot be read). Log, one line per key: `quota repoint key=<6> id=<6|none> -> <6> (<missing|mismatch>, <exact|prefix>)`, with ` not stored (<Error name>)` when the app refused the write (the key is pointed for this session only) or ` not stored (key not on the deck)`. `matchAccountForName`, `nameFitsLocalPart`, `repointQuotaAccount`, `QUOTA_NAME_MAX = 6`; `InfoKey.persistSettings`; `QuotaKey.repointKeys` / `readForRepoint`. Tests: `quota.test.ts` of core (the matcher, the repoint decision on today's list with ids cut to 6 characters, the mismatch rule incl. two beginnings and case), `quota.test.ts` of the plugin (today's four keys → `renota2021`, `flux`, `dev`, `masa` unchanged; Codex and Grok untouched; `ma` not pointed and「ずれ」; `masa` arms and switches as before with `selectClaude dddd04 keep`; nothing written during a failure or inside the interval; a refused write; an armed key pointed again asks first; the four stops during the degraded two minutes).

### Fixed and added after the second verification (verify-0316)

- **Two accounts with the same local part no longer stop a correct key (verify-0316 M1).** When two or more rows of Orca's list share a local part (today: two `flux`), a key whose `id` is one of them and whose name is exactly that local part was「ずれ」and never switched — 0.3.15 switched it. Now the name matches the row of the key's own id first; the key arms and switches as before (`selectClaude <id> keep`). A key on another account's id, or a name that points only at other rows, stays「ずれ」.
- **Duplicate rows count as one account when they are the same account (item 7).** For a repoint and for the by-name display, an exact (or ≤6-char prefix) match of two or more rows is **one** account when every row has the same e-mail (local part and domain) and the same `organizationName`, none empty: the active row, else the newest `createdAt` (undecidable when `createdAt` is unreadable). Any difference, an empty or unreadable e-mail or organization → refused as before (no write). The e-mail and the organization are compared in the plugin only — a fingerprint (`same`) is what the parsed list carries; neither is ever logged or written in a report. The log's reason adds `duplicate`: `quota repoint key=<6> id=<6> -> <6> (mismatch, duplicate)`. With today's list: the `flux` key → 6b36b5; once 209fec is `dev` again, the `flux` key → 6b36b5 and the `dev` key → 209fec. After one repoint the same list does not repoint again.
- **The plugin reads Orca's running-sessions setting from Orca's settings file (item 5).** Orca's runtime socket does not publish `claudeAccountSwitchRunningSessions` (verify-cd, confirmed by verify-0316 on the real Orca: `settings.get` has no such key), so every switch needed the inspector's confirmation. Now, at the switch decision only (no cache): `settings.get` first; when it does not have the key, the plugin reads the **one** value from the SQLite file Orca keeps its settings in (`<Application Support>/orca/profiles/<activeProfileId>/profile-state.db`, table `profile_state_documents`, domain `settings`) with `/usr/bin/sqlite3 -readonly 'file:<path>?mode=ro'` — no shell, an argument array, 2 s timeout, the active profile id read from `orca-profile-index.json` (only `activeProfileId`, not logged). `keep` → the switch goes on without the confirmation; `ask` / `restart` → refused, also with the confirmation. Missing file, unreadable, spawn failure, non-zero exit, timeout, a value outside the three → not known (`null`), the confirmation decides as before. **The plugin never writes an Orca file.** One log line per switch decision: `switch: running sessions=<keep|ask|restart|not known> source=<rpc|file|none> (<spawn_failed|exit|timeout|bad_value|no_file|no_profile>)`. `readClaudeRunningSessionsPolicy`, `readClaudeRunningSessionsPolicyFile`, `runningSessionsPolicyFileReader` in `adapter-runtime/src/account-switch.ts`. Tests: keep / ask / restart / absent / broken file, the rpc value wins, the real file read once (REPORT).
- **The inspector fits 200 px in every state (verify-0316 L1).** Stop mark +「使用中」+ stale was 205 px at 260 px (headless Chrome); the stamp says「使用中 ·」and「読めなかったので前の値です」now. 114 states and combinations measured (REPORT): 179 / 192 px for Claude keys, 88 px for Codex and Grok.
- **No repoint when Orca's list has more than four accounts (verify-0316 L4).** The plugin reads the first four accounts (as before); a fifth key's id looked missing and a name matching one of the four wrote that id. Now a list longer than four is marked `truncated` and nothing is pointed; the display is as before.
- **The new tests are fast (verify-0316 L2).** The plugin's `quota.test.ts` advances the two-minute clock in one step instead of 120 one-second ticks: 15.7 s → 1.6 s.
- INSTALL.md said「読め直せず」; the key says「読み直せず」(L3). The 0.3.15 entry above had the same typo.
 
### Fixed after the third verification (verify-0316b) — the second fix of 0.3.16

- **Everything the press judged is judged again right before `accounts.selectClaude` (verify-0316b #2).** The policy read (a socket call, else up to 2 s of `sqlite3`) is a wait, and a read of the list that failed meanwhile, or a setting the app delivered meanwhile, ended in a call to the old destination. Now, after the policy read and before the call: the list is not degraded, the key's settings still say the same id, name, number and switch on, the account is still one to switch to (in the list, not by name, not「ずれ」, not needing a sign-in, not already active), and the policy still allows it (the value just read). One of them changed: no call, ✗「切り替えず / 一覧を読めず」or「切り替えず / 設定が変わった」, one log line `switch: not (degraded)` / `switch: not (changed)`. Tests: `quota-verify0316b.test.ts` of the plugin (the verifier's two shapes: degraded during the read, another id / switch off / another name during the read; the account active meanwhile →「使用中」).
- **One account = the same whole e-mail address and the same organization, nothing missing (verify-0316b #3).** Two rows count as one account only when both have an e-mail address with a non-empty local part **and domain** and the same organization — its id (`organizationUuid`) when Orca gives one, else its **whole** name, nothing cut to 320 characters. Anything missing or unreadable: not one account, nothing is decided (before: an address without a domain, or two organizations that differed only after 320 characters, were one account). The fingerprint is the whole sha256.
- **The row of a duplicated account is fixed, not the active one (verify-0316b #4).** Of two or more rows of one account the plugin points at the **earliest `createdAt`** (the smaller id when equal; a row without `createdAt` counts as later), whichever row is active, so a change of the active account points nothing again (before: the active row, so the key was rewritten on every change of the active account). **A beginning of a local part (≤6 characters) resolves one row only**: two rows, one account or two, decide nothing. Decision: the duplicate rule is kept (not removed), because with a complete identity and a fixed order no shape of the verifier's list moves a key by itself. On the list of 23:23 (no `flux` row, `dev` back, `renota2021` twice) it is the `renota2021` rows that are one account; the `flux` key has no destination and refuses until the owner signs in as flux again (tests: `quota-verify0316.test.ts` "the list of 23:23").
- **The M1 exception is narrowed (verify-0316b #5).** A key whose id names a row with the same local part as its name is not「ずれ」only when every row with that local part is the same account as that row (same whole address, domain included, and organization). A row that has the local part but not the address of the others is「ずれ」again, as in b5049eb. **A row without an e-mail address cannot be vouched for by a name: the key is「ずれ」and is not pointed again** (before: not「ずれ」and switched; the id's row and the account the name names could not be told apart). Fail-closed.
- **`activeProfileId` is one safe path segment (verify-0316b #6).** As Orca validates its own index (`profile-index-store.ts`): `/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/`, and listed. Anything else (a `/`, `\`, `..`, NUL, a leading `-`, a dot, 129 characters): `source=none (no_profile)`, nothing is spawned.
- **The file's value is read strictly (verify-0316b #1b).** Only `sqlite3`'s one trailing newline is dropped; the value must be exactly `keep`, `ask` or `restart`. A space, a tab, a CR, a second newline, another case, an empty answer: `bad_value`, `source=none` (before: trimmed, so ` keep ` and an empty value were `keep`). With `source=none` the inspector's mark decides, as in 0.3.15 — **that road is kept as it was in 0.3.15 (accepted by Orca Bots for this build) and is not changed here.**
- INSTALL.md's log example is the real line (`switch: running sessions=keep source=file`) and its flux description is today's: no flux row in the list, so the flux key refuses until the owner signs in as flux again (verify-0316b #7).



### Not changed

- Codex and Grok keys, UUIDs, the bridge protocol, `~/.orca-deck`, plugin A's code and capabilities, Orca's settings (the plugin never writes them).
- Whether `setSettings` from inside the plugin survives in the real Stream Deck app's profile is not verified here (no real app was used): REPORT.md says so.

## [0.3.15] - unreleased

A Claude account key of the Stream Deck plugin (B) now switches Orca's Claude account on a second press.「Stream Deck の Claude アカウントキーで Orca の Claude アカウントを切り替えられるようにせよ」: until 0.3.14 the key only showed the numbers. **It switches only when Orca's running-sessions setting is known to be "Never restart" (`settings.get` says `keep`) or the user ticked the inspector's one confirmation that it is** (verify-cd: the first build switched when the setting was not readable, and Orca's default `ask` turns an outside switch into a restart of the previous account's terminals). **Only B changes (0.3.14 → 0.3.15); the Orca plugin (A) keeps its code** (its `orca-plugin.json` version string follows the repo's version, as every release). The switch is one runtime call, `accounts.selectClaude` with `runningSessions: 'keep'`, on the socket B already reads through (the owner token has `accounts-admin`), so no plugin A and no new permission.

### Added

- **Claude account key: press →「切替?」, press again within 5 s → switch.** A first press shows「切替? / もう一度押す」for 5 s with the numbers the key has (it reads again only outside the shared two-minute pace: inside it the numbers are the previous read's, as a plain press's「前の値」). A second press in that time calls `accounts.selectClaude` (`accountId`, `runningSessions: 'keep'`) — only under the next bullet's condition — then reads the account list again past the pace: the account is active → ✓「切替済」; still not → ✗「切り替えず / 使用中が変わらず」(or「読め直せず」). After 5 s the key asks again. If the key's account is already the active one, the first press says「使用中」and ends (no call). Off (`このキーで切り替える` unchecked) a press only reads, as before.
- **Never switched, with ✗ and a short reason:** an account with the 0.3.5「名前と中身が違う」mark or Orca's `identityMismatch` →「ずれ」; one that needs a sign-in (`needsSignIn`) →「要ログイン」; no account id →「アカウントなし」; the account list unreadable → the failed mark only. Orca itself refuses both cases too.
- **The switch goes on only when (a) or (b).** Before the call B reads `settings.get` and looks only at `claudeAccountSwitchRunningSessions`. (a) `'keep'` → the switch goes on. (b) Not published, or the call failed, and the user ticked the inspector's confirmation「Orca の設定を Never restart にした」→ the switch goes on. Anything else — not published or failed without the confirmation, or `'ask'` / `'restart'` (which Orca says wins over the confirmation) — is ✗「設定を確認 / Orca の設定」on the key and no call (`SWITCH_WHEN_POLICY_UNKNOWN = false`: not published or failed without the confirmation never switches). The key is **not published on the runtime socket in the Orca 1.4.214 source, nor in the installed 1.4.281** (verify-cd read its `main-runtime.js`: `settings.get` returns the client settings, which do not include it), so on today's Orca (b) is the way the feature works at all. A failed `settings.get` is one line in the log (`settings.get: failed (<Error name>)`) and counts as "not known".
- **Inspector (AI の残り):「Orca の設定を Never restart にした」**, one checkbox for all four Claude account keys (one value in the Stream Deck global settings, `quotaSwitchConfirmed`; whichever key's inspector sets it), off by default, with the setting's path on one line under it. Nothing is stored on the key. It is the user's word: B cannot see Orca's setting, so set Orca to "Never restart" first (INSTALL.md), and untick it when Orca goes back to "Ask".
- **Inspector (AI の残り):「このキーで切り替える」**, on by default (saved as `switch`, a Claude key only; Codex and Grok keys keep `provider` only). It sits on the press line; the page stays within 200 px with the confirmation too (headless Chrome at 260 px: 179 px for Claude, 179 with the confirmation on, 88 for Codex, 192 with a mismatch stamp — the press sentence is now the folded hint's summary and the three windows share one line). The folded hint says how the switch works, that running Claude seats may restart unless Orca's setting is "Never restart", and that idle structured chats move on their next turn.
- **Footer clock = Orca's retry time.** When the window says a retry time (`retryAt`), the footer is「待機 <HH:mm>」with that time; else the last read. 0.3.14 showed the time of the failed read.
- **Log (one line each, ids 6 chars, no e-mail, no setting value):** `press Quota key=<6>`, `switch: armed (5s)` / `switch: already active` / `switch: not (<reason>)`, `settings.get: running sessions=<keep|ask|restart|not published|failed (<Error name>)>`, `switch: policy not known, inspector confirmation=<on|off>, SWITCH_WHEN_POLICY_UNKNOWN=false` (a switch under (b)), `accounts.selectClaude: ok active=<6>` / `failed (<Error name>)`, `account list: <ok|failed|nothing> active=<6|none> (switched|unchanged)`, `switch confirm: <on|off>` (the inspector's box; `not readable` / `not stored (<Error name>)` when the global settings cannot be reached), and per account once per change `claude quota: account <n> status=<..> errorKind=<..|none> retry=<HH:mm|->`.

### Fixed

- **A Claude account key whose `accountId` is no longer in Orca's list** (an old copy of the profile, as the「renota」key of 2026-11-29: its id is that of the Codex and Grok keys, and Orca's list has no such Claude account): when exactly one account of the list has the key's saved `name` (or e-mail local part) **exactly**, the key shows that account's numbers and the inspector says so (「アカウントが見つからない (名前で表示中)」). Display only: the press never switches a key matched by name — ✗「設定を確認 / PI で選び直す」on both presses, no call. When no account, or two or more, has the name, the key is「アカウントなし」as before and its footer now says「アカウント不在」(was empty /「未取得」in the inspector). The match is exact and case-sensitive on the local part only (`renota` ≠ `renota2021`); nothing in the profile is rewritten — the inspector's choice binds a key to an account, as before. `matchAccountByName`, `QUOTA_ACCOUNT_MISSING`, `QuotaView.matchedByName`; `quota.test.ts` (id match, one name match, two, none, exactness), `quota.test.ts` of the plugin (both presses of a name-matched key), `render.test.ts` (the footer).

### Changed

- The plugin's global settings (the slot cache, `hostAliases`, the confirmation above) are written as read → merge → write, one write at a time (verify-cf §1.3: two overlapping writes could each read the old value and the last one stored dropped the other's key). `src/global-settings.ts`; `global-settings.test.ts` pins two writes at once keeping both keys.
- `QuotaCache.refresh(force)` reads again even inside the 2-minute window (after a switch) and waits for a read in flight; `QuotaView` carries `needsSignIn` and `identityMismatch`; `renderQuotaMark` draws a word on the quota key with the kept-mark band.

### Not changed

- Codex and Grok keys (no switch, no account), UUIDs of the actions, the bridge protocol, `~/.orca-deck`, plugin A's code and capabilities.
- Nothing was switched on a real Orca for this release: the tests use a fake RPC; the Orca source (1.4.214; the installed app is 1.4.281) is the only evidence of what `accounts.selectClaude` and `runningSessions: 'keep'` do.

## [0.3.14] - unreleased

A Bot key now switches Orca's window to the Bot.「STREAM DECKのボタンを表示だけでなく切り替えとして有効にせよ」「Botボタンを押しても切り替わらない」: the press reached the plugin and Orca accepted `session.tabs.activate`, but Orca's window drops a tab selection for a workspace it does not show, so from another workspace the screen never moved (0.3.13 said「Chat を選択 / 別の場所なら前だけ」, a guess). 0.3.14 shows the workspace first, through the Orca-side plugin, and then selects the tab. **Both plugins change: the Orca plugin (A) goes 0.3.2 → 0.3.14, the Stream Deck plugin (B) 0.3.13 → 0.3.14.** With an A older than 0.3.14 the Bot key does not switch: it shows ✗ and「Orca 側の更新待ち」.

### Added

- **Bridge protocol minor 6: `openWorkspace` (B → A) and `openWorkspaceResult` (A → B).** For a Bot key press, B asks A to show a folder workspace in Orca's window; A calls the plugin host API `workspace.open` with exactly that `workspaceId` (`folder:<id>`) and nothing else, and answers `ok`, or `unavailable` (this Orca has no such host API) or `refused` (Orca did not open it, or the id was not `folder:<id>`, which A refuses without asking Orca). B sends it only to a connected A of minor 6 or more and waits at most 5 s. A's capabilities are unchanged (`agent:read`, `workspace:write` already covers `workspace.open`), so this adds no permission.
- **Orca plugin 0.3.14** (`orca-plugin/main.mjs`): the minor 6 answer above (`openWorkspaceInHost`), the third host call of the plugin beside `commands.run` and `statusBar.update`.

### Changed

- **Bot key: a press shows the Bot (`switched` is the OK mark).** `bots.list` → `session.tabs.list` (the Home Chat tab must be open: nothing is opened) → `openWorkspace` through A → `session.tabs.activate` (navigation `host`). The OK mark (✓) only when Orca accepted both the workspace open **and** the tab selection — for a folder workspace that exists once, on this Mac, that is the workspace shown and the tab selected; it is not a confirmation from the window (a folder id known on two hosts makes `workspace.open` answer ok without activating, and the tab selection has no ack), so the mark can be ✓ while the window stayed put in that case. Every other outcome is the alert (✗) with what happened on the key for 2.5 s:「開いていません / 切り替えず」(no open Home Chat tab, nothing switched),「Home Chat なし / 切り替えず」,「Bot が見つからない」,「切り替えず / Orca 側の更新待ち」(no A connected, or an A older than 0.3.14: the tab is not selected either),「切り替えず / Orca が答えない」(A did not answer in 5 s),「切り替えず / 作業場所を開けない」(`workspace.open` refused or unavailable),「Chat を選べない / 作業場所は切り替え」(the workspace was shown, the tab selection failed),「Orca を読めない / 切り替えず」(the runtime could not be read). A key with no runtime route still only raises Orca (✓,「Orca を前に出した」). No mark speaks of a possibility any more.
- **Log: one line per step of a Bot press.** `press Bot key=<6 chars>` (keyDown), then one line each for `bots.list`, the tab check (`tab: Home Chat open` / `tab: Home Chat not open`), the workspace (`open workspace: ok` / `open workspace: <reason>`), the activation (`activate: ok` / `activate: failed (<Error name>)`), then `press Bot key=<6 chars> bot=<key> -> <outcome>` and `press Bot key=<6 chars> -> ok|failed <ms>`. Ids stay at 6 characters; no chat text, name or session id is logged. A logs `workspace open: ok` or `workspace open: refused (<Orca's reason, 200 chars at most>)`.
- **Bot inspector:**「押すと Orca を前に出し、その Bot の作業場所に切り替えて、開いている Home Chat を選びます (Orca 側の plugin が 0.3.14 以降であること)。chat は開きません。✓ は Orca が両方受け付けたとき (画面まで確認したわけではない)、それ以外は ✗ と理由がキーに 2.5 秒出ます。」

### Not changed

- The key still calls none of `bots.chat.open`, `agentSession.reveal`, `orca://bot`, nor anything that creates, sends or marks a chat (`BOT_CHAT_SHOW_METHODS` is the same three runtime methods). The switch activates the Bot's folder workspace the way the sidebar does at its core, but by a shorter path than a sidebar click (no path guard, no initial surface, no sidebar reveal): Orca persists the active workspace, what becomes visible may be treated as seen, and existing terminals of that workspace that sleep or lost their connection may wake or reconnect. This path creates no new terminal.
- UUIDs of the Stream Deck actions, the Orca plugin id, its capabilities, `~/.orca-deck`, the profiles.

### Not checked on the device

Nothing was tried on a Stream Deck or in Orca: the switch itself (`workspace.open` → `session.tabs.activate` in the same window) is from Orca's source and the tests (real bridge socket, fake A and fake runtime). Whether a Bot whose folder workspace is on a remote/paired host can be shown this way is open: `workspace.open` takes no host, so an id that exists on two hosts may activate nothing while answering ok, and the key shows ✓ for it. Not added: reading the selected tab back after the activation (`session.tabs.list` carries the window's published `activeTabId`, but the window publishes it some time after the activation, so a read right after it would report the old selection; waiting for it would be a new behaviour with its own wait).

## [0.3.13] - unreleased

The non-author review of 0.3.12 (`verify-bm`) found one place where the Property Inspector's console still printed an id-shaped value whole, and that the new kept mark's band covered the top of the key's footer. Both (中 1・低 1) are fixed here; nothing else changed.

### Fixed

- **Property Inspector console: an id-shaped `event` or `type` is cut to its first 6 characters like every other id (中-1).** 0.3.12 stopped the console from printing a dropped frame's context, payload or parser quote, but `event` and `payload.type` were printed whole when they looked like a plain word, and a Stream Deck action context (a UUID, 36 characters) fits that shape: `pi: dropped frame (event AB6415F0-1234-4abc-9def-0123456789ab, 48 chars)`. The rule is now the same for every string that comes from outside: a name of plain word characters is cut to its first 6 characters (`event didRec`, `type AB6415`), anything else is said by its type. A host never sends such a frame (the event and type names are fixed), so this closes the last log path, not a reachable leak.
- **AI の残り kept mark: the band no longer covers the footer (低-1).** The band drawn by 0.3.12 ran from y 38 to 118 and was added after the key's own image, so it hid the top of the footer's reset / clock glyph (drawn from y 115) and flattened the top of the footer text (`あと1時間`, `21:00`) for the mark's 1.3 s. The band now ends at y 110 (height 72) and its two lines moved up by 3 px (`前の値` at y 67, the wait at y 94), still inside the band at the minimum size. The sample `samples/keys-quota-kept.png` was rendered again and the footer checked by eye in the four states (reset, stale clock, waiting clock, unknown wait).

### Not checked on the device

As for 0.3.12: nothing was tried on a Stream Deck, and no Orca was called. The band's look with the device's font is from a headless render (Arial).

## [0.3.12] - 2026-11-29

The non-author review of 0.3.11 (`verify-bk`) found that one press still had no visible answer, two log paths could carry a whole id, and the Pane list label was still cut in the real list. All four findings (高 1・中 1・低 2) are fixed here; nothing else changed.

### Fixed

- **AI の残り (Claude・Codex・Grok): a press inside the two-minute interval is seen (高-1).** 0.3.11 answered such a press `kept` and showed nothing: neither the OK mark nor the alert is true when nothing new was read, and no third mark existed. The key now shows, for 1.3 s, its own image with an opaque band over the rows between the number and the date line:「前の値」and how long a new read waits (`あと45秒`・`あと2分`, else `2 分待ち` when the wait is not known). Neutral on purpose: it claims neither success nor failure. The log line is unchanged (`press Quota key=…… -> kept 3ms`), the read is still bounded by the shared interval, and the band's lines are kept inside the key whatever the font (shrunk, else ellipsized). `QuotaCache.nextReadInMs` tells the wait.
- **No log carries a whole id when Orca's reply is malformed (中-1; two paths that were there since 0.3.6).** A terminal, worktree or agent entry that does not parse is still dropped and reported (`orca terminal list: skipped terminals[1] (term_0): leafId invalid_type`), but the id in that line is cut to its first 6 characters like every other id in the plugin log (it was the whole handle / worktreeId / paneKey). The Property Inspector's browser console no longer prints a dropped frame's content (whole action contexts, a payload's text): it says what kind of frame, why it was dropped and how long it is (`pi: dropped frame (context for another action (2 known here), 91 chars)`), and a reply that failed to render logs the error's name, not its stack (a JSON parser's message quotes the frame). The inspector's hint line still shows the message to the user, except for a frame that is not JSON.
- **Pane inspector: a long host > repo > branch label is cut to the room the real list has, measured by the browser (低-1).** 0.3.11 cut it to 24 ems by an estimate; the real list (headless Chrome, 260 px pane) draws a group label in bold and still lost the last character (243 px in 235 px). The page now measures each text with a canvas in the list's own font, bold, and cuts to the list's inner width less 14 px (228 px at 260 px). The branch name is kept whole when it fits with the host beside it (the host keeps 6 ems when it can, else 2 characters: `local …wip/20261128-agent-deck-v034`); a branch that fits neither way is cut from its start with the host's 6 ems beside it. The cut is now checked in the drawn list, not only against the same estimate: `scripts/pi-label-fit.mjs` renders the page in headless Chrome and the integration test runs it (skipped where Chrome is not installed).
- **`info-key.test.ts`: the `PressResult` type and its count include `kept` (低-2).** The test typed a result as `ok | failed | nothing` and counted three while the implementation answered `kept` too. The type is read from the implementation now, so it cannot fall behind again.

### Not checked on the device

The kept mark, the log lines and the label cut are from the code, unit tests and headless Chrome; nothing was tried on a Stream Deck, and no Orca was called (the tests run on fakes). The band's look on the device's font (the headless render uses Arial) and Stream Deck's own list font for the label cut were not seen.

## [0.3.11] - 2026-11-29

The non-author review of 0.3.10 (`verify-bi`) found two holes in「押せば成功・失敗が見え、記録が残る」and the inspector height rule still broken for two inspectors. All four are fixed here; nothing else about what a press does changed.

### Fixed

- **A keyUp whose keyDown never arrived is a tap on every key, not only on Pane keys (高-1).** 0.3.10 took such a release as a tap for a Pane key only; Status, AI の残り (Claude・Codex・Grok), Attention and Bot keys dropped it in silence, with no log line. The handling now sits in the one base class all four extend (`InfoKey.onKeyUp`): a release whose press was seen does nothing (the press acted on keyDown, so nothing runs twice); a release with no press before it is logged as `keyUp without keyDown <kind> key=……: taken as a tap` and acted on exactly as a press would be (OK mark, alert or the key's mark, and the `press … -> ok|failed|nothing|kept` line). These four keys have no hold, so a release is never a hold's. Limit, unchanged and unavoidable: a press that was physically a hold but whose keyDown was dropped cannot be told from a tap.
- **Status key: OK only for a listing that was read now (高-2).** `DeckController.refresh` keeps the keys' last view and does not throw when Orca is down, answers something that does not parse, or hangs past its deadline, and it asks nothing when a read just ran; 0.3.10 said OK after every one of these. The controller now tells how the last refresh ended (`readOutcome()`: `ok` / `failed` / `reused` / `timeout`), a press reads with `force` (never a read that was just done), and the key shows the alert and logs `-> failed` unless the outcome is `ok`.
- **Attention key:「待ちなし」only when Orca was read and nothing waits (高-2).** An unreadable Orca lists no urgent panes, so 0.3.10 showed the green OK over「待ちなし」for Orca down too. A press now reads first (`force`); when the read did not end `ok` the key shows the alert (`-> failed`). The OK over「待ちなし」is shown only after a fresh listing with nothing urgent in it.
- **AI の残り keys: OK only for numbers that were read now (高-2).** `QuotaCache` swallows a failed read (the keys show the last good values) and reads nothing within the shared two-minute interval; 0.3.10 said OK in both cases. The cache now tells how the last `refresh` ended (`outcome`: `ok` / `failed` / `reused`), and a press shows: a fresh read → the OK mark; a failed read → the alert (`-> failed`); within the interval → no mark and `-> kept` (nothing new was read, so nothing can be vouched for; the key's image already says「前の値」when the last read failed).
- **Pane inspector: a long host > repo > branch label is cut from the middle with `…`, so the end of the branch name stays readable (低-1).** The native list cut it at its right edge with no sign (`…wip/20261128-a`), as it had since before 0.3.10. The label is now cut before it is given to the list: the last segment (the branch) is kept whole when it fits, the host at the start keeps at least 6 ems, `…` marks the cut. The path itself is unchanged (it still groups the panes; only the label shown is shortened).

### Changed

- **Every inspector fits a Stream Deck + settings pane of 200 px (中-1), measured in headless Chrome at 260 px wide.** No setting was taken away.
  - AI の残り: 436 → **198 px** (Claude), 321 → **152 px** (Codex). The heading is gone (the inspector's own title says「AI の残り」; Pane and Bot have none either); each setting is one line (caption left, control right); the three windows (5時間・週・Fable, or 5時間・週・月) are on one line with the reset line below; the long hint is folded behind one line「キーに出るものと読み取りの間隔」(a click opens it); the name box's explanation is its tooltip; the press line is one line:「押すと数字を読み直します (OK の印)。切り替えはしません (表示だけ)。」
  - Setup (Status): 199 → **132 px** (two checks), 308 → **181 px** (a failed check with its fix button, a warning and an ok one). One line per check: mark, label, then the reason and「Fix: …」beside it (grey, wrapping to two lines at the most); the fix button sits on the check's line instead of on a line of its own.
  - Pane 185 / 199 px and Bot 197 px as in 0.3.10 (already within 200 px; not changed).

### Not checked on the device

The OK and alert marks, the keyUp rescue and the inspector heights are from the code, unit tests and headless Chrome; nothing was tried on a Stream Deck, and no Orca was called (the tests run on fakes).

## [0.3.10] - 2026-11-29

A press on a key is now seen to arrive. The report「STREAM DECK は表示だけでボタンが効いていない」had four causes stacked: the Status and AI の残り keys read again but showed nothing and logged nothing, a Bot key only brought Orca forward (nothing to see when it is already in front), an Attention key with nothing waiting did nothing, and a Pane key with no pane did nothing either.

### Fixed

- **Status and AI の残り keys (Claude・Codex・Grok): a press is answered.** The key still reads again now; it now ends with Stream Deck's OK mark, or the alert when the read failed, and the press is written to the plugin log (`press Status key=ab6415 -> ok 12ms`). 0.3.6–0.3.9 showed nothing on the key and left no log line.
- **Attention key with nothing waiting:** a press shows a green「OK」over「待ちなし」for a moment (no alert: nothing waiting is not a failure) and is logged as `nothing`. With panes waiting it focuses the next one as before, then the OK mark.
- **Bot keys: the key says what a press did, for 2.5 s, and never an OK mark for a switch it cannot vouch for.** Orca accepted selecting the open Home Chat's tab:「Chat を選択 / 別の場所なら前だけ」(which workspace the window shows cannot be read, 0.3.9; the cross-workspace switch is being looked at separately). The tab is not open:「開いていません / Orca を前に出した」. The Bot has no chat:「Home Chat なし / Orca を前に出した」. The Bot was renamed:「Bot が見つからない」. Nothing could be read: Orca came forward, and only then「Orca を前に出した」with the OK mark. Orca refused the selection: the alert, with「Chat を選べない」. Each line is kept within the key's width (a longer one is squeezed). The log says the same in a word (`activated`, `not-open`, `no-chat`, `missing`, `raised only`, `failed`). What a press does is unchanged (0.3.9): no chat is opened, nothing is sent.
- **Pane key with no pane (「空き」):** the key says「割り当てなし」for 3 s and shows the alert, instead of doing nothing in silence, and the log says `press slot=… -> unmmapped`… (`-> unmapped`). The key image says「空き」where a pane's name would be (24 px, light grey), so an empty key is told from a dead one at a glance. A key whose pane cannot be focused still shows the alert as before.
- **Pane key pressed but only the release arrived:** on the device, Bot presses reached the plugin but Pane presses left no line at all; the pane key dropped a release whose press it never got. Such a release is now taken as a tap (a hold's release is still told apart, since the hold fired) and logged as `keyUp without keyDown slot=…: taken as a tap`.
- **Empty keys say why they stay empty:** auto-fill only places agent panes that are on no key; with none free the other keys stayed blank without a word. The log now says so once per situation: `autofill: 3 keys stay empty (s3 s4 s5): no agent pane is free (17 panes listed, 14 on keys, 0 taken off a key by you)`. No change to what is filled: a key with no free agent pane stays「空き」(the inspector's list shows shells too and can pin one by hand).
- **Plugin log:** every press is logged before and after, for all five keys. Every key's `appear` / `disappear` is logged too (with its slot and, for a Pane key, its column and row), and every device connect / disconnect: so a key that is not on the deck can be told from a press that never arrived. A key released with no press before it is logged as `keyUp without keyDown slot=…` (a sign that the key down never reached the plugin). The line about a freed slot names the pane the slot showed instead of `pane undefined` (0.3.6–0.3.9, for every key that left the deck with a profile switch). Every id in a log line is cut to its first 6 characters; e-mail addresses and tokens were never logged and are not now.
- **Changelog:** the 0.3.8 heading was overwritten by 0.3.9 and 0.3.8's note (which said a press switches Orca to the Bot's chat, unconditionally) was left under 0.3.9. Both are set right below; the 0.3.9 correction stands.

### Added

- **A clue when the deck is not on Orca's page.** With the Stream Deck window open, the deck switches to the generic profile, where only an Attention key of ours sits, and every Pane key disappears. For a minute after the last Pane key went, each Attention key (the generic page's too) carries a note over its top:「Pane キー不在 · 窓を閉じ/Orca を選ぶ」. The plugin cannot see which profile or page is shown (the SDK does not expose it), so this is inferred from keys vanishing and also shows for a minute after turning to the quota page; it says nothing about why the Stream Deck app itself does not switch back.

### Changed

- **Every inspector says what a press does, in one line (「押すと …」):** Pane「押すと Orca を前に出し、pane を選びます。長押しは panel。空きキーは「割り当てなし」×。」, Status「押すと今すぐ読み直します (Check again と同じ)。」, AI の残り「キーを押すと数字を読み直します (OK の印)。…」, Bot keeps its 0.3.9 sentence as its own line. The Pane inspector drops the「Pane」caption above its list and sets its hint to 10 px to stay within 200 px (185 / 199 px at 260 px wide, 0.3.9: 173 / 194; with the「Pane」caption above the list it was 213 px); Bot 197 px, Status 199 px with two checks (0.3.9: 183). The AI の残り inspector was 451 px before and is 436 px now (it has never fit one pane).

Not checked on the device: the OK and alert marks, the「空き」label and the inspector heights are from headless Chrome and the SDK's documented behaviour, not from a Stream Deck in hand.

## [0.3.9] - 2026-11-28

### Fixed

- **Bot keys: the 0.3.8 note said more than Orca does.** A press selects the tab of the Bot's open Home Chat, and Orca's window switches to it only while it already shows that Bot's workspace. From another workspace (a coding session, another Bot) Orca keeps what it shows and only comes forward, because Orca's window drops a tab selection for a workspace it is not showing (`terminal-ui-routing-ipc-bridge.ts`), no runtime method switches a folder workspace into view (`worktree.activate` never matches one) and none reports which workspace is in view. So the key cannot tell「switched」from「not switched」and claims neither: its outcome is now `activated` (Orca accepted the selection), the inspector's hint says when the window switches, and the key still says nothing in that case. What it does is unchanged: it opens no chat, sends nothing and marks nothing seen (`bots.chat.open`, `agentSession.reveal` and the `orca://bot` link are never called), and a chat that is not open gets「開いていません」for a moment. Checked on Orca's public source (`main` e7f001a3), not on a running Orca.
- **Bot inspector:「選ぶ…」now takes the path the way Stream Deck's property inspector passes it.** The file input's value is `C:\fakepath\` followed by the absolute path, URL-encoded (how sdpi-components reads it); the key strips the prefix, decodes it and saves it only when it is an absolute path. `File.path` and `webkitRelativePath` are kept for older hosts; a bare file name is still not a path and the inspector says to type it. Not yet seen on the device.
- **Bot inspector: the page fits a short settings pane in every state.** With「Needs you 12 · 前の値 · 絵を読めない」all on the state line the page was 213 px at 260 px wide; the hint is 10 px now and the four states measure 181, 181, 181 and 198 px (headless Chrome). The hint also no longer says a press only brings Orca forward.
- **Bot key marks:** pressing again inside the 1.5 s「開いていません」no longer lets the first press's timer end the second mark early, and a key that takes no image (gone from the deck, the app asleep) is caught instead of throwing.
- **Bot key picture:** a path that could not be read is read again when the key's settings come again (the inspector opened, the path sent again), so a file that appeared or was fixed is found without restarting the plugin; a picture that was read is kept as before. Two quick path changes can no longer leave the older picture on the key.


## [0.3.8] - 2026-11-28

### Added

- **Bot keys: a press asks Orca to select the tab of the Bot's Home Chat when that tab is already open**, and brings Orca forward as before. That changes which tab is looked at and nothing else: nothing is sent to the Bot, no chat is created or replaced, no thread is marked seen, and `bots.chat.open`, `agentSession.reveal` and the `orca://bot` link are never called. When the chat's tab is not open, the Bot has no chat, the runtime cannot be read or the switch fails, Orca is only brought forward. Orca's window follows the selection only while it already shows that Bot's workspace; this release's note said「switches Orca to the Bot's Home Chat」without that condition, which 0.3.9 corrected (see there). The Pane keys are unchanged. The two quota key tests that compared a fixed time with the real clock now run on a fake clock set to that time.

## [0.3.7] - 2026-11-28

### Added

- **Bot keys: your own picture for the key.** The Orca Bot inspector has one more row,「絵」: the path of a PNG or JPEG file on your machine (typed, or picked with the file picker when the host passes the path). Only the path is saved. With a picture the key draws it round in place of the Bot's mark; the ring, the Needs-you count, the「?」and the name stay as they are, and a key with an empty path looks exactly as before. The file is read when the path changes and when the plugin starts, never on every redraw, and nothing but that one file is read. A file that is missing, damaged or over 5 MB leaves the key on its own mark (the inspector says「絵を読めない」) and the key keeps working. The plugin ships no picture; what a key shows is up to the path you give it.

## [0.3.6] - unreleased

Orca Bot keys, auto-fill back on, and two fixes: every pane Orca lists reaches the deck again, and the Pane inspector fits a short settings pane.

### Added

- **New action「Orca Bot」(`pl.1am.orca-agent-deck.bot`):** one key per Bot, picked in the inspector from the three Bots (Orca Bots, Cursorvers, 杏林 救急救命学科). The ring shows what the Bot does: blue while an agent of the Bot works, orange when something needs you (with the count when Orca's runtime reports one), grey when idle, and a「?」when no Bot of that name exists any more (a renamed Bot is shown as missing, never as another Bot). A press only brings Orca forward. It opens no chat: Orca's own way to open a Bot's Home (`bots.chat.open`) may create the Home Chat and may send the Bot its first kickoff again, so the key does not call it. Needs-you counts come from Orca's runtime socket only; over the CLI a needs state has no number.
- **Auto-fill is back on** (off since 0.1.0): a Pane key that is neither pinned nor fixed empty shows the next agent pane that is on no other key. Pinned keys and panes you took off a key are never touched. The 0.1.0 note ("it did not fill keys on a second machine") records nothing more; by the code, a key stays empty whenever no agent pane is free (every agent pane is on a key already), which is still true for such a profile and is not a fault.
- **Page 2 layout (plan A):** the top row's three keys are the Bot keys and the other five Pane keys fill automatically. See REPORT.md for the Stream Deck app steps; the profile is not rewritten by the plugin.

### Changed

- **Pane inspector:** the list shows five rows instead of ten and sits below the search field and the two buttons, so the whole inspector is visible in a Stream Deck + settings pane of about 200 px. Both buttons are always there:「空にする (固定)」empties the key and keeps it empty,「自動に戻す」hands it back to auto-fill. With auto-fill off the latter is disabled and the hint says why.
- **Codex and Grok quota settings:** a Codex or Grok key now stores the AI only (`{provider}`), no Claude account number, account id or name. An existing such profile keeps whatever it holds; the key ignores those fields and nothing is rewritten until the inspector configures the key (which then trims them). The 0.3.4 number-only *Claude* key is still migrated once on `willAppear`, as before.
- **exitCause:** Orca 1.4.279 lists why a pane's process ended as an object (`{kind: exited, exitCode}`), which 0.3.5 rejected, so those terminals were dropped from the pane list (`exitCause invalid_type`, 3 of 14 on the user's machine). The object is now read onto the three values the deck knows: a non-zero exit is an error, a zero exit clean, a signal a crash, and `operator_close` / `unknown` nothing. No listed terminal is dropped for its exit cause any more.

### Fixed

- **Pane list shorter than Orca's:** the fix above restores the panes that ended with `operator_close` to the inspector's list.
- **A key that lost its pane to a pin kept its position:** when a pin moved a pane off another key, that key was removed from the settings together with its saved position, so after a refill (now that auto-fill is on) and a restart the key at that position inherited nothing and could show another pane. Such a key now stays as an empty automatic key with its position.

## [0.3.5] - 2026-11-28

Codex and Grok usage keys, and Japanese zero-state copy on the Status and Attention keys.

### Added

- **Codex and Grok in「AI の残り」:** the quota action now has an AI selector. Claude remains the default; Codex and Grok use Orca's provider-wide read and hide the account control. The large number is now the weekly all-model total, labelled「週」, and its reset line is the weekly reset. When the weekly value is missing the key shows a dash rather than falling back to another window.
- **Stable Claude account keys:** number-only 0.3.4 keys are migrated once to the matching account id (a unique exact short-name match first, then the old number in Orca's current order). Keys whose id disappears show a missing-account warning instead of falling onto another account, and the property inspector lists accounts in creation order by their local-part names.
- **Grok sign-in expiry:** a current Grok sign-in error replaces the digits with「要サインイン」and one warning-coloured rail instead of pretending the quota is zero or unknown.
- **Quota key legibility:** the weekly window is identified in the weekly reset line instead of a separate caption crowded into the bar rows; the Grok sign-in notice fits inside the key edge margins.
- **Claude usage errors:** error records keep Orca's last usage windows dimmed when available, and the key explains the failure with a short Japanese reason and time (`待機` for rate limiting, `失敗` otherwise); successful reads older than 15 minutes are marked `旧値`.
- **Footer/version legibility:** quota footer labels are tightened so the longest reset/error text stays inside the key, and Status no longer shows Orca's bare application version beside the health caption.

### Changed

- **Attention key Japanese copy:**「all calm」is now「待ちなし」,「need you」is「手待ち」, and「errors」is「エラー」.
- **Status key Japanese copy:** common health captions now use Japanese such as「即時更新」「更新おそめ」「Orca 停止中」and「ホスト停止」.

## [0.3.4] - unreleased

The approved black refine-3 key artwork, with the quota key reading all three Claude windows.

### Changed

- **Every key redrawn (refine-3):** a flat near-black ground, white text and marks, and one segmented colour rail for the state. Gradients and the quota key's dot-matrix character are gone.
- **「Claude の残り」keys:** 5時間, 週 and Fable each get a thin bar; the big number is the smallest remaining share, and the reset line is that window's relative reset (「あと3日」「あと5時間」「あと40分」).
- **Account names:** an empty short-name setting falls back to the part of the account's e-mail address before @. The address itself is never drawn or sent to the property inspector.
- **Version reporting:** the Orca plugin reads its version from its own `orca-plugin.json`, so the bridge log cannot drift from the installed manifest.

## [0.3.3] - unreleased

A new look for the keys, and a key for Claude's remaining use. Version 0.3.3.0, so a Stream Deck that still has 0.3.2 can tell them apart.

### Added

- **New action「Claude の残り」(Claude's remaining):** one account per key, the lower of the weekly and Fable shares as one number, the reset time, and a Claude character whose face follows the quota.
- **Version 0.3.3** across the Stream Deck plugin, the Orca plugin and their manifests.

### Changed

- **Every key redrawn (A-neo):** nothing smaller than 22 px, main text 28 px, pane names two lines of 24–28 px that end in an ellipsis instead of running off the key.
- **「Claude の残り」keys:** the number is white on every ground, and the character is 44 px wide so its face reads on the key.
- **Status key:** without the Orca plugin the caption「slow updates <version>」now breaks before the version (「slow updates」/「1.4.245」) instead of being cut to「…」.

## [0.3.2] - 2026-11-22

Three fixes for the Agent Deck panel and for keys of paired servers.

### Fixed

- **Deck keys work again right after you hide the Agent Deck panel in Orca.** A tap no longer does nothing for a few seconds.
- **Cmd+Option+K and the Agent Deck status bar button hide the panel again when it is open**, also after it has been on screen for a while.
- **Keys of a paired server recover at the next refresh after a network hiccup, instead of staying grey.** One failed read no longer marks every paired server down, and a refresh that hangs no longer freezes the keys.

### Changed

- **Known issues:** a Codex reply that ends with a question shows as finished; the deck does not read message text to tell.

## [0.3.1] - 2026-11-16

### Changed

- **Orca catalog listing.** A clearer plugin description, a reworded caption and a new desk photo in the gallery.
- **Marketplace materials.** Rewritten listing copy, an OpenDeck description, release notes and a renumbered gallery with the desk image first.
- **Shorter README** with a new demo video.
- **More stable replay tests.** The plugin B replay suite waits for inspector replies to settle before each step.
- **Version 0.3.1** across the Stream Deck plugin, the Orca plugin and their manifests.

### Fixed

- **manifest:** switch to SDKVersion 3 for Marketplace DRM

## [0.3.0] - 2026-11-14

Map keys from inside Orca, see at a glance which agent is on each key, and switch between the Elgato app and OpenDeck without losing your setup.

### Added

- **Agent Deck panel in Orca.** Your deck as a grid of numbered keys in Orca's right sidebar, laid out like the real thing (MK.2, XL, Mini, Neo, ...). Click a key, pick a pane, done. Search panes by title, tab, agent or host. Picking a pane that is already on another key moves it, so a pane is never on two keys.
- **Open the panel from anywhere.** Hold a deck key, click "Agent Deck" in Orca's status bar, run "Agent Deck: Open panel" or press Cmd+Alt+K (Ctrl+Alt+K on Windows and Linux). It opens at the key of the pane you are in. Press again to hide the sidebar. While a key is open in the panel, tapping a deck key selects it there instead of focusing its pane.
- **Agent icons on keys.** Pane keys show the agent's own icon for 40+ agents, among them Codex, Cursor, Gemini, Copilot, OpenCode, Droid, Devin, Amp, Kimi and Cline. Claude Code, plain shells and tmux keep their drawn glyph. The logos belong to their owners, see `NOTICE.md`.
- **Elgato app or OpenDeck, your choice.** The plugin recognizes which app is running on macOS, Windows and Linux, and your key mappings carry over when you switch between them.
- **Clearer setup.** The Status key tells you when the Orca plugin is missing, and the Setup tab has a button that installs it. "Check again" shows that it is running, when it last finished, and names the paired servers it could not reach. Both plugins ask you to update when their versions do not match, instead of failing quietly.
- **Event recording for bug reports.** "Agent Deck: Record events" captures what Orca sends the plugin, for up to 10 minutes or 5 MB. It stores only pane ids, states and timestamps: never terminal content, titles, branch names, paths or tokens.
- **Verified downloads.** Release files carry GitHub build attestations. See "Verify the download" in `docs/install.md`.

### Changed

- **One way to map a key.** Holding a deck key opens the panel at that key, for local, SSH and paired-server panes alike. The deck's own "Assign here" mode is gone. If the panel cannot open, the key says "Map in Orca".
- **Fewer permissions.** The Orca plugin asks only for what it uses. Orca will ask you to accept the access once more on update.
- **Needs Orca 1.4.248 or newer.** Older Orca keeps getting v0.2.2 from the catalog.
- **"Hosts down" counts only hosts you use.** A host counts when it last showed a worktree, terminal or agent, or when a key points to it. An unused SSH host or paired server no longer shows as down.
- **Windows: a key press brings Orca to the front.**
- **"Needs you" everywhere.** A key waiting for permission always reads "needs you", whichever way the status arrived.
- **Lighter animation.** The working spinner is smoother with up to two keys working, and keys with nothing to animate no longer repaint.
- **Same look on every OS.** Key text prefers Liberation Sans and DejaVu Sans, so labels lay out the same on Linux and Windows.

### Fixed

- Switching between the Elgato app and OpenDeck left an orphaned plugin behind and nothing synced. Both sides now notice within a few seconds and reconnect.
- The panel says "The Stream Deck plugin is not running." within about 2 seconds of the plugin going away, and shows the grid again by itself when it is back.
- Mapping a pane while Orca showed an SSH host or paired server mapped the first local pane instead. Remote panes are now matched by host, and "Use the focused pane" follows the pane you actually see.
- A pane could end up on two keys. It is now on one key only, and existing mapping files are cleaned on load.
- An agent that crashed showed as "offline" and the Attention key stayed calm. It now shows as an error and counts.
- A key press during an Orca restart failed. It now retries with the new terminal handle.
- The Status key counted a paired server's runtime peers as hosts down, and missed paired servers whose id needs encoding.
- An Orca plugin installed from a local folder was reported as missing.
- On Windows, an `orca.cmd` launcher on `PATH` would not start with recent Node.
- The Setup tab no longer scrolls sideways, and its result marks render on every system.

## [0.2.2] - 2026-11-12

### Fixed

- A shell tab without a title (common after an Orca restart) no longer breaks the whole listing, which made the Status key say "Orca not running" and emptied the pane keys. Fields Orca leaves out read as defaults, and one bad entry is skipped instead of failing the rest.
- When Orca answers but a listing does not parse, the Status key says "unexpected Orca response" and the keys keep their last good state.
- An SSH host with worktrees but no terminals no longer shows as "host down".

## [0.2.1] - 2026-11-11

Renamed to Agent Deck for Orca.

### Changed

- The plugin is now "Agent Deck for Orca": Orca's plugin directory reserves names that start with "Orca" for official plugins. The Orca commands are "Agent Deck: Map pane to key", "Unmap pane" and "Show status". Plugin ids are unchanged, so existing installs update in place and keep their key mappings.

## [0.2.0] - 2026-11-10

Windows and Linux support.

### Added

- **Windows.** Windows 10 or newer, tested with Stream Deck Neo on Windows 11. Reads Orca over the named pipe and finds the per-user Orca install.
- **Linux through [OpenDeck](https://github.com/nekename/opendeck).** Tested with Stream Deck MK.2 on Ubuntu 22.04, same package, same behaviour. Under X11 with `xdotool` or `wmctrl` installed, a key press raises the Orca window.

### Fixed

- Windows: a missing or empty `APPDATA` no longer puts the bridge and mapping files in the wrong folder, and the plugin no longer looks for `orca` in folders another local account could create.
- Linux X11: only the Orca window is raised, not `orca-ide` windows.
- Windows: the bridge and runtime files must be regular files. A symlink is refused, as on macOS.

## [0.1.2] - 2026-11-08

### Removed

- The bundled Stream Deck Mobile key profile: Orca's plugin catalog rejects releases with binary files. Drag the Pane, Status and Attention actions onto keys instead.

## [0.1.1] - 2026-11-08

### Fixed

- Orca's "Install from Git" works with the repository URL (`https://github.com/1am/orca-agent-deck`).

## [0.1.0] - 2026-11-08

First public release.

### Added

- Pane keys show each pane's state (working, needs input, awaiting reply, done, error, offline) and focus the pane in Orca on press. The focused pane's key is drawn light with a state-coloured frame.
- Hold a key to assign the selected pane, or pick one from the searchable pane picker.
- The Attention key counts the panes that need you. The Status key shows setup checks.
- Shell panes without an agent show working while they print and done when the output stops.
- Panes on SSH hosts and paired Orca servers, with host aliases for SSH hosts.
- Local tmux and tmux in Orca SSH worktrees, one agent per tmux session: see `docs/working-with-tmux.md` and `docs/known-issues.md`.
- Key mappings survive a plugin reinstall.
- The Orca plugin pushes agent status to the deck as it changes, with "Map pane", "Unmap pane" and "Show status" commands.
- Pressing a key raises Orca on macOS without the Accessibility permission.
- Both plugins share one version. GitHub releases ship checksums and `collect-diagnostics.mjs`.
