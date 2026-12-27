import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { hostname } from 'node:os';
import type { AppPairingView } from '@voltran/shared';
import { open, seal, SEAL_KEY_BYTES, validTarget } from './apns.ts';
import { lanNetwork, type PairingNetwork } from './pairing.ts';
import type { PushDevice, PushDevices } from './push.ts';
import { oneLine } from './status.ts';

export interface AppPairingOptions {
    devices: PushDevices;
    onPaired: (device: PushDevice) => void;
    network?: () => PairingNetwork | null;
    windowMs?: number;
    computerName?: string;
}

interface Active {
    server: Server;
    view: AppPairingView;
    timer: ReturnType<typeof setTimeout>;
    failures: number;
    used: boolean;
}

const WINDOW_MS = 10 * 60_000;
const MAX_FAILURES = 10;
const BODY_LIMIT = 4096;

function answer(res: ServerResponse, status: number, body: Record<string, unknown>): void {
    res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', Connection: 'close' });
    res.end(JSON.stringify(body));
}

function body(req: IncomingMessage): Promise<Buffer | null> {
    return new Promise((resolveBody) => {
        const chunks: Buffer[] = [];
        let size = 0;
        req.on('data', (chunk: Buffer) => {
            size += chunk.length;
            if (size > BODY_LIMIT) {
                resolveBody(null);
                req.destroy();
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => resolveBody(Buffer.concat(chunks)));
        req.on('error', () => resolveBody(null));
    });
}

// The door for the optional iOS app, open on the LAN for minutes. The QR code hands the phone a
// key no network carries; the phone's device token comes back sealed with it, so plain HTTP shows
// an eavesdropper nothing and a request without the key adds no phone. It takes one phone and closes.
export class AppPairing {
    private readonly options: AppPairingOptions;
    private active: Active | null = null;

    constructor(options: AppPairingOptions) {
        this.options = options;
    }

    view(): AppPairingView | null {
        return this.active?.view ?? null;
    }

    async start(): Promise<AppPairingView> {
        this.stop();
        const network = (this.options.network ?? lanNetwork)();
        if (!network) {
            throw new Error(
                'This computer has no Wi-Fi or Ethernet address on a private network. Connect it to the same network as your phone.',
            );
        }
        const key = randomBytes(SEAL_KEY_BYTES);
        const code = randomBytes(12).toString('base64url');
        const server = createServer();
        await new Promise<void>((resolveListen, reject) => {
            server.once('error', reject);
            server.listen(0, network.ip, () => resolveListen());
        });
        const address = server.address();
        const port = typeof address === 'object' && address ? address.port : 0;
        const host = `${network.ip}:${port}`;
        const expiresAt = Date.now() + (this.options.windowMs ?? WINDOW_MS);
        const active: Active = {
            server,
            view: {
                expiresAt,
                link: `voltran://pair?u=${encodeURIComponent(`http://${host}`)}&c=${code}&k=${key.toString('base64url')}`,
            },
            timer: setTimeout(() => this.stop(), expiresAt - Date.now()),
            failures: 0,
            used: false,
        };
        this.active = active;
        server.on('request', (req, res) => {
            this.handle(active, req, res, host, code, key).catch(() => answer(res, 500, { error: 'pairing failed' }));
        });
        return active.view;
    }

    private async handle(
        active: Active,
        req: IncomingMessage,
        res: ServerResponse,
        host: string,
        code: string,
        key: Buffer,
    ): Promise<void> {
        if (this.active !== active || active.used) {
            answer(res, 410, { error: 'this pairing is over' });
            return;
        }
        if (req.headers.host !== host || req.method !== 'POST' || req.url !== '/pair') {
            answer(res, 404, { error: 'not found' });
            return;
        }
        const raw = await body(req);
        let request: { code?: unknown; box?: unknown } = {};
        try {
            request = raw ? (JSON.parse(raw.toString('utf8')) as typeof request) : {};
        } catch {
            request = {};
        }
        const given = Buffer.from(typeof request.code === 'string' ? request.code : '');
        const refuse = (status: number, error: string): void => {
            active.failures++;
            answer(res, status, { error });
            if (active.failures >= MAX_FAILURES) {
                this.stop();
            }
        };
        if (given.length !== code.length || !timingSafeEqual(given, Buffer.from(code))) {
            refuse(403, 'wrong pairing code');
            return;
        }
        let hello: { token?: unknown; name?: unknown; topic?: unknown; environment?: unknown };
        try {
            const box = Buffer.from(typeof request.box === 'string' ? request.box : '', 'base64');
            hello = JSON.parse(open(box, key, 'voltran pair request').toString('utf8')) as typeof hello;
        } catch {
            refuse(400, 'the request was not sealed with the key of this pairing');
            return;
        }
        const target = validTarget({ ...hello, key: key.toString('base64') });
        if (!target) {
            refuse(400, 'the phone sent no usable address');
            return;
        }
        if (this.active !== active || active.used) {
            answer(res, 410, { error: 'this pairing is over' });
            return;
        }
        active.used = true;
        const device = this.options.devices.add(target, oneLine(hello.name, 40) ?? 'iPhone');
        const name = oneLine(this.options.computerName ?? hostname().replace(/\.local$/, ''), 60) ?? 'Computer';
        const reply = seal(Buffer.from(JSON.stringify({ name })), key, 'voltran pair reply');
        res.once('finish', () => this.stop());
        answer(res, 200, { box: reply.toString('base64') });
        this.options.onPaired(device);
    }

    stop(): void {
        const active = this.active;
        if (!active) {
            return;
        }
        this.active = null;
        clearTimeout(active.timer);
        active.server.close();
        active.server.closeAllConnections();
    }
}
