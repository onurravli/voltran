import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { AppPairing } from './app-pairing.ts';
import { open, seal } from './apns.ts';
import { PushDevices, type PushDevice } from './push.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
    while (cleanups.length > 0) {
        cleanups.pop()!();
    }
});

function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'voltran-app-pairing-'));
    const devices = new PushDevices(dir);
    const paired: PushDevice[] = [];
    const pairing = new AppPairing({
        devices,
        onPaired: (device) => paired.push(device),
        network: () => ({ ip: '127.0.0.1', dnsName: null }),
        computerName: 'studio',
    });
    cleanups.push(() => {
        pairing.stop();
        rmSync(dir, { recursive: true, force: true });
    });
    return { devices, paired, pairing };
}

function parse(link: string) {
    const url = new URL(link);
    return {
        endpoint: `${url.searchParams.get('u')}/pair`,
        code: url.searchParams.get('c')!,
        key: Buffer.from(url.searchParams.get('k')!, 'base64url'),
    };
}

const HELLO = { token: 'cd'.repeat(32), name: "Onur's iPhone", topic: 'com.example.voltran', environment: 'sandbox' };

function post(endpoint: string, code: string, key: Buffer, hello: unknown = HELLO): Promise<Response> {
    return fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            v: 1,
            code,
            box: seal(Buffer.from(JSON.stringify(hello)), key, 'voltran pair request').toString('base64'),
        }),
    });
}

describe('AppPairing', () => {
    it('pairs the phone that holds the key from the QR code, answers sealed, and closes', async () => {
        const { devices, paired, pairing } = setup();
        const { link } = await pairing.start();
        expect(link.startsWith('voltran://pair?u=http%3A%2F%2F127.0.0.1%3A')).toBe(true);
        const { endpoint, code, key } = parse(link);
        expect(key).toHaveLength(32);

        const response = await post(endpoint, code, key);
        expect(response.status).toBe(200);
        const reply = (await response.json()) as { box: string };
        expect(JSON.parse(open(Buffer.from(reply.box, 'base64'), key, 'voltran pair reply').toString())).toEqual({
            name: 'studio',
        });
        expect(paired).toHaveLength(1);
        expect(devices.list()[0]).toMatchObject({
            kind: 'app',
            name: "Onur's iPhone",
            apns: {
                token: HELLO.token,
                topic: HELLO.topic,
                environment: HELLO.environment,
                key: key.toString('base64'),
            },
        });
        expect(devices.views()[0]).not.toHaveProperty('apns');
        expect(pairing.view()).toBeNull();
        await expect(post(endpoint, code, key)).rejects.toThrow();
    });

    it('adds no phone for a wrong code, another key, or an address it cannot use', async () => {
        const { devices, pairing } = setup();
        const { endpoint, code, key } = parse((await pairing.start()).link);
        expect((await post(endpoint, 'x'.repeat(code.length), key)).status).toBe(403);
        expect((await post(endpoint, code, randomBytes(32))).status).toBe(400);
        expect((await post(endpoint, code, key, { ...HELLO, token: '../../3/device/x' })).status).toBe(400);
        expect((await fetch(endpoint)).status).toBe(404);
        expect(devices.list()).toHaveLength(0);
        expect(pairing.view()).not.toBeNull();
    });

    it('closes after ten refusals', async () => {
        const { pairing } = setup();
        const { endpoint, code, key } = parse((await pairing.start()).link);
        for (let attempt = 0; attempt < 10; attempt++) {
            expect((await post(endpoint, 'wrong', key)).status).toBe(403);
        }
        expect(pairing.view()).toBeNull();
        await expect(post(endpoint, code, key)).rejects.toThrow();
    });

    it('says so when the computer is on no network a phone can reach', async () => {
        const pairing = new AppPairing({
            devices: setup().devices,
            onPaired: () => undefined,
            network: () => null,
        });
        await expect(pairing.start()).rejects.toThrow('no Wi-Fi or Ethernet address');
    });
});
