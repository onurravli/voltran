import { createPublicKey, generateKeyPairSync, randomBytes, verify } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
    apnsPayload,
    open,
    providerToken,
    seal,
    sealKeyId,
    validCredentials,
    validTarget,
    type ApnsTarget,
} from './apns.ts';

const p8 = (curve = 'prime256v1'): string =>
    generateKeyPairSync('ec', { namedCurve: curve }).privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;

const target = (key = randomBytes(32)): ApnsTarget => ({
    token: 'ab'.repeat(32),
    topic: 'com.example.voltran',
    environment: 'sandbox',
    key: key.toString('base64'),
});

describe('seal', () => {
    it('opens only with the same key and for the same purpose', () => {
        const key = randomBytes(32);
        const box = seal(Buffer.from('hello'), key, 'voltran notification');
        expect(open(box, key, 'voltran notification').toString()).toBe('hello');
        expect(() => open(box, key, 'voltran pair reply')).toThrow();
        expect(() => open(box, randomBytes(32), 'voltran notification')).toThrow();
        box[box.length - 1] ^= 1;
        expect(() => open(box, key, 'voltran notification')).toThrow();
        expect(() => open(Buffer.alloc(8), key, 'voltran notification')).toThrow('too short');
    });
});

describe('apnsPayload', () => {
    it('shows Apple a placeholder and seals what the notification says', () => {
        const key = randomBytes(32);
        const message = { title: 'web · Claude wants to use Bash', body: 'Ship it', tag: 'attention' };
        const payload = apnsPayload(target(key), message) as { aps: Record<string, unknown>; k: string; e: string };
        expect(JSON.stringify(payload)).not.toContain('Bash');
        expect(payload.aps).toEqual({
            alert: { title: 'Voltran', body: 'Something needs you.' },
            sound: 'default',
            'mutable-content': 1,
        });
        expect(payload.k).toBe(sealKeyId(key));
        expect(JSON.parse(open(Buffer.from(payload.e, 'base64'), key, 'voltran notification').toString())).toEqual(
            message,
        );
    });
});

describe('APNs credentials', () => {
    it('takes a P-256 key with a key id and a team id, and nothing else', () => {
        const key = p8();
        expect(validCredentials({ keyId: 'ABCDE12345', teamId: 'TEAM123456', key })).toEqual({
            keyId: 'ABCDE12345',
            teamId: 'TEAM123456',
            key,
        });
        expect(validCredentials({ keyId: 'short', teamId: 'TEAM123456', key })).toBeNull();
        expect(validCredentials({ keyId: 'ABCDE12345', teamId: 'TEAM123456', key: 'not a key' })).toBeNull();
        expect(validCredentials({ keyId: 'ABCDE12345', teamId: 'TEAM123456', key: p8('secp384r1') })).toBeNull();
        expect(validCredentials(null)).toBeNull();
    });

    it('signs a provider token Apple can check against the key', () => {
        const key = p8();
        const token = providerToken({ keyId: 'ABCDE12345', teamId: 'TEAM123456', key }, 1_800_000_000);
        const [header, claims, signature] = token.split('.');
        expect(JSON.parse(Buffer.from(header, 'base64url').toString())).toEqual({ alg: 'ES256', kid: 'ABCDE12345' });
        expect(JSON.parse(Buffer.from(claims, 'base64url').toString())).toEqual({
            iss: 'TEAM123456',
            iat: 1_800_000_000,
        });
        expect(
            verify(
                'sha256',
                Buffer.from(`${header}.${claims}`),
                { key: createPublicKey(key), dsaEncoding: 'ieee-p1363' },
                Buffer.from(signature, 'base64url'),
            ),
        ).toBe(true);
    });

    it('takes only a device token that is safe in a request path', () => {
        expect(validTarget(target())).not.toBeNull();
        expect(validTarget({ ...target(), token: '../3/device/x' })).toBeNull();
        expect(validTarget({ ...target(), topic: 'bad topic\r\nx: y' })).toBeNull();
        expect(validTarget({ ...target(), environment: 'staging' })).toBeNull();
        expect(validTarget({ ...target(), key: 'c2hvcnQ=' })).toBeNull();
    });
});
