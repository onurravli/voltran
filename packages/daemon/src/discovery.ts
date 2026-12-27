import { type ChildProcess, spawn } from 'node:child_process';

// The Bonjour service a paired iOS app looks for on its network, so that it finds this computer
// after either of them moved to another network. The name says nothing about the computer or its
// user: the app tells a real Voltran from anything else by the sealed reply only its key opens.
export const SERVICE_TYPE = '_voltran._tcp';
export const SERVICE_NAME = 'Voltran';

export type Spawn = (command: string, args: string[]) => Pick<ChildProcess, 'kill' | 'on'>;

// The system's own tool registers the service and holds it for as long as it runs, so the script
// ends it when the daemon is told to stop and also when the daemon is gone without a word.
const SCRIPT =
    '"$@" >/dev/null 2>&1 & child=$!; trap \'kill $child 2>/dev/null; exit 0\' TERM INT HUP; ' +
    'while kill -0 "$PPID" 2>/dev/null && kill -0 $child 2>/dev/null; do sleep 5 & wait $!; done; ' +
    'kill $child 2>/dev/null';

export function advertiseCommand(platform: NodeJS.Platform, port: number): string[] | null {
    if (platform === 'darwin') {
        return ['dns-sd', '-R', SERVICE_NAME, SERVICE_TYPE, 'local', String(port)];
    }
    if (platform === 'linux') {
        return ['avahi-publish-service', SERVICE_NAME, SERVICE_TYPE, String(port)];
    }
    return null;
}

export class Advertiser {
    private readonly spawn: Spawn;
    private readonly platform: NodeJS.Platform;
    private child: Pick<ChildProcess, 'kill' | 'on'> | null = null;
    private port: number | null = null;

    constructor(options: { spawn?: Spawn; platform?: NodeJS.Platform } = {}) {
        this.spawn = options.spawn ?? ((command, args) => spawn(command, args, { stdio: 'ignore' }));
        this.platform = options.platform ?? process.platform;
    }

    advertised(): number | null {
        return this.port;
    }

    start(port: number): void {
        if (this.port === port) {
            return;
        }
        this.stop();
        const command = advertiseCommand(this.platform, port);
        if (!command) {
            return;
        }
        const child = this.spawn('/bin/sh', ['-c', SCRIPT, 'sh', ...command]);
        const gone = (): void => {
            if (this.child === child) {
                this.child = null;
                this.port = null;
            }
        };
        child.on('error', gone);
        child.on('exit', gone);
        this.child = child;
        this.port = port;
    }

    stop(): void {
        const child = this.child;
        this.child = null;
        this.port = null;
        child?.kill('SIGTERM');
    }
}
