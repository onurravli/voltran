import type { ConversationChunk, ConversationEntry, PaneView, Project, Session } from '@voltran/shared';
import { describe, expect, it } from 'vitest';
import { phoneConversation, phoneState } from './phone-view.ts';

const project = (id: string): Project => ({
    id,
    name: `project ${id}`,
    path: `/secret/${id}`,
    color: 'red',
    createdAt: 0,
});
const session = (id: string, projectId: string, archived = false) =>
    ({ id, projectId, title: `session ${id}`, cwd: '/secret/cwd', archived }) as Session;
const pane = (id: string, sessionId: string, adapter: string, status = 'idle') =>
    ({
        id,
        sessionId,
        adapter,
        title: `pane ${id}`,
        status,
        detail: 'hi',
        cwd: '/secret/cwd',
        command: 'secret',
    }) as PaneView;

describe('phoneState', () => {
    it('lists projects, open sessions and their terminal panes, and no paths or commands', () => {
        const state = phoneState(
            [project('a'), project('empty')],
            [session('s1', 'a'), session('old', 'a', true), session('pages', 'a')],
            [
                pane('p1', 's1', 'claude', 'needs-input'),
                pane('p2', 's1', 'shell'),
                pane('p3', 'old', 'claude'),
                pane('p4', 'pages', 'editor'),
            ],
        );
        expect(state).toEqual({
            projects: [
                {
                    id: 'a',
                    name: 'project a',
                    sessions: [
                        {
                            id: 's1',
                            title: 'session s1',
                            panes: [
                                {
                                    id: 'p1',
                                    title: 'pane p1',
                                    adapter: 'claude',
                                    status: 'needs-input',
                                    detail: 'hi',
                                    reads: true,
                                },
                                {
                                    id: 'p2',
                                    title: 'pane p2',
                                    adapter: 'shell',
                                    status: 'idle',
                                    detail: 'hi',
                                    reads: false,
                                },
                            ],
                        },
                    ],
                },
            ],
        });
        expect(JSON.stringify(state)).not.toContain('secret');
    });
});

describe('phoneConversation', () => {
    const entries: ConversationEntry[] = [
        { kind: 'prompt', text: 'fix it', images: 0, at: 1 },
        { kind: 'thinking', text: 'private thoughts', at: 2 },
        {
            kind: 'tool',
            id: 't',
            name: 'Bash',
            summary: 'npm test',
            detail: { kind: 'command', command: 'npm test' },
            at: 3,
        },
        { kind: 'result', toolUseId: 't', text: 'long output', error: false, at: 4 },
        { kind: 'text', text: 'x'.repeat(7000), model: 'm', at: 5 },
    ];

    it('keeps prompts, replies and tool names, and leaves out thinking and tool output', () => {
        const read = (): ConversationChunk => ({ source: 'abc', entries, next: 900, more: false });
        const seen = phoneConversation(read, null, 0);
        expect(seen.source).toBe('abc');
        expect(seen.next).toBe(900);
        expect(seen.entries.map((entry) => entry.kind)).toEqual(['prompt', 'tool', 'text']);
        expect(seen.entries[1]).toEqual({ kind: 'tool', text: 'Bash npm test', at: 3 });
        expect(seen.entries[2].text).toHaveLength(6000);
    });

    it('reads a long conversation to its end and keeps the last messages of a first read', () => {
        const calls: number[] = [];
        const read = (_source: string | null, from: number): ConversationChunk => {
            calls.push(from);
            return {
                source: 'abc',
                entries: Array.from({ length: 50 }, (_, index) => ({
                    kind: 'text',
                    text: `${from}-${index}`,
                    model: null,
                    at: null,
                })),
                next: from + 100,
                more: from < 200,
            };
        };
        const first = phoneConversation(read, null, 0);
        expect(calls).toEqual([0, 100, 200]);
        expect(first.entries).toHaveLength(80);
        expect(first.entries.at(-1)?.text).toBe('200-49');
        expect(first.next).toBe(300);
        expect(phoneConversation(read, 'abc', 100).entries).toHaveLength(100);
    });
});
