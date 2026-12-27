import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { accessSync, constants } from 'node:fs';
import { delimiter, dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterId, AdapterInfo, NotesScope, Pane, PaneKind, StatusSource } from '@voltran/shared';
import { userStatusLine } from './statusline.ts';
import { isClaudeSessionId } from './transcripts.ts';

export interface LaunchSpec {
    file: string;
    args: string[];
    env?: Record<string, string>;
}

export interface LaunchContext {
    pane: Pane;
    shell: string;
    subagentRunning: boolean;
    baseEnv: NodeJS.ProcessEnv;
    notesFile: string | null;
    notesGuide: string | null;
    projectNotesFile: string | null;
    projectNotesGuide: string | null;
}

export interface NotesPaths {
    scope: NotesScope;
    file: string;
    guide: string;
}

// The notes a pane's agent is told about: its own, then its project's.
export function notesOf(context: LaunchContext): NotesPaths[] {
    const notes: NotesPaths[] = [];
    if (context.notesFile && context.notesGuide) {
        notes.push({ scope: 'pane', file: context.notesFile, guide: context.notesGuide });
    }
    if (context.projectNotesFile && context.projectNotesGuide) {
        notes.push({ scope: 'project', file: context.projectNotesFile, guide: context.projectNotesGuide });
    }
    return notes;
}

const SUBAGENT_VIEWER = fileURLToPath(new URL(`./subagent-view${extname(import.meta.url)}`, import.meta.url));
export const OPENCODE_PLUGIN = fileURLToPath(new URL('./opencode-plugin', import.meta.url));
export const NOTES_HOOK = fileURLToPath(new URL('./notes-hook.sh', import.meta.url));
export const STATUS_LINE = fileURLToPath(new URL('./statusline.sh', import.meta.url));
export const STATUS_LINE_EVENT = 'StatusLine';
export const TASK_SCRIPT = fileURLToPath(new URL('./task.sh', import.meta.url));
export const TASKS_GUIDE = fileURLToPath(new URL('./tasks-guide.md', import.meta.url));

interface AdapterDefinition {
    id: AdapterId;
    label: string;
    kind: PaneKind;
    statusSource: StatusSource;
    resumable: boolean;
    reportsHooks: boolean;
    binary: string | null;
    launch(ctx: LaunchContext): LaunchSpec;
}

export const claudeConfigDir = (env: NodeJS.ProcessEnv): string | null =>
    env.CLAUDE_CONFIG_DIR || (env.HOME ? join(env.HOME, '.claude') : null);

const DEFINITIONS: AdapterDefinition[] = [
    {
        id: 'claude',
        label: 'Claude Code',
        kind: 'agent',
        statusSource: 'hooks',
        resumable: true,
        reportsHooks: true,
        binary: 'claude',
        launch: (context) => {
            const { pane, baseEnv } = context;
            const args = ['--settings', JSON.stringify(claudeHookSettings(notesOf(context)))];
            if (isClaudeSessionId(pane.agentSessionId)) {
                args.push(pane.agentResumable ? '--resume' : '--session-id', pane.agentSessionId);
            }
            args.push(...(splitArgs(pane.command ?? '') ?? []));
            const statusLine = userStatusLine(pane.cwd, claudeConfigDir(baseEnv));
            return { file: 'claude', args, ...(statusLine ? { env: { VOLTRAN_STATUSLINE: statusLine } } : {}) };
        },
    },
    {
        id: 'opencode',
        label: 'OpenCode',
        kind: 'agent',
        statusSource: 'hooks',
        resumable: true,
        reportsHooks: true,
        binary: 'opencode',
        launch: (context) => {
            const { pane, baseEnv } = context;
            const args = splitArgs(pane.command ?? '') ?? [];
            const subcommand = args[0] === 'mini' ? args.splice(0, 1) : [];
            const session = pane.agentSessionId ? ['--session', pane.agentSessionId] : [];
            const instructions = [...notesOf(context).flatMap((notes) => [notes.guide, notes.file]), TASKS_GUIDE];
            return {
                file: 'opencode',
                args: [...subcommand, '--standalone', ...session, ...args],
                env: { OPENCODE_CONFIG_CONTENT: opencodeConfigContent(baseEnv.OPENCODE_CONFIG_CONTENT, instructions) },
            };
        },
    },
    {
        id: 'codex',
        label: 'Codex',
        kind: 'agent',
        statusSource: 'heuristic',
        resumable: true,
        reportsHooks: true,
        binary: 'codex',
        launch: ({ pane }) => ({
            file: 'codex',
            args: [
                ...codexHookArgs(),
                ...(pane.agentResumable && isCodexSessionId(pane.agentSessionId)
                    ? ['resume', pane.agentSessionId]
                    : []),
                ...(splitArgs(pane.command ?? '') ?? []),
            ],
        }),
    },
    {
        id: 'antigravity',
        label: 'Antigravity',
        kind: 'agent',
        statusSource: 'heuristic',
        resumable: false,
        reportsHooks: false,
        binary: 'agy',
        launch: () => ({ file: 'agy', args: [] }),
    },
    {
        id: 'shell',
        label: 'Shell',
        kind: 'shell',
        statusSource: 'process',
        resumable: false,
        reportsHooks: false,
        binary: null,
        launch: ({ shell }) => ({ file: shell, args: ['-l'] }),
    },
    {
        id: 'command',
        label: 'Command',
        kind: 'process',
        statusSource: 'process',
        resumable: false,
        reportsHooks: false,
        binary: null,
        launch: ({ pane, shell }) => ({ file: shell, args: ['-l', '-c', pane.command ?? ''] }),
    },
    {
        id: 'subagent',
        label: 'Subagent',
        kind: 'process',
        statusSource: 'process',
        resumable: false,
        reportsHooks: false,
        binary: null,
        launch: ({ pane, subagentRunning }) => ({
            file: process.execPath,
            args: [SUBAGENT_VIEWER, pane.command ?? '', subagentRunning ? '--follow' : '--once'],
        }),
    },
    {
        id: 'preview',
        label: 'Preview',
        kind: 'page',
        statusSource: 'process',
        resumable: false,
        reportsHooks: false,
        binary: null,
        launch: () => {
            throw new Error('a preview pane runs no process');
        },
    },
    {
        id: 'changes',
        label: 'Changes',
        kind: 'page',
        statusSource: 'process',
        resumable: false,
        reportsHooks: false,
        binary: null,
        launch: () => {
            throw new Error('a changes pane runs no process');
        },
    },
    {
        id: 'editor',
        label: 'Editor',
        kind: 'page',
        statusSource: 'process',
        resumable: false,
        reportsHooks: false,
        binary: null,
        launch: () => {
            throw new Error('an editor pane runs no process');
        },
    },
    {
        id: 'tasks',
        label: 'Tasks',
        kind: 'page',
        statusSource: 'process',
        resumable: false,
        reportsHooks: false,
        binary: null,
        launch: () => {
            throw new Error('a tasks pane runs no process');
        },
    },
];

const BY_ID = new Map(DEFINITIONS.map((definition) => [definition.id, definition]));

export function adapterFor(id: AdapterId): AdapterDefinition {
    const definition = BY_ID.get(id);
    if (!definition) {
        throw new Error(`Unknown adapter "${id}"`);
    }
    return definition;
}

export function isAdapterId(value: unknown): value is AdapterId {
    return typeof value === 'string' && BY_ID.has(value as AdapterId);
}

const CLAUDE_OWNED_FLAGS = ['--settings', '--session-id', '--resume', '-r', '--continue', '-c'];

export function splitArgs(text: string): string[] | null {
    const args: string[] = [];
    let word = '';
    let inWord = false;
    let quote: string | null = null;
    for (let index = 0; index < text.length; index++) {
        const char = text[index];
        if (quote === "'") {
            if (char === quote) {
                quote = null;
            } else {
                word += char;
            }
        } else if (quote === '"') {
            if (char === quote) {
                quote = null;
            } else if (char === '\\' && (text[index + 1] === '"' || text[index + 1] === '\\')) {
                word += text[++index];
            } else {
                word += char;
            }
        } else if (char === "'" || char === '"') {
            quote = char;
            inWord = true;
        } else if (char === '\\' && index + 1 < text.length) {
            word += text[++index];
            inWord = true;
        } else if (/\s/.test(char)) {
            if (inWord) {
                args.push(word);
                word = '';
                inWord = false;
            }
        } else {
            word += char;
            inWord = true;
        }
    }
    if (quote) {
        return null;
    }
    if (inWord) {
        args.push(word);
    }
    return args;
}

export function claudeArgsProblem(text: string): string | null {
    const args = splitArgs(text);
    if (!args) {
        return 'the Claude arguments have an unterminated quote';
    }
    return ownedFlagProblem(args, CLAUDE_OWNED_FLAGS);
}

const OPENCODE_OWNED_FLAGS = ['--standalone', '--server', '--session', '-s', '--continue', '-c', '--fork'];

export function opencodeArgsProblem(text: string): string | null {
    const args = splitArgs(text);
    if (!args) {
        return 'the OpenCode arguments have an unterminated quote';
    }
    const first = args[0];
    if (first !== undefined && first !== 'mini' && !first.startsWith('-')) {
        return /^[.~/]|\//.test(first)
            ? `OpenCode starts in the session's folder; leave out ${first}`
            : `opencode ${first} does not open OpenCode's interface; run it as a command instead`;
    }
    return ownedFlagProblem(args, OPENCODE_OWNED_FLAGS);
}

export const isCodexSessionId = (value: unknown): value is string =>
    typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);

export function codexArgsProblem(text: string): string | null {
    const args = splitArgs(text);
    if (!args) {
        return 'the Codex arguments have an unterminated quote';
    }
    const owned = ownedFlagProblem(args, ['--cd', '-C', '--worktree', '--remote', '--cloud', '--last']);
    if (owned) {
        return owned;
    }
    const values = [
        '--model',
        '-m',
        '--profile',
        '-p',
        '--sandbox',
        '-s',
        '--ask-for-approval',
        '-a',
        '--config',
        '-c',
        '--enable',
        '--disable',
        '--local-provider',
        '--add-dir',
    ];
    for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        const flag = arg.split('=')[0];
        if (!arg.startsWith('-') || arg === '--') {
            return 'Codex panes take options only; send prompts in the pane and run subcommands as a command';
        }
        if (/^-C.+/.test(arg)) {
            return '-C is set by Voltran';
        }
        const shortValue = values.find((value) => value.length === 2 && arg.startsWith(value) && arg.length > 2);
        if (values.includes(flag) || shortValue) {
            const value = shortValue
                ? arg.slice(2)
                : arg.includes('=')
                  ? arg.slice(arg.indexOf('=') + 1)
                  : args[++index];
            if (!value) {
                return `${flag} needs a value`;
            }
            if ((flag === '--config' || arg.startsWith('-c')) && /^\s*hooks(?:\s*[.=]|\s*$)/.test(value)) {
                return 'hooks are set by Voltran';
            }
        }
    }
    return null;
}

function ownedFlagProblem(args: string[], flags: string[]): string | null {
    const owned = args.find((arg) =>
        flags.some((flag) => arg === flag || (flag.startsWith('--') && arg.startsWith(`${flag}=`))),
    );
    return owned ? `${owned.split('=')[0]} is set by Voltran` : null;
}

// OPENCODE_CONFIG_CONTENT adds to the user's own configuration files rather than replacing them, so
// the plugin reaches only the panes Voltran starts. A value the user already set is kept.
export function opencodeConfigContent(existing: string | undefined, instructions: string[] = []): string {
    let config: Record<string, unknown> = {};
    if (existing) {
        try {
            const parsed: unknown = JSON.parse(existing);
            if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
                config = parsed as Record<string, unknown>;
            }
        } catch {
            // not JSON: OpenCode would refuse it too
        }
    }
    const plugins = Array.isArray(config.plugins) ? config.plugins : [];
    const listed = Array.isArray(config.instructions) ? config.instructions : [];
    return JSON.stringify({
        ...config,
        plugins: [...plugins, OPENCODE_PLUGIN],
        ...(instructions.length > 0 ? { instructions: [...listed, ...instructions] } : {}),
    });
}

export function voltranSessionId(adapter: AdapterId): string | null {
    if (adapter === 'claude') {
        return randomUUID();
    }
    if (adapter === 'opencode') {
        return `ses_voltran${randomBytes(12).toString('hex')}`;
    }
    return null;
}

export function findOnPath(binary: string, path: string): string | null {
    for (const dir of path.split(delimiter)) {
        if (!dir) {
            continue;
        }
        const candidate = join(dir, binary);
        try {
            accessSync(candidate, constants.X_OK);
            return candidate;
        } catch {}
    }
    return null;
}

export function describeAdapters(path: string): AdapterInfo[] {
    return DEFINITIONS.map((definition) => ({
        id: definition.id,
        label: definition.label,
        kind: definition.kind,
        statusSource: definition.statusSource,
        reportsHooks: definition.reportsHooks,
        resumable: definition.resumable,
        available: definition.binary === null || findOnPath(definition.binary, path) !== null,
    }));
}

export function resolveBinary(file: string, path: string): string {
    if (file.includes('/')) {
        return file;
    }
    return findOnPath(file, path) ?? file;
}

const START = '__VOLTRAN_PATH_START__';
const END = '__VOLTRAN_PATH_END__';

// A daemon started from launchd or a GUI gets a minimal PATH; agents installed through nvm,
// pyenv or ~/.local/bin are only on the PATH the user's interactive login shell builds.
export function resolveShellPath(shell: string, fallback: string, timeoutMs = 5000): Promise<string> {
    return new Promise((resolvePath) => {
        execFile(
            shell,
            ['-ilc', `printf '%s%s%s' '${START}' "$PATH" '${END}'`],
            { timeout: timeoutMs },
            (error, stdout) => {
                if (error) {
                    resolvePath(fallback);
                    return;
                }
                const match = stdout.match(new RegExp(`${START}(.*)${END}`, 's'));
                resolvePath(match?.[1] ? match[1] : fallback);
            },
        );
    });
}

const SESSION_SCOPED_ENV = [
    'CLAUDECODE',
    'CLAUDE_PID',
    'CLAUDE_EFFORT',
    'CLAUDE_PROJECT_DIR',
    'CLAUDE_ENV_FILE',
    'CLAUDE_CODE_ENTRYPOINT',
    'CLAUDE_CODE_SSE_PORT',
    'CLAUDE_CODE_EXECPATH',
    'CLAUDE_CODE_SESSION_ID',
    'CLAUDE_CODE_CHILD_SESSION',
    'CLAUDE_CODE_SESSION_ATTENDED',
    'CLAUDE_CODE_MESSAGING_SOCKET',
    'CLAUDE_CODE_MESSAGING_TOKEN',
    'OPENCODE',
    'OPENCODE_SESSION_ID',
    'OPENCODE_TERMINAL',
    'AGENT',
    'TERM_SESSION_ID',
    'TERM_PROGRAM_VERSION',
    'TERM_FEATURES',
    'LC_TERMINAL',
    'LC_TERMINAL_VERSION',
    'ITERM_SESSION_ID',
    'ITERM_PROFILE',
    'INIT_CWD',
    'VOLTRAN_PANE_ID',
    'VOLTRAN_HOOK_SECRET',
    'VOLTRAN_HOOK_HEADER',
    'VOLTRAN_URL',
    'VOLTRAN_NOTES',
    'VOLTRAN_PROJECT_NOTES',
    'VOLTRAN_STATUSLINE',
    'VOLTRAN_TASK',
];

export function childEnv(
    base: NodeJS.ProcessEnv,
    path: string,
    extra: Record<string, string> = {},
): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [key, value] of Object.entries(base)) {
        if (value === undefined || key.startsWith('npm_') || SESSION_SCOPED_ENV.includes(key)) {
            continue;
        }
        env[key] = value;
    }
    return {
        ...env,
        PATH: path,
        TERM: 'xterm-256color',
        COLORTERM: 'truecolor',
        TERM_PROGRAM: 'Voltran',
        LANG: env.LANG || 'en_US.UTF-8',
        ...extra,
    };
}

export const CLAUDE_HOOK_EVENTS = [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PostToolUse',
    'Notification',
    'Stop',
    'SubagentStart',
    'SubagentStop',
    'SessionEnd',
] as const;

export type ClaudeHookEvent = (typeof CLAUDE_HOOK_EVENTS)[number];

export function isClaudeHookEvent(value: string): value is ClaudeHookEvent {
    return (CLAUDE_HOOK_EVENTS as readonly string[]).includes(value);
}

// Sent by opencode-plugin/index.ts.
export const OPENCODE_EVENTS = [
    'Ready',
    'SessionCreated',
    'PromptSubmit',
    'TurnStart',
    'ToolStart',
    'ToolEnd',
    'Permission',
    'PermissionReplied',
    'Question',
    'QuestionAnswered',
    'TurnEnd',
] as const;

export type OpencodeEvent = (typeof OPENCODE_EVENTS)[number];

export function isOpencodeEvent(value: string): value is OpencodeEvent {
    return (OPENCODE_EVENTS as readonly string[]).includes(value);
}

export const CODEX_HOOK_EVENTS = [
    'SessionStart',
    'UserPromptSubmit',
    'PreToolUse',
    'PermissionRequest',
    'PostToolUse',
    'Stop',
    'Interrupt',
] as const;

export type CodexHookEvent = (typeof CODEX_HOOK_EVENTS)[number];

export function isCodexHookEvent(value: string): value is CodexHookEvent {
    return (CODEX_HOOK_EVENTS as readonly string[]).includes(value);
}

const shellQuote = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

function hookCommand(event: string): string {
    return (
        `[ -n "$VOLTRAN_PANE_ID" ] && curl -s -m 2 -o /dev/null -X POST ` +
        `-H @"$VOLTRAN_HOOK_HEADER" -H 'Content-Type: application/json' ` +
        `--data-binary @- "$VOLTRAN_URL/api/hooks/$VOLTRAN_PANE_ID/${event}"; exit 0`
    );
}

// Codex runs a hook only after the user has trusted it once in /hooks, and trust follows the
// command's hash, so the command is the same for every pane and reads the pane from its environment.
// The JSON string is also a valid TOML basic string, which is how -c parses the value.
export function codexHookArgs(): string[] {
    return CODEX_HOOK_EVENTS.flatMap((event) => [
        '-c',
        `hooks.${event}=[{hooks=[{type="command",command=${JSON.stringify(hookCommand(event))}}]}]`,
    ]);
}

// Claude Code runs this while a permission, plan or question dialog is open, and the dialog takes
// the keyboard's answer meanwhile. The daemon answers at once with nothing unless push.remoteAnswers
// is on; then it waits for a paired phone, and prints that phone's decision or nothing.
function permissionHookCommand(): string {
    return (
        `[ -n "$VOLTRAN_PANE_ID" ] && curl -sf -m 580 -X POST ` +
        `-H @"$VOLTRAN_HOOK_HEADER" -H 'Content-Type: application/json' ` +
        `--data-binary @- "$VOLTRAN_URL/api/hooks/$VOLTRAN_PANE_ID/PermissionRequest"; exit 0`
    );
}

// Hooks must never slow down or block the agent: short curl timeout, no output, always exit 0.
// The per-pane secret only authorizes status reports for that one pane. The notes hooks print the
// pane's notes and its project's into Claude's context and refuse its edits while the user is typing
// in them. The settings are built for each pane, because the rule that lets Claude edit its notes
// without asking also opens that folder to its sandbox, and no pane may write another pane's notes
// or another project's.
export function claudeHookSettings(notes: NotesPaths[]): object {
    const hooks: Record<string, unknown[]> = {};
    for (const event of CLAUDE_HOOK_EVENTS) {
        hooks[event] = [{ hooks: [{ type: 'command', command: hookCommand(event), timeout: 5 }] }];
    }
    hooks.PermissionRequest = [{ hooks: [{ type: 'command', command: permissionHookCommand(), timeout: 600 }] }];
    const statusLine = { type: 'command', command: `sh ${shellQuote(STATUS_LINE)}` };
    const tasksGuide = {
        hooks: [{ type: 'command', command: `cat ${shellQuote(TASKS_GUIDE)}; exit 0`, timeout: 5 }],
    };
    if (notes.length === 0) {
        hooks.SessionStart.push(tasksGuide);
        return { hooks, statusLine };
    }
    const notesHook = (mode: string, { scope, guide }: NotesPaths): object => ({
        type: 'command',
        command: `sh ${shellQuote(NOTES_HOOK)} ${mode} ${scope} ${shellQuote(guide)}; exit 0`,
        timeout: 5,
    });
    hooks.SessionStart.push({ hooks: notes.map((each) => notesHook('session-start', each)) }, tasksGuide);
    hooks.UserPromptSubmit.push({ hooks: notes.map((each) => notesHook('prompt', each)) });
    hooks.PreToolUse.push({ matcher: 'Edit|Write', hooks: notes.map((each) => notesHook('pre-tool-use', each)) });
    return {
        hooks,
        statusLine,
        permissions: {
            allow: notes.flatMap(({ file }) => [`Read(/${dirname(file)}/**)`, `Edit(/${dirname(file)}/**)`]),
        },
    };
}
