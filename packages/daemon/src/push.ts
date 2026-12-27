import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AttentionStatus, PushDeviceView, Settings } from '@voltran/shared';
import {
    sendApns,
    validCredentials,
    validTarget,
    type ApnsCredentials,
    type ApnsPrompt,
    type ApnsSender,
    type ApnsTarget,
} from './apns.ts';
import { replaceFile } from './files.ts';
import { oneLine, withoutControls, type WaitReason } from './status.ts';
import {
    TLS_INSPECTION,
    generateVapidKeys,
    isCertificateError,
    sendPush,
    validSubscription,
    type PushSender,
    type PushSubscription,
    type VapidKeys,
} from './webpush.ts';

// A phone is reached through its browser's push service (`subscription`) or, with the optional iOS
// app, through Apple's (`apns`).
export type PushDevice = PushDeviceView &
    ({ subscription: PushSubscription; apns?: undefined } | { apns: ApnsTarget; subscription?: undefined });

const sameAddress = (a: PushDevice, b: PushDevice): boolean =>
    a.apns && b.apns ? a.apns.token === b.apns.token : a.subscription?.endpoint === b.subscription?.endpoint;

export interface PushAttention {
    paneId: string;
    status: AttentionStatus;
    projectName: string;
    agent: string;
    sessionTitle: string;
    waitsFor?: WaitReason;
    body: string;
}

export interface PushMessage {
    title: string;
    body: string;
    tag: string;
}

type PushSettings = Settings['push'];

const MIN_GAP_MS = 60_000;
const MAX_LINES = 4;
const MAX_LINE = 140;
const MAX_ERROR = 120;
export const NO_APNS_KEY = 'No APNs key yet. Run `voltran notify apns <AuthKey.p8> --team <team id>`.';

export class PushDevices {
    private readonly dir: string;
    private devices: PushDevice[] = [];
    private keys: VapidKeys | null = null;
    private credentials: ApnsCredentials | null | undefined;

    constructor(dir: string) {
        this.dir = dir;
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        chmodSync(dir, 0o700);
        this.devices = this.read();
    }

    private get devicesFile(): string {
        return join(this.dir, 'devices.json');
    }

    private read(): PushDevice[] {
        try {
            const raw = JSON.parse(readFileSync(this.devicesFile, 'utf8')) as unknown;
            if (!Array.isArray(raw)) {
                return [];
            }
            return raw.flatMap((value: unknown) => {
                if (!value || typeof value !== 'object') {
                    return [];
                }
                const entry = value as { [key in keyof PushDevice]?: unknown };
                const subscription = validSubscription(entry.subscription);
                const apns = subscription ? null : validTarget(entry.apns);
                return (subscription || apns) &&
                    typeof entry.id === 'string' &&
                    typeof entry.name === 'string' &&
                    typeof entry.pairedAt === 'number'
                    ? [
                          {
                              id: entry.id,
                              name: entry.name,
                              pairedAt: entry.pairedAt,
                              lastSentAt: typeof entry.lastSentAt === 'number' ? entry.lastSentAt : null,
                              lastError: typeof entry.lastError === 'string' ? entry.lastError : null,
                              ...(subscription
                                  ? { kind: 'web' as const, subscription }
                                  : { kind: 'app' as const, apns: apns! }),
                          },
                      ]
                    : [];
            });
        } catch {
            return [];
        }
    }

    private save(): void {
        replaceFile(this.dir, 'devices.json', `${JSON.stringify(this.devices, null, 4)}\n`, 0o600);
    }

    vapid(): VapidKeys {
        if (this.keys) {
            return this.keys;
        }
        const file = join(this.dir, 'vapid.json');
        if (existsSync(file)) {
            try {
                const keys = JSON.parse(readFileSync(file, 'utf8')) as VapidKeys;
                if (typeof keys.publicKey === 'string' && typeof keys.privateKey === 'string') {
                    chmodSync(file, 0o600);
                    this.keys = keys;
                    return keys;
                }
            } catch {
                // replaced below
            }
        }
        this.keys = generateVapidKeys();
        replaceFile(this.dir, 'vapid.json', JSON.stringify(this.keys), 0o600);
        // A push service refuses every message signed with another key than the one a phone subscribed with.
        if (this.devices.length > 0) {
            this.devices = [];
            this.save();
        }
        return this.keys;
    }

    list(): PushDevice[] {
        return this.devices;
    }

    views(): PushDeviceView[] {
        return this.devices.map(({ subscription: _subscription, apns: _apns, ...view }) => view);
    }

    add(address: PushSubscription | ApnsTarget, name: string, now = Date.now()): PushDevice {
        const device: PushDevice = {
            id: randomUUID(),
            name,
            pairedAt: now,
            lastSentAt: null,
            lastError: null,
            ...('token' in address
                ? { kind: 'app' as const, apns: address }
                : { kind: 'web' as const, subscription: address }),
        };
        this.devices = [...this.devices.filter((existing) => !sameAddress(existing, device)), device];
        this.save();
        return device;
    }

    // The key that signs for the iOS app: the user's own, from their Apple developer account.
    apns(): ApnsCredentials | null {
        if (this.credentials === undefined) {
            const file = join(this.dir, 'apns.json');
            try {
                this.credentials = validCredentials(JSON.parse(readFileSync(file, 'utf8')));
                chmodSync(file, 0o600);
            } catch {
                this.credentials = null;
            }
        }
        return this.credentials;
    }

    setApns(credentials: ApnsCredentials): void {
        replaceFile(this.dir, 'apns.json', `${JSON.stringify(credentials, null, 4)}\n`, 0o600);
        this.credentials = credentials;
    }

    moved(id: string, environment: ApnsTarget['environment']): void {
        const device = this.devices.find((entry) => entry.id === id);
        if (device?.apns && device.apns.environment !== environment) {
            device.apns = { ...device.apns, environment };
            this.save();
        }
    }

    remove(id: string): boolean {
        const before = this.devices.length;
        this.devices = this.devices.filter((device) => device.id !== id);
        if (this.devices.length === before) {
            return false;
        }
        this.save();
        return true;
    }

    record(id: string, change: Pick<PushDevice, 'lastSentAt' | 'lastError'>): void {
        const device = this.devices.find((entry) => entry.id === id);
        if (device) {
            Object.assign(device, change);
            this.save();
        }
    }
}

const counted = (count: number, one: string, many: string): string =>
    count === 1 ? one : many.replace('#', String(count));

function happened(item: PushAttention): string {
    const agent = oneLine(item.agent, 40) ?? 'An agent';
    if (item.status === 'done') {
        return `${agent} finished`;
    }
    if (item.status === 'exited') {
        return `${agent} exited`;
    }
    switch (item.waitsFor?.kind) {
        case 'question':
            return `${agent} has a question`;
        case 'plan':
            return `${agent} has a plan for you`;
        case 'permission':
            return item.waitsFor.tool ? `${agent} wants to use ${item.waitsFor.tool}` : `${agent} asks for permission`;
        default:
            return `${agent} needs you`;
    }
}

function contextLine(item: PushAttention, withProject: boolean, content: PushSettings['content']): string {
    const project = withProject ? oneLine(item.projectName, 60) : null;
    const session = oneLine(item.sessionTitle, MAX_LINE);
    const words = content === 'full' ? oneLine(item.body, MAX_LINE) : null;
    return oneLine([project, happened(item), session, words].filter(Boolean).join(' · '), MAX_LINE * 2) ?? '';
}

// What leaves the computer depends on push.content: "minimal" names no project, session, pane or
// command, and "context" adds names and what kind of answer a pane waits for, never the agent's words.
export function pushMessage(items: PushAttention[], content: PushSettings['content']): PushMessage {
    if (content === 'minimal') {
        const count = (status: AttentionStatus): number => items.filter((item) => item.status === status).length;
        const parts = [
            count('needs-input')
                ? counted(count('needs-input'), 'A pane needs your input', '# panes need your input')
                : '',
            count('done') ? counted(count('done'), 'An agent finished', '# agents finished') : '',
            count('exited') ? counted(count('exited'), 'A pane exited', '# panes exited') : '',
        ].filter(Boolean);
        return { title: 'Voltran', body: parts.join(' · '), tag: 'attention' };
    }
    if (items.length === 1) {
        const [item] = items;
        const project = oneLine(item.projectName, 60);
        const body = [oneLine(item.sessionTitle, MAX_LINE), content === 'full' ? oneLine(item.body, MAX_LINE) : null];
        return {
            title: project ? `${project} · ${happened(item)}` : happened(item),
            body: body.filter(Boolean).join('\n'),
            tag: 'attention',
        };
    }
    const waiting = items.filter((item) => item.status === 'needs-input').length;
    const projects = new Set(items.map((item) => item.projectName));
    const lines = items.slice(0, MAX_LINES).map((item) => contextLine(item, projects.size > 1, content));
    if (items.length > MAX_LINES) {
        lines.push(`and ${items.length - MAX_LINES} more`);
    }
    const scope = projects.size === 1 ? oneLine(items[0].projectName, 60) : null;
    const headline = waiting ? counted(waiting, '1 agent needs you', '# agents need you') : `${items.length} updates`;
    return { title: scope ? `${scope} · ${headline}` : headline, body: lines.join('\n'), tag: 'attention' };
}

// A message the user wrote (`voltran notify send`): one line of title, at most four of text.
export function customMessage(title: unknown, body: unknown): Omit<PushMessage, 'tag'> | null {
    const lines = (typeof body === 'string' ? body.split('\n') : [])
        .map((line) => oneLine(line, MAX_LINE))
        .filter((line) => line !== null);
    if (lines.length === 0) {
        return null;
    }
    return { title: oneLine(title, 60) ?? 'Voltran', body: lines.slice(0, MAX_LINES).join('\n') };
}

export interface PushNotifierOptions {
    devices: PushDevices;
    settings: () => PushSettings;
    pending: (paneId: string, status: AttentionStatus) => boolean;
    onChange: () => void;
    send?: PushSender;
    sendApp?: ApnsSender;
    // The prompt a pane waits with, if a paired iOS app may answer it.
    prompt?: (paneId: string) => Promise<ApnsPrompt | null>;
    // The LAN address an iOS app reads from, while push.remoteView is on.
    door?: () => Promise<string | null>;
    now?: () => number;
}

interface Waiting extends PushAttention {
    at: number;
}

export class PushNotifier {
    private readonly options: PushNotifierOptions;
    private readonly send: PushSender;
    private readonly sendApp: ApnsSender;
    private readonly now: () => number;
    private waiting = new Map<string, Waiting>();
    private timer: ReturnType<typeof setTimeout> | null = null;
    private timerAt = 0;
    private lastInputAt = 0;
    private lastPushAt = -Infinity;

    constructor(options: PushNotifierOptions) {
        this.options = options;
        this.send = options.send ?? sendPush;
        this.sendApp = options.sendApp ?? sendApns;
        this.now = options.now ?? Date.now;
    }

    attention(item: PushAttention): void {
        const settings = this.options.settings();
        if (!settings.enabled || !settings.events.includes(item.status) || this.options.devices.list().length === 0) {
            return;
        }
        this.waiting.set(item.paneId, { ...item, at: this.now() });
        this.schedule(settings.delaySeconds * 1000);
    }

    userInput(): void {
        this.lastInputAt = this.now();
    }

    private schedule(delayMs: number): void {
        const at = this.now() + Math.max(0, delayMs);
        if (this.timer && this.timerAt <= at) {
            return;
        }
        if (this.timer) {
            clearTimeout(this.timer);
        }
        this.timerAt = at;
        this.timer = setTimeout(() => {
            this.timer = null;
            this.flush().catch((error: unknown) =>
                console.error('[voltran] could not send a push notification:', error),
            );
        }, at - this.now());
    }

    async flush(): Promise<void> {
        const settings = this.options.settings();
        const now = this.now();
        const delayMs = settings.delaySeconds * 1000;
        for (const item of this.waiting.values()) {
            const wanted = settings.enabled && settings.events.includes(item.status);
            if (!wanted || item.at <= this.lastInputAt || !this.options.pending(item.paneId, item.status)) {
                this.waiting.delete(item.paneId);
            }
        }
        const due = [...this.waiting.values()].filter((item) => item.at + delayMs <= now);
        const send = due.length > 0 && this.lastPushAt + MIN_GAP_MS <= now;
        if (send) {
            due.forEach((item) => this.waiting.delete(item.paneId));
            this.lastPushAt = now;
        }
        if (this.waiting.size > 0) {
            const next = Math.min(...[...this.waiting.values()].map((item) => item.at + delayMs));
            this.schedule(Math.max(next, this.lastPushAt + MIN_GAP_MS) - now);
        }
        if (send) {
            // A pane that waits with a prompt gets a notification of its own, which carries the
            // prompt; one message about several panes could offer the answers of none.
            const asks = settings.iosApp && settings.remoteAnswers;
            const rest: PushAttention[] = [];
            for (const item of due) {
                const prompt = asks ? await this.options.prompt?.(item.paneId).catch(() => null) : null;
                if (prompt) {
                    await this.deliver(this.options.devices.list(), pushMessage([item], settings.content), prompt);
                } else {
                    rest.push(item);
                }
            }
            if (rest.length > 0) {
                await this.deliver(this.options.devices.list(), pushMessage(rest, settings.content));
            }
        }
    }

    test(deviceId?: string, body = 'This is how Voltran tells you an agent needs you.'): Promise<void> {
        const devices = this.options.devices
            .list()
            .filter((device) => deviceId === undefined || device.id === deviceId);
        return this.deliver(devices, { title: 'Voltran', body, tag: 'test' });
    }

    custom(message: Omit<PushMessage, 'tag'>): Promise<void> {
        return this.deliver(this.options.devices.list(), { ...message, tag: `message-${randomUUID()}` });
    }

    private async deliver(devices: PushDevice[], message: PushMessage, prompt?: ApnsPrompt): Promise<void> {
        try {
            const vapid = this.options.devices.vapid();
            const listed = this.options.devices.list();
            const app = this.options.settings().iosApp;
            await Promise.all(
                devices
                    .filter((device) => listed.includes(device) && (app || !device.apns))
                    .map(async (device) => {
                        let status: number;
                        let reason: string | null = null;
                        try {
                            if (device.apns) {
                                const credentials = this.options.devices.apns();
                                if (!credentials) {
                                    this.options.devices.record(device.id, {
                                        lastSentAt: device.lastSentAt,
                                        lastError: NO_APNS_KEY,
                                    });
                                    return;
                                }
                                const door = await this.options.door?.().catch(() => null);
                                const result = await this.sendApp(
                                    device.apns,
                                    { ...message, ...(prompt ? { prompt } : {}), ...(door ? { door } : {}) },
                                    credentials,
                                );
                                ({ status, reason } = result);
                                this.options.devices.moved(device.id, result.environment);
                            } else {
                                ({ status } = await this.send(device.subscription, message, vapid));
                            }
                        } catch (error) {
                            const cause = error instanceof Error ? error.cause : undefined;
                            if (isCertificateError((cause as NodeJS.ErrnoException | undefined)?.code)) {
                                this.options.devices.record(device.id, {
                                    lastSentAt: device.lastSentAt,
                                    lastError: TLS_INSPECTION,
                                });
                                return;
                            }
                            const reason = withoutControls(
                                error instanceof Error
                                    ? error.cause instanceof Error
                                        ? error.cause.message
                                        : error.message
                                    : String(error),
                            );
                            this.options.devices.record(device.id, {
                                lastSentAt: device.lastSentAt,
                                lastError: `Could not reach the push service: ${reason.slice(0, MAX_ERROR)}`,
                            });
                            return;
                        }
                        if (status === 404 || status === 410 || reason === 'BadDeviceToken') {
                            this.options.devices.remove(device.id);
                        } else if (status >= 200 && status < 300) {
                            this.options.devices.record(device.id, { lastSentAt: this.now(), lastError: null });
                        } else {
                            this.options.devices.record(device.id, {
                                lastSentAt: device.lastSentAt,
                                lastError: `The push service answered ${status}${reason ? ` (${reason})` : ''}`,
                            });
                        }
                    }),
            );
        } finally {
            this.options.onChange();
        }
    }

    close(): void {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        this.waiting.clear();
    }
}
