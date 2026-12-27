# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

Voltran is a local orchestrator for agent CLIs and terminals: a Node daemon owns every terminal, and a
React web UI shows them as projects → sessions → split panes. See README.md for the user-facing
behaviour.

## Commands

```bash
npm install                      # postinstall makes node-pty's spawn-helper executable (else "posix_spawnp failed")
                                 # prepare sets core.hooksPath to .githooks (pre-commit, commit-msg, pre-push)
npm test                         # vitest, all packages
npm run test:e2e                 # builds the UI, then the browser tests in e2e/ (headless Chrome)
npx vitest run packages/daemon/src/panes.test.ts -t "persists scrollback"   # one file / one test
npm run typecheck                # tsc for daemon, web and e2e (each includes shared)
npm run lint                     # Biome: formatting and lint rules (biome.json); npm run format fixes most
npm run build                    # builds packages/web/dist, which the daemon serves
npm run package                  # the npm package in build/npm (compiled JS, built UI)
npm run screenshot               # stages a demo daemon with fake agents and rewrites docs/screenshot.png (dark and light, split diagonally)
npm run dev:daemon               # daemon with --watch, allows the Vite origin
npm run dev:web                  # Vite on :4774, proxies /api and /ws to the daemon
node bin/voltran.mjs up|down|status|add|new|autostart   # the CLI, same as `voltran` after npm link
```

Biome formats and lints the code (`biome.json`: 4-space indent, single quotes, 120 columns; the
recommended rules minus those that fight deliberate patterns, such as control characters in terminal
regexes). Beyond that, match the surrounding code: no comments except for a constraint the code
cannot show (a `biome-ignore` names its reason), every file ends with a newline. Commit
messages are Conventional Commits: `scripts/hooks/commit-message.mjs` holds the rules, which the
`commit-msg` hook and `.github/workflows/commits.yml` apply.

## TypeScript without a build step

Node ≥ 22.18 runs the daemon's `.ts` files directly (type stripping), and `tsconfig.base.json` enforces
what that allows: `erasableSyntaxOnly` (no enums, namespaces or parameter properties),
`verbatimModuleSyntax` (use `import type` for type-only imports) and `.ts` extensions in every
relative import. `packages/shared` is consumed as source by both the daemon and the web app.
Node does not strip types under `node_modules`, so `scripts/package.mjs` compiles daemon and shared
with `tsconfig.package.json` in the repository's layout, which keeps every `import.meta.url` path
valid; a file the daemon runs by path takes its extension from `import.meta.url`, not `.ts`.

## Architecture

**The daemon is the source of truth.** `daemon/src/hub.ts` validates every change and broadcasts state;
`store.ts` persists projects, sessions and panes in SQLite (`node:sqlite`) under `~/.voltran`;
`panes.ts` (`PaneManager`) owns the running terminals; `server.ts` exposes HTTP routes and two
WebSockets: `/ws/events` (whole-app state, one per window) and `/ws/panes/:id` (one terminal).
`security.ts` (`Guard`) checks the token or a browser credential, `Host` and `Origin` on every
request and upgrade. A browser never gets the token and never a cookie (browsers send cookies to
every port of 127.0.0.1): `voltran up` opens `/auth?code=…`, `signInFromUrl` (`web/src/api.ts`) trades
the code at `POST /api/session` for a credential signed with the token, keeps it in `localStorage`
and sends it as `Authorization`, and on WebSockets as a subprotocol next to `voltran`. A credential
carries the time it was issued and lapses after `BROWSER_SESSION_MAX_AGE_MS` unless
`keepSessionFresh` renews it (`POST /api/session/renew`); a dev daemon signs with a key of its own,
so a credential from the Vite origin never works on the real daemon. `voltran signout`
(`POST /api/signout`) writes a new token, which ends every credential and closes every socket. The
UI's files need no credential; `index.html` gets a Content-Security-Policy with the hash of each
inline script it carries (`contentSecurityPolicy`), so a new inline script needs no change there. `ensureHome` keeps `~/.voltran` at 0700 and refuses a home another user
owns.

**Settings** live in `~/.voltran/settings.json` (JSONC, nested sections). `shared/src/settings.ts` is
the only place that decides whether a setting is valid, for the file and for `PATCH /api/settings`
alike. `daemon/src/settings.ts` (`SettingsFile`) watches the folder, keeps the last valid settings
while the file is broken, writes changes with `jsonc-parser` so comments survive, and the hub
broadcasts a `settings` event to every window. The web store applies it; its localStorage copy is
only a cache for the first paint. A new theme must be added to `DARK_THEME_IDS`/`LIGHT_THEME_IDS`
too (a test checks they match `THEMES`). Editing the file inside Voltran (`POST /api/settings/edit`)
opens a `command` pane whose command the daemon builds from `editor.command`; the hub deletes that
pane when it exits with code 0 (tracked in memory only, so not after a restart).

**A pane runtime** is a `node-pty` process mirrored into a headless xterm plus a serializer. Things that
are easy to get wrong here:
- A pane stays asleep until a client sends its first `resize`; that is what spawns the process.
- Headless `term.write()` is asynchronous. Anything that needs the terminal's current content must
  wait with `term.write('', callback)`: attaching takes its snapshot in that callback (so snapshot plus
  queued chunks neither lose nor repeat bytes), and shutdown waits for it before saving scrollback.
- The browser never resizes its terminal itself (`web/src/terminals.ts`). It asks the daemon for the
  size that fits; the daemon resizes the process and the mirror and sends a `resize` message in the
  output stream, and each client resizes at that point inside its own write queue. A local resize
  would parse output at a size the process never had, and Claude Code's diff rendering then leaves
  stray characters behind.
- Only the focused browser window asks for sizes; otherwise every attached window would push its
  own size and the last one would win.

**Agent status** comes from two places. Claude Code panes are launched with `--settings` set to a
JSON string built for that pane (`adapters.ts` → `claudeHookSettings`), whose hooks `curl`
`/api/hooks/:pane/:event` with a secret unique to that pane's process; curl reads the header from
`~/.voltran/hooks/<pane>` (0600) so the secret is never in `ps`, and `status.ts` maps hook events to
statuses. A hook's `session_id` is kept only when it is a UUID (`isClaudeSessionId`), because it is
launched as `--resume <id>` and Claude reads a dash-prefixed value as a flag. OpenCode V2
runs plugins in a background service shared by every client, so an OpenCode pane runs
`opencode --standalone` (a private server that inherits the pane's environment) with
`OPENCODE_CONFIG_CONTENT` adding `daemon/src/opencode-plugin/` (a folder plugin OpenCode loads with
Bun; keep it free of daemon imports). The plugin's `Reporter` turns OpenCode events into the
`OPENCODE_EVENTS` it posts to the same hook route, dropping child (subagent) sessions except for their
permission prompts and questions; `OpencodeStatus` maps them and counts the open prompts. Voltran picks
the `ses_…` id and always passes `--session`, which creates the session or continues it. Codex panes
pass the same hook command per event as `-c hooks.<Event>=…` (`codexHookArgs`): Codex runs it only
once the user trusts it, and keeps that trust by the command's hash, so the command must stay the
same for every pane. A Codex pane uses `ActivityTracker` until its first hook arrives and
`codexTransition` after that. Other agents use `ActivityTracker` (output streaming / quiet / bell
heuristics). Adapters (`claude`, `opencode`, `codex`, `antigravity`, `shell`, `command`, `subagent`,
and the processless `preview`, `changes`, `editor` and `tasks`)
are defined in `adapters.ts`.

**Session titles.** A session created without a title is `titleSource: 'pending'` and needs a pane
whose adapter reports hooks. `naming.ts` (`SessionNamer`) takes the first prompt any agent reports
(`'prompt'`), then for Claude reads the `ai-title` entry Claude Code writes near the top of its
transcript during the first turn (`readAiTitle`, `'agent'`): at most every 2 s and 30 times per
session, plus once more 4 s after a `Stop`. A title the user sets is `'user'` and is never replaced.

**Usage limits.** Claude Code passes the account's `rate_limits` (five-hour and seven-day windows,
`resets_at` in epoch seconds) only to its status line, so `claudeHookSettings` sets `statusLine` to
`statusline.sh`. A status line in `--settings` replaces the user's and the project's, so the script
posts input that carries `rate_limits` to `/api/hooks/:pane/StatusLine` and then runs
`$VOLTRAN_STATUSLINE`, the user's own command, which the Claude adapter looks up at spawn in Claude's
order (`userStatusLine` in `statusline.ts`). An idle pane reports the limits from its last response, so
`mergeUsage` keeps the newest view of each window. `AppState.usage` lives in memory only; the sidebar
footer draws it (`web/src/usage.ts`).

**Subagents.** `subagents.ts` tracks each Claude pane's running subagents from hooks: `SubagentStart`
has the id but no description, so starts are paired with the preceding `Agent` tool call, corrected by
`PostToolUse`, and background agents are reconciled against the `background_tasks` list on `Stop`.
`transcripts.ts` derives a subagent's transcript path from the parent transcript in the hook payload
(never from a client), validates it, and parses Claude's JSONL, dropping control characters from
every string it keeps (`clip`), because the viewer writes them to a terminal. An agent that a
workflow starts writes under `subagents/workflows/<run>/` instead, and no hook names the run, so
reads look the file up there by agent id; the derived path stays the subagent's identity. A
`subagent` pane runs `subagent-view.ts` as its process, which renders the transcript with
`subagent-render.ts`; the daemon sends it `SIGUSR2` when the subagent stops. Claude's transcript
format is internal and may change.

**Conversation view.** A pane can show its conversation as messages over its terminal, which stays
mounted underneath so it keeps its size and process. `ConversationEntry` (`shared/src/types.ts`) is
the agent-agnostic shape; each agent needs a reader in the daemon that produces it. Claude's is
`daemon/src/conversation.ts` (`parseClaudeLine`, `readClaudeConversation`), which reads the transcript
the pane's hooks last named (`PaneManager.transcript`, which looks the session's file up under
`<config>/projects/*/` after a daemon restart). `GET /api/panes/:id/conversation?source=&from=` returns
entries from a byte offset; a client whose `source` (the agent's session id) differs starts over.
The web view (`components/ConversationView.tsx`) polls while the pane works and on each status
change; `web/src/conversation.ts` groups turns and diffs edits, and `markdown.ts` renders with
markdown-it, raw HTML and images off, and highlights fences that name a language with highlight.js
in `--syntax-*` colours taken from the terminal palette. The composer sends through
`TerminalSession.submit`: a paste, then Enter on its own. An image pasted or dropped there goes to
`POST /api/panes/:id/attachments` (`daemon/src/attachments.ts`), which keeps it as
`~/.voltran/attachments/<pane>/<random>.<ext>`, named by its magic bytes and deleted with the pane; `submit`
pastes each path on its own and waits until the input box (the last `❯` line) shows one more
`[Image #n]` before the next paste, because Claude reads the file after later input has landed and the
output stream also carries that text from earlier prompts. Typing `/` opens a command menu (`web/src/slash.ts`) from
`GET /api/panes/:id/commands` (`daemon/src/commands.ts`): Claude Code cannot list its commands for
another program, so `BUILTIN` copies its menu (update it with new Claude Code releases) and the rest is
read the way Claude finds it: `commands/**/*.md` and `skills/<name>/SKILL.md` in each `.claude` from
the pane's folder up to home, in the config folder (plus `skills/synced/<id>/<name>`) and in each
enabled plugin of `plugins/installed_plugins.json` as `plugin:name`. A command marked `terminal`
answers in a picker or panel, so sending it switches the pane to its terminal.

**Notes.** `daemon/src/notes.ts` (`NotesStore`) keeps each pane's notes in
`~/.voltran/notes/<pane>/notes.md`, one folder per pane so a lock can make the folder read-only as
well: a write through a temp file and a rename replaces a read-only file. The drawer
(`web/src/notes.ts`, `NotesEditor`) takes a lease (`POST …/notes/lock` with the version it shows) on
the first keystroke, renews it while typing, saves with `PUT …/notes` and gives it back three
seconds after the last keystroke; while it is held the folder is 0500 and the file 0400. The store
watches the folder and reports every write it did not make as the agent's, and Claude's
`PreToolUse`/`PostToolUse` on the notes file hold an agent lock that refuses the drawer's. Every
pane but subagent viewers gets `VOLTRAN_NOTES`. Claude's settings add `notes-hook.sh` (the notes, which it fetches from
`GET /api/hooks/:pane/notes` rather than reading the agent's folder, into context on `SessionStart`, again on `UserPromptSubmit` after a drawer save marks `<pane>.changed`, and
a `PreToolUse` deny while the folder is read-only) and Read/Edit permission for that pane's folder
only, which Claude's sandbox also takes as write access; OpenCode gets `GUIDE.md` and the notes as
`instructions`. Agents can write in these folders, so every write goes through `replaceFile` (a fresh
name opened with O_EXCL, then a rename), modes change only on real files and folders, and a linked,
hard-linked or non-regular notes file reads as empty and never has its mode changed (`openNote`). `NOTES_GUIDE` is the
one copy of what agents are told. A daemon start restores permissions and deletes the notes of panes
that no longer exist. Project notes are a second `NotesStore` keyed by project id in
`~/.voltran/project-notes` (`PROJECT_NOTES_GUIDE`, `$VOLTRAN_PROJECT_NOTES`, routes under
`/api/projects/:id/notes`, `ProjectView.notes`); the `notes` event carries a `scope`. `notes-hook.sh`
takes the scope as its second argument and runs as one hook per scope, so each has the whole output
budget. Its "changed" marks sit next to the pane's folder (`<pane>.changed`, `<pane>.project.changed`):
a user save marks the pane, and any change to a project's notes marks every pane of the project but
the one whose agent wrote it (the agent lock's holder). The drawer's Pane/Project tab is
`notesProject` in the web store.

**Update notice.** `daemon/src/updates.ts` (`UpdateChecker`) is the daemon's only request of its own to
the internet: `fetchLatest` asks `registry.npmjs.org/voltran/latest` with no headers of Voltran's own, at
start and then when the answer in `~/.voltran/update.json` is a day old, and any failure reads as no
answer, retried only the next day. `skipReason` turns it off for `updates.check: false`,
`VOLTRAN_NO_UPDATE_CHECK`, a dev daemon and a git checkout (so it never runs in this repository).
`AppState.update` is set only for a newer version, with the command that updates this copy
(`upgradeCommand`: `brew upgrade voltran` for one under Homebrew's Cellar, else `npm i -g voltran`); the sidebar footer shows it, dismissed per version in
`localStorage`, and `voltran doctor` asks the registry itself (`updatesCheck`).

**Phone notifications.** `daemon/src/push.ts` (`PushNotifier`) gets every `hub.attention()` and
sends one Web Push message per batch to each paired phone after `push.delaySeconds`, but only for
panes whose status has not changed and only if no pane got user input since (`onUserInput` from
`PaneManager.input`), at most one a minute. `pushMessage` decides what leaves the computer from
`push.content`; `minimal` must name no project, session, pane or command, and `context` adds names
and `StatusChange.waitsFor` (question, plan, or permission with a tool name a status mapper checked)
but never the agent's words. `webpush.ts` is RFC 8291
encryption and RFC 8292 VAPID with no dependency (the RFC's example is a test vector);
`voltran notify send` (`POST /api/push/send`, `customMessage`) sends the user's own words at once, past
the delay, the rate limit and `push.enabled`. `validSubscription` allows only the browsers' push hosts, because the daemon posts to whatever URL a
subscription names. `PushDevices` keeps endpoints and the VAPID key in `~/.voltran/push` (0600);
windows only get `PushDeviceView`. A 404 or 410 from the push service drops the phone. The CLI
starts the daemon with `DAEMON_NODE_FLAGS` (`--use-system-ca`), so a VPN or proxy that inspects TLS
with a root the system trusts does not break sending; a certificate error still left becomes
`TLS_INSPECTION`, and `pushServiceCheck` in `voltran doctor` tells the two cases apart.
`pairing.ts` (`Pairing`, macOS only) makes a CA for one pairing with `openssl`, name-constrained to
the LAN address (`lanNetwork` skips VPN tunnels), deletes its key after it signs the listener's
certificate, and writes a `.mobileconfig` and a `.webloc` to `~/.voltran/push/pairing` for AirDrop.
The HTTPS listener on that address takes one subscription behind a single-use code and closes; the
phone's home-screen app never talks to the daemon again, so the profile can be deleted right after.
The optional iOS app (the private `voltran-ios` repository, built with the user's own Apple team) is
behind `push.iosApp`, off by default: `Hub.requireIosApp` refuses its routes (`POST
/api/push/app-pairing`, `PUT /api/push/apns`), `settingsChanged` closes an open pairing and
`PushNotifier.deliver` skips app phones while it is off. `apns.ts` signs a provider token with the
user's `.p8` key (`~/.voltran/push/apns.json`) and posts to Apple over HTTP/2; Apple can read an
APNs payload, so `apnsPayload` sends a placeholder and the message sealed (AES-256-GCM, `seal`) with
a per-phone key. `app-pairing.ts` (`AppPairing`) hands that key to the phone in a QR code
(`shared/src/qr.ts`, `voltran notify pair --app`) and takes the device token back sealed with it over
plain HTTP on the LAN. The seal's layout and purposes must match `Shared/Sealed.swift` in the app.
With `push.remoteAnswers` on too, that app answers Claude Code's prompts. `claudeHookSettings` gives
every Claude pane a `PermissionRequest` hook that posts to `/api/hooks/:pane/PermissionRequest` and
prints the reply; Claude Code keeps its dialog open while a hook is pending and takes whichever
answers first (checked with Claude Code 2.1.358, not documented). `prompts.ts` (`PromptBoard`)
answers at once with nothing while the setting is off, else holds the request up to nine minutes,
lets go on the pane's next `PostToolUse` of that tool or the end of the turn (a dialog answered at
the keyboard leaves its hook waiting), and `decision` builds the hook's output from one of the
options `describePrompt` made: allow without `updatedPermissions`, deny with a message, a plan
approved with its own input, questions answered with their options' labels (`questionAnswers`; several
choices joined the way Claude Code writes them). Keep it that way: nothing from the phone but option
ids reaches Claude. `PushNotifier` adds the pane's
prompt to a notification for one pane, and `answers.ts` (`AnswerDoor`) is the LAN listener for
`POST /answer`, open only while a prompt waits; a request names a prompt by its single-use id and is
sealed with that phone's key. `voltran answer` (`GET /api/prompts`, `POST /api/prompts/:id/answer`)
does the same from the computer. `push.remoteView` keeps that listener open while an app phone is
paired (`Hub.syncDoor`, on a port kept in `~/.voltran/push/door.json`, re-bound when the LAN address
changes) and adds `POST /view`: a sealed `{op: 'state'}` or `{op: 'conversation', pane, source, from}`
answered from `phone-view.ts` (`phoneState`, `phoneConversation`: names and statuses, no paths or
commands; prompts, replies and tool names, no thinking or tool output). It is read-only; keep it
that way, and anything that would write needs a setting of its own. Every sealed notification
carries the listener's address (`ApnsMessage.door`), and while the listener is kept open
`discovery.ts` (`Advertiser`) announces it as `_voltran._tcp` through `dns-sd -R` or
`avahi-publish-service`, in a shell wrapper that ends the tool when the daemon stops or dies. Anything
on the network can announce that service, so the app treats an address found there only as a place
to ask and trusts the sealed reply.

**Diagnostics.** `daemon/src/doctor.ts` (`diagnose`) runs the checks behind `voltran doctor` and
`GET /api/diagnostics`; `shared/src/diagnostics.ts` formats them and builds the pre-filled bug report
URL, whose query keys are the field ids in `.github/ISSUE_TEMPLATE/bug_report.yml`. The CLI runs
the checks itself so they work while the daemon is down, and never creates the home or the token.
The results go into a public issue: keep secrets, file contents and pane output out of them, and
write paths through `redactHome`.

**Tasks.** `daemon/src/tasks.ts` (`TaskBoard`) keeps queued prompts in the `tasks` table, project-scoped
and pointed at one agent pane each, and runs every pane's queue in `position` order: the first queued
task whose `dependsOn` are all done is typed in with `PaneManager.submit` (a bracketed paste when the
agent turned it on, then Enter on its own) once the pane is `idle` or `done` and its output has been
quiet for a second (`settleMs`, at most `settleCapMs`): Claude reports `SessionStart` before its input
box takes keys. A prompt the agent did not start on within `confirmMs` gets Enter again, then is typed
once more, only while the pane still sits ready. `wake` starts a pane no window has opened. `PaneManager`'s `onStatus` drives it: `working` after the submit, then `done`
finishes the task with the last reply the `Stop`/`TurnEnd` hook carried (`TaskBoard.reply`, read on the
next tick because the hook reports it after the status change). A reply that ends with a question
(`asksUser`) keeps the task running until the next turn ends, so dependents never start on a question;
`exited` fails it, a plain `idle` after work cancels it, but the 90 s silence `idle` does not. A failed
or cancelled dependency fails what waits for it, a closed pane cancels its queue, and tasks running at
a daemon start are failed. `composePrompt` puts dependency results and a `handoffFrom` pane's last reply
and notes in front of the prompt. Agents delegate through `task.sh` (`$VOLTRAN_TASK`), which sends the
pane's hook secret to `/api/hooks/:pane/tasks` (POST creates, PATCH/DELETE `/tasks/:id` steer the graph
like the tasks view's buttons, `none` clearing a link) and `/api/hooks/:pane/panes` (an agent pane with no
task, or the session's tasks view), the options as `X-Voltran-*` headers and the prompt as the body, so
the script needs no JSON; `tasks-guide.md` tells Claude (a `SessionStart` hook) and OpenCode (an
instruction) how, so keep it in step with the script. `shared/src/tasks.ts` holds the types and
`layoutTasks`, the graph's columns; the web app's `TasksView` (a `tasks` page pane) draws it, with a
running task's live subagents as synthetic subtasks (`withSubagents`), and `TaskDialog` composes tasks. The agents view
(`components/AgentsView.tsx`, an overlay like the changes view) draws one exchange as a pannable,
zoomable left-to-right canvas (`flowLinks`, `layoutFlow`, `wire`) beside its messages, and then a summary; `web/src/agents.ts` holds its DOM-free parts. `followDelegations` runs on every
state in `setApp`: with `autoAgenticViewEnabled` on, a task with `createdBy` the window has not seen opens
it (a new exchange, unless one with unfinished tasks is in that project or on screen), and the end of
every task in the exchange opens it again for the summary; a retry makes it unfinished again. ⌘K opens it
at `exchangeSince`: the oldest unfinished task, else the root task of the last delegation.

**Layout** is a tree in `shared/src/layout.ts` (`insertPane`, `removePane`, `movePane`). The web app
edits it locally and sends the whole tree with `PATCH /api/sessions/:id`; the hub rejects a layout
whose set of panes differs from the session's. Moving a pane to another session is a separate
endpoint (`POST /api/panes/:id/move`).

**Sidebar order.** Projects and sessions have a `position` in `store.ts`; `PATCH` with `moveBefore`
(a sibling's id, or `null` for the end) renumbers the siblings, and `listSessions` returns sessions
grouped by project in that order, so `AppState` arrives in sidebar order. The web store tracks a
sidebar drag as `reordering`, apart from `draggingSessionId`, which means "can drop on a workspace"
and is set only for a session with panes.

**Workspaces** are named layouts that point at panes of any session or project without owning them
(`PATCH /api/workspaces/:id`); the hub only checks that every pane exists, appears once and that
there are at most `MAX_WORKSPACE_PANES`. Every path that deletes panes (a pane, a session, a project)
calls `pruneWorkspaces`, and the hub prunes again at start. In the web app `PaneBox`/`LayoutNode`
take a `PaneHost` (session or workspace); a pane's own session still decides whether it is archived.

**Git status.** `daemon/src/git.ts` (`GitWatcher`) runs `git status --porcelain=v2` for every
folder an open session works in, one command at a time with a timeout, every 10 s while a window is
open and a second after a Claude pane's `PostToolUse`/`Stop` or an OpenCode pane's
`ToolEnd`/`TurnEnd`; `AppState.git` is keyed by folder. Keep `core.fsmonitor=false`,
`--no-optional-locks` and `--ignore-submodules=dirty` in `STATUS_ARGS`: the first stops a repository
from running a command through `git status`, the second keeps polling off `index.lock`, the third
keeps git from running a status inside each submodule under that submodule's own config and filters. `git status` also runs clean filters, so
`repositoryFilterOverrides` blanks those the repository's own config defines before every poll and
before `Worktrees.changes`. Pull requests come from `gh pr view`,
cached per branch for two minutes and skipped when `git.pullRequests` is off or `gh` is missing.
Tests inject a `GitRunner` instead of the real `gh`. The changes view reads on request only
(`daemon/src/changes.ts`, `GET /api/sessions/:id/changes` and `/contents?path=`): it reads only a
path the status lists at that moment, the last commit's side with `git cat-file blob` (which runs no
filter or textconv) and the working tree's itself with `O_NOFOLLOW`, and the web app diffs the two
in Monaco (`web/src/monaco.ts`, loaded on first use with only the editor worker and the basic
languages, no language service). The same view is the ⌃⌥G overlay and a `changes` pane, which,
like `preview`, is a `page` adapter that runs no process.

**Editor.** An `editor` pane (a `page` adapter) browses and edits its session's `cwd`.
`daemon/src/files.ts` (`ProjectFiles`) takes paths relative to that folder only (`relativePath`) and
resolves every one with `realpath` to check it stays inside, links included; rename and delete act on
the link itself. Reads return a `version` (a hash of the bytes) and answer `unchanged` to a client that
sends it; a save is refused with 409 unless the file is still the version the client edited (or it
forces it), and writes in place to keep the mode and links. Text is valid UTF-8 without NUL, so a
save never rewrites bytes the editor could not show. Trash goes to `~/.Trash` or the freedesktop.org
trash (`systemTrash`), and reports `trashed: false` instead of deleting when it cannot. Search in
files (⇧⌘F, `POST …/files/search`) goes through the files `list` names in a worker thread
(`search.ts`, `search-worker.ts`) with JavaScript regular expressions, as Monaco's find has them, so a
slow pattern never holds up the daemon: it stops itself after a budget, is ended after a timeout, and a
newer search of the same folder ends it. In the web app,
`editor-session.ts` (`EditorSession`, one per pane, kept across unmounts like `TerminalSession`) holds
the tabs and a Monaco model per open file, polls the active file and the expanded folders, and applies
a file changed on disk as one undoable edit (`minimalEdit`), or marks a conflict when it has unsaved
changes; `editor.ts` holds the DOM-free parts (`editorCommand` for its keys, `rankFiles` for ⌘P,
`parseMemory` for the tabs kept in `localStorage`, `gitMarks` for the tree's git colours from the
changes list, whose `prefix` places the session's folder in the repository). The settings file opens
as the tab `SETTINGS_TAB` (a path no file in the folder can have), which `EditorSession` reads and
writes through `GET`/`PUT /api/settings/file`: routes that take no path and edit only the daemon's
own settings file, through a link to its target, so `~/.voltran` itself is never browsable. Monaco's
basic languages have no JSON, so `jsonc.ts` registers a Monarch tokenizer for it.

**Worktrees.** A session created with `worktree: { branch, base? }` gets a `git worktree` under
`~/.voltran/worktrees/<project>/<branch>` (`daemon/src/worktrees.ts`); `Session.worktree` is its
root and `Session.cwd` the project's subfolder inside it, so panes and `GitWatcher` need nothing
special. Deleting the session removes the worktree only when `git status` shows nothing to lose,
otherwise the hub answers 409 until the client passes `?worktree=keep|remove`; deleting a project
removes only the clean ones. Branches are never deleted.

**Web app** (`packages/web/src`): a zustand store (`store.ts`; view state such as the selected session
and the sidebar width persisted in `localStorage` under `voltran.ui`, settings from the daemon),
`events.ts` for the state socket, `terminals.ts` (one
`TerminalSession` per pane, kept across unmounts), `shortcuts.ts` (⌃⌥ shortcuts and ⌘K) and
`keymap.ts` (iTerm-style line editing bytes). Menus are Base UI (`@base-ui/react`, unstyled, in our
`.menu` CSS): `menus.ts` builds each thing's items once and both the ⋯ buttons (`MoreMenu`) and
right-click (`ContextMenuArea`, a `display: contents` trigger) render them through `Controls.tsx`.
A portalled popup still bubbles React events through its owner, so popups swallow `contextmenu`.
Themes (`themes.ts`) derive the UI's CSS variables from each terminal palette; `index.html` applies
a cached copy before first paint.

**Installed app.** Chrome can install Voltran as an app (`install.ts`, `public/manifest.webmanifest`).
`daemon/src/macos.ts` finds the installed app through the bundle Chrome writes to
`~/Applications/Chrome Apps.localized` (its Info.plist names the app id, URL and profile), and the CLI
opens it with `--app-id` plus `--app-launch-url-for-shortcuts-menu-item=<login URL>`, which signs it in.

**Platforms.** macOS and Linux; Windows only through WSL2 (hooks are POSIX shell, viewers need
`SIGUSR2`, the notes lock needs real file modes). `daemon/src/linux.ts` holds the Linux side of the CLI:
finding Chrome for `--app=` and the systemd user unit for `autostart`, a oneshot with
`KillMode=process` because `up` exits once the daemon it started is listening. In the web app, keyboard
labels are written with Mac glyphs and go through `keys()` (`keyLabel` in `keymap.ts`); off a Mac, ⌘
shortcuts are Ctrl+Shift (`isPrimaryChord`) and find steps with F3. CI runs lint, typecheck and tests on
Ubuntu and macOS (`.github/workflows/test.yml`).

## Testing

- Vitest runs `packages/*/src/**/*.test.ts` in a Node environment, so web logic that needs tests lives
  in DOM-free modules (`fonts.ts`, `palette.ts`, `keymap.ts`, `themes.ts`, `drag.ts`).
- Daemon tests spawn real PTYs; `server.test.ts` builds a whole daemon on a free port with a fake
  `claude` binary that runs the real hook command.
- Browser tests live in `e2e/*.e2e.ts` (`vitest.e2e.config.ts`, not part of `npm test`). Each file's
  `Voltran` (`e2e/harness.ts`) starts a daemon in its own process on a free port and a temporary home,
  with a `test-shell` whose prompt is `e2e$ `; stopping it closes every socket the way a real
  restart does, which an in-process `buildDaemon` does not. Chrome runs with WebGL off, so xterm
  draws with its DOM renderer and `screenText` reads `.xterm-rows`. Input sent while a pane's socket
  is reconnecting is dropped, so after a restart or an archive wait for the new prompt before
  typing. Seed state through the API and drive only the workflow under test through the UI.
- Check other UI changes in headless Chrome with `playwright-core` (a devDependency,
  launched with `executablePath` set to the installed Chrome) against a throwaway daemon:
  `VOLTRAN_HOME=/tmp/… VOLTRAN_PORT=49xx node bin/voltran.mjs up --no-open`, then
  `POST /api/login-code` with the token from `$VOLTRAN_HOME/token` and open `/auth?code=…`. Stop it
  with `down` and delete the folder afterwards. Never use port 4747 or `~/.voltran`: that is the
  user's real daemon.
- Headless Chrome at `deviceScaleFactor: 2` does not capture the WebGL terminal canvas in screenshots;
  use 1.
- The daemon builds its `PATH` from a login shell, so a fake agent binary must come first there. Point
  `SHELL` at a wrapper that runs `zsh -f` with your `PATH`, or the user's real `claude` starts instead.

## Applying changes to a running Voltran

The daemon serves the built UI from disk, so a UI change needs `npm run build` and a reload of the
window; a daemon change needs `voltran restart`. Claude Code often runs inside a Voltran pane: a
restart ends that session too (it resumes when the pane is opened again), so ask the user to run it
instead of running it yourself. Windows tell the user which one is missing: `vite.config.ts` writes `dist/version.json`
with hashes of `shared/src` and of the UI sources (`daemon/src/source-hash.ts`), and
`daemon/src/version.ts` compares it with the `shared/src` the daemon loaded at start.
