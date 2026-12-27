import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AnswerDoor } from './answers.ts';
import { open, seal, sealKeyId, type SealPurpose } from './apns.ts';
import { PushDevices } from './push.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    while (cleanups.length > 0) {
        cleanups.pop()!();
    }
});

function setup(
    answer: (promptId: string, optionId: string | string[]) => void = () => undefined,
    view?: (request: Record<string, unknown>) => unknown,
    keepOpen = false,
) {
    const dir = mkdtempSync(join(tmpdir(), 'voltran-answers-'));
    const devices = new PushDevices(dir);
    const key = randomBytes(32);
    devices.add(
        { token: 'ab'.repeat(32), topic: 'com.example.voltran', environment: 'sandbox', key: key.toString('base64') },
        'iPhone',
    );
    const got: { promptId: string; optionId: string | string[]; device: string }[] = [];
    const announced: number[] = [];
    const door = new AnswerDoor({
        devices,
        answer: (promptId, optionId, device) => {
            answer(promptId, optionId);
            got.push({ promptId, optionId, device: device.name });
        },
        view,
        keepOpen: () => keepOpen,
        portFile: join(dir, 'door.json'),
        advertiser: { start: (port) => announced.push(port), stop: () => announced.push(0) },
        network: () => ({ ip: '127.0.0.1', dnsName: null }),
    });
    cleanups.push(() => {
        door.close();
        rmSync(dir, { recursive: true, force: true });
    });
    return { door, key, got, announced };
}

function send(
    url: string,
    key: Buffer,
    answer: unknown,
    purpose: SealPurpose = 'voltran answer request',
    id = key,
    route = '/answer',
) {
    return fetch(`${url}${route}`, {
        method: 'POST',
        body: JSON.stringify({
            v: 1,
            k: sealKeyId(id),
            box: seal(Buffer.from(JSON.stringify(answer)), key, purpose).toString('base64'),
        }),
    });
}

describe('AnswerDoor', () => {
    it('takes an answer sealed by a paired phone and replies sealed', async () => {
        const { door, key, got, announced } = setup();
        const url = (await door.open())!;
        expect(announced.filter((port) => port !== 0)).toEqual([]);
        expect(url.startsWith('http://127.0.0.1:')).toBe(true);
        expect(await door.open()).toBe(url);
        const response = await send(url, key, { id: 'prompt-1', option: 'allow' });
        expect(response.status).toBe(200);
        const { box } = (await response.json()) as { box: string };
        expect(JSON.parse(open(Buffer.from(box, 'base64'), key, 'voltran answer reply').toString())).toEqual({
            ok: true,
        });
        expect((await send(url, key, { id: 'prompt-2', option: ['q0-1', 'q1-0'] })).status).toBe(200);
        expect((await send(url, key, { id: 'prompt-3', option: ['q0-1', 7] })).status).toBe(403);
        expect(got).toEqual([
            { promptId: 'prompt-1', optionId: 'allow', device: 'iPhone' },
            { promptId: 'prompt-2', optionId: ['q0-1', 'q1-0'], device: 'iPhone' },
        ]);
    });

    it('still replies to the answer that closes it', async () => {
        const { door, key } = setup();
        const closing = new AnswerDoor({
            devices: (door as unknown as { options: { devices: PushDevices } }).options.devices,
            answer: () => closing.close(),
            network: () => ({ ip: '127.0.0.1', dnsName: null }),
        });
        const url = (await closing.open())!;
        const response = await send(url, key, { id: 'last', option: 'allow' });
        const { box } = (await response.json()) as { box: string };
        expect(JSON.parse(open(Buffer.from(box, 'base64'), key, 'voltran answer reply').toString())).toEqual({
            ok: true,
        });
        expect(closing.url()).toBeNull();
        await expect(send(url, key, { id: 'next', option: 'allow' })).rejects.toThrow();
    });

    it('tells the phone, sealed, when the prompt is gone', async () => {
        const { door, key } = setup(() => {
            throw new Error('That is no longer waiting for an answer.');
        });
        const response = await send((await door.open())!, key, { id: 'old', option: 'allow' });
        const { box } = (await response.json()) as { box: string };
        expect(JSON.parse(open(Buffer.from(box, 'base64'), key, 'voltran answer reply').toString())).toEqual({
            ok: false,
            error: 'That is no longer waiting for an answer.',
        });
    });

    it('refuses a key it does not know, a box made for another purpose and anything unsealed', async () => {
        const { door, key, got } = setup();
        const url = (await door.open())!;
        const stranger = randomBytes(32);
        expect((await send(url, stranger, { id: 'p', option: 'allow' })).status).toBe(403);
        expect((await send(url, stranger, { id: 'p', option: 'allow' }, 'voltran answer request', key)).status).toBe(
            403,
        );
        expect((await send(url, key, { id: 'p', option: 'allow' }, 'voltran pair request')).status).toBe(403);
        expect((await send(url, key, { id: 'p' })).status).toBe(403);
        expect((await fetch(`${url}/answer`, { method: 'POST', body: '{"k":"x","box":"eA=="}' })).status).toBe(403);
        expect((await fetch(`${url}/`)).status).toBe(404);
        expect(got).toEqual([]);
    });

    it('closes after twenty refusals, and when it is told to', async () => {
        const { door, key } = setup();
        const url = (await door.open())!;
        for (let attempt = 0; attempt < 20; attempt++) {
            expect((await send(url, randomBytes(32), { id: 'p', option: 'allow' })).status).toBe(403);
        }
        expect(door.url()).toBeNull();
        await expect(send(url, key, { id: 'p', option: 'allow' })).rejects.toThrow();
        const again = (await door.open())!;
        door.close();
        await expect(send(again, key, { id: 'p', option: 'allow' })).rejects.toThrow();
    });

    it('lets a paired phone read, sealed both ways, and refuses while reading is off', async () => {
        const { door, key } = setup(undefined, (request) => {
            if (request.op === 'state') {
                return { projects: [] };
            }
            if (request.op === 'broken') {
                throw new Error('Only Claude Code panes show a conversation so far.');
            }
            return null;
        });
        const url = (await door.open())!;
        const read = async (request: unknown, purpose: SealPurpose = 'voltran view request') => {
            const response = await send(url, key, request, purpose, key, '/view');
            if (response.status !== 200) {
                return response.status;
            }
            const { box } = (await response.json()) as { box: string };
            return JSON.parse(open(Buffer.from(box, 'base64'), key, 'voltran view reply').toString());
        };
        expect(await read({ op: 'state' })).toEqual({ ok: true, view: { projects: [] } });
        expect(await read({ op: 'broken' })).toEqual({
            ok: false,
            error: 'Only Claude Code panes show a conversation so far.',
        });
        expect(await read({ op: 'delete-everything' })).toBe(403);
        expect(await read({ op: 'state' }, 'voltran answer request')).toBe(403);
        expect(await read(['state'])).toBe(403);
        expect((await send(url, randomBytes(32), { op: 'state' }, 'voltran view request', key, '/view')).status).toBe(
            403,
        );

        const off = setup();
        const closed = (await off.door.open())!;
        expect((await send(closed, off.key, { op: 'state' }, 'voltran view request', off.key, '/view')).status).toBe(
            403,
        );
    });

    it('keeps its port, and stays open and announced through refusals while a phone may read', async () => {
        const { door, key, announced } = setup(undefined, () => ({ projects: [] }), true);
        const url = (await door.open())!;
        expect(announced.filter((port) => port !== 0)).toEqual([Number(new URL(url).port)]);
        for (let attempt = 0; attempt < 25; attempt++) {
            expect((await send(url, randomBytes(32), { id: 'p', option: 'allow' })).status).toBe(403);
        }
        expect(door.url()).toBe(url);
        door.close();
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
        expect(await door.open()).toBe(url);
        expect((await send(url, key, { op: 'state' }, 'voltran view request', key, '/view')).status).toBe(200);
    });

    it('stays closed on a computer with no network a phone can reach', async () => {
        const door = new AnswerDoor({
            devices: new PushDevices(mkdtempSync(join(tmpdir(), 'voltran-answers-'))),
            answer: () => undefined,
            network: () => null,
        });
        expect(await door.open()).toBeNull();
    });
});
