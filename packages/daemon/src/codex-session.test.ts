import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { adapterFor } from './adapters.ts';
import { findCodexSession } from './codex-session.ts';
import { PaneManager } from './panes.ts';
import type { Pane } from '@voltran/shared';

const dirs: string[] = [];
afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
function setup() {
    const home = mkdtempSync(join(tmpdir(), 'voltran-codex-'));
    dirs.push(home);
    const snapshots = join(home, 'shell_snapshots');
    mkdirSync(snapshots);
    const id = '019aaaab-1234-7890-abcd-123456789abc';
    const next = '019aaaab-1234-7890-abcd-123456789abd';
    const snapshot = (session: string, time: number, pane: string, secret: string) =>
        writeFileSync(
            join(snapshots, `${session}.${time}.sh`),
            `export VOLTRAN_PANE_ID='${pane}'\nexport VOLTRAN_HOOK_SECRET=${secret}\n`,
        );
    return { home, snapshots, id, next, snapshot, env: { CODEX_HOME: home } };
}
it('matches the pane and launch secret instead of another concurrent or stale session', () => {
    const { env, id, next, snapshot } = setup();
    snapshot(id, 1, 'mine', 'current');
    snapshot(next, 2, 'mine', 'old');
    snapshot(next, 3, 'other', 'current');
    expect(findCodexSession(env, 'mine', 'current')).toBe(id);
    expect(findCodexSession(env, 'mine', null)).toBe(next);
    expect(findCodexSession(env, 'missing', null)).toBeNull();
});
it('ignores symlinks and invalid session filenames', () => {
    const { home, snapshots, id, env } = setup();
    const target = join(home, 'target');
    writeFileSync(target, 'export VOLTRAN_PANE_ID=mine\n');
    symlinkSync(target, join(snapshots, `${id}.1.sh`));
    writeFileSync(join(snapshots, '--last.2.sh'), 'export VOLTRAN_PANE_ID=mine\n');
    expect(findCodexSession(env, 'mine', null)).toBeNull();
});
it('recovers before launch after a daemon restart without marking hooks connected', async () => {
    const { home, env, id, snapshot } = setup();
    snapshot(id, 1, 'mine', 'old-process');
    let recorded: Pane | undefined;
    const manager = new PaneManager({
        scrollbackDir: home,
        hooksDir: join(home, 'hooks'),
        baseEnv: env,
        url: 'http://127.0.0.1:1',
        shell: '/bin/sh',
        path: '/usr/bin:/bin',
        onChange() {},
        onAttention() {},
        onPaneRecord(pane) {
            recorded = pane;
        },
    });
    try {
        manager.add({
            id: 'mine',
            sessionId: 'session',
            adapter: 'codex',
            title: 'Codex',
            command: null,
            cwd: home,
            agentSessionId: null,
            agentResumable: false,
            ended: false,
            createdAt: Date.now(),
        });
        manager.resize('mine', 80, 24);
        expect(recorded).toMatchObject({ agentSessionId: id, agentResumable: true });
        expect(manager.views()[0].hookStatus).toBe('pending');
        const args = adapterFor('codex').launch({
            pane: manager.pane('mine')!,
            baseEnv: env,
            shell: '/bin/sh',
            subagentRunning: false,
            notesFile: null,
            notesGuide: null,
            projectNotesFile: null,
            projectNotesGuide: null,
        }).args;
        expect(args.slice(-2)).toEqual(['resume', id]);
    } finally {
        await manager.shutdown();
    }
});

it('saves an untrusted running session before shutdown and rejects snapshots from a previous launch', async () => {
    const { home, env, id, next, snapshot } = setup();
    snapshot(next, 2, 'mine', 'previous');
    snapshot(id, 1, 'mine', 'current');
    let recorded: Pane | undefined;
    const manager = new PaneManager({
        scrollbackDir: home,
        hooksDir: join(home, 'hooks'),
        baseEnv: env,
        url: 'http://127.0.0.1:1',
        shell: '/bin/sh',
        path: '/usr/bin:/bin',
        onChange() {},
        onAttention() {},
        onPaneRecord(pane) {
            recorded = pane;
        },
    });
    manager.add({
        id: 'mine',
        sessionId: 'session',
        adapter: 'codex',
        title: 'Codex',
        command: null,
        cwd: home,
        agentSessionId: null,
        agentResumable: false,
        ended: false,
        createdAt: Date.now(),
    });
    const internals = manager as unknown as { runtimes: Map<string, { hookSecret: string | null }> };
    internals.runtimes.get('mine')!.hookSecret = 'current';
    await manager.shutdown();
    expect(recorded).toMatchObject({ agentSessionId: id, agentResumable: true });
});
