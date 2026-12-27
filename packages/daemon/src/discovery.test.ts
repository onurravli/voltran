import { describe, expect, it } from 'vitest';
import { Advertiser, advertiseCommand } from './discovery.ts';

function fake() {
    const runs: { args: string[]; killed: boolean; exit: () => void }[] = [];
    const advertiser = new Advertiser({
        platform: 'darwin',
        spawn: (_command, args) => {
            const handlers: Record<string, () => void> = {};
            const run = { args, killed: false, exit: () => handlers.exit?.() };
            runs.push(run);
            return {
                kill: () => {
                    run.killed = true;
                    return true;
                },
                on(event: string, handler: () => void) {
                    handlers[event] = handler;
                    return this;
                },
            } as never;
        },
    });
    return { advertiser, runs };
}

describe('Advertiser', () => {
    it("registers the service with the system's own tool, and names neither the computer nor its user", () => {
        expect(advertiseCommand('darwin', 5123)).toEqual(['dns-sd', '-R', 'Voltran', '_voltran._tcp', 'local', '5123']);
        expect(advertiseCommand('linux', 5123)).toEqual(['avahi-publish-service', 'Voltran', '_voltran._tcp', '5123']);
        expect(advertiseCommand('win32', 5123)).toBeNull();
    });

    it('announces one port at a time and stops when told to', () => {
        const { advertiser, runs } = fake();
        advertiser.start(5123);
        advertiser.start(5123);
        expect(runs).toHaveLength(1);
        expect(runs[0].args.slice(-6)).toEqual(['dns-sd', '-R', 'Voltran', '_voltran._tcp', 'local', '5123']);
        advertiser.start(6000);
        expect(runs[0].killed).toBe(true);
        expect(advertiser.advertised()).toBe(6000);
        advertiser.stop();
        expect(runs[1].killed).toBe(true);
        expect(advertiser.advertised()).toBeNull();
    });

    it('announces again after the tool went away, and does nothing where there is none', () => {
        const { advertiser, runs } = fake();
        advertiser.start(5123);
        runs[0].exit();
        expect(advertiser.advertised()).toBeNull();
        advertiser.start(5123);
        expect(runs).toHaveLength(2);

        const none = new Advertiser({
            platform: 'win32',
            spawn: () => {
                throw new Error('never');
            },
        });
        none.start(5123);
        expect(none.advertised()).toBeNull();
    });
});
