import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, type AttentionStatus, type Settings } from '@voltran/shared';
import {
    customMessage,
    NO_APNS_KEY,
    PushDevices,
    PushNotifier,
    pushMessage,
    type PushAttention,
    type PushMessage,
} from './push.ts';
import { TLS_INSPECTION, type PushSubscription } from './webpush.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    vi.useRealTimers();
    while (cleanups.length > 0) {
        cleanups.pop()!();
    }
});

function tempDir(): string {
    const dir = mkdtempSync(join(tmpdir(), 'voltran-push-'));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    return join(dir, 'push');
}

const subscription = (id: string): PushSubscription => ({
    endpoint: `https://web.push.apple.com/${id}`,
    keys: {
        p256dh: 'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
    },
});

const item = (
    paneId: string,
    status: AttentionStatus = 'needs-input',
    sessionTitle = 'Refactor billing',
    body = 'Claude: Bash wants to run `deploy --token abc`',
    extra: Partial<PushAttention> = {},
): PushAttention => ({
    paneId,
    status,
    projectName: 'checkout',
    agent: 'Claude',
    sessionTitle,
    waitsFor: { kind: 'permission', tool: 'Bash' },
    body,
    ...extra,
});

describe('PushDevices', () => {
    it('keeps devices and the VAPID key private and survives a restart', () => {
        const dir = tempDir();
        const devices = new PushDevices(dir);
        const keys = devices.vapid();
        const device = devices.add(subscription('a'), 'iPhone', 1000);
        expect(statSync(dir).mode & 0o777).toBe(0o700);
        expect(statSync(join(dir, 'devices.json')).mode & 0o777).toBe(0o600);
        expect(statSync(join(dir, 'vapid.json')).mode & 0o777).toBe(0o600);

        const again = new PushDevices(dir);
        expect(again.vapid()).toEqual(keys);
        expect(again.list().map((entry) => entry.id)).toEqual([device.id]);
    });

    it('keeps the phones it can read when devices.json has an entry it cannot', () => {
        const dir = tempDir();
        const device = new PushDevices(dir).add(subscription('a'), 'iPhone', 1000);
        const file = join(dir, 'devices.json');
        writeFileSync(file, JSON.stringify([null, 'x', { id: 'b' }, JSON.parse(readFileSync(file, 'utf8'))[0]]));
        expect(new PushDevices(dir).list().map((entry) => entry.id)).toEqual([device.id]);
    });

    it('forgets the phones paired with a key it had to replace', () => {
        const dir = tempDir();
        const devices = new PushDevices(dir);
        devices.vapid();
        devices.add(subscription('a'), 'iPhone');
        rmSync(join(dir, 'vapid.json'));
        const again = new PushDevices(dir);
        expect(again.list()).toHaveLength(1);
        again.vapid();
        expect(again.list()).toHaveLength(0);
        expect(new PushDevices(dir).list()).toHaveLength(0);
    });

    it('never shows a window the endpoint or keys', () => {
        const devices = new PushDevices(tempDir());
        devices.add(subscription('a'), 'iPhone', 1000);
        const views = devices.views();
        expect(views).toEqual([
            { id: expect.any(String), kind: 'web', name: 'iPhone', pairedAt: 1000, lastSentAt: null, lastError: null },
        ]);
        expect(JSON.stringify(views)).not.toContain('push.apple.com');
    });

    it('replaces a phone that pairs again instead of keeping both', () => {
        const devices = new PushDevices(tempDir());
        devices.add(subscription('a'), 'iPhone');
        devices.add(subscription('a'), 'iPhone');
        devices.add(subscription('b'), 'iPad');
        expect(devices.list().map((entry) => entry.name)).toEqual(['iPhone', 'iPad']);
    });
});

describe('pushMessage', () => {
    it('names no session, pane or command when content is minimal', () => {
        const message = pushMessage([item('a'), item('b'), item('c', 'done')], 'minimal');
        expect(message).toEqual({
            title: 'Voltran',
            body: '2 panes need your input · An agent finished',
            tag: 'attention',
        });
    });

    it('says who waits for what, and nothing the agent wrote, when content is context', () => {
        const message = pushMessage([item('a')], 'context');
        expect(message).toEqual({
            title: 'checkout · Claude wants to use Bash',
            body: 'Refactor billing',
            tag: 'attention',
        });
        expect(JSON.stringify(message)).not.toContain('deploy');
    });

    it('names each kind of wait', () => {
        const title = (extra: Partial<PushAttention>, status: AttentionStatus = 'needs-input'): string =>
            pushMessage([item('a', status, 'Refactor billing', '', extra)], 'context').title;
        expect(title({ waitsFor: { kind: 'question' } })).toBe('checkout · Claude has a question');
        expect(title({ waitsFor: { kind: 'plan' } })).toBe('checkout · Claude has a plan for you');
        expect(title({ waitsFor: { kind: 'permission' } })).toBe('checkout · Claude asks for permission');
        expect(title({ waitsFor: undefined, agent: 'Codex' })).toBe('checkout · Codex needs you');
        expect(title({}, 'done')).toBe('checkout · Claude finished');
        expect(title({ projectName: '' }, 'exited')).toBe('Claude exited');
    });

    it('adds what the pane reported when content is full, clipped and without controls', () => {
        const message = pushMessage(
            [item('a', 'needs-input', 'Refactor billing', `Claude:\x07 ${'x'.repeat(300)}`)],
            'full',
        );
        expect(message.title).toBe('checkout · Claude wants to use Bash');
        const [session, words] = message.body.split('\n');
        expect(session).toBe('Refactor billing');
        expect(words.startsWith('Claude: xxx')).toBe(true);
        expect(message.body).not.toContain('\x07');
        expect(words.length).toBeLessThanOrEqual(140);
    });

    it('sums up several panes and names the project once when they share it', () => {
        const message = pushMessage(
            [item('a'), item('b', 'done', 'Fix flaky total', '', { waitsFor: undefined })],
            'context',
        );
        expect(message.title).toBe('checkout · 1 agent needs you');
        expect(message.body).toBe('Claude wants to use Bash · Refactor billing\nClaude finished · Fix flaky total');
        const mixed = pushMessage([item('a'), item('b', 'needs-input', 'Ship', '', { projectName: 'web' })], 'context');
        expect(mixed.title).toBe('2 agents need you');
        expect(mixed.body.split('\n')[1]).toBe('web · Claude wants to use Bash · Ship');
    });

    it('lists at most four panes', () => {
        const message = pushMessage(
            ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => item(id)),
            'context',
        );
        expect(message.body.split('\n')).toHaveLength(5);
        expect(message.body.endsWith('and 2 more')).toBe(true);
    });
});

describe('PushNotifier', () => {
    function setup(
        overrides: Partial<Settings['push']> = {},
        status: (paneId: string) => AttentionStatus | 'idle' = () => 'needs-input',
    ) {
        vi.useFakeTimers();
        const devices = new PushDevices(tempDir());
        devices.vapid();
        devices.add(subscription('a'), 'iPhone');
        const sent: { endpoint: string; payload: unknown }[] = [];
        let answer = 201;
        const notifier = new PushNotifier({
            devices,
            settings: () => ({ ...DEFAULT_SETTINGS.push, content: 'minimal', ...overrides }),
            pending: (paneId, wanted) => status(paneId) === wanted,
            onChange: () => undefined,
            now: () => Date.now(),
            send: async (sub, payload) => {
                sent.push({ endpoint: sub.endpoint, payload });
                return { status: answer };
            },
        });
        cleanups.push(() => notifier.close());
        return {
            devices,
            notifier,
            sent,
            answer: (status: number) => {
                answer = status;
            },
        };
    }

    it('pushes once the delay passes and the pane still needs input', async () => {
        const { notifier, sent } = setup();
        notifier.attention(item('a'));
        await vi.advanceTimersByTimeAsync(29_000);
        expect(sent).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1000);
        expect(sent).toEqual([
            {
                endpoint: 'https://web.push.apple.com/a',
                payload: { title: 'Voltran', body: 'A pane needs your input', tag: 'attention' },
            },
        ]);
    });

    it('stays quiet when the pane was answered or seen in the meantime', async () => {
        let current: AttentionStatus | 'idle' = 'needs-input';
        const { notifier, sent } = setup({}, () => current);
        notifier.attention(item('a'));
        current = 'idle';
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sent).toHaveLength(0);
    });

    it('stays quiet while the user is typing at the computer', async () => {
        const { notifier, sent } = setup();
        notifier.attention(item('a'));
        await vi.advanceTimersByTimeAsync(5000);
        notifier.userInput();
        await vi.advanceTimersByTimeAsync(25_000);
        expect(sent).toHaveLength(0);
    });

    it('sends one message for panes that need the user together, and waits a minute before the next', async () => {
        const { notifier, sent } = setup();
        notifier.attention(item('a'));
        notifier.attention(item('b'));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sent.map((entry) => (entry.payload as { body: string }).body)).toEqual(['2 panes need your input']);

        notifier.attention(item('c'));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sent).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sent).toHaveLength(2);
    });

    it('gives a pane that needs the user later its own delay', async () => {
        let current: AttentionStatus | 'idle' = 'needs-input';
        const { notifier, sent } = setup({}, (paneId) => (paneId === 'b' ? current : 'needs-input'));
        notifier.attention(item('a'));
        await vi.advanceTimersByTimeAsync(29_500);
        notifier.attention(item('b'));
        await vi.advanceTimersByTimeAsync(500);
        expect(sent.map((entry) => (entry.payload as { body: string }).body)).toEqual(['A pane needs your input']);
        current = 'idle';
        await vi.advanceTimersByTimeAsync(120_000);
        expect(sent).toHaveLength(1);
    });

    it('sends a pane that came up during the minute between pushes once that minute is over', async () => {
        const { notifier, sent } = setup();
        notifier.attention(item('a'));
        await vi.advanceTimersByTimeAsync(30_000);
        notifier.attention(item('b'));
        await vi.advanceTimersByTimeAsync(59_000);
        expect(sent).toHaveLength(1);
        await vi.advanceTimersByTimeAsync(1000);
        expect(sent).toHaveLength(2);
    });

    it('does not hold a pane behind an older, longer wait', async () => {
        const settings: Partial<Settings['push']> = { delaySeconds: 3600 };
        const { notifier, sent } = setup(settings);
        notifier.attention(item('a'));
        settings.delaySeconds = 30;
        await vi.advanceTimersByTimeAsync(10_000);
        notifier.attention(item('b'));
        await vi.advanceTimersByTimeAsync(29_000);
        expect(sent).toHaveLength(0);
        await vi.advanceTimersByTimeAsync(1000);
        expect(sent.map((entry) => (entry.payload as { body: string }).body)).toEqual(['2 panes need your input']);
    });

    it('drops what is waiting when notifications are turned off before the delay ends', async () => {
        const settings: Partial<Settings['push']> = { events: ['needs-input', 'done'] };
        const { notifier, sent } = setup(settings, (paneId) => (paneId === 'a' ? 'needs-input' : 'done'));
        notifier.attention(item('a'));
        notifier.attention(item('b', 'done'));
        await vi.advanceTimersByTimeAsync(10_000);
        settings.events = ['done'];
        await vi.advanceTimersByTimeAsync(20_000);
        expect(sent.map((entry) => (entry.payload as { body: string }).body)).toEqual(['An agent finished']);

        notifier.attention(item('c', 'done'));
        await vi.advanceTimersByTimeAsync(10_000);
        settings.enabled = false;
        await vi.advanceTimersByTimeAsync(120_000);
        expect(sent).toHaveLength(1);
    });

    it('does not throw out of a timer when it cannot write down the result', async () => {
        const { devices, notifier, sent } = setup();
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        cleanups.push(() => error.mockRestore());
        vi.spyOn(devices, 'record').mockImplementation(() => {
            throw new Error('ENOSPC');
        });
        notifier.attention(item('a'));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(sent).toHaveLength(1);
        expect(error).toHaveBeenCalledWith('[voltran] could not send a push notification:', expect.any(Error));
    });

    it('follows push.enabled and push.events', async () => {
        const off = setup({ enabled: false });
        off.notifier.attention(item('a'));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(off.sent).toHaveLength(0);

        const needsInputOnly = setup({}, () => 'done');
        needsInputOnly.notifier.attention(item('a', 'done'));
        await vi.advanceTimersByTimeAsync(30_000);
        expect(needsInputOnly.sent).toHaveLength(0);
    });

    it('sends a message the user wrote at once, each under a tag of its own', async () => {
        const { notifier, sent, devices } = setup({ enabled: false });
        const message = customMessage(' Deploy\u001b[31m ', 'Build finished\n\n  tests passed  \n3\n4\n5');
        expect(message).toEqual({ title: 'Deploy[31m', body: 'Build finished\ntests passed\n3\n4' });
        expect(customMessage(undefined, 'Done')).toEqual({ title: 'Voltran', body: 'Done' });
        expect(customMessage('Deploy', ' \n ')).toBeNull();
        expect(customMessage('Deploy', 7)).toBeNull();
        await notifier.custom({ title: 'Deploy', body: 'Build finished' });
        await notifier.custom({ title: 'Deploy', body: 'Tests passed' });
        const payloads = sent.map((entry) => entry.payload as PushMessage);
        expect(payloads.map((payload) => payload.body)).toEqual(['Build finished', 'Tests passed']);
        expect(payloads[0].tag).not.toBe(payloads[1].tag);
        expect(devices.views()[0].lastSentAt).toEqual(expect.any(Number));
    });

    it('reaches the iOS app through Apple only while push.iosApp is on and a key is there', async () => {
        const target = {
            token: 'ab'.repeat(32),
            topic: 'com.example.voltran',
            environment: 'sandbox' as const,
            key: Buffer.alloc(32, 7).toString('base64'),
        };
        const credentials = {
            keyId: 'ABCDE12345',
            teamId: 'TEAM123456',
            key: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
                type: 'pkcs8',
                format: 'pem',
            }) as string,
        };
        const run = async (iosApp: boolean, key: boolean, status = 200, reason: string | null = null) => {
            const dir = tempDir();
            const devices = new PushDevices(dir);
            devices.vapid();
            const phone = devices.add(target, 'iPhone');
            if (key) {
                devices.setApns(credentials);
            }
            const sent: unknown[] = [];
            const notifier = new PushNotifier({
                devices,
                settings: () => ({ ...DEFAULT_SETTINGS.push, iosApp }),
                pending: () => true,
                onChange: () => undefined,
                send: async () => {
                    throw new Error('an app phone has no browser subscription');
                },
                sendApp: async (to, message) => {
                    sent.push({ to: to.token, message });
                    return { status, reason, environment: 'production' };
                },
            });
            await notifier.test(phone.id);
            return { dir, devices, sent };
        };

        const off = await run(false, true);
        expect(off.sent).toHaveLength(0);
        expect(off.devices.views()[0]).toMatchObject({ kind: 'app', lastSentAt: null, lastError: null });

        const keyless = await run(true, false);
        expect(keyless.sent).toHaveLength(0);
        expect(keyless.devices.views()[0].lastError).toBe(NO_APNS_KEY);

        const ok = await run(true, true);
        expect(ok.sent).toEqual([{ to: target.token, message: expect.objectContaining({ title: 'Voltran' }) }]);
        expect(ok.devices.views()[0]).toMatchObject({ lastError: null, lastSentAt: expect.any(Number) });
        expect(ok.devices.list()[0].apns?.environment).toBe('production');
        expect(new PushDevices(ok.dir).apns()).toEqual(credentials);

        expect((await run(true, true, 400, 'BadDeviceToken')).devices.list()).toHaveLength(0);
        expect((await run(true, true, 410, 'Unregistered')).devices.list()).toHaveLength(0);
        expect((await run(true, true, 403, 'InvalidProviderToken')).devices.views()[0].lastError).toBe(
            'The push service answered 403 (InvalidProviderToken)',
        );
    });

    it('gives an app phone the prompt its pane waits with, only while remote answers are on', async () => {
        const prompt = {
            id: 'prompt-1',
            url: 'http://192.168.1.5:5000',
            kind: 'permission' as const,
            detail: 'rm -rf build',
            options: [{ id: 'allow', label: 'Allow', unlock: true }],
        };
        const run = async (remoteAnswers: boolean, panes: string[]) => {
            vi.useFakeTimers();
            const devices = new PushDevices(tempDir());
            devices.vapid();
            devices.add(
                {
                    token: 'ab'.repeat(32),
                    topic: 'com.example.voltran',
                    environment: 'sandbox',
                    key: Buffer.alloc(32, 7).toString('base64'),
                },
                'iPhone',
            );
            devices.setApns({
                keyId: 'ABCDE12345',
                teamId: 'TEAM123456',
                key: generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey.export({
                    type: 'pkcs8',
                    format: 'pem',
                }) as string,
            });
            const sent: unknown[] = [];
            const notifier = new PushNotifier({
                devices,
                settings: () => ({ ...DEFAULT_SETTINGS.push, iosApp: true, remoteAnswers }),
                pending: () => true,
                onChange: () => undefined,
                now: () => Date.now(),
                sendApp: async (_to, message) => {
                    sent.push(message.prompt ?? null);
                    return { status: 200, reason: null, environment: 'sandbox' };
                },
                prompt: async (paneId) => (paneId === 'p1' ? prompt : null),
            });
            cleanups.push(() => notifier.close());
            panes.forEach((paneId) => notifier.attention(item(paneId)));
            await vi.advanceTimersByTimeAsync(30_000);
            return sent;
        };
        expect(await run(true, ['p1'])).toEqual([prompt]);
        expect(await run(false, ['p1'])).toEqual([null]);
        expect(await run(true, ['p2'])).toEqual([null]);
        expect(await run(true, ['p1', 'p2'])).toEqual([prompt, null]);
        expect(await run(true, ['p2', 'p1', 'p3'])).toEqual([prompt, null]);
    });

    it('forgets a phone the push service no longer knows, and records other failures', async () => {
        const gone = setup();
        gone.answer(410);
        await gone.notifier.test();
        expect(gone.devices.list()).toHaveLength(0);

        const refused = setup();
        refused.answer(403);
        await refused.notifier.test();
        expect(refused.devices.views()[0].lastError).toBe('The push service answered 403');
        refused.answer(201);
        await refused.notifier.test();
        expect(refused.devices.views()[0]).toMatchObject({ lastError: null, lastSentAt: expect.any(Number) });
    });

    it('names TLS inspection when the push service answers with a certificate nobody here trusts', async () => {
        const devices = new PushDevices(tempDir());
        devices.vapid();
        devices.add(subscription('a'), 'iPhone');
        const notifier = new PushNotifier({
            devices,
            settings: () => DEFAULT_SETTINGS.push,
            pending: () => true,
            onChange: () => undefined,
            send: async () => {
                throw new TypeError('fetch failed', {
                    cause: Object.assign(new Error('self-signed certificate in certificate chain'), {
                        code: 'SELF_SIGNED_CERT_IN_CHAIN',
                    }),
                });
            },
        });
        cleanups.push(() => notifier.close());
        await notifier.test();
        expect(devices.views()[0].lastError).toBe(TLS_INSPECTION);
    });
});
