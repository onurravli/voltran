import { closeSync, fstatSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { isCodexSessionId } from './adapters.ts';
import { openRegular } from './transcripts.ts';

// Codex snapshots the inherited shell environment even when hooks have not been trusted.
// Match the pane explicitly; cwd and "most recent session" are ambiguous with concurrent agents.
export function findCodexSession(env: NodeJS.ProcessEnv, paneId: string, secret: string | null): string | null {
    const home = env.CODEX_HOME || (env.HOME ? join(env.HOME, '.codex') : null);
    if (!home) return null;
    const directory = join(home, 'shell_snapshots');
    let files: string[];
    try {
        files = readdirSync(directory);
    } catch {
        return null;
    }
    const exported = (text: string, key: string, value: string): boolean =>
        text
            .split('\n')
            .some((line) => [value, `'${value}'`, `"${value}"`].some((literal) => line === `export ${key}=${literal}`));
    const candidates = files
        .flatMap((file) => {
            const match = /^([0-9a-f-]{36})\.(\d+)\.sh$/i.exec(file);
            return match && isCodexSessionId(match[1]) ? [{ file, id: match[1], timestamp: BigInt(match[2]) }] : [];
        })
        .sort((a, b) => (a.timestamp > b.timestamp ? -1 : a.timestamp < b.timestamp ? 1 : 0));
    for (const candidate of candidates) {
        const fd = openRegular(join(directory, candidate.file));
        if (fd === null) continue;
        try {
            const size = fstatSync(fd).size;
            if (size > 2 * 1024 * 1024) continue;
            const buffer = Buffer.alloc(size);
            const text = buffer.toString('utf8', 0, readSync(fd, buffer, 0, size, 0));
            if (exported(text, 'VOLTRAN_PANE_ID', paneId) && (!secret || exported(text, 'VOLTRAN_HOOK_SECRET', secret)))
                return candidate.id;
        } catch {
            // A snapshot can disappear while Codex rotates it.
        } finally {
            closeSync(fd);
        }
    }
    return null;
}
