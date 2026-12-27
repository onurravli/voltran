<p align="center">
  <img src="packages/web/public/favicon.svg" alt="Voltran" width="96" height="96">
</p>

## Voltran

A local control room for running many coding agents and terminals at once. Instead of a dozen
terminal windows, you get one window with your projects, a session per piece of work, and split
panes for the agents, shells and dev servers in it. Voltran tells you which agent is waiting on you.
Everything runs in a browser window.

It works with any folder and any agent CLI. Claude Code gets first-class status through its hooks,
including the subagents it runs, OpenCode through a plugin Voltran gives it, and Codex through hooks
you trust once; other agents (Antigravity, anything else) get status from terminal activity.

<p align="center">
  <img src="docs/screenshot.png" alt="Voltran with a Claude Code session shown as a conversation, next to an editor on the file it is changing, a shell and a webhook listener, with the usage limits in the sidebar, split diagonally into the dark and light themes" width="1000">
</p>

## Requirements

- macOS or Linux (see [On Linux](#on-linux)). Windows is not supported; run Voltran inside WSL2,
  which is Linux
- Node.js 22.18 or newer (Voltran runs its TypeScript directly, with no build step for the daemon)
- Google Chrome is optional: when installed, `voltran up` opens Voltran in its own app window

## Getting started

```bash
brew install onurravli/tap/voltran
voltran up
```

Or with npm:

```bash
npm install -g --allow-scripts=voltran,node-pty voltran
voltran up
```

npm 11 skips the install scripts of a global package unless you allow them, and Voltran needs both:
node-pty's compiles its terminal support on Linux, and Voltran's makes node-pty's macOS helper
executable.

Or run it from a clone, which is what you want for working on Voltran itself:

```bash
git clone https://github.com/onurravli/voltran.git
cd voltran
npm install
npm link            # optional: puts `voltran` on your PATH
voltran up          # or: npm run up
```

`voltran up` starts the daemon in the background and opens a signed-in window (from a clone, it
builds the UI first). Closing the window stops nothing; run `voltran up` again to reopen it. When a Voltran window
is already open, `voltran up` does not open another one.

| Command | What it does |
|---|---|
| `voltran up [--browser] [--no-open] [--new]` | Start the daemon if needed and open the UI, unless a Voltran window is already open (`--new` opens another anyway) |
| `voltran add [path] [--name <name>]` | Register a folder as a project (defaults to the current folder) |
| `voltran new [path] [--pane <pane>]… [--title <title>] [--worktree <branch>[:<base>]]` | Open a session in a folder (the current one by default), registering it as a project if it is not one yet, and show it in the window. Each `--pane` adds a pane in order: `claude`, `codex`, `opencode`, `antigravity` or `shell`, followed by arguments for that agent, `command` followed by a command to run, `preview` followed by a page on this computer (`localhost:5173`), `changes` for the git changes of the folder, or `editor` for its files. Without `--pane` the session starts with one Claude Code pane. Prints the session's id; `--no-open` leaves the window alone |
| `voltran status` | Show the daemon and every pane that needs you |
| `voltran down` | Stop the daemon. Agents resume the next time you open them |
| `voltran restart` | Restart the daemon so it loads new code, then reconnect the open windows. Takes the same options as `up` |
| `voltran autostart [on\|off]` | Start the daemon when you log in (a LaunchAgent on macOS, a systemd user service on Linux); with no argument, say whether it does |
| `voltran signout` | Sign out every window and replace the token. `voltran up` signs this computer in again |
| `voltran doctor [--report]` | Check the installation: Node, terminals, the daemon, the agents it finds, git, the browser and whether a newer Voltran is out. `--report` opens a bug report with the results filled in |
| `voltran version` | Print the installed version (`--version` and `-v` work too) |

### In the Dock

In Chrome, ⌘K → **Install Voltran as an app** installs Voltran as an app of its own: it gets its own
window, Dock icon and ⌘Tab entry, and `voltran up` opens it from then on. Right-click its Dock icon →
Options → Keep in Dock to pin it. The app cannot start the daemon, so run `voltran autostart on` once
to have it running whenever you are logged in. The agent runs the Node that ran that command; run it
again after switching Node versions.

### On Linux

Voltran runs the same way on Linux, with these differences:

- `npm install` compiles node-pty, which has no prebuilt binary for Linux, so it needs Python 3, make
  and a C++ compiler (`build-essential` and `python3` on Debian and Ubuntu).
- `voltran up` opens an app window with the first of `google-chrome`, `google-chrome-stable`,
  `chromium` or `chromium-browser` on your `PATH`, or the default browser through `xdg-open`. It does
  not find an installed Chrome app, so it opens a window of its own even after you install one.
- `voltran autostart on` writes `~/.config/systemd/user/voltran.service` and enables it, so it needs a
  systemd user session. To keep Voltran running while you are logged out, run
  `loginctl enable-linger`.
- The shortcuts that use ⌘ on a Mac use Ctrl+Shift: Ctrl+Shift+K opens the command palette and
  Ctrl+Shift+F finds in the terminal, with F3 / Shift+F3 for the next and previous match. The ⌃⌥
  shortcuts are Ctrl+Alt. GNOME keeps Ctrl+Alt+arrows for switching workspaces, so those four may
  not reach Voltran; their actions are in the command palette too. The ⌘ line-editing keys below are
  macOS only.
- The notes lock relies on file permissions, which do not stop root, so run Voltran as your own
  user.

## How it is organized

- **Project**: a folder or repository you work in.
- **Session**: one piece of work inside a project, such as a ticket, a branch or an investigation.
  It can carry a link to its ticket or pull request, and it can work in a git worktree of its own.
  A session that starts with Claude Code, Codex or OpenCode needs no title: it is called "New
  session" until your first prompt, which names it, and a Claude Code session then takes the title
  Claude gives the conversation. Renaming it yourself keeps your title.
- **Pane**: a terminal inside a session, which runs an agent (Claude Code, OpenCode, Codex,
  Antigravity), a shell, or a command such as `npm run dev`. Panes split right or down and resize freely. A
  command that starts with `claude`, such as `claude --plugin-dir ./my-plugin`, opens a Claude Code
  pane with those arguments, so it keeps its status, subagents and resume. Quotes work as in a shell
  but nothing is expanded (`~`, `$VAR`), and Voltran sets `--settings`, `--session-id`, `--resume`
  and `--continue` itself. A command that starts with `opencode`, such as `opencode --auto` or
  `opencode mini --model anthropic/claude-sonnet-4-5`, does the same for OpenCode; Voltran sets
  `--standalone`, `--server`, `--session`, `--continue` and `--fork` there. Codex commands also open
  agent panes with options such as `codex --sandbox workspace-write`. Voltran owns their session
  and working folder; send prompts inside the pane.
- **Workspace**: a named screen that shows panes from any projects side by side, such as two agents
  from one repository next to the dev server of another. It only points at the panes: they keep
  running in their own sessions and show there too.

### Arranging panes

Drag a pane by its title bar onto an edge of another pane to move it to that side, onto its middle
to swap the two, or onto another session of the same project in the sidebar to move it into that
session. Moving a pane only changes the layout: its process, scrollback and agent conversation carry
on. ⌃⌥↩ maximizes a pane, ⌃⌥B hides the sidebar, and zen mode (⌃⌥Z) shows the focused pane alone in
full screen. Drag the sidebar's right edge to make it between 200 and 480 pixels wide, or all the way
to the left to close it; double-click the edge to go back to the default width.

Drag a project by its name, or a session, to put it somewhere else in the sidebar: a line shows where
it lands. A session stays in its own project, and a new one starts at the bottom. Every window shows
the same order.

### Sidebar menus

Right-click anything in the sidebar for what you can do with it, or focus it and press Shift+F10
(or the menu key). A project offers a new session (in a worktree, for a repository), its colour,
copying its path, and moving it up or down. A session offers a new pane, its link, copying its path
or worktree branch, adding its panes to a workspace, marking finished panes as seen, moving it up or
down within its project, and archiving. A pane, in a
session's pane list or under **Needs you**, offers showing, maximizing, its notes, restarting or
stopping it, moving it to another session of its project, adding it to a workspace, and closing
it. Right-click empty space for a new session, project or workspace. The ⋯ menus in the sidebar and
the session and workspace headers offer the same actions.

⌘-click sessions of one project (Ctrl-click off a Mac) to pick several, or Shift-click to pick the
ones in between (from the open session, when nothing is picked yet). Right-click one of them to archive, restore or
delete them all at once, or press ⌫ to delete them; Esc or a plain click clears the pick. Sessions
whose worktrees have uncommitted changes are asked about together: keep those worktrees or delete
them with the changes. The confirmation names every session it deletes and marks the open one.

### Workspaces

The **+** next to **Workspaces** at the top of the sidebar starts one; double-click it to rename it.
Drag a session from the sidebar onto it to add every pane that session has, in the session's own
arrangement, or open a session's pane list with the arrow at the end of its row and drag a single
pane. Drop onto the empty workspace, onto an edge of a pane already in it, or onto the workspace's
row in the sidebar; a pane title bar can be dragged onto that row too. Inside a workspace, panes
rearrange the same way as in a session, each title bar names the project and session the pane
belongs to (click it to open that session), and ⌃⌥\ / ⌃⌥- add the new shell to the focused pane's
session and to the workspace. ⌃⌥W or the × takes a pane out of the workspace without stopping it. A
workspace shows at most 16 panes. A pane whose session is archived keeps its place but stays asleep
until the session is restored, and a pane that is closed leaves every workspace it was in. Deleting
a workspace stops nothing.

### Git

A session in a git repository shows its branch in the header, with the commits to push (↑) and pull
(↓) and the number of changed files (●); hover it for staged, unstaged, untracked and conflicting
files. A detached head shows its commit. When the GitHub CLI (`gh`) is installed and signed in, the
branch's pull request appears next to it with its state and checks, and opens on click; set
`git.pullRequests` to `false` to stop asking GitHub. The project's row in the sidebar shows the
branch too. Voltran reads the status every 10 seconds while a window is open, and a second after a
Claude Code or OpenCode pane uses a tool, so an agent's edits show up straight away. It runs
`git status` with `core.fsmonitor` and the repository's own filters off, without optional locks and
without looking inside submodules, so it neither runs a command a repository or a submodule
configures nor holds `index.lock` while an agent commits. A submodule counts as changed when it
points at another commit, not when its own files change.

Click the number of changed files, or press ⌃⌥G, to see the changes in Voltran: every changed file
of the repository on the left, and the selected file against the last commit on the right, in the
editor VS Code uses (Monaco), side by side when there is room, with syntax highlighting, unchanged
stretches folded away and ⌘F to search. ↑ and ↓ (or j and k) move between files and Esc closes it.
The view reads the changes again as agents work. To keep it open next to an agent, use the split
button in its bar, or add a **Changes** pane from a pane's split menu (or `--pane changes`); the
pane shows the changes of its own session's folder. Voltran reads the last commit's side with
`git cat-file`, which runs none of the repository's filters or textconv drivers, and the file on
disk without following links; binary files and files over 512 KB are not shown.

### Editor

An **Editor** pane shows the files of its session's folder (the worktree, for a session in one) as a
tree, and edits them in Monaco with syntax highlighting, tabs and the editing keys of VS Code. Press
⌃⌥O to open one to the right of the focused pane, such as next to Claude Code, or add it from a
pane's split menu (or `--pane editor`); like any pane it can go anywhere in the layout or into a
workspace. Folders open as you expand them; files git ignores are dimmed, and `.git` is hidden.
Changed files show their git state as in the changes view (M, U, A, D, R, ! in its colour), and a
folder shows a dot in the colour of the strongest change inside it. ⌘B or the button left of the
tabs hides the tree. The editor's font, tab size, word wrap, minimap and line numbers are in the
`editor` section of the [settings file](#settings-file), and in ⌘K (type “editor”); its font follows
the terminal's until you give it one, and the changes view uses the same font.

| Key | In an editor pane |
| --- | --- |
| ⌘S / ⌥⌘S | Save the file / every file |
| ⌘P | Open a file by name |
| ⇧⌘F | Search in the files |
| ⌘B | Show or hide the tree |
| ⌃W | Close the tab (⌘W belongs to the browser) |
| ⌥⌘← / ⌥⌘→ | Previous / next tab |
| F2, ⌫ | Rename or delete the file selected in the tree |
| F1 | Every command of the editor's own (⌘F find, ⌥⌘F replace, ⌘/ comment, ⌥↑/⌥↓ move a line…) |

Off a Mac, ⌘ is Ctrl here, ⌃W is Alt+W, and tabs step with Ctrl+Alt+PageUp/PageDown. Right-click the
tree to create, rename or delete files and folders: a name with slashes creates the folders on the
way, and deleting moves to the Trash (on Linux, the freedesktop.org trash), asking before it deletes
for good when it cannot. The open file is read again every two seconds, so an agent's edit appears
as it lands, as one step you can undo. When the file also has unsaved changes, nothing is
overwritten: the editor asks whether to take the version on disk or overwrite it with yours, and
saving checks again, so a save never replaces an edit it has not seen. Unsaved text stays while you
switch sessions; closing the tab, the pane or the window asks first. Files that are not UTF-8 text or
are over 4 MB open read-only as a note. Every path stays inside the session's folder, links included.

⇧⌘F (Ctrl+Shift+F off a Mac), or the magnifier above the tree, searches the files of the folder,
starting from the selected text. **Aa**, **ab** and **.\*** next to the field match case, match
whole words and take a regular expression (JavaScript's, as in ⌘F). Results are grouped by file;
click one to open the file with the match selected. The search skips the files git ignores (outside
a repository, `.git` and `node_modules`) and files over 1 MB, and stops after 2,000 matches or when it
has taken too long, saying so under the field.

### Worktrees

In a git repository, **Work in its own worktree** in the new session dialog gives the session a
folder and a branch of its own, so agents in different sessions of one repository never touch each
other's files. The branch is named after the session (edit it before starting) and starts from the
branch you pick, the current one by default; an existing branch that is not checked out elsewhere is
checked out as it is. The worktree lives in `~/.voltran/worktrees/<project>/<branch>`, outside your
repository, and when the project is a subfolder of the repository, the session works in the same
subfolder of the worktree. The dialog remembers the choice per project. A worktree session shows its
branch under its name in the sidebar.

Files that git does not track, such as `.env` or `node_modules`, are not copied into the worktree.

Deleting the session removes its worktree when it has no uncommitted or untracked files and no
checked-out submodule, whose own changes Voltran does not look at; otherwise Voltran asks whether to keep the worktree or delete it with the changes. The branch stays either way.
Removing a project removes the worktrees of its sessions that have nothing uncommitted and leaves
the others.

### Status

| Lamp | Meaning |
|---|---|
| Pulsing amber | Needs input: a permission prompt, a question, or a startup prompt such as folder trust |
| Blue | Finished a turn you have not looked at yet |
| Spinning violet | Working |
| Green | A shell or command is running |
| Hollow | Idle |
| Dashed | Asleep: not started yet, or parked after a restart; it starts when you open it |
| Red | Exited with an error |

Panes that need you collect in the **Needs you** tray at the bottom of the sidebar, in the tab title,
and as desktop notifications once you turn alerts on. While any agent in a project is working, a
light sweeps along the line in the project's colour under the session's title bar.

### Phone notifications

Voltran can tell your iPhone when an agent needs you while you are away from the computer. ⌘K →
**Phone notifications…** → **Pair an iPhone** (or `voltran notify pair`) opens a Finder window with two
files to AirDrop to the phone, which must be on the same Wi-Fi:

1. **Voltran pairing.mobileconfig**: install it in Settings → Profile Downloaded, then turn it on
   under General → About → Certificate Trust Settings.
2. **Open Voltran pairing**: in Safari, Share → Add to Home Screen; open Voltran from the home
   screen and tap Enable notifications.

A test notification arrives, and you can delete the profile right away (General → VPN & Device
Management): notifications keep working without it.

A notification goes out when a pane still needs you `push.delaySeconds` (30) seconds later and you
have not typed in any pane meanwhile; panes that need you together go out as one message, at most
one a minute. By default it names the project, the agent, the session and what kind of answer it
waits for, such as "checkout · Claude wants to use Bash", and nothing the agent wrote. The dialog
can cut that down to only that something needs you, or add what the agent says, which may include a
command. `voltran notify test` sends a test to every paired phone, and
`voltran notify send "Build finished" --title Deploy` sends a message of your own at once, whatever
`push.enabled` says, so a script can tell you when it is done. Pairing needs macOS; sending works everywhere.

There is no Voltran server and no account. The daemon encrypts each message for your phone alone
and hands it to Apple's push service, which delivers it without being able to read it. Only pairing needs
the phone and the computer on the same network: after that the phone gets notifications anywhere,
and the computer only needs to reach Apple, through a VPN too. The daemon trusts the certificates
your system trusts, so a company proxy that inspects TLS does not stop it (the proxy sees that a
notification went out, not what it says); `voltran doctor` checks the way to the push service.

#### The optional iOS app

A notification from a home-screen web app always carries "from Voltran". If you have an Apple
Developer account you can build the native app in the private `voltran-ios` repository instead, with
your own team and bundle id. It is off until `push.iosApp` is `true` in the settings file: while it
is off the daemon pairs no app, takes no APNs key and sends nothing through one.

1. Give the daemon the APNs key of your team: `voltran notify apns AuthKey_XXXXXXXXXX.p8 --team <team id>`.
   It stays in `~/.voltran/push/apns.json` (0600).
2. `voltran notify pair --app` prints a QR code. Point the iPhone's Camera at it, on the same
   network, and open the link in Voltran.

The daemon sends straight to Apple's push service, with no relay. Apple can read an APNs payload, so
it carries only a placeholder and a box sealed with a key the QR code gave the phone; the app opens
it on the phone.

With `push.remoteAnswers` on as well, that app can answer Claude Code for you: allow or deny a tool,
approve a plan or send Claude back to planning, and answer its questions, from the notification's
buttons or the screen a tap opens (several questions, or one that takes several choices, only there). The dialog stays open in the terminal and the
first answer counts. The phone can only choose one of the answers the daemon offers for a prompt that
still waits: no text of its own, no "always allow" and no change of permission mode, and Allow and
Approve need the phone unlocked. Answers travel sealed with the phone's key to a listener on your
Wi-Fi or Ethernet address that is open only while a prompt waits, so this works on the computer's
network only. `voltran answer` lists what waits and answers from the computer. A pane started before
the setting was turned on needs a restart of its agent.

With `push.remoteView` on, the app also reads from the computer: your projects, their open sessions,
each pane's status, and a Claude Code pane's conversation (prompts, replies and the names of the tools
used; no thinking and no tool output). It only reads: no route sends input to a pane or changes
anything. A listener on your Wi-Fi or Ethernet address stays open for this while an app is paired, and
every request and reply is sealed with that phone's key. While it is open the daemon announces it on
the network as the Bonjour service `_voltran._tcp` (with `dns-sd` on macOS, `avahi-publish-service` on
Linux), under a name that says nothing about you or the computer, and the app finds it there; every
notification carries the address as well.

### Usage limits

With a Claude Pro or Max login, the bottom of the sidebar shows how much of your five-hour and weekly
limits is used and how long until each resets. A bar turns amber past half and red past four fifths.
The bars appear once a Claude Code pane has had a reply and update whenever a Claude pane redraws its
status line; after a restart they stay hidden until then.

### Subagents

The subagents a Claude Code pane is running, background ones included, are listed under its session
in the sidebar with how long they have been running. Click one to open it in a pane next to its
Claude pane: a read-only view laid out like Claude Code's own view of a subagent, with its prompt, its
tool calls and their results, and its final report. It follows the subagent live and marks when it
has finished.

### Conversation view

A Claude Code pane can also show its conversation as messages instead of a terminal: ⌃⌥C or the
speech-bubble button in its title bar switches between the two. Prompts, Claude's replies (rendered
as markdown), its thinking, its plan, and each tool call with its input, its result and the diff of
an edit appear as Claude writes them, read from the transcript Claude Code keeps for the
conversation. Each finished turn shows the model, how long it took and when it ended.

The box at the bottom types your message into the terminal and presses Enter, so it reaches Claude as
if you had typed it there. The terminal keeps running underneath: when Claude asks for a permission
or a choice, the view says so, and you answer in the terminal.

### Notes

Every pane has notes of its own: ⌃⌥E or the note button in its title bar opens them in a drawer on
the right of the terminal. They save as you type and stay until the pane is closed, across restarts.
A dot on the button means the pane has notes; it turns blue when an agent changed them since you
last looked. Drag the drawer's left edge to make it between 180 and 900 pixels wide, or nearly all
the way to the right to close it; double-click the edge to go back to the default width. Every pane's
drawer opens at the width you chose last.

The agent in the pane shares them. Claude Code gets them when a session starts, resumes or compacts,
and again on your next prompt after you change them, and it writes its decisions, progress and next
steps there. OpenCode reads them as instructions and is told when they change. Every pane has their
path in `$VOLTRAN_NOTES`, so another agent or a script can use them too.

While you type, the notes are yours alone: Voltran makes the file and its folder read-only, so no
agent can write them, and Claude is told to wait. The lock lifts three seconds after you stop typing
or when you leave the drawer. While Claude is editing them, the drawer waits for it instead. If a
save is refused anyway, for example because the notes are open in another window, your text stays
and you choose between keeping it and loading the other version.

Every project has notes too, shared by all of its sessions and worktrees: the **Project** tab of the
same drawer, or **Show project notes** in a pane's menu. Keep there what every session should know,
such as conventions and decisions. Claude Code and OpenCode in any pane of the project get them the
same way as the pane's own, and Claude sees them again on its next prompt after you or another agent
change them. Every pane has their path in `$VOLTRAN_PROJECT_NOTES`. They are deleted with the project.

### Tasks

Voltran can type prompts into agents for you. **Queue a task…** in an agent pane's menu, **New task…**
in ⌘K, or a **Tasks** pane (from **Add pane**) opens the composer:

- **Queue.** Each agent pane runs its tasks one after another: Voltran types the next prompt once the
  agent has finished its turn, and keeps the agent's last reply as the task's result. A pane that is
  asleep or has exited is started for its task. Its title bar shows how many tasks wait for it.
- **Broadcast.** Pick several agents and each gets the same prompt as a task of its own.
- **New pane.** Pick **+ Claude Code**, **+ Codex** or **+ OpenCode** to open a pane for the task.
- **Dependencies.** **Start after** makes a task wait until the chosen tasks are done, and puts their
  results in front of its prompt. If one of them fails or is cancelled, the task fails too.
- **Handoff.** **Hand off context from** (or **Hand off to another agent…** in a pane's menu) puts that
  pane's last reply, its notes and its latest finished tasks in front of the prompt.
- **Subtasks.** **Subtask of** files a task under another one.

A turn that ends with a question does not finish the task: it stays **Asking you** until you answer
and the agent finishes the turn after that, so nothing that waits for it starts early. **Mark done**
finishes it by hand. Interrupting the agent cancels its task; a task that was running when the daemon
stopped is marked failed, and **Retry** queues it again.

The Tasks pane shows the project's tasks as a graph, where solid arrows point from a task to the ones
that wait for it and dashed lines to its subtasks, or as one queue per agent, where queued tasks can
be reordered. Drag a task in the graph to move it; it keeps its place until **Reset layout**. Select a
task for its prompt, its result and what it waits for.

<p align="center">
  <img src="docs/tasks.png" alt="The Tasks pane showing a dependency graph: Claude Code is running the lead task, two delegated tasks are done, OpenCode is running the replay command and two tasks wait for it, with the four agents' terminals below, split diagonally into the dark and light themes" width="1000">
</p>

Agents delegate too. Claude Code and OpenCode are told about `$VOLTRAN_TASK`, a script that every agent
pane (Claude Code, Codex, OpenCode) can run with its pane's hook secret:

```bash
"$VOLTRAN_TASK" delegate --agent codex --handoff "Port the lexer to Rust"   # prints the task id
"$VOLTRAN_TASK" delegate --to <pane> --after <task> "Benchmark it"           # an existing pane, after a task
"$VOLTRAN_TASK" wait <task>                                                  # its status and last reply
"$VOLTRAN_TASK" list                                                         # the project's agent panes and tasks
"$VOLTRAN_TASK" link <task> --after <task> --parent <task>                   # rewire a queued task
"$VOLTRAN_TASK" move <task> --before <task>                                  # reorder a pane's queue
"$VOLTRAN_TASK" cancel|retry|done <task>                                     # as the task's buttons do
"$VOLTRAN_TASK" edit <task> --title "…" --prompt "…"                         # rename, or rewrite a queued prompt
"$VOLTRAN_TASK" remove <task>|finished                                       # drop a task, or every finished one
"$VOLTRAN_TASK" spawn --agent claude --title Reviewer                        # an agent pane with no task yet
"$VOLTRAN_TASK" board                                                        # open the Tasks pane next to the agent
```

So an agent can lay out a whole plan, with steps that wait for each other running in parallel panes,
and adjust it as it learns more, while you watch it in the graph and step in from the same buttons. A
delegated task is a subtask of the task the delegating agent is running (`--parent` files it elsewhere),
so the graph shows who asked for what, and the subagents Claude Code runs during a task show under it
as live subtasks; select one to open its transcript.

### Agents view

With `"autoAgenticViewEnabled": true` in the [settings file](#settings-file) (or ⌘K →
**Open the agents view when agents delegate**), a window covers the panes as soon as an agent hands
work to another agent, and again when the agents of an exchange you closed delegate more. While it
shows an unfinished exchange, delegations in other projects do not take it over. It draws the
exchange on a canvas, left to right: you and each agent are a node with a badge for its state
(working, waiting, asking you, done, failed) and what it is doing written under it. Solid wires lead
from whoever gave work to the agent that took it, dashed ones from a task's results to the agent that
waits for them (unless a solid wire already joins the two), and dotted ones to the subagents Claude
runs, which hang below their agent as round nodes. Scroll or drag the background to pan, pinch,
⌘-scroll or the + and − buttons to zoom, and **Fit** brings every node back into view. The panel
beside it has the messages: each task out, and each reply, question or failure back. Select an agent to see only its own, and for Claude Code
its thinking, what it writes along the way and its tool calls between them (Codex and OpenCode do not
share theirs yet); double-click it to open its pane. Drag the nodes to arrange them; Voltran keeps
where you put them per project until **Reset layout**. When every task of the exchange has finished it turns into a summary (outcomes,
time per agent, each result), and with the setting on it opens again for it if you closed it; a retry
turns it back into the canvas. Esc closes it; the robot button above the panes (or ⌘K → **Show the agents
talking**) opens it for the session's project at any time, on the tasks still going on, or else on the last exchange.

<p align="center">
  <img src="docs/agents.png" alt="The agents view mid-exchange: a canvas wiring You, Claude Code, Codex, OpenCode and a second Claude Code, beside a panel with the messages they sent each other, split diagonally into the dark and light themes" width="1000">
</p>

### Shortcuts

Shortcuts use ⌃⌥ (Control + Option) so they never collide with the terminal. The exceptions are ⌘K
(⌃⌥K works too) and ⌘F, which mean nothing to a terminal. On Linux they use other keys; see
[On Linux](#on-linux).

| Keys | Action |
|---|---|
| ⌘K | Command palette: every action below, plus the appearance, the themes and the terminal font family and size. Type a workspace, session or pane name to jump to it |
| ⌘F | Find in the focused terminal's scrollback. ↩ / ⇧↩ or ⌘G / ⇧⌘G step through the matches, Esc closes. A capital letter makes it case-sensitive |
| ⌃⌥J | Jump to the next pane that needs you |
| ⌃⌥B | Show or hide the sidebar |
| ⌃⌥Z | Zen mode: the focused pane alone, full screen. Esc still reaches the terminal; ⇧Esc or ⌃⌥Z leaves |
| ⌃⌥N | Start a new session |
| ⌃⌥↑ / ⌃⌥↓ | Previous / next workspace or session |
| ⌃⌥← / ⌃⌥→ | Previous / next pane on screen (moves the maximized view along when a pane is maximized) |
| ⌃⌥\ / ⌃⌥- | Split the focused pane right / down with a shell |
| ⌃⌥↩ | Maximize or restore the focused pane |
| ⌃⌥W | Close the focused pane; in a workspace, take it out of the workspace |
| ⌃⌥C | Switch the focused Claude Code pane between its conversation and its terminal |
| ⌃⌥E | Show or hide the notes of the focused pane |
| ⌃⌥G | Show or hide the git changes of the focused session |
| ⌃⌥O | Open the files of the focused session in an editor to its right |
| ⌃⌥/ | Show all shortcuts |

In terminals, Option types the characters of your keyboard layout (such as @ and { on Turkish Q), as
in iTerm's default. Line editing follows iTerm's Natural Text Editing: ⌘←/⌘→ jump to the start or end
of the line, ⌥←/⌥→ move by word, ⌘⌫/⌥⌫ delete the line or the word, and ⇧↩ or ⌥↩ adds a new line.
When a program takes the mouse, as Claude Code's fullscreen mode does, dragging goes to that
program; Option-drag selects the terminal's text anyway.

### Themes and fonts

⌘K → **Appearance…** follows the system's dark or light mode, or keeps one of them. Dark and light
each have their own theme, which colours the whole app and every terminal: ⌘K → **Dark theme…** picks
from Voltran (the default), Tokyo Night, Catppuccin Mocha, Dracula, Nord, Gruvbox Dark, One Dark,
Rosé Pine and Solarized Dark, and ⌘K → **Light theme…** from Voltran Light (the default), Catppuccin
Latte, Solarized Light and GitHub Light. ⌘K → **Terminal font family…** lists the common monospace fonts
installed on your Mac or takes any installed font by name, and the terminal font size commands make
terminal text bigger or smaller. ⌘K → **UI font family…** and the UI font size commands do the same
for the rest of the window (sidebar, bars, dialogs), from 11 to 18 pixels; the UI uses the system font
until you pick another. Moving
through a list previews each choice, ↩ keeps it and Esc goes back. Status lamps take their colours
from the theme, so the hues above can differ. ⌘K → **Move the sidebar to the right** (or left) puts the
project list on the other side.

### Settings file

Every choice above is saved in `~/.voltran/settings.json`, and you can edit that file instead of
using ⌘K: ⌘K → **Open the settings file** opens it as a tab of the session's editor pane (one opens
next to the focused pane if there is none), creating it with every setting and the values each
accepts; ⌘S saves it, and a value Voltran does not accept is named in the window. **Open the settings
file in a terminal editor** uses `editor.command`, or `$VISUAL`, then `$EDITOR`, then `vim`, in a pane
that closes when the editor exits cleanly. With no session open, or with **Open the settings file in
the default app**, it opens in your system's editor instead. The file takes comments and trailing commas, like VS Code's:

```jsonc
{
    "appearance": "system",          // "system", "dark" or "light"
    "theme": { "dark": "voltran", "light": "voltran-light" },
    "terminal": { "fontFamily": "JetBrains Mono", "fontSize": 13 },
    "ui": { "fontFamily": "", "fontSize": 13 }, // "" is the system font
    "sidebar": { "position": "left" }, // "left" or "right"
    "editor": {
        "command": "",                 // what opens this file in a pane, such as "nvim"
        "fontFamily": "",              // the editor pane's font; "" is the terminal's
        "fontSize": null,              // null is the terminal's
        "tabSize": 4,                  // for files without indentation of their own
        "wordWrap": false,
        "minimap": false,
        "lineNumbers": "on",           // "on", "relative" or "off"
        "lineHeight": null,            // null is the font's own; 1 to 3 times the font size
        "paddingTop": 0,               // pixels above the first line, 0 to 100
        "paddingLeft": 0,              // pixels between the line numbers and the text, 0 to 100
        "fontLigatures": false,
        "cursorStyle": "line",         // "line", "block" or "underline"
        "cursorBlinking": "blink",     // "blink", "smooth", "phase", "expand" or "solid"
        "renderWhitespace": "selection", // "none", "boundary", "selection", "trailing" or "all"
        "renderLineHighlight": "gutter", // "none", "gutter", "line" or "all"
        "rulers": [],                  // columns, such as [80, 120]
        "insertSpaces": true,          // spaces or tabs, where a file does not show which
        "detectIndentation": true,     // take the indentation from each file
        "bracketPairColorization": true,
        "autoClosingBrackets": true,
        "quickSuggestions": true,      // suggest words from the file while typing
        "folding": true,
        "stickyScroll": false,
        "smoothScrolling": false,
        "scrollBeyondLastLine": false,
        "trimTrailingWhitespace": false, // on save (not on an auto save after a delay)
        "insertFinalNewline": false,   // on save
        "autoSave": "off",             // "off", "afterDelay" or "onFocusChange"
        "autoSaveDelay": 1000          // milliseconds, for "afterDelay"
    },
    "git": { "pullRequests": true },   // look up each branch's pull request with gh
    "updates": { "check": true },      // say when a newer Voltran is on npm
    "push": {
        "enabled": true,               // notify paired phones
        "events": ["needs-input"],     // also "done" and "exited"
        "content": "context",          // "minimal", "context" or "full"
        "delaySeconds": 30             // how long a pane waits before your phone hears of it
    },
    "autoAgenticViewEnabled": false    // open the agents view when an agent delegates
}
```

Saving the file changes every open window at once, and a choice made in ⌘K is written back into it
without touching your comments. A value Voltran does not accept keeps its default, and the window
says which one and why; while the file is not valid JSON, the last valid settings stay in effect.
The first window to connect after an update moves the choices it had in the browser into the file.

### Reporting a problem

⌘K → **Report a problem…**, or the speech bubble at the bottom of the sidebar, opens a bug report on
GitHub in your browser with Voltran's version and the results of `voltran doctor` filled in. When the
window does not open at all, `voltran doctor --report` does the same from a terminal. The results
name your agents' versions and Voltran's folders, with your home folder written as `~`; they never
include the token, your notes or anything a pane printed. Nothing is sent until you submit the issue,
and Voltran itself sends nothing.

## How it works

```
packages/
  shared/   domain types, wire protocol, layout tree helpers
  daemon/   HTTP + WebSocket server, PTY manager, SQLite store, agent adapters, `voltran` CLI
  web/      React + xterm.js UI (Vite)
```

- **Daemon.** It owns every terminal through `node-pty` and mirrors each one into a headless xterm.
  A browser that attaches gets an exact snapshot of the screen and scrollback, then the live stream,
  so reloading or reopening the window loses nothing. Metadata lives in SQLite (`node:sqlite`) under
  `~/.voltran/`, and scrollback is saved there every 20 seconds and on shutdown, once each terminal
  has caught up with its last output.
- **Restarts.** Stopping the daemon ends the processes (there is no tmux underneath). On the next
  start, panes come back asleep with their scrollback and start when you open them. Claude Code
  panes come back with `claude --resume <session>` and OpenCode panes with
  `opencode --session <session>`, so the conversation continues. Open windows reconnect on their
  own.
- **Updates.** A build records a hash of the UI's source and of the shared protocol code in
  `dist/version.json`. When the UI is rebuilt, open windows offer to reload. When the build and the
  running daemon come from different protocol code, they say whether to rebuild the UI or restart
  the daemon.
- **Terminal sizes.** A window never resizes a terminal by itself: it asks the daemon for the size
  that fits, and the daemon resizes the process and its own copy and marks the resize in the output
  stream. Every window applies it at that mark, so all copies of a terminal stay identical however
  fast panes are opened, closed or zoomed.
- **Several windows.** Every window shows the same panes. Only the focused one asks for sizes, and a
  window asks again when it regains focus, so a background window of a different size shows its
  terminals cut off or with empty space until you switch to it.
- **Claude Code status.** Voltran launches Claude with `--settings` built for that pane, which adds
  hooks for `SessionStart`, `UserPromptSubmit`, `Pre/PostToolUse`, `Notification`, `Stop`,
  `SubagentStart`, `SubagentStop` and `SessionEnd`. The hooks `curl` the daemon with a secret that is
  unique to that pane's process, read from a file only you can read so it never shows up in `ps`.
  Your own and your repositories' Claude settings stay untouched, because settings passed this way
  add to them rather than replacing them.
- **Usage limits.** Claude Code hands the account's usage limits only to its status line, so the
  settings Voltran passes also set one: a script that sends the limits to the daemon with the pane's
  secret, then runs your own status line command with the same input, taken from the project's
  settings or yours the way Claude would. Only the command carries over: your `refreshInterval` and
  `padding` do not apply inside Voltran. A quiet pane reports the limits from its last reply, so the
  daemon keeps the newest view of each window: the one that resets later, or the higher usage within
  the same window.
- **Subagents.** The hooks give each subagent's id, and Claude writes its transcript next to the
  parent session's (`<session>/subagents/agent-<id>.jsonl`). A subagent pane runs a small viewer
  that follows that file; the daemon tells it when the subagent stops.
- **OpenCode status.** Each OpenCode pane runs its own OpenCode server (`--standalone`), and Voltran
  adds a small plugin to it through `OPENCODE_CONFIG_CONTENT`, which adds to your configuration
  files instead of replacing them. The plugin follows OpenCode's events (prompts, tools, permission
  prompts and questions, including a subagent's, and the end of each turn) and reports them to the
  daemon with the pane's secret. Voltran picks the session id, so the pane resumes the same
  conversation, or the one you switched to inside it.
- **Notes.** Each pane's notes are `~/.voltran/notes/<pane>/notes.md`. Claude Code panes get hooks
  that print them into Claude's context and refuse its edits while you type, and permission to read
  and edit their own pane's notes folder without asking, and no other pane's.
  OpenCode panes get them, with a short guide, as instructions. The lock while you type makes the
  file and its folder read-only on disk and expires if the window goes away. A project's notes are
  `~/.voltran/project-notes/<project>/notes.md` and work the same way, with permission for that
  project's folder only.
- **Codex status and resume.** Voltran starts Codex with its hooks as `-c` overrides, which add to your own
  hooks. Codex runs a hook only after you trust it: the first Codex pane asks "Hooks need review",
  and **Trust all and continue** lets every later pane report prompts, tools, approval requests
  and the end of each turn. Until then, and when you decline, the pane gets its status from the
  terminal like other agents, and a finished turn reminds you to trust the hooks in `/hooks`. With
  trusted hooks reporting, Voltran records the exact conversation ID and resumes it when the pane
  starts again. Without trusted hooks, Voltran also recovers the exact session from Codex shell
  snapshots that identify the pane. The pane header shows **Hooks connected** or **Estimated status**.
  With overrides on its command line,
  Codex runs without its shared background server and says so as a
  startup warning; the hooks need that, since they find their pane through its environment.
- **Other agents.** Status comes from the terminal: streaming output means working, a quiet period
  after work means finished, and a terminal bell means the agent needs input.

### Security

A local server that can start processes is reachable from every web page you open, so the daemon:

- listens on `127.0.0.1` only;
- requires a credential on every API request and WebSocket: the token (`~/.voltran/token`, mode
  0600) from the CLI, or from a browser a credential of its own, signed with the token, which the page
  keeps in its own storage and sends as a header. It sets no cookie, because a browser sends cookies
  to every port of a host;
- signs browsers in through one-time login codes that expire after 60 seconds. A browser's
  credential lapses after 30 days unless the window renews it, which an open window does when it
  loads and every few hours, and `voltran signout` replaces the token, which signs out every window
  and every copy of a credential at once. A credential a development daemon issues works only there;
- sends a Content-Security-Policy that lets the page run only its own scripts, and tells the browser
  not to let other sites embed the page or load any of its files, which would also tell them
  Voltran runs on your computer;
- rejects any `Host` header other than its own, which blocks DNS rebinding;
- rejects any `Origin` other than its own, on HTTP and WebSocket alike;
- accepts agent hooks only with the per-pane secret, never the main token;
- lets an agent, with that secret, queue, change and remove tasks and open agent panes and the Tasks
  pane only in its own project, and read only that project's tasks;
- reads a subagent transcript only at the path derived from Claude's own hook data, never from a
  path a client sends, refuses one reached through a symlink, and drops control characters from it
  before the viewer writes it to a terminal;
- never writes, reads or changes the mode of a notes file through a link or hard link an agent
  planted, and gives Claude the notes through the daemon rather than by reading the agent's folder;
- keeps `~/.voltran` at mode 0700 and its files at 0600, and refuses a home another user owns;
- drops control characters from session titles and status lines taken from what agents report, so
  `voltran status` never writes an agent's escape sequence to your terminal;
- pairs a phone through a listener on your Wi-Fi or Ethernet address that is open for at most ten
  minutes, answers only behind a single-use code, closes after ten wrong ones and once a phone has
  paired, and serves nothing but the pairing page. Its certificate authority is new for each pairing,
  valid for a day, limited by name constraints to that one address, and its key is deleted once it
  has signed the listener's certificate, so the profile on the phone can never vouch for anything
  else;
- posts notifications only to the push services browsers subscribe with (Apple, Google, Mozilla,
  Microsoft), so a forged subscription cannot point the daemon at your network, encrypts each one
  for the phone (RFC 8291), and keeps the push endpoints and its signing key in `~/.voltran/push`,
  out of the API, the windows and `voltran doctor`.

The daemon makes one request of its own to the internet: to tell you about a new version, it asks
`https://registry.npmjs.org/voltran/latest` for the latest version number when it starts and then once
a day, and keeps the answer in `~/.voltran/update.json`. The request carries no id, usage data or
headers of Voltran's own; when it fails, nothing is shown and nothing is retried until the next day.
A newer version shows as a line at the bottom of the sidebar, with the changelog and the command
that updates your copy: `npm i -g voltran`, or `brew upgrade voltran` when Homebrew installed it.
You run it yourself: Voltran never installs anything, since a restart ends the agents' sessions. Turn it off with `"updates": { "check": false }` in the settings file or
`VOLTRAN_NO_UPDATE_CHECK=1`; a development daemon and a git checkout never check.

Child processes do not inherit the environment of a Claude session that launched the daemon
(`CLAUDECODE`, messaging sockets and tokens) or the identity variables of the terminal that launched
it.

None of this walls panes off from each other: everything in a pane runs as you and can read the
token. [SECURITY.md](SECURITY.md) says what Voltran does not protect against and how to report a
vulnerability.

## Development

```bash
npm run dev:daemon   # daemon with --watch, allows the Vite origin
npm run dev:web      # Vite on http://localhost:4774, proxies /api and /ws to the daemon
npm test             # vitest: shared layout, daemon (PTYs, hooks, subagents, server) and web helpers
npm run test:e2e     # builds the UI, then drives it in headless Chrome against a throwaway daemon
npm run typecheck
npm run build        # rebuilds the UI the daemon serves
npm run package      # the npm package in build/npm; publish it with `npm publish ./build/npm`
```

With both dev servers running, `VOLTRAN_DEV=1 voltran up` opens the Vite URL signed in.

Outside the dev servers, the daemon serves the built UI from `packages/web/dist`: after changing the
UI, run `npm run build` and reload the window. After changing the daemon, run `voltran restart`. It
works from a pane inside Voltran too: that pane stops with the others and resumes when you open it.
The restarted daemon keeps the environment of the one before it, so after changing an environment
variable the daemon should see, use `voltran down && voltran up` from a terminal that has it.

`VOLTRAN_HOME` and `VOLTRAN_PORT` point a daemon at another data folder or port, which keeps
experiments away from your real sessions.

## Roadmap

- Session templates
- Headless `claude -p` runs streamed into panes
- An agent-to-agent message bus exposed as an MCP server
- A native window (Tauri) with a dock badge and global shortcuts
- Project providers that discover work automatically, for example task folders in a repository

## License

Voltran is licensed under the [Apache License 2.0](LICENSE.md). Forks and redistributions must keep the
[NOTICE](NOTICE) file, which credits Voltran and its author; the license does not grant use of the
Voltran name.
