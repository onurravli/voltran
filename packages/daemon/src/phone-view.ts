import type { ConversationChunk, PaneView, Project, Session } from '@voltran/shared';

// What a paired iOS app may read with push.remoteView on: the sidebar's names and each pane's
// status, and a Claude pane's conversation as plain messages. Nothing here changes anything.

export interface PhonePane {
    id: string;
    title: string;
    adapter: string;
    status: string;
    detail: string;
    // Whether its conversation can be read.
    reads: boolean;
}

export interface PhoneState {
    projects: { id: string; name: string; sessions: { id: string; title: string; panes: PhonePane[] }[] }[];
}

export interface PhoneEntry {
    kind: 'prompt' | 'text' | 'tool' | 'notice';
    text: string;
    at: number | null;
}

export interface PhoneConversation {
    source: string | null;
    entries: PhoneEntry[];
    next: number;
}

const PAGES = new Set(['preview', 'changes', 'editor', 'tasks', 'subagent']);
const MAX_TEXT = 6000;
const MAX_ENTRIES = 80;
const MAX_CHUNKS = 40;

const clip = (text: string): string => (text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text);

export function phoneState(projects: Project[], sessions: Session[], panes: PaneView[]): PhoneState {
    return {
        projects: projects
            .map((project) => ({
                id: project.id,
                name: project.name,
                sessions: sessions
                    .filter((session) => session.projectId === project.id && !session.archived)
                    .map((session) => ({
                        id: session.id,
                        title: session.title,
                        panes: panes
                            .filter((pane) => pane.sessionId === session.id && !PAGES.has(pane.adapter))
                            .map((pane) => ({
                                id: pane.id,
                                title: pane.title,
                                adapter: pane.adapter,
                                status: pane.status,
                                detail: clip(pane.detail ?? '').slice(0, 300),
                                reads: pane.adapter === 'claude',
                            })),
                    }))
                    .filter((session) => session.panes.length > 0),
            }))
            .filter((project) => project.sessions.length > 0),
    };
}

// Reads on from where the phone stopped; a first read keeps only the end of a long conversation.
export function phoneConversation(
    read: (source: string | null, from: number) => ConversationChunk,
    source: string | null,
    from: number,
): PhoneConversation {
    let chunk = read(source, from);
    const continued = from > 0 && chunk.source === source;
    let entries: PhoneEntry[] = [];
    for (let chunks = 0; ; chunks++) {
        for (const entry of chunk.entries) {
            if (entry.kind === 'prompt' || entry.kind === 'text' || entry.kind === 'notice') {
                entries.push({ kind: entry.kind, text: clip(entry.text), at: entry.at });
            } else if (entry.kind === 'tool') {
                entries.push({ kind: 'tool', text: clip(`${entry.name} ${entry.summary}`.trim()), at: entry.at });
            }
        }
        if (!chunk.more || chunks >= MAX_CHUNKS) {
            break;
        }
        entries = continued ? entries : entries.slice(-MAX_ENTRIES);
        chunk = read(chunk.source, chunk.next);
    }
    return { source: chunk.source, entries: continued ? entries : entries.slice(-MAX_ENTRIES), next: chunk.next };
}
