import {
    createCipheriv,
    createDecipheriv,
    createHash,
    createPrivateKey,
    randomBytes,
    sign,
    type KeyObject,
} from 'node:crypto';
import { connect } from 'node:http2';
import type { PushResult } from './webpush.ts';

// The optional iOS app (the voltran-ios repository) gets its notifications from Apple's push service
// directly, signed with the APNs key of whoever built the app. Apple can read an APNs payload, so
// the text travels sealed with a key only this daemon and that phone hold, next to a placeholder.

export type SealPurpose =
    | 'voltran pair request'
    | 'voltran pair reply'
    | 'voltran notification'
    | 'voltran answer request'
    | 'voltran answer reply'
    | 'voltran view request'
    | 'voltran view reply';

export type ApnsEnvironment = 'sandbox' | 'production';

export interface ApnsCredentials {
    keyId: string;
    teamId: string;
    key: string;
}

export interface ApnsTarget {
    token: string;
    topic: string;
    environment: ApnsEnvironment;
    key: string;
}

// A prompt the phone may answer: where to send the answer, and the options it may send.
export interface ApnsPrompt {
    id: string;
    url: string;
    kind: 'permission' | 'question' | 'plan';
    detail: string;
    options: { id: string; label: string; unlock: boolean }[];
    questions?: { text: string; multi: boolean; options: { id: string; label: string }[] }[];
}

export interface ApnsMessage {
    title: string;
    body: string;
    tag: string;
    prompt?: ApnsPrompt;
    // Where the phone reaches this computer on the LAN, for answers and for reading (push.remoteView).
    door?: string;
}

export interface ApnsResult extends PushResult {
    reason: string | null;
    environment: ApnsEnvironment;
}

export type ApnsSender = (
    target: ApnsTarget,
    message: ApnsMessage,
    credentials: ApnsCredentials,
) => Promise<ApnsResult>;

const IV_BYTES = 12;
const TAG_BYTES = 16;
export const SEAL_KEY_BYTES = 32;
const SEND_TIMEOUT_MS = 10_000;
const TTL_SECONDS = 3600;
// Apple refuses a provider token older than an hour, and one replaced more often than every 20 minutes.
const TOKEN_LIFE_SECONDS = 40 * 60;
const HOSTS: Record<ApnsEnvironment, string> = {
    production: 'api.push.apple.com',
    sandbox: 'api.sandbox.push.apple.com',
};

// The layout CryptoKit calls "combined": nonce, ciphertext, tag.
export function seal(plain: Buffer, key: Buffer, purpose: SealPurpose): Buffer {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(purpose));
    return Buffer.concat([iv, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

export function open(box: Buffer, key: Buffer, purpose: SealPurpose): Buffer {
    if (box.length < IV_BYTES + TAG_BYTES) {
        throw new Error('sealed box is too short');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, box.subarray(0, IV_BYTES));
    decipher.setAAD(Buffer.from(purpose));
    decipher.setAuthTag(box.subarray(box.length - TAG_BYTES));
    return Buffer.concat([decipher.update(box.subarray(IV_BYTES, box.length - TAG_BYTES)), decipher.final()]);
}

export const sealKeyId = (key: Buffer): string => createHash('sha256').update(key).digest('hex').slice(0, 16);

function signingKey(pem: string): KeyObject | null {
    try {
        const key = createPrivateKey(pem);
        return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1' ? key : null;
    } catch {
        return null;
    }
}

const APPLE_ID = /^[A-Z0-9]{10}$/;

export function validCredentials(value: unknown): ApnsCredentials | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const { keyId, teamId, key } = value as Partial<ApnsCredentials>;
    return typeof keyId === 'string' &&
        APPLE_ID.test(keyId) &&
        typeof teamId === 'string' &&
        APPLE_ID.test(teamId) &&
        typeof key === 'string' &&
        signingKey(key)
        ? { keyId, teamId, key }
        : null;
}

export function validTarget(value: unknown): ApnsTarget | null {
    if (!value || typeof value !== 'object') {
        return null;
    }
    const { token, topic, environment, key } = value as Partial<ApnsTarget>;
    return typeof token === 'string' &&
        /^[0-9a-f]{64,200}$/.test(token) &&
        typeof topic === 'string' &&
        /^[A-Za-z0-9.-]{1,155}$/.test(topic) &&
        (environment === 'sandbox' || environment === 'production') &&
        typeof key === 'string' &&
        Buffer.from(key, 'base64').length === SEAL_KEY_BYTES
        ? { token, topic, environment, key }
        : null;
}

// An APNs payload holds 4 KB, and sealing and base64 add a third to what is inside.
const MAX_DETAIL_BYTES = 2000;

function clipBytes(text: string, max: number): string {
    if (Buffer.byteLength(text) <= max) {
        return text;
    }
    if (max <= 3) {
        return '';
    }
    let clipped = text;
    while (Buffer.byteLength(clipped) > max - 3) {
        clipped = clipped.slice(0, Math.floor(clipped.length * 0.9));
    }
    return `${clipped}…`;
}

const base64url = (value: Buffer | string): string => Buffer.from(value).toString('base64url');

export function providerToken(credentials: ApnsCredentials, nowSeconds: number): string {
    const key = signingKey(credentials.key);
    if (!key) {
        throw new Error('the APNs key is not a P-256 private key');
    }
    const unsigned = `${base64url(JSON.stringify({ alg: 'ES256', kid: credentials.keyId }))}.${base64url(
        JSON.stringify({ iss: credentials.teamId, iat: nowSeconds }),
    )}`;
    return `${unsigned}.${base64url(sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' }))}`;
}

const tokens = new Map<string, { token: string; at: number }>();

function cachedToken(credentials: ApnsCredentials, nowSeconds: number): string {
    const id = `${credentials.teamId}/${credentials.keyId}/${createHash('sha256').update(credentials.key).digest('hex')}`;
    const cached = tokens.get(id);
    if (cached && nowSeconds - cached.at < TOKEN_LIFE_SECONDS) {
        return cached.token;
    }
    const token = providerToken(credentials, nowSeconds);
    tokens.set(id, { token, at: nowSeconds });
    return token;
}

// Apple sees the placeholder and a sealed box; the app's notification extension shows what is inside.
export function apnsPayload(target: ApnsTarget, message: ApnsMessage): Record<string, unknown> {
    const key = Buffer.from(target.key, 'base64');
    if (message.prompt) {
        // The questions carry their own text, so the detail only repeats it.
        const room = MAX_DETAIL_BYTES - Buffer.byteLength(JSON.stringify(message.prompt.questions ?? []));
        const prompt = { ...message.prompt, detail: clipBytes(message.prompt.detail, Math.max(room, 0)) };
        message = { ...message, prompt: room >= 0 ? prompt : undefined };
    }
    return {
        aps: {
            alert: { title: 'Voltran', body: 'Something needs you.' },
            sound: 'default',
            'mutable-content': 1,
        },
        k: sealKeyId(key),
        e: seal(Buffer.from(JSON.stringify(message)), key, 'voltran notification').toString('base64'),
    };
}

function post(
    environment: ApnsEnvironment,
    target: ApnsTarget,
    body: string,
    token: string,
    nowSeconds: number,
    collapseId: string,
): Promise<{ status: number; reason: string | null }> {
    return new Promise((resolveSend, reject) => {
        const session = connect(`https://${HOSTS[environment]}`);
        const fail = (error: Error): void => {
            session.destroy();
            reject(new Error('fetch failed', { cause: error }));
        };
        session.on('error', fail);
        session.setTimeout(SEND_TIMEOUT_MS, () => fail(new Error('timed out')));
        const request = session.request({
            ':method': 'POST',
            ':path': `/3/device/${target.token}`,
            authorization: `bearer ${token}`,
            'apns-topic': target.topic,
            'apns-push-type': 'alert',
            'apns-priority': '10',
            'apns-expiration': String(nowSeconds + TTL_SECONDS),
            'apns-collapse-id': collapseId,
            'content-type': 'application/json',
        });
        let status = 0;
        let text = '';
        request.on('response', (headers) => {
            status = Number(headers[':status']);
        });
        request.setEncoding('utf8');
        request.on('data', (chunk: string) => {
            text += chunk;
        });
        request.on('error', fail);
        request.on('end', () => {
            session.close();
            let reason: string | null = null;
            try {
                const parsed = JSON.parse(text) as { reason?: unknown };
                reason = typeof parsed.reason === 'string' ? parsed.reason.slice(0, 60) : null;
            } catch {
                reason = null;
            }
            resolveSend({ status, reason });
        });
        request.end(body);
    });
}

// A token from a build Xcode installed belongs to the sandbox and one from TestFlight to production,
// and the app cannot always tell which it is, so a token the named service does not know is tried
// on the other.
export const sendApns: ApnsSender = async (target, message, credentials) => {
    const nowSeconds = Math.floor(Date.now() / 1000);
    const token = cachedToken(credentials, nowSeconds);
    const body = JSON.stringify(apnsPayload(target, message));
    const collapseId = createHash('sha256').update(message.tag).digest('hex').slice(0, 32);
    const first = await post(target.environment, target, body, token, nowSeconds, collapseId);
    if (first.status !== 400 || first.reason !== 'BadDeviceToken') {
        return { ...first, environment: target.environment };
    }
    const other: ApnsEnvironment = target.environment === 'sandbox' ? 'production' : 'sandbox';
    const second = await post(other, target, body, token, nowSeconds, collapseId);
    return second.status >= 200 && second.status < 300
        ? { ...second, environment: other }
        : { ...first, environment: target.environment };
};
