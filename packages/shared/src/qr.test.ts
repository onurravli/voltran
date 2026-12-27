import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { qrMatrix, qrTerminal } from './qr.ts';

const digest = (text: string): string =>
    createHash('sha256')
        .update(
            qrMatrix(text)
                .map((row) => row.map((dark) => (dark ? '1' : '0')).join(''))
                .join('\n'),
        )
        .digest('hex')
        .slice(0, 16);

describe('qrMatrix', () => {
    it('grows with the text and refuses what does not fit', () => {
        expect(qrMatrix('hi')).toHaveLength(21);
        expect(qrMatrix('x'.repeat(100))).toHaveLength(37);
        expect(qrMatrix('w'.repeat(271))).toHaveLength(57);
        expect(() => qrMatrix('q'.repeat(272))).toThrow('too long');
    });

    it('draws the three finder patterns', () => {
        const matrix = qrMatrix('voltran://pair?u=http%3A%2F%2F192.168.1.23%3A54321&c=Zk3Jq0aB7xYt');
        const size = matrix.length;
        for (const [x, y] of [
            [0, 0],
            [size - 7, 0],
            [0, size - 7],
        ]) {
            const rows = matrix.slice(y, y + 7).map((row) =>
                row
                    .slice(x, x + 7)
                    .map((dark) => (dark ? '#' : '.'))
                    .join(''),
            );
            expect(rows).toEqual(['#######', '#.....#', '#.###.#', '#.###.#', '#.###.#', '#.....#', '#######']);
        }
    });

    // macOS's own reader (CIDetector) read these back when the encoder was written; a change to the
    // encoder that alters them needs reading again.
    it('still makes the codes a camera was seen to read', () => {
        expect(digest('hi')).toBe('c479624d5b62be58');
        expect(digest('z'.repeat(200))).toBe('1c18194d7577293f');
    });

    it('prints two rows a line, dark on white', () => {
        const lines = qrTerminal('hi').split('\n');
        expect(lines).toHaveLength(13);
        expect(lines.every((line) => line.startsWith('\u001b[38;5;16;48;5;231m') && line.endsWith('\u001b[0m'))).toBe(
            true,
        );
    });
});
