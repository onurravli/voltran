import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { open, seal, sealKeyId } from './apns.ts';
import type { Advertiser } from './discovery.ts';
import { lanNetwork, type PairingNetwork } from './pairing.ts';
import type { PushDevice, PushDevices } from './push.ts';

export interface AnswerDoorOptions {
    devices: PushDevices;
    // Throws with a reason the phone may show when the prompt is gone or the option is not one of its own.
    answer: (promptId: string, chosen: string | string[], device: PushDevice) => void;
    // What a phone may read (push.remoteView): null while that is off, and a thrown reason goes to the phone.
    view?: (request: Record<string, unknown>, device: PushDevice) => unknown;
    // Stay open with no prompt waiting, so that a phone can read at any time.
    keepOpen?: () => boolean;
    // Remembers the port, because a phone learns the address from a notification and uses it later.
    portFile?: string;
    // Announces the listener on the network while it is kept open, so a phone can find it by itself.
    advertiser?: Pick<Advertiser, 'start' | 'stop'>;
    network?: () => PairingNetwork | null;
}

const MAX_FAILURES = 20;
const BODY_LIMIT = 2048;
const LINGER_MS = 2000;

function plain(res: ServerResponse, status: number, body: Record<string, unknown>): void {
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

function sealedAnswer(box: unknown, key: Buffer): { id: string; option: string | string[] } | null {
    try {
        const sealed = Buffer.from(typeof box === 'string' ? box : '', 'base64');
        const { id, option } = JSON.parse(open(sealed, key, 'voltran answer request').toString('utf8')) as {
            id?: unknown;
            option?: unknown;
        };
        const several =
            Array.isArray(option) && option.length <= 32 && option.every((each) => typeof each === 'string');
        return typeof id === 'string' && (typeof option === 'string' || several)
            ? { id, option: option as string | string[] }
            : null;
    } catch {
        return null;
    }
}

function sealedRequest(box: unknown, key: Buffer): Record<string, unknown> | null {
    try {
        const sealed = Buffer.from(typeof box === 'string' ? box : '', 'base64');
        const request: unknown = JSON.parse(open(sealed, key, 'voltran view request').toString('utf8'));
        return request && typeof request === 'object' && !Array.isArray(request)
            ? (request as Record<string, unknown>)
            : null;
    } catch {
        return null;
    }
}

// Where a paired iOS app reaches this computer on the LAN: `/answer` for its answer to a prompt, open
// only while a prompt waits, and `/view` for reading while push.remoteView keeps it open. Every
// request and reply is sealed with the key that phone got when it paired. An answer names a prompt by
// the single-use id its sealed notification carried, so it cannot be forged or replayed; a replayed
// read only returns a reply its sender cannot open.
export class AnswerDoor {
    private readonly options: AnswerDoorOptions;
    private server: Server | null = null;
    private opening: Promise<string | null> | null = null;
    private address: string | null = null;
    private failures = 0;
    private ip: string | null = null;
    private port: number | null = null;

    constructor(options: AnswerDoorOptions) {
        this.options = options;
    }

    url(): string | null {
        return this.address;
    }

    open(): Promise<string | null> {
        if (this.address && this.ip === (this.options.network ?? lanNetwork)()?.ip) {
            this.announce();
            return Promise.resolve(this.address);
        }
        // The computer moved to another network: the old address leads nowhere.
        this.close();
        this.opening ??= this.listen().finally(() => {
            this.opening = null;
        });
        return this.opening;
    }

    private async listen(): Promise<string | null> {
        const network = (this.options.network ?? lanNetwork)();
        if (!network) {
            return null;
        }
        let server = createServer();
        const listen = (port: number): Promise<void> =>
            new Promise<void>((resolveListen, reject) => {
                server.once('error', reject);
                server.listen(port, network.ip, () => resolveListen());
            });
        try {
            await listen(this.savedPort());
        } catch {
            server = createServer();
            try {
                await listen(0);
            } catch {
                return null;
            }
        }
        const bound = server.address();
        const port = typeof bound === 'object' && bound ? bound.port : 0;
        this.savePort(port);
        this.ip = network.ip;
        const host = `${network.ip}:${port}`;
        server.on('request', (req, res) => {
            this.handle(req, res, host).catch(() => plain(res, 500, { error: 'failed' }));
        });
        this.server = server;
        this.address = `http://${host}`;
        this.port = port;
        this.failures = 0;
        this.announce();
        return this.address;
    }

    // A listener that is open only for one prompt is not announced: its notification names it.
    private announce(): void {
        if (this.port !== null && this.options.keepOpen?.()) {
            this.options.advertiser?.start(this.port);
        } else {
            this.options.advertiser?.stop();
        }
    }

    private savedPort(): number {
        try {
            const port: unknown = this.options.portFile ? JSON.parse(readFileSync(this.options.portFile, 'utf8')) : 0;
            return typeof port === 'number' && Number.isInteger(port) && port > 1023 && port < 65536 ? port : 0;
        } catch {
            return 0;
        }
    }

    private savePort(port: number): void {
        if (this.options.portFile && port !== this.savedPort()) {
            try {
                writeFileSync(this.options.portFile, JSON.stringify(port), { mode: 0o600 });
                chmodSync(this.options.portFile, 0o600);
            } catch {
                // The next start listens on another port, and the next notification tells the phone.
            }
        }
    }

    private refuse(res: ServerResponse): void {
        this.failures++;
        plain(res, 403, { error: 'refused' });
        if (this.failures >= MAX_FAILURES) {
            this.failures = 0;
            if (!this.options.keepOpen?.()) {
                this.close();
            }
        }
    }

    private async handle(req: IncomingMessage, res: ServerResponse, host: string): Promise<void> {
        const route = req.url === '/answer' || req.url === '/view' ? req.url : null;
        if (req.headers.host !== host || req.method !== 'POST' || !route) {
            plain(res, 404, { error: 'not found' });
            return;
        }
        const raw = await body(req);
        let request: { k?: unknown; box?: unknown } = {};
        try {
            request = raw ? (JSON.parse(raw.toString('utf8')) as typeof request) : {};
        } catch {
            request = {};
        }
        const device = this.options.devices
            .list()
            .find((each) => each.apns && sealKeyId(Buffer.from(each.apns.key, 'base64')) === request.k);
        if (!device?.apns) {
            this.refuse(res);
            return;
        }
        const key = Buffer.from(device.apns.key, 'base64');
        const failed = (error: unknown): { ok: false; error: string } => ({
            ok: false,
            error: error instanceof Error ? error.message.slice(0, 160) : 'refused',
        });
        if (route === '/view') {
            const asked = sealedRequest(request.box, key);
            let reply: unknown = null;
            try {
                const seen = asked ? this.options.view?.(asked, device) : null;
                reply = seen === null || seen === undefined ? null : { ok: true, view: seen };
            } catch (error) {
                reply = failed(error);
            }
            if (reply === null) {
                this.refuse(res);
                return;
            }
            plain(res, 200, {
                box: seal(Buffer.from(JSON.stringify(reply)), key, 'voltran view reply').toString('base64'),
            });
            return;
        }
        const answer = sealedAnswer(request.box, key);
        if (!answer) {
            this.refuse(res);
            return;
        }
        let reply: { ok: boolean; error?: string };
        try {
            this.options.answer(answer.id, answer.option, device);
            reply = { ok: true };
        } catch (error) {
            reply = failed(error);
        }
        plain(res, 200, {
            box: seal(Buffer.from(JSON.stringify(reply)), key, 'voltran answer reply').toString('base64'),
        });
    }

    close(): void {
        const server = this.server;
        this.server = null;
        this.address = null;
        this.ip = null;
        this.port = null;
        this.options.advertiser?.stop();
        if (server) {
            // The last answer closes the door from inside its own request, which still owes a reply.
            server.close();
            server.closeIdleConnections();
            setTimeout(() => server.closeAllConnections(), LINGER_MS).unref();
        }
    }
}
