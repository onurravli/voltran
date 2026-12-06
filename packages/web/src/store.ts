import { create } from 'zustand';
import type {
    AppState,
    LayoutDirection,
    NotesScope,
    PaneView,
    Session,
    Settings,
    SettingsPatch,
    SettingsState,
    SidebarPosition,
    VersionInfo,
    Workspace,
} from '@voltran/shared';
import { DEFAULT_SETTINGS, SIDEBAR_POSITIONS, applySettingsPatch, needsAttention, paneIds } from '@voltran/shared';
import { type AgentsExchange, exchangeFinished, exchangeSince, exchangeTasks, followDelegations } from './agents.ts';
import { api } from './api.ts';
import { DEFAULT_FONT, DEFAULT_UI_FONT, parseFont, parseUiFont, type TerminalFont, type UiFont } from './fonts.ts';
import { DEFAULT_NOTES_WIDTH, clampNotesWidth, markNotesSeen } from './notes.ts';
import { DEFAULT_SIDEBAR_WIDTH, clampSidebarWidth, type RowSelection } from './sidebar.ts';
import { parseThemeChoice, parseThemeId, schemeOf, themeById, type Appearance, type Scheme } from './themes.ts';

export type Connection = 'connecting' | 'online' | 'offline' | 'unauthenticated';

export type Dialog =
    | { kind: 'project' }
    | { kind: 'session'; projectId?: string; worktree?: boolean }
    | { kind: 'shortcuts' }
    | { kind: 'palette' }
    | { kind: 'about' }
    | { kind: 'phones' }
    | {
          kind: 'task';
          projectId: string;
          sessionId?: string;
          paneIds?: string[];
          handoffFrom?: string;
          dependsOn?: string[];
          parentId?: string;
      }
    | {
          kind: 'confirm';
          title: string;
          body: string;
          action: string;
          onConfirm: () => void | Promise<void>;
          alternative?: { action: string; onConfirm: () => void | Promise<void> };
      };

export interface PaneMenuTarget {
    sessionId: string;
    splitFrom?: string;
    direction?: LayoutDirection;
    workspaceId?: string;
    anchor: { x: number; y: number };
}

export interface Toast {
    id: number;
    message: string;
    tone: 'info' | 'error';
}

export interface Reordering {
    kind: 'project' | 'session';
    id: string;
}

export interface UiState {
    app: AppState | null;
    version: VersionInfo | null;
    connection: Connection;
    selectedSessionId: string | null;
    selectedWorkspaceId: string | null;
    focusedPaneId: string | null;
    focusToken: number;
    pendingReveal: string | null;
    changesSessionId: string | null;
    agents: AgentsExchange | null;
    maximizedPaneId: string | null;
    draggingPaneId: string | null;
    draggingSessionId: string | null;
    reordering: Reordering | null;
    sessionSelection: RowSelection | null;
    findPaneId: string | null;
    findToken: number;
    findStep: { direction: 'next' | 'previous'; token: number } | null;
    collapsedProjects: Record<string, boolean>;
    expandedSessions: Record<string, boolean>;
    notesOpen: Record<string, boolean>;
    notesProject: Record<string, boolean>;
    conversationOpen: Record<string, boolean>;
    worktreeProjects: Record<string, boolean>;
    notesFocus: { paneId: string; token: number } | null;
    showArchived: boolean;
    sidebarHidden: boolean;
    sidebarWidth: number;
    notesWidth: number;
    sidebarPosition: SidebarPosition;
    zen: boolean;
    terminalFont: TerminalFont;
    uiFont: UiFont;
    appearance: Appearance;
    themeIds: Record<Scheme, string>;
    settingsFile: SettingsState | null;
    systemScheme: Scheme;
    previewThemeId: string | null;
    dialog: Dialog | null;
    paneMenu: PaneMenuTarget | null;
    linkEditSessionId: string | null;
    toast: Toast | null;
    installable: boolean;
    setApp: (app: AppState) => void;
    setVersion: (version: VersionInfo) => void;
    setConnection: (connection: Connection) => void;
    selectSession: (id: string | null) => void;
    selectWorkspace: (id: string) => void;
    focusPane: (id: string | null, enter?: boolean) => void;
    revealSession: (id: string) => void;
    openChanges: (sessionId: string | null) => void;
    openAgents: (projectId: string) => void;
    closeAgents: () => void;
    toggleMaximize: (id: string) => void;
    setDraggingPane: (id: string | null) => void;
    setDraggingSession: (id: string | null) => void;
    setReordering: (reordering: Reordering | null) => void;
    setSessionSelection: (selection: RowSelection | null) => void;
    openFind: (paneId: string) => void;
    closeFind: () => void;
    stepFind: (direction: 'next' | 'previous') => void;
    toggleProject: (id: string) => void;
    toggleSessionPanes: (id: string) => void;
    toggleNotes: (paneId: string) => void;
    showNotesOf: (paneId: string, scope: NotesScope) => void;
    toggleConversation: (paneId: string) => void;
    setWorktreeChoice: (projectId: string, on: boolean) => void;
    setShowArchived: (value: boolean) => void;
    toggleSidebar: () => void;
    setSidebarWidth: (width: number) => void;
    setNotesWidth: (width: number) => void;
    setZen: (zen: boolean, maximizedPaneId: string | null) => void;
    setTerminalFont: (font: TerminalFont) => void;
    setUiFont: (font: UiFont) => void;
    setAppearance: (appearance: Appearance) => void;
    setTheme: (id: string) => void;
    applySettings: (state: SettingsState) => void;
    saveSettings: (patch: SettingsPatch) => void;
    setPreviewTheme: (id: string | null) => void;
    openDialog: (dialog: Dialog | null) => void;
    openPaneMenu: (target: PaneMenuTarget | null) => void;
    editSessionLink: (sessionId: string | null) => void;
    showToast: (message: string, tone?: Toast['tone']) => void;
    setInstallable: (installable: boolean) => void;
}

const STORAGE_KEY = 'voltran.ui';

// Sessions that were deleted, or archived out of sight, leave the selection.
function pickedSessions(selection: RowSelection | null, app: AppState, showArchived: boolean): RowSelection | null {
    if (!selection) {
        return null;
    }
    const shown = new Set(
        app.sessions.filter((session) => showArchived || !session.archived).map((session) => session.id),
    );
    const ids = selection.ids.filter((id) => shown.has(id));
    if (ids.length === selection.ids.length) {
        return selection;
    }
    return ids.length === 0 ? null : { ...selection, ids, kept: selection.kept.filter((id) => shown.has(id)) };
}

interface Persisted {
    selectedSessionId: string | null;
    selectedWorkspaceId: string | null;
    collapsedProjects: Record<string, boolean>;
    expandedSessions: Record<string, boolean>;
    notesOpen: Record<string, boolean>;
    notesProject: Record<string, boolean>;
    conversationOpen: Record<string, boolean>;
    worktreeProjects: Record<string, boolean>;
    showArchived: boolean;
    sidebarHidden: boolean;
    sidebarWidth: number;
    notesWidth: number;
    sidebarPosition: SidebarPosition;
    terminalFont: TerminalFont;
    uiFont: UiFont;
    appearance: Appearance;
    themeIds: Record<Scheme, string>;
}

function readPersisted(): Persisted {
    try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) {
            const parsed = JSON.parse(raw) as Partial<Persisted>;
            return {
                selectedSessionId: typeof parsed.selectedSessionId === 'string' ? parsed.selectedSessionId : null,
                selectedWorkspaceId: typeof parsed.selectedWorkspaceId === 'string' ? parsed.selectedWorkspaceId : null,
                collapsedProjects:
                    parsed.collapsedProjects && typeof parsed.collapsedProjects === 'object'
                        ? parsed.collapsedProjects
                        : {},
                expandedSessions:
                    parsed.expandedSessions && typeof parsed.expandedSessions === 'object'
                        ? parsed.expandedSessions
                        : {},
                notesOpen: parsed.notesOpen && typeof parsed.notesOpen === 'object' ? parsed.notesOpen : {},
                notesProject: parsed.notesProject && typeof parsed.notesProject === 'object' ? parsed.notesProject : {},
                conversationOpen:
                    parsed.conversationOpen && typeof parsed.conversationOpen === 'object'
                        ? parsed.conversationOpen
                        : {},
                worktreeProjects:
                    parsed.worktreeProjects && typeof parsed.worktreeProjects === 'object'
                        ? parsed.worktreeProjects
                        : {},
                showArchived: parsed.showArchived === true,
                sidebarHidden: parsed.sidebarHidden === true,
                sidebarWidth: clampSidebarWidth(parsed.sidebarWidth),
                notesWidth: clampNotesWidth(parsed.notesWidth),
                sidebarPosition:
                    SIDEBAR_POSITIONS.find((position) => position === parsed.sidebarPosition) ??
                    DEFAULT_SETTINGS.sidebar.position,
                terminalFont: parseFont(parsed.terminalFont),
                uiFont: parseUiFont(parsed.uiFont),
                ...parseThemeChoice(parsed),
            };
        }
    } catch {
        localStorage.removeItem(STORAGE_KEY);
    }
    return {
        selectedSessionId: null,
        selectedWorkspaceId: null,
        collapsedProjects: {},
        expandedSessions: {},
        notesOpen: {},
        notesProject: {},
        conversationOpen: {},
        worktreeProjects: {},
        showArchived: false,
        sidebarHidden: false,
        sidebarWidth: DEFAULT_SIDEBAR_WIDTH,
        notesWidth: DEFAULT_NOTES_WIDTH,
        sidebarPosition: DEFAULT_SETTINGS.sidebar.position,
        terminalFont: DEFAULT_FONT,
        uiFont: DEFAULT_UI_FONT,
        ...parseThemeChoice({}),
    };
}

const darkScheme = window.matchMedia('(prefers-color-scheme: dark)');

const systemScheme = (): Scheme => (darkScheme.matches ? 'dark' : 'light');

let toastId = 0;
const lastFocused = new Map<string, string>();
let migrated = false;
let seenTasks: Set<string> | null = null;

// What this window shows, as settings. Before settings.json existed these lived in localStorage,
// and they still cache the file there so a reload paints the right theme and font straight away.
function shownSettings(state: UiState): Settings {
    return {
        appearance: state.appearance,
        theme: { ...state.themeIds },
        terminal: { fontFamily: state.terminalFont.family, fontSize: state.terminalFont.size },
        ui: { fontFamily: state.uiFont.family, fontSize: state.uiFont.size },
        sidebar: { position: state.sidebarPosition },
        editor: state.settingsFile?.settings.editor ?? DEFAULT_SETTINGS.editor,
        git: state.settingsFile?.settings.git ?? DEFAULT_SETTINGS.git,
        push: state.settingsFile?.settings.push ?? DEFAULT_SETTINGS.push,
        updates: state.settingsFile?.settings.updates ?? DEFAULT_SETTINGS.updates,
        autoAgenticViewEnabled:
            state.settingsFile?.settings.autoAgenticViewEnabled ?? DEFAULT_SETTINGS.autoAgenticViewEnabled,
    };
}

function settingsProblems(problems: string[]): string {
    return `settings.json: ${problems[0]}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`;
}

export const useUi = create<UiState>((set, get) => ({
    app: null,
    version: null,
    connection: 'connecting',
    ...readPersisted(),
    systemScheme: systemScheme(),
    previewThemeId: null,
    settingsFile: null,
    focusedPaneId: null,
    focusToken: 0,
    pendingReveal: null,
    changesSessionId: null,
    agents: null,
    maximizedPaneId: null,
    draggingPaneId: null,
    draggingSessionId: null,
    reordering: null,
    sessionSelection: null,
    findPaneId: null,
    findToken: 0,
    findStep: null,
    notesFocus: null,
    zen: false,
    dialog: null,
    paneMenu: null,
    linkEditSessionId: null,
    toast: null,
    installable: false,

    setApp: (app) => {
        const {
            selectedSessionId,
            selectedWorkspaceId,
            focusedPaneId,
            maximizedPaneId,
            notesOpen,
            notesProject,
            conversationOpen,
        } = get();
        const workspaceExists =
            selectedWorkspaceId !== null && app.workspaces.some((workspace) => workspace.id === selectedWorkspaceId);
        const sessionExists =
            selectedSessionId !== null && app.sessions.some((session) => session.id === selectedSessionId);
        const paneIds = new Set(app.panes.map((pane) => pane.id));
        const live = (open: Record<string, boolean>): Record<string, boolean> =>
            Object.keys(open).some((id) => !paneIds.has(id))
                ? Object.fromEntries(Object.entries(open).filter(([id]) => paneIds.has(id)))
                : open;
        const followed = followDelegations(
            get().agents,
            seenTasks,
            app.tasks,
            get().settingsFile?.settings.autoAgenticViewEnabled ?? DEFAULT_SETTINGS.autoAgenticViewEnabled,
        );
        seenTasks = followed.seen;
        const agents =
            followed.exchange && app.projects.some((project) => project.id === followed.exchange?.projectId)
                ? followed.exchange
                : null;
        const next = {
            app,
            agents,
            sessionSelection: pickedSessions(get().sessionSelection, app, get().showArchived),
            notesOpen: live(notesOpen),
            notesProject: live(notesProject),
            conversationOpen: live(conversationOpen),
            selectedWorkspaceId: workspaceExists ? selectedWorkspaceId : null,
            selectedSessionId: workspaceExists
                ? null
                : sessionExists
                  ? selectedSessionId
                  : (firstOpenSession(app)?.id ?? null),
            focusedPaneId: focusedPaneId && paneIds.has(focusedPaneId) ? focusedPaneId : null,
            maximizedPaneId: maximizedPaneId && paneIds.has(maximizedPaneId) ? maximizedPaneId : null,
        };
        const { pendingReveal } = get();
        if (pendingReveal && app.sessions.some((session) => session.id === pendingReveal)) {
            set({ ...next, pendingReveal: null });
            get().selectSession(pendingReveal);
            return;
        }
        if (get().app === null) {
            set({ ...next, ...enterView({ ...get(), ...next }) });
            return;
        }
        const nearest =
            focusedPaneId && !next.focusedPaneId
                ? nearestPane(shownPaneIds(get()), focusedPaneId, shownPaneIds({ ...get(), ...next }))
                : null;
        set(nearest ? { ...next, focusedPaneId: nearest, focusToken: get().focusToken + 1 } : next);
    },
    setVersion: (version) => set({ version }),
    setConnection: (connection) => set({ connection }),
    selectSession: (id) => {
        const next = {
            selectedSessionId: id,
            selectedWorkspaceId: null,
            maximizedPaneId: null,
            findPaneId: null,
            changesSessionId: null,
        };
        set({ ...next, ...enterView({ ...get(), ...next }) });
    },
    selectWorkspace: (id) => {
        const next = {
            selectedWorkspaceId: id,
            selectedSessionId: null,
            maximizedPaneId: null,
            findPaneId: null,
            changesSessionId: null,
        };
        set({ ...next, ...enterView({ ...get(), ...next }) });
    },
    revealSession: (id) => {
        if (get().app?.sessions.some((session) => session.id === id)) {
            get().selectSession(id);
        } else {
            set({ pendingReveal: id });
        }
    },
    openChanges: (changesSessionId) =>
        set(changesSessionId ? { changesSessionId } : { changesSessionId, focusToken: get().focusToken + 1 }),
    openAgents: (projectId) => {
        const current = get().agents;
        const tasks = get().app?.tasks ?? [];
        const exchange =
            current?.projectId === projectId ? current : { projectId, since: exchangeSince(tasks, projectId) };
        set({
            agents: {
                ...exchange,
                open: true,
                finished: exchangeFinished(exchangeTasks(tasks, exchange)),
            },
        });
    },
    closeAgents: () => {
        const current = get().agents;
        set({ agents: current ? { ...current, open: false } : null, focusToken: get().focusToken + 1 });
    },
    focusPane: (id, enter = true) => {
        const state = get();
        const view = state.selectedWorkspaceId ?? state.selectedSessionId;
        if (id && view && shownPaneIds(state).includes(id)) {
            lastFocused.set(view, id);
        }
        set(enter ? { focusedPaneId: id, focusToken: state.focusToken + 1 } : { focusedPaneId: id });
    },
    toggleMaximize: (id) => set({ maximizedPaneId: get().maximizedPaneId === id ? null : id }),
    setDraggingPane: (draggingPaneId) => set({ draggingPaneId }),
    setDraggingSession: (draggingSessionId) => set({ draggingSessionId }),
    setReordering: (reordering) => set({ reordering }),
    setSessionSelection: (sessionSelection) => set({ sessionSelection }),
    openFind: (paneId) => set({ findPaneId: paneId, findToken: get().findToken + 1 }),
    closeFind: () => set({ findPaneId: null }),
    stepFind: (direction) => set({ findStep: { direction, token: (get().findStep?.token ?? 0) + 1 } }),
    toggleProject: (id) =>
        set({ collapsedProjects: { ...get().collapsedProjects, [id]: !get().collapsedProjects[id] } }),
    toggleSessionPanes: (id) =>
        set({ expandedSessions: { ...get().expandedSessions, [id]: !get().expandedSessions[id] } }),
    toggleNotes: (paneId) => {
        markNotesSeen('pane', paneId);
        const { [paneId]: open, ...rest } = get().notesOpen;
        set(
            open
                ? { notesOpen: rest, notesFocus: null }
                : {
                      notesOpen: { ...rest, [paneId]: true },
                      notesFocus: { paneId, token: (get().notesFocus?.token ?? 0) + 1 },
                  },
        );
    },
    showNotesOf: (paneId, scope) => {
        const { [paneId]: _, ...rest } = get().notesProject;
        set({
            notesOpen: { ...get().notesOpen, [paneId]: true },
            notesProject: scope === 'project' ? { ...rest, [paneId]: true } : rest,
            notesFocus: { paneId, token: (get().notesFocus?.token ?? 0) + 1 },
        });
    },
    toggleConversation: (paneId) => {
        const { [paneId]: open, ...rest } = get().conversationOpen;
        set({
            conversationOpen: open ? rest : { ...rest, [paneId]: true },
            focusedPaneId: paneId,
            focusToken: get().focusToken + 1,
        });
    },
    setWorktreeChoice: (projectId, on) => {
        const rest = Object.fromEntries(Object.entries(get().worktreeProjects).filter(([id]) => id !== projectId));
        set({ worktreeProjects: on ? { ...rest, [projectId]: true } : rest });
    },
    setShowArchived: (value) => set({ showArchived: value }),
    toggleSidebar: () => set({ sidebarHidden: !get().sidebarHidden }),
    setSidebarWidth: (width) => set({ sidebarWidth: clampSidebarWidth(width) }),
    setNotesWidth: (width) => set({ notesWidth: clampNotesWidth(width) }),
    setZen: (zen, maximizedPaneId) => set({ zen, maximizedPaneId }),
    setTerminalFont: (font) => set({ terminalFont: parseFont(font) }),
    setUiFont: (font) => set({ uiFont: parseUiFont(font) }),
    setAppearance: (appearance) => get().saveSettings({ appearance }),
    setTheme: (id) => {
        const theme = themeById(id);
        get().saveSettings({ theme: { [theme.scheme]: theme.id } });
    },
    applySettings: (state) => {
        const previous = get().settingsFile;
        if (!state.exists && !migrated) {
            migrated = true;
            const shown = shownSettings(get());
            if (JSON.stringify(shown) !== JSON.stringify(DEFAULT_SETTINGS)) {
                set({ settingsFile: state });
                api.updateSettings(shown)
                    .then((saved) => get().applySettings(saved))
                    .catch(reportError);
                return;
            }
        }
        const { settings } = state;
        set({
            settingsFile: state,
            appearance: settings.appearance,
            themeIds: {
                dark: parseThemeId(settings.theme.dark, 'dark'),
                light: parseThemeId(settings.theme.light, 'light'),
            },
            terminalFont: parseFont({ family: settings.terminal.fontFamily, size: settings.terminal.fontSize }),
            uiFont: parseUiFont({ family: settings.ui.fontFamily, size: settings.ui.fontSize }),
            sidebarPosition: settings.sidebar.position,
        });
        if (state.problems.length > 0 && state.problems.join('\n') !== previous?.problems.join('\n')) {
            get().showToast(settingsProblems(state.problems), 'error');
        }
    },
    saveSettings: (patch) => {
        const settings = applySettingsPatch(shownSettings(get()), patch);
        set({
            appearance: settings.appearance,
            themeIds: { ...settings.theme },
            terminalFont: parseFont({ family: settings.terminal.fontFamily, size: settings.terminal.fontSize }),
            uiFont: parseUiFont({ family: settings.ui.fontFamily, size: settings.ui.fontSize }),
            sidebarPosition: settings.sidebar.position,
        });
        api.updateSettings(patch)
            .then((saved) => get().applySettings(saved))
            .catch((error: unknown) => {
                reportError(error);
                const last = get().settingsFile;
                if (last) {
                    get().applySettings(last);
                }
            });
    },
    setPreviewTheme: (previewThemeId) => set({ previewThemeId }),
    openDialog: (dialog) => set({ dialog, paneMenu: null }),
    openPaneMenu: (paneMenu) => set({ paneMenu }),
    editSessionLink: (sessionId) => {
        if (sessionId) {
            get().selectSession(sessionId);
        }
        set({ linkEditSessionId: sessionId });
    },
    showToast: (message, tone = 'info') => {
        toastId += 1;
        const id = toastId;
        set({ toast: { id, message, tone } });
        setTimeout(
            () => {
                if (get().toast?.id === id) {
                    set({ toast: null });
                }
            },
            tone === 'error' ? 6000 : 3000,
        );
    },
    setInstallable: (installable) => set({ installable }),
}));

useUi.subscribe((state) => {
    const persisted: Persisted = {
        selectedSessionId: state.selectedSessionId,
        selectedWorkspaceId: state.selectedWorkspaceId,
        collapsedProjects: state.collapsedProjects,
        expandedSessions: state.expandedSessions,
        notesOpen: state.notesOpen,
        notesProject: state.notesProject,
        conversationOpen: state.conversationOpen,
        worktreeProjects: state.worktreeProjects,
        showArchived: state.showArchived,
        sidebarHidden: state.sidebarHidden,
        sidebarWidth: state.sidebarWidth,
        notesWidth: state.notesWidth,
        sidebarPosition: state.sidebarPosition,
        terminalFont: state.terminalFont,
        uiFont: state.uiFont,
        appearance: state.appearance,
        themeIds: state.themeIds,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(persisted));
});

darkScheme.addEventListener('change', () => useUi.setState({ systemScheme: systemScheme() }));

export function activeThemeId(state: UiState): string {
    return state.previewThemeId ?? state.themeIds[schemeOf(state.appearance, state.systemScheme)];
}

function firstOpenSession(app: AppState): Session | undefined {
    return app.sessions.find((session) => !session.archived);
}

export function selectedWorkspace(state: UiState): Workspace | undefined {
    return state.selectedWorkspaceId
        ? state.app?.workspaces.find((workspace) => workspace.id === state.selectedWorkspaceId)
        : undefined;
}

// A view opens on the pane it had focused last, so switching back and forth keeps your place.
function enterView(state: UiState): Pick<UiState, 'focusedPaneId' | 'focusToken'> {
    const shown = shownPaneIds(state);
    const view = state.selectedWorkspaceId ?? state.selectedSessionId;
    const remembered = view ? lastFocused.get(view) : undefined;
    const target = [state.focusedPaneId, remembered].find((id) => id && shown.includes(id)) ?? shown[0] ?? null;
    return { focusedPaneId: target, focusToken: state.focusToken + 1 };
}

function nearestPane(before: string[], gone: string, after: string[]): string | null {
    const index = before.indexOf(gone);
    if (index < 0) {
        return null;
    }
    for (let distance = 1; distance < before.length; distance++) {
        const near = [before[index + distance], before[index - distance]].find(
            (id) => id !== undefined && after.includes(id),
        );
        if (near) {
            return near;
        }
    }
    return after[0] ?? null;
}

export function shownPaneIds(state: UiState): string[] {
    const workspace = selectedWorkspace(state);
    if (workspace) {
        return paneIds(workspace.layout);
    }
    return paneIds(state.app?.sessions.find((session) => session.id === state.selectedSessionId)?.layout ?? null);
}

export function panesOf(app: AppState | null, sessionId: string): PaneView[] {
    return app ? app.panes.filter((pane) => pane.sessionId === sessionId) : [];
}

const ATTENTION_ORDER = { 'needs-input': 0, done: 1 } as const;

export function attentionPanes(app: AppState | null): PaneView[] {
    if (!app) {
        return [];
    }
    const archived = new Set(app.sessions.filter((session) => session.archived).map((session) => session.id));
    return app.panes
        .filter((pane) => needsAttention(pane.status) && !archived.has(pane.sessionId))
        .sort((a, b) => {
            const rank =
                ATTENTION_ORDER[a.status as keyof typeof ATTENTION_ORDER] -
                ATTENTION_ORDER[b.status as keyof typeof ATTENTION_ORDER];
            return rank !== 0 ? rank : a.statusAt - b.statusAt;
        });
}

export function reportError(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    useUi.getState().showToast(message, 'error');
}
