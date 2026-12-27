import type { SettingsState } from './settings.ts';
import type { Task } from './tasks.ts';

export type AdapterId =
    | 'claude'
    | 'opencode'
    | 'codex'
    | 'antigravity'
    | 'shell'
    | 'command'
    | 'subagent'
    | 'preview'
    | 'changes'
    | 'editor'
    | 'tasks';

export type PaneKind = 'agent' | 'shell' | 'process' | 'page';

export type StatusSource = 'hooks' | 'heuristic' | 'process';

export type PaneStatus = 'suspended' | 'starting' | 'working' | 'needs-input' | 'done' | 'idle' | 'running' | 'exited';

export type LayoutDirection = 'horizontal' | 'vertical';

export interface LayoutLeaf {
    type: 'pane';
    paneId: string;
}

export interface LayoutSplit {
    type: 'split';
    direction: LayoutDirection;
    children: Layout[];
    sizes: number[];
}

export type Layout = LayoutLeaf | LayoutSplit;

export interface Project {
    id: string;
    name: string;
    path: string;
    color: string;
    createdAt: number;
}

// Where a session's title came from. Voltran names a 'pending' session from its first prompt and
// then from Claude Code's own title for the conversation; a title the user gives is never replaced.
export type TitleSource = 'user' | 'pending' | 'prompt' | 'agent';

export interface Session {
    id: string;
    projectId: string;
    title: string;
    titleSource: TitleSource;
    link: string | null;
    cwd: string;
    worktree: string | null;
    layout: Layout | null;
    archived: boolean;
    createdAt: number;
    updatedAt: number;
}

export interface PullRequest {
    number: number;
    url: string;
    state: 'open' | 'draft' | 'merged' | 'closed';
    checks: 'passing' | 'failing' | 'pending' | null;
}

export interface GitStatus {
    branch: string | null;
    commit: string | null;
    upstream: string | null;
    ahead: number;
    behind: number;
    changed: number;
    staged: number;
    unstaged: number;
    untracked: number;
    conflicted: number;
    pullRequest: PullRequest | null;
}

export type ChangeState = 'modified' | 'added' | 'deleted' | 'renamed' | 'untracked' | 'conflicted';

export interface ChangedFile {
    path: string;
    oldPath: string | null;
    state: ChangeState;
    staged: boolean;
    unstaged: boolean;
}

export interface SessionChanges {
    root: string;
    // Where the session's folder is inside the repository, such as `packages/web/`; empty at its root.
    prefix: string;
    files: ChangedFile[];
    truncated: boolean;
}

export interface FileContents {
    path: string;
    oldPath: string | null;
    original: string | null;
    modified: string | null;
    binary: boolean;
    tooLarge: boolean;
}

export type FileEntryKind = 'file' | 'dir' | 'other';

export interface FileEntry {
    name: string;
    kind: FileEntryKind;
    link: boolean;
    ignored: boolean;
}

export interface DirListing {
    entries: FileEntry[];
    truncated: boolean;
}

export interface FileTree {
    root: string;
    dirs: Record<string, DirListing | { error: string }>;
}

export interface ProjectFileList {
    files: string[];
    truncated: boolean;
}

export interface SearchQuery {
    text: string;
    caseSensitive: boolean;
    wholeWord: boolean;
    regex: boolean;
}

// One match in a file. `line` and `column` count from 1 and `column`/`length` in UTF-16 units, as the
// editor does; `preview` is a clipped copy of the line that holds the match at `previewStart`.
export interface SearchMatch {
    line: number;
    column: number;
    length: number;
    preview: string;
    previewStart: number;
}

export interface SearchFile {
    path: string;
    matches: SearchMatch[];
}

export interface SearchResult {
    files: SearchFile[];
    matches: number;
    searched: number;
    // Why the search stopped before it went through every file, if it did.
    truncated: 'matches' | 'time' | 'files' | null;
}

// A file opened for editing. `version` names the bytes it was read from; a client that already
// has that version gets `unchanged` and no text.
export interface EditorFile {
    path: string;
    version: string;
    text: string | null;
    binary: boolean;
    tooLarge: boolean;
    unchanged: boolean;
}

export interface SavedFile {
    path: string;
    version: string;
}

export type FileAction =
    | { action: 'create'; path: string; kind: 'file' | 'dir' }
    | { action: 'rename'; from: string; to: string }
    | { action: 'trash'; path: string }
    | { action: 'delete'; path: string };

export interface FileActionResult {
    trashed: boolean;
}

export interface Workspace {
    id: string;
    title: string;
    layout: Layout | null;
    createdAt: number;
    updatedAt: number;
}

export interface Pane {
    id: string;
    sessionId: string;
    adapter: AdapterId;
    title: string;
    command: string | null;
    cwd: string;
    agentSessionId: string | null;
    agentResumable: boolean;
    ended: boolean;
    createdAt: number;
}

export interface SubagentView {
    id: string;
    type: string;
    description: string;
    background: boolean;
    startedAt: number;
}

export type TranscriptEntry =
    | { kind: 'prompt'; text: string; at: number | null }
    | { kind: 'text'; text: string; at: number | null }
    | { kind: 'tool'; id: string; name: string; summary: string; at: number | null }
    | { kind: 'result'; toolUseId: string; text: string; error: boolean; at: number | null };

export interface TranscriptChunk {
    entries: TranscriptEntry[];
    next: number;
    skipped: number;
}

export type TodoState = 'pending' | 'in_progress' | 'completed';

export type ToolDetail =
    | { kind: 'command'; command: string }
    | { kind: 'edit'; path: string; changes: { before: string; after: string }[] }
    | { kind: 'write'; path: string; content: string }
    | { kind: 'todos'; todos: { text: string; state: TodoState }[] }
    | { kind: 'input'; text: string };

// What the conversation view shows, whichever agent wrote it: each agent's reader in the daemon turns
// its own records into these.
export type ConversationEntry =
    | { kind: 'prompt'; text: string; images: number; at: number | null }
    | { kind: 'text'; text: string; model: string | null; at: number | null }
    | { kind: 'thinking'; text: string; at: number | null }
    | { kind: 'tool'; id: string; name: string; summary: string; detail: ToolDetail | null; at: number | null }
    | { kind: 'result'; toolUseId: string; text: string; error: boolean; at: number | null }
    | { kind: 'notice'; text: string; tone: 'info' | 'error'; at: number | null };

// `source` names the conversation the entries come from (the agent's own session id), and `next` is
// where the following read continues; a client that sends another source starts over.
export interface ConversationChunk {
    source: string | null;
    entries: ConversationEntry[];
    next: number;
    more: boolean;
}

// A command the composer offers after `/`. `terminal` marks one that answers in a picker or panel
// drawn in the terminal rather than in the conversation.
export interface SlashCommand {
    name: string;
    description: string;
    source: 'builtin' | 'user' | 'project' | 'plugin';
    terminal: boolean;
}

export interface PaneRuntimeState {
    hookStatus?: 'pending' | 'connected';
    status: PaneStatus;
    statusAt: number;
    detail: string | null;
    exitCode: number | null;
    pid: number | null;
    foreground: string | null;
    subagents: SubagentView[];
}

export type NotesAuthor = 'user' | 'agent';

// A pane's own notes, or the notes every session of a project shares.
export type NotesScope = 'pane' | 'project';

export interface NotesMeta {
    size: number;
    updatedAt: number | null;
    updatedBy: NotesAuthor | null;
    lock: NotesAuthor | null;
    holder: string | null;
}

export interface PaneNotes {
    content: string;
    version: string;
}

export type PaneView = Pane & PaneRuntimeState & { notes: NotesMeta };

export type ProjectView = Project & { notes: NotesMeta };

export interface AdapterInfo {
    id: AdapterId;
    label: string;
    kind: PaneKind;
    statusSource: StatusSource;
    resumable: boolean;
    reportsHooks: boolean;
    available: boolean;
}

export interface UsageWindow {
    usedPercent: number;
    resetsAt: number | null;
}

export interface Usage {
    fiveHour: UsageWindow | null;
    sevenDay: UsageWindow | null;
}

export interface AppState {
    projects: ProjectView[];
    sessions: Session[];
    panes: PaneView[];
    workspaces: Workspace[];
    tasks: Task[];
    git: Record<string, GitStatus>;
    adapters: AdapterInfo[];
    usage: Usage | null;
    push: PushState;
    update: UpdateNotice | null;
}

// What a window may know about paired phones: never the push endpoint or its keys.
export interface PushDeviceView {
    id: string;
    // A home-screen web app, or the optional iOS app.
    kind: 'web' | 'app';
    name: string;
    pairedAt: number;
    lastSentAt: number | null;
    lastError: string | null;
}

export interface PushPairingView {
    expiresAt: number;
    fingerprint: string;
}

// Something Claude Code asks before it goes on, which a paired phone may answer (push.remoteAnswers).
export interface PromptOption {
    id: string;
    label: string;
    // The phone must be unlocked to choose it.
    unlock: boolean;
}

// One of the questions Claude asks at once; an answer names one of its options, or several if multi.
export interface PromptQuestion {
    text: string;
    multi: boolean;
    options: { id: string; label: string }[];
}

export interface PromptView {
    id: string;
    paneId: string;
    kind: 'permission' | 'question' | 'plan';
    tool: string;
    detail: string;
    // The answers a single tap can give: none for several questions or a question with several answers.
    options: PromptOption[];
    questions?: PromptQuestion[];
    createdAt: number;
}

// The pairing of the optional iOS app: a link its camera reads from a QR code, once.
export interface AppPairingView {
    expiresAt: number;
    link: string;
}

export interface PushState {
    devices: PushDeviceView[];
    pairing: PushPairingView | null;
    canPair: boolean;
}

// A newer release of Voltran on npm than the one running, which the daemon checks for once a day.
export interface UpdateNotice {
    current: string;
    latest: string;
    // How this copy updates: through the package manager that installed it.
    command: string;
}

export interface PaneSpec {
    adapter: AdapterId;
    title?: string;
    command?: string;
}

export interface CreateProjectBody {
    name?: string;
    path: string;
    color?: string;
}

export interface UpdateProjectBody {
    name?: string;
    color?: string;
    moveBefore?: string | null;
}

export interface CreateSessionBody {
    projectId: string;
    title?: string;
    link?: string | null;
    panes?: PaneSpec[];
    worktree?: { branch: string; base?: string };
}

export interface ProjectGit {
    repository: boolean;
    branch: string | null;
    branches: string[];
}

export type WorktreeChoice = 'keep' | 'remove';

export interface UpdateSessionBody {
    title?: string;
    link?: string | null;
    archived?: boolean;
    layout?: Layout | null;
    moveBefore?: string | null;
}

export interface CreatePaneBody extends PaneSpec {
    splitFrom?: string;
    direction?: LayoutDirection;
    workspaceId?: string;
}

export interface CreateWorkspaceBody {
    title: string;
}

export interface UpdateWorkspaceBody {
    title?: string;
    layout?: Layout | null;
}

export interface UpdatePaneBody {
    title?: string;
    url?: string;
}

export interface MovePaneBody {
    sessionId: string;
}

export interface SaveNotesBody {
    content: string;
    version: string;
    holder: string;
}

export interface NotesLockBody {
    version?: string;
    holder: string;
}

export interface EditSettingsBody {
    sessionId: string;
    splitFrom?: string;
}

export type AttentionStatus = 'needs-input' | 'done' | 'exited';

export interface VersionInfo {
    ui: string | null;
    behind: 'daemon' | 'ui' | 'both' | null;
}

export type ServerEvent =
    | { type: 'state'; state: AppState }
    | ({ type: 'settings' } & SettingsState)
    | ({ type: 'version' } & VersionInfo)
    | ({ type: 'notes'; scope: NotesScope; id: string; by: NotesAuthor; holder: string | null } & PaneNotes)
    | { type: 'reveal'; sessionId: string }
    | {
          type: 'attention';
          paneId: string;
          sessionId: string;
          status: AttentionStatus;
          title: string;
          body: string;
      };

export type PaneServerMessage =
    | { type: 'snapshot'; data: string; cols: number; rows: number }
    | { type: 'resize'; cols: number; rows: number }
    | { type: 'exit'; code: number | null };

export type PaneClientMessage = { type: 'input'; data: string } | { type: 'resize'; cols: number; rows: number };
