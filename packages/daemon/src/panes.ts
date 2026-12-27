import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import * as nodePty from 'node-pty';
import headless from '@xterm/headless';
import serialize from '@xterm/addon-serialize';
import type { AttentionStatus, Pane, PaneRuntimeState, PaneServerMessage, PaneStatus } from '@voltran/shared';
import {
    adapterFor,
    childEnv,
    claudeConfigDir,
    isClaudeHookEvent,
    isCodexHookEvent,
    isCodexSessionId,
    isOpencodeEvent,
    resolveBinary,
    TASK_SCRIPT,
    type ClaudeHookEvent,
    type CodexHookEvent,
    type OpencodeEvent,
} from './adapters.ts';
import { safeEqual } from './security.ts';
import { findCodexSession } from './codex-session.ts';
import {
    ActivityTracker,
    claudeTransition,
    codexTransition,
    OpencodeStatus,
    type StatusChange,
    type WaitReason,
} from './status.ts';
import { SubagentTracker, type SubagentLocation, type SubagentTranscript } from './subagents.ts';
import {
    findClaudeTranscript,
    isClaudeSessionId,
    isClaudeTranscript,
    readSubagentMeta,
    subagentTranscriptPath,
} from './transcripts.ts';

export interface PaneClient {
    sendText(text: string): void;
    sendBinary(data: Buffer): void;
    close(code: number, reason: string): void;
}

interface Attachment {
    client: PaneClient;
    live: boolean;
    queue: (string | PaneServerMessage)[];
}

// The id is stored and passed back as --session on the next launch, so it must look like one.
const OPENCODE_SESSION_ID = /^ses_[A-Za-z0-9]{1,100}$/;
const CODEX_TRUST_HINT = 'Trust the Voltran hooks once in Codex with /hooks for exact status';

interface Runtime {
    pane: Pane;
    term: headless.Terminal;
    serializer: serialize.SerializeAddon;
    pty: nodePty.IPty | null;
    generation: number;
    hookSecret: string | null;
    state: PaneRuntimeState;
    attachments: Set<Attachment>;
    tracker: ActivityTracker | null;
    hooked: boolean;
    asking: boolean;
    opencode: OpencodeStatus | null;
    subagents: SubagentTracker;
    transcript: AgentTranscript | null;
    cols: number;
    rows: number;
    lastOutputAt: number;
    dirty: boolean;
    killTimer: ReturnType<typeof setTimeout> | null;
}

export interface PaneManagerOptions {
    scrollbackDir: string;
    hooksDir: string;
    url: string;
    shell: string;
    path: string;
    baseEnv: NodeJS.ProcessEnv;
    onChange: () => void;
    onPaneRecord: (pane: Pane) => void;
    onAttention: (pane: Pane, status: AttentionStatus, body: string, waitsFor?: WaitReason) => void;
    onExit?: (pane: Pane, exitCode: number) => void;
    onUserInput?: () => void;
    onStatus?: (pane: Pane, previous: PaneStatus, change: StatusChange) => void;
    notes?: {
        guide: string;
        file: (pane: Pane) => string | null;
        projectGuide: string;
        projectFile: (pane: Pane) => string | null;
    };
    heuristicQuietMs?: number;
    hooksSilenceMs?: number;
    startupPromptMs?: number;
}

const SCROLLBACK_LINES = 5000;
const PERSIST_LINES = 2000;
const PERSIST_INTERVAL_MS = 20_000;
const MAINTENANCE_INTERVAL_MS = 2000;
const KILL_GRACE_MS = 3000;
const VIEWER_SIGNAL_DELAY_MS = 750;
const SHUTDOWN_FLUSH_MS = 1000;
const ECHO_WINDOW_MS = 400;
const SUBMIT_DELAY_MS = 120;

// Leaving the alternate screen restores the saved cursor, and with nothing saved that is the top of
// the screen, where the notice that follows would overwrite the output. xterm saves a cursor per
// buffer, so saving it first changes nothing for a program that did switch screens.
const RESET_MODES = '\x1b7\x1b[?1049l\x1b[?1000l\x1b[?1002l\x1b[?1003l\x1b[?1006l\x1b[?2004l\x1b[?25h\x1b[0m';

export interface AgentTranscript {
    sessionId: string;
    path: string;
}

const notice = (text: string, tone: 'dim' | 'error' = 'dim'): string =>
    `\r\n${tone === 'error' ? '\x1b[31m' : '\x1b[2m'}── ${text} ──\x1b[0m\r\n`;

const clamp = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, Math.floor(value)));

export class PaneManager {
    private runtimes = new Map<string, Runtime>();
    private shuttingDown = false;
    private persistTimer: ReturnType<typeof setInterval>;
    private maintenanceTimer: ReturnType<typeof setInterval>;
    private readonly options: PaneManagerOptions;

    constructor(options: PaneManagerOptions) {
        this.options = options;
        rmSync(options.hooksDir, { recursive: true, force: true });
        this.persistTimer = setInterval(() => this.persistDirty(), PERSIST_INTERVAL_MS);
        this.maintenanceTimer = setInterval(() => this.maintain(), MAINTENANCE_INTERVAL_MS);
    }

    load(pane: Pane): void {
        const runtime = this.createRuntime(pane);
        const file = this.scrollbackFile(pane.id);
        if (existsSync(file)) {
            runtime.term.write(readFileSync(file, 'utf8'));
            runtime.term.write(RESET_MODES + notice(`restored · ${new Date().toLocaleString()}`));
        }
    }

    add(pane: Pane): void {
        this.createRuntime(pane);
        this.options.onChange();
    }

    has(id: string): boolean {
        return this.runtimes.has(id);
    }

    views(): (Pane & PaneRuntimeState)[] {
        return [...this.runtimes.values()].map((runtime) => ({
            ...runtime.pane,
            ...runtime.state,
            ...(runtime.pane.adapter === 'codex'
                ? { hookStatus: runtime.hooked ? ('connected' as const) : ('pending' as const) }
                : {}),
        }));
    }

    status(id: string): PaneStatus | null {
        return this.runtimes.get(id)?.state.status ?? null;
    }

    pane(id: string): Pane | null {
        return this.runtimes.get(id)?.pane ?? null;
    }

    updatePane(id: string, patch: Partial<Pane>): void {
        const runtime = this.runtimes.get(id);
        if (runtime) {
            runtime.pane = { ...runtime.pane, ...patch };
            this.options.onChange();
        }
    }

    attach(id: string, client: PaneClient): (() => void) | null {
        const runtime = this.runtimes.get(id);
        if (!runtime) {
            return null;
        }
        const attachment: Attachment = { client, live: false, queue: [] };
        runtime.attachments.add(attachment);

        // The empty write's callback runs once everything written before this point is parsed, and
        // before anything written after it, so the snapshot plus the queued chunks lose nothing.
        runtime.term.write('', () => {
            if (!runtime.attachments.has(attachment)) {
                return;
            }
            const snapshot = runtime.serializer.serialize({ scrollback: SCROLLBACK_LINES });
            this.sendMessage(client, {
                type: 'snapshot',
                data: snapshot,
                cols: runtime.term.cols,
                rows: runtime.term.rows,
            });
            for (const entry of attachment.queue) {
                if (typeof entry === 'string') {
                    client.sendBinary(Buffer.from(entry, 'utf8'));
                } else {
                    this.sendMessage(client, entry);
                }
            }
            attachment.queue = [];
            attachment.live = true;
        });

        return () => {
            runtime.attachments.delete(attachment);
        };
    }

    input(id: string, data: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime?.pty) {
            return;
        }
        runtime.pty.write(data);
        if (!isTyped(data)) {
            return;
        }
        this.options.onUserInput?.();
        // Claude sends no hook when the user cancels a question, plan or permission prompt with Esc or ⌃C.
        if (
            runtime.pane.adapter === 'claude' &&
            runtime.state.status === 'needs-input' &&
            (data === '\x1b' || data === '\x03')
        ) {
            this.setStatus(runtime, { status: 'idle', detail: 'Interrupted' });
        }
        runtime.tracker?.input();
        if (runtime.state.status === 'done') {
            this.setStatus(runtime, { status: 'idle', detail: runtime.state.detail });
        }
    }

    // Types a prompt the way a paste does, then Enter on its own, as the composer does: inside the same
    // write an agent can take Enter as part of the paste.
    submit(id: string, text: string): boolean {
        const runtime = this.runtimes.get(id);
        const pty = runtime?.pty;
        if (!runtime || !pty) {
            return false;
        }
        const clean = text.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, '');
        this.input(
            id,
            runtime.term.modes.bracketedPasteMode ? `\x1b[200~${clean}\x1b[201~` : clean.replace(/\n/g, ' '),
        );
        setTimeout(() => {
            if (runtime.pty === pty) {
                this.input(id, '\r');
            }
        }, SUBMIT_DELAY_MS);
        return true;
    }

    // Starts the process of a pane no window has opened yet, or one that exited, so a queued task can
    // run in it.
    wake(id: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime || runtime.pty || adapterFor(runtime.pane.adapter).kind === 'page') {
            return;
        }
        if (runtime.pane.ended) {
            this.restart(id);
        } else {
            this.spawn(runtime);
        }
    }

    quietFor(id: string): number {
        const runtime = this.runtimes.get(id);
        return runtime?.pty ? Date.now() - runtime.lastOutputAt : 0;
    }

    running(id: string): boolean {
        return Boolean(this.runtimes.get(id)?.pty);
    }

    resize(id: string, cols: number, rows: number): void {
        const runtime = this.runtimes.get(id);
        if (!runtime || !Number.isFinite(cols) || !Number.isFinite(rows)) {
            return;
        }
        const nextCols = clamp(cols, 2, 1000);
        const nextRows = clamp(rows, 2, 500);
        if (nextCols !== runtime.cols || nextRows !== runtime.rows) {
            runtime.cols = nextCols;
            runtime.rows = nextRows;
            // Clients resize their terminals at this marker and the mirror after the output already
            // written, so every copy sees the same output at the same size as the process did.
            runtime.term.write('', () => runtime.term.resize(nextCols, nextRows));
            runtime.pty?.resize(nextCols, nextRows);
            this.broadcast(runtime, { type: 'resize', cols: nextCols, rows: nextRows });
        }
        if (!runtime.pty && !runtime.pane.ended) {
            this.spawn(runtime);
        }
    }

    restart(id: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime || adapterFor(runtime.pane.adapter).kind === 'page') {
            return;
        }
        this.stopProcess(runtime);
        this.updateRecord(runtime, { ended: false });
        this.write(runtime, notice('restarting'));
        this.spawn(runtime);
    }

    suspend(id: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime?.pty) {
            return;
        }
        this.stopProcess(runtime);
        runtime.tracker?.reset('suspended');
        this.write(runtime, RESET_MODES + notice('suspended'));
        this.setStatus(runtime, { status: 'suspended', detail: null });
    }

    kill(id: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime?.pty) {
            return;
        }
        const pty = runtime.pty;
        const generation = runtime.generation;
        pty.kill();
        runtime.killTimer = setTimeout(() => {
            runtime.killTimer = null;
            if (runtime.generation === generation && runtime.pty === pty) {
                pty.kill('SIGKILL');
            }
        }, KILL_GRACE_MS);
    }

    markSeen(id: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime) {
            return;
        }
        const heuristicPrompt = runtime.state.status === 'needs-input' && runtime.tracker !== null;
        if (runtime.state.status === 'done' || heuristicPrompt) {
            runtime.tracker?.reset('idle');
            this.setStatus(runtime, { status: 'idle', detail: runtime.state.detail });
        }
    }

    private hookedRuntime(id: string, secret: string): Runtime | null {
        const runtime = this.runtimes.get(id);
        return runtime?.hookSecret && safeEqual(secret, runtime.hookSecret) ? runtime : null;
    }

    isReport(id: string, secret: string): boolean {
        return this.hookedRuntime(id, secret) !== null;
    }

    isClaudeReport(id: string, secret: string): boolean {
        return this.hookedRuntime(id, secret)?.pane.adapter === 'claude';
    }

    hook(id: string, secret: string, event: string, payload: Record<string, unknown>): boolean {
        const runtime = this.hookedRuntime(id, secret);
        if (!runtime) {
            return false;
        }
        if (runtime.pane.adapter === 'claude' && isClaudeHookEvent(event)) {
            this.claudeHook(runtime, event, payload);
            return true;
        }
        if (runtime.opencode && isOpencodeEvent(event)) {
            this.opencodeHook(runtime, runtime.opencode, event, payload);
            return true;
        }
        if (runtime.pane.adapter === 'codex' && isCodexHookEvent(event)) {
            this.codexHook(runtime, event, payload);
            return true;
        }
        return false;
    }

    // Codex runs Voltran's hooks only once the user has trusted them, so a Codex pane follows its
    // output until the first hook arrives and its hooks from then on.
    private codexHook(runtime: Runtime, event: CodexHookEvent, payload: Record<string, unknown>): void {
        if (!runtime.hooked) {
            runtime.hooked = true;
            runtime.tracker?.dispose();
            runtime.tracker = null;
        }
        if (isCodexSessionId(payload.session_id) && payload.session_id !== runtime.pane.agentSessionId) {
            this.updateRecord(runtime, { agentSessionId: payload.session_id, agentResumable: false });
        }
        if (isCodexSessionId(payload.session_id) && event !== 'SessionStart' && !runtime.pane.agentResumable) {
            this.updateRecord(runtime, { agentResumable: true });
        }
        this.options.onChange();
        const change = codexTransition(event, payload, runtime.state.status);
        if (change) {
            this.setStatus(runtime, change);
        }
    }

    private claudeHook(runtime: Runtime, event: ClaudeHookEvent, payload: Record<string, unknown>): void {
        const sessionId = isClaudeSessionId(payload.session_id) ? payload.session_id : null;
        if (sessionId && sessionId !== runtime.pane.agentSessionId) {
            this.updateRecord(runtime, { agentSessionId: sessionId, agentResumable: false });
        }
        if (sessionId && isClaudeTranscript(payload.transcript_path, sessionId)) {
            runtime.transcript = { sessionId, path: payload.transcript_path };
        }
        if (event === 'UserPromptSubmit' && !runtime.pane.agentResumable) {
            this.updateRecord(runtime, { agentResumable: true });
        }

        const before = runtime.subagents.runningTranscripts();
        const subagentsChanged = runtime.subagents.handle(event, payload, Date.now());
        if (subagentsChanged) {
            runtime.state.subagents = runtime.subagents.list();
            this.notifyViewers(runtime, before);
        }
        // A background subagent's tool calls go on while the main session waits for the user's answer.
        const fromSubagent =
            typeof payload.agent_id === 'string' && (event === 'PreToolUse' || event === 'PostToolUse');
        const change = runtime.asking && fromSubagent ? null : claudeTransition(event, payload);
        if (change) {
            this.setStatus(runtime, change);
            runtime.asking ||= event === 'PreToolUse' && change.status === 'needs-input';
        }
        if (!change || subagentsChanged) {
            this.options.onChange();
        }
    }

    // The plugin reports subagents' sessions only for their prompts, so any other session it names is
    // one the user opened in the pane, which is the one to resume.
    private opencodeHook(
        runtime: Runtime,
        status: OpencodeStatus,
        event: OpencodeEvent,
        payload: Record<string, unknown>,
    ): void {
        const sessionId =
            typeof payload.session_id === 'string' && OPENCODE_SESSION_ID.test(payload.session_id)
                ? payload.session_id
                : null;
        let recordChanged = false;
        if (sessionId && sessionId !== runtime.pane.agentSessionId) {
            this.updateRecord(runtime, { agentSessionId: sessionId, agentResumable: true });
            recordChanged = true;
        } else if (event === 'PromptSubmit' && !runtime.pane.agentResumable) {
            this.updateRecord(runtime, { agentResumable: true });
            recordChanged = true;
        }
        const change = status.transition(event, payload, runtime.state.status);
        if (change) {
            this.setStatus(runtime, change);
        } else if (recordChanged) {
            this.options.onChange();
        }
    }

    // The transcript of the conversation the pane shows: the one its hooks last named, or, until a hook
    // arrives after a daemon restart, the stored session's file.
    transcript(id: string): AgentTranscript | null {
        const runtime = this.runtimes.get(id);
        if (runtime?.pane.adapter !== 'claude') {
            return null;
        }
        const sessionId = runtime.pane.agentSessionId;
        if (runtime.transcript?.sessionId !== sessionId) {
            const path = sessionId ? findClaudeTranscript(claudeConfigDir(this.options.baseEnv), sessionId) : null;
            runtime.transcript = sessionId && path ? { sessionId, path } : null;
        }
        return runtime.transcript;
    }

    subagent(id: string, agentId: string): SubagentTranscript | null {
        return this.runtimes.get(id)?.subagents.transcript(agentId, Date.now()) ?? null;
    }

    remove(id: string): void {
        const runtime = this.runtimes.get(id);
        if (!runtime) {
            return;
        }
        this.stopProcess(runtime);
        runtime.tracker?.dispose();
        for (const attachment of runtime.attachments) {
            attachment.client.close(4404, 'pane removed');
        }
        runtime.attachments.clear();
        runtime.term.dispose();
        rmSync(this.scrollbackFile(id), { force: true });
        this.runtimes.delete(id);
        this.options.onChange();
    }

    // The headless terminal parses writes asynchronously, so scrollback is saved only once each one has
    // caught up with the output it was given; otherwise the last output before a shutdown is lost.
    async shutdown(): Promise<void> {
        if (this.shuttingDown) {
            return;
        }
        this.shuttingDown = true;
        clearInterval(this.persistTimer);
        clearInterval(this.maintenanceTimer);
        const runtimes = [...this.runtimes.values()];
        for (const runtime of runtimes) {
            this.stopProcess(runtime);
            runtime.tracker?.dispose();
            for (const attachment of runtime.attachments) {
                attachment.client.close(1012, 'daemon restarting');
            }
        }
        await Promise.all(runtimes.map((runtime) => parsed(runtime.term, SHUTDOWN_FLUSH_MS)));
        for (const runtime of runtimes) {
            this.persist(runtime);
            runtime.term.dispose();
        }
    }

    private updateRecord(
        runtime: Runtime,
        patch: Partial<Pick<Pane, 'ended' | 'agentSessionId' | 'agentResumable'>>,
    ): void {
        runtime.pane = { ...runtime.pane, ...patch };
        this.options.onPaneRecord(runtime.pane);
    }

    private createRuntime(pane: Pane): Runtime {
        const term = new headless.Terminal({
            cols: 120,
            rows: 32,
            scrollback: SCROLLBACK_LINES,
            allowProposedApi: true,
        });
        const serializer = new serialize.SerializeAddon();
        term.loadAddon(serializer);

        const runtime: Runtime = {
            pane,
            term,
            serializer,
            pty: null,
            generation: 0,
            hookSecret: null,
            state: {
                status: adapterFor(pane.adapter).kind === 'page' ? 'idle' : pane.ended ? 'exited' : 'suspended',
                statusAt: Date.now(),
                detail: null,
                exitCode: null,
                pid: null,
                foreground: null,
                subagents: [],
            },
            attachments: new Set(),
            tracker: null,
            hooked: false,
            asking: false,
            opencode: pane.adapter === 'opencode' ? new OpencodeStatus() : null,
            subagents: new SubagentTracker(locateSubagent),
            transcript: null,
            cols: 120,
            rows: 32,
            lastOutputAt: 0,
            dirty: false,
            killTimer: null,
        };

        if (adapterFor(pane.adapter).statusSource === 'heuristic') {
            runtime.tracker = this.activityTracker(runtime);
        }

        this.runtimes.set(pane.id, runtime);
        return runtime;
    }

    private activityTracker(runtime: Runtime): ActivityTracker {
        return new ActivityTracker({
            quietMs: this.options.heuristicQuietMs ?? 5000,
            echoWindowMs: ECHO_WINDOW_MS,
            onChange: (change) =>
                this.setStatus(
                    runtime,
                    runtime.pane.adapter === 'codex' && change.status === 'done' && !change.detail
                        ? { ...change, detail: CODEX_TRUST_HINT }
                        : change,
                ),
        });
    }

    private spawn(runtime: Runtime): void {
        this.recoverCodexSession(runtime);
        const { pane } = runtime;
        const adapter = adapterFor(pane.adapter);
        if (adapter.kind === 'page') {
            return;
        }
        const generation = ++runtime.generation;
        const secret = adapter.reportsHooks ? randomBytes(24).toString('hex') : null;
        runtime.hooked = false;
        if (adapter.statusSource === 'heuristic' && !runtime.tracker) {
            runtime.tracker = this.activityTracker(runtime);
        }
        const subagentRunning = pane.adapter === 'subagent' && this.isFollowedTranscript(pane.command);
        const notesFile = this.options.notes?.file(pane) ?? null;
        const projectNotesFile = this.options.notes?.projectFile(pane) ?? null;
        const spec = adapter.launch({
            pane,
            shell: this.options.shell,
            subagentRunning,
            baseEnv: this.options.baseEnv,
            notesFile,
            notesGuide: this.options.notes?.guide ?? null,
            projectNotesFile,
            projectNotesGuide: this.options.notes?.projectGuide ?? null,
        });
        const extraEnv: Record<string, string> = {
            ...spec.env,
            ...(notesFile ? { VOLTRAN_NOTES: notesFile } : {}),
            ...(projectNotesFile ? { VOLTRAN_PROJECT_NOTES: projectNotesFile } : {}),
            ...(secret
                ? {
                      VOLTRAN_PANE_ID: pane.id,
                      VOLTRAN_HOOK_SECRET: secret,
                      VOLTRAN_HOOK_HEADER: this.hookHeader(pane.id, secret)!,
                      VOLTRAN_URL: this.options.url,
                      VOLTRAN_TASK: TASK_SCRIPT,
                  }
                : {}),
        };
        runtime.opencode?.reset();

        let pty: nodePty.IPty;
        try {
            if (!existsSync(pane.cwd)) {
                throw new Error(`working directory not found: ${pane.cwd}`);
            }
            pty = nodePty.spawn(resolveBinary(spec.file, this.options.path), spec.args, {
                name: 'xterm-256color',
                cols: runtime.cols,
                rows: runtime.rows,
                cwd: pane.cwd,
                env: childEnv(this.options.baseEnv, this.options.path, extraEnv),
            });
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.hookHeader(pane.id, null);
            this.write(runtime, notice(`could not start ${adapter.label}: ${message}`, 'error'));
            this.updateRecord(runtime, { ended: true });
            runtime.state.exitCode = null;
            runtime.state.pid = null;
            this.setStatus(runtime, { status: 'exited', detail: message });
            return;
        }

        runtime.pty = pty;
        runtime.hookSecret = secret;
        runtime.lastOutputAt = Date.now();
        runtime.state.pid = pty.pid;
        runtime.state.exitCode = null;
        runtime.state.foreground = null;
        runtime.tracker?.reset('starting');
        this.setStatus(runtime, {
            status: adapter.kind === 'agent' ? 'starting' : 'running',
            detail: pane.adapter === 'subagent' && !subagentRunning ? 'Subagent finished' : null,
        });

        pty.onData((data) => {
            if (generation !== runtime.generation) {
                return;
            }
            runtime.lastOutputAt = Date.now();
            this.write(runtime, data);
            runtime.tracker?.output(data);
        });

        pty.onExit(({ exitCode }) => {
            if (this.shuttingDown || generation !== runtime.generation) {
                return;
            }
            this.clearKillTimer(runtime);
            runtime.pty = null;
            runtime.hookSecret = null;
            this.hookHeader(runtime.pane.id, null);
            this.updateRecord(runtime, { ended: true });
            runtime.tracker?.reset('exited');
            runtime.opencode?.reset();
            runtime.state.exitCode = exitCode;
            runtime.state.pid = null;
            runtime.state.foreground = null;
            this.clearSubagents(runtime);
            this.write(runtime, notice(`exited with code ${exitCode}`, exitCode === 0 ? 'dim' : 'error'));
            for (const attachment of runtime.attachments) {
                this.sendMessage(attachment.client, { type: 'exit', code: exitCode });
            }
            this.setStatus(runtime, { status: 'exited', detail: exitCode === 0 ? null : `exit code ${exitCode}` });
            if (exitCode !== 0 && adapter.kind !== 'shell') {
                this.options.onAttention(runtime.pane, 'exited', `${adapter.label} exited with code ${exitCode}`);
            }
            this.options.onExit?.(runtime.pane, exitCode);
        });
    }

    // Hooks are shell commands, and a secret written into one would sit in curl's arguments, which other
    // users of the machine can read with ps. curl reads the header from this file instead.
    private hookHeader(paneId: string, secret: string | null): string | null {
        const file = join(this.options.hooksDir, paneId);
        rmSync(file, { force: true });
        if (!secret) {
            return null;
        }
        mkdirSync(this.options.hooksDir, { recursive: true, mode: 0o700 });
        writeFileSync(file, `Authorization: Bearer ${secret}\n`, { mode: 0o600, flag: 'wx' });
        return file;
    }

    private recoverCodexSession(runtime: Runtime): void {
        if (runtime.pane.adapter !== 'codex' || runtime.hooked || runtime.pane.agentResumable) return;
        const sessionId = findCodexSession(this.options.baseEnv, runtime.pane.id, runtime.hookSecret);
        if (sessionId && (sessionId !== runtime.pane.agentSessionId || !runtime.pane.agentResumable)) {
            this.updateRecord(runtime, { agentSessionId: sessionId, agentResumable: true });
        }
    }

    private stopProcess(runtime: Runtime): void {
        this.recoverCodexSession(runtime);
        runtime.generation += 1;
        runtime.hookSecret = null;
        this.hookHeader(runtime.pane.id, null);
        this.clearKillTimer(runtime);
        if (runtime.pty) {
            try {
                runtime.pty.kill();
            } catch {
                // already gone
            }
            runtime.pty = null;
        }
        runtime.state.pid = null;
        runtime.opencode?.reset();
        this.clearSubagents(runtime);
    }

    private clearSubagents(runtime: Runtime): void {
        const before = runtime.subagents.runningTranscripts();
        if (runtime.subagents.clear()) {
            runtime.state.subagents = [];
            this.notifyViewers(runtime, before);
            this.options.onChange();
        }
    }

    private isFollowedTranscript(transcriptPath: string | null): boolean {
        return (
            transcriptPath !== null &&
            [...this.runtimes.values()].some((runtime) => runtime.subagents.isFollowing(transcriptPath))
        );
    }

    // Tells the panes viewing a subagent that stopped to read the rest of its transcript and mark it
    // finished. The delay lets the viewer finish starting up and Claude flush the last lines.
    private notifyViewers(parent: Runtime, before: Map<string, string>): void {
        const still = parent.subagents.runningTranscripts();
        for (const [agentId, transcriptPath] of before) {
            if (still.has(agentId)) {
                continue;
            }
            for (const viewer of this.runtimes.values()) {
                if (viewer.pane.adapter !== 'subagent' || viewer.pane.command !== transcriptPath || !viewer.pty) {
                    continue;
                }
                const pty = viewer.pty;
                setTimeout(() => {
                    if (viewer.pty === pty) {
                        pty.kill('SIGUSR2');
                    }
                }, VIEWER_SIGNAL_DELAY_MS);
                this.setStatus(viewer, { status: viewer.state.status, detail: 'Subagent finished' });
            }
        }
    }

    private clearKillTimer(runtime: Runtime): void {
        if (runtime.killTimer) {
            clearTimeout(runtime.killTimer);
            runtime.killTimer = null;
        }
    }

    private write(runtime: Runtime, data: string): void {
        runtime.term.write(data);
        runtime.dirty = true;
        for (const attachment of runtime.attachments) {
            if (attachment.live) {
                attachment.client.sendBinary(Buffer.from(data, 'utf8'));
            } else {
                attachment.queue.push(data);
            }
        }
    }

    private broadcast(runtime: Runtime, message: PaneServerMessage): void {
        for (const attachment of runtime.attachments) {
            if (attachment.live) {
                this.sendMessage(attachment.client, message);
            } else {
                attachment.queue.push(message);
            }
        }
    }

    private sendMessage(client: PaneClient, message: PaneServerMessage): void {
        client.sendText(JSON.stringify(message));
    }

    private setStatus(runtime: Runtime, change: StatusChange): void {
        const previous = runtime.state.status;
        if (previous === change.status && runtime.state.detail === change.detail) {
            return;
        }
        runtime.state.status = change.status;
        runtime.state.detail = change.detail;
        if (change.status !== 'needs-input') {
            runtime.asking = false;
        }
        if (previous !== change.status) {
            runtime.state.statusAt = Date.now();
        }
        this.options.onChange();
        if (previous !== change.status && isAttention(change.status)) {
            this.options.onAttention(runtime.pane, change.status, change.detail ?? '', change.waitsFor);
        }
        if (previous !== change.status) {
            this.options.onStatus?.(runtime.pane, previous, change);
        }
    }

    private maintain(): void {
        const now = Date.now();
        const silenceMs = this.options.hooksSilenceMs ?? 90_000;
        const startupPromptMs = this.options.startupPromptMs ?? 4000;
        let changed = false;
        for (const runtime of this.runtimes.values()) {
            if (!runtime.pty) {
                continue;
            }
            this.recoverCodexSession(runtime);
            const adapter = adapterFor(runtime.pane.adapter);
            const quietFor = now - runtime.lastOutputAt;
            if (
                (adapter.statusSource === 'hooks' || runtime.hooked) &&
                runtime.state.status === 'working' &&
                quietFor > silenceMs
            ) {
                this.setStatus(runtime, { status: 'idle', detail: 'No activity, possibly interrupted' });
            }
            // Prompts shown before the agent's first hook (folder trust, login, update notices) would
            // otherwise sit under "Starting" forever.
            if (
                adapter.statusSource === 'hooks' &&
                runtime.state.status === 'starting' &&
                quietFor > startupPromptMs &&
                now - runtime.state.statusAt > startupPromptMs
            ) {
                this.setStatus(runtime, { status: 'needs-input', detail: 'Waiting at a startup prompt' });
            }
            if (adapter.kind !== 'agent') {
                const foreground = foregroundOf(runtime.pty, this.options.shell);
                if (foreground !== runtime.state.foreground) {
                    runtime.state.foreground = foreground;
                    changed = true;
                }
            }
        }
        if (changed) {
            this.options.onChange();
        }
    }

    private persistDirty(): void {
        for (const runtime of this.runtimes.values()) {
            if (runtime.dirty) {
                this.persist(runtime);
            }
        }
    }

    private persist(runtime: Runtime): void {
        const file = this.scrollbackFile(runtime.pane.id);
        const temp = `${file}.tmp`;
        try {
            writeFileSync(temp, runtime.serializer.serialize({ scrollback: PERSIST_LINES }), { mode: 0o600 });
            renameSync(temp, file);
            runtime.dirty = false;
        } catch (error) {
            console.error(`[voltran] could not persist scrollback for pane ${runtime.pane.id}:`, error);
        }
    }

    private scrollbackFile(id: string): string {
        return join(this.options.scrollbackDir, `${id}.ans`);
    }
}

// xterm.js sends focus reports and answers a program's device, cursor, mode, window, keyboard and
// colour queries through the same input channel as keystrokes, while nobody is at the keyboard.
const TERMINAL_REPLY =
    /\x1b\[[IO]|\x1b\[\?\d*u|\x1b\[[?>=]?[\d;]*(?:[cnRt]|\$y)|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1bP[^\x1b]*\x1b\\/g;

export function isTyped(data: string): boolean {
    return data.replace(TERMINAL_REPLY, '').length > 0;
}

function parsed(term: headless.Terminal, timeoutMs: number): Promise<void> {
    return new Promise((resolveParsed) => {
        const timer = setTimeout(resolveParsed, timeoutMs);
        term.write('', () => {
            clearTimeout(timer);
            resolveParsed();
        });
    });
}

function locateSubagent(payload: Record<string, unknown>, agentId: string): SubagentLocation | null {
    const transcriptPath = subagentTranscriptPath(payload.transcript_path, payload.session_id, agentId);
    if (!transcriptPath) {
        return null;
    }
    const meta = readSubagentMeta(transcriptPath);
    return { transcriptPath, description: meta?.description ?? null, type: meta?.type ?? null };
}

function isAttention(status: PaneStatus): status is 'needs-input' | 'done' {
    return status === 'needs-input' || status === 'done';
}

function foregroundOf(pty: nodePty.IPty, shell: string): string | null {
    let name: string;
    try {
        name = basename(pty.process || '');
    } catch {
        return null;
    }
    if (!name || name === basename(shell) || name === `-${basename(shell)}`) {
        return null;
    }
    return name;
}
