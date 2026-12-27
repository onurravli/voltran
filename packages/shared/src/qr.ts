// A QR code for a short text such as a pairing link: byte mode, error correction level L, versions
// 1 to 10 (up to 271 bytes). `matrix[y][x]` is true for a dark module; the quiet zone is the caller's.

const TOTAL_CODEWORDS = [26, 44, 70, 100, 134, 172, 196, 242, 292, 346];
const EC_PER_BLOCK = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18];
const BLOCKS = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4];
const ALIGNMENT = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];

const dataCodewords = (version: number): number =>
    TOTAL_CODEWORDS[version - 1] - EC_PER_BLOCK[version - 1] * BLOCKS[version - 1];

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let power = 0, value = 1; power < 255; power++) {
    EXP[power] = EXP[power + 255] = value;
    LOG[value] = power;
    value = (value << 1) ^ (value & 0x80 ? 0x11d : 0);
}
const multiply = (a: number, b: number): number => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function errorCorrection(data: number[], degree: number): number[] {
    const divisor = new Array<number>(degree).fill(0);
    divisor[degree - 1] = 1;
    for (let power = 0, root = 1; power < degree; power++) {
        for (let index = 0; index < degree; index++) {
            divisor[index] = multiply(divisor[index], root) ^ (divisor[index + 1] ?? 0);
        }
        root = multiply(root, 2);
    }
    const remainder = new Array<number>(degree).fill(0);
    for (const byte of data) {
        const factor = byte ^ remainder.shift()!;
        remainder.push(0);
        divisor.forEach((coefficient, index) => {
            remainder[index] ^= multiply(coefficient, factor);
        });
    }
    return remainder;
}

function codewords(bytes: Uint8Array, version: number): number[] {
    const capacity = dataCodewords(version);
    const bits: number[] = [];
    const push = (value: number, length: number): void => {
        for (let bit = length - 1; bit >= 0; bit--) {
            bits.push((value >>> bit) & 1);
        }
    };
    push(0b0100, 4);
    push(bytes.length, version < 10 ? 8 : 16);
    bytes.forEach((byte) => push(byte, 8));
    push(0, Math.min(4, capacity * 8 - bits.length));
    push(0, (8 - (bits.length % 8)) % 8);
    const data: number[] = [];
    for (let index = 0; index < bits.length; index += 8) {
        data.push(bits.slice(index, index + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
    }
    for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) {
        data.push(pad);
    }

    const blocks = BLOCKS[version - 1];
    const short = Math.floor(capacity / blocks);
    const longBlocks = capacity % blocks;
    const parts: { data: number[]; ec: number[] }[] = [];
    for (let block = 0, offset = 0; block < blocks; block++) {
        const size = short + (block >= blocks - longBlocks ? 1 : 0);
        const part = data.slice(offset, offset + size);
        parts.push({ data: part, ec: errorCorrection(part, EC_PER_BLOCK[version - 1]) });
        offset += size;
    }
    const result: number[] = [];
    for (let index = 0; index <= short; index++) {
        parts.forEach((part) => {
            if (index < part.data.length) {
                result.push(part.data[index]);
            }
        });
    }
    for (let index = 0; index < EC_PER_BLOCK[version - 1]; index++) {
        parts.forEach((part) => result.push(part.ec[index]));
    }
    return result;
}

const MASKS: ((x: number, y: number) => boolean)[] = [
    (x, y) => (x + y) % 2 === 0,
    (_x, y) => y % 2 === 0,
    (x) => x % 3 === 0,
    (x, y) => (x + y) % 3 === 0,
    (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
    (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
    (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
    (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function bch(value: number, bits: number, generator: number): number {
    let remainder = value << bits;
    for (let bit = 31 - Math.clz32(remainder); bit >= bits; bit = 31 - Math.clz32(remainder)) {
        remainder ^= generator << (bit - bits);
    }
    return (value << bits) | remainder;
}

// Long runs of one colour and a lopsided balance are what scanners struggle with.
function penalty(modules: boolean[][]): number {
    const size = modules.length;
    let score = 0;
    let dark = 0;
    for (let a = 0; a < size; a++) {
        let rowRun = 1;
        let columnRun = 1;
        for (let b = 0; b < size; b++) {
            dark += modules[a][b] ? 1 : 0;
            if (b === 0) {
                continue;
            }
            rowRun = modules[a][b] === modules[a][b - 1] ? rowRun + 1 : 1;
            columnRun = modules[b][a] === modules[b - 1][a] ? columnRun + 1 : 1;
            score += (rowRun === 5 ? 3 : rowRun > 5 ? 1 : 0) + (columnRun === 5 ? 3 : columnRun > 5 ? 1 : 0);
        }
    }
    return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}

export function qrMatrix(text: string): boolean[][] {
    const bytes = new TextEncoder().encode(text);
    const version = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10].find(
        (candidate) => bytes.length <= dataCodewords(candidate) - (candidate < 10 ? 2 : 3),
    );
    if (!version) {
        throw new Error('the text is too long for a QR code');
    }
    const size = version * 4 + 17;
    const modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    const reserved = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    const set = (x: number, y: number, dark: boolean): void => {
        if (x >= 0 && x < size && y >= 0 && y < size) {
            modules[y][x] = dark;
            reserved[y][x] = true;
        }
    };

    for (let index = 0; index < size; index++) {
        set(6, index, index % 2 === 0);
        set(index, 6, index % 2 === 0);
    }
    for (const [centerX, centerY] of [
        [3, 3],
        [size - 4, 3],
        [3, size - 4],
    ]) {
        for (let dy = -4; dy <= 4; dy++) {
            for (let dx = -4; dx <= 4; dx++) {
                const distance = Math.max(Math.abs(dx), Math.abs(dy));
                set(centerX + dx, centerY + dy, distance !== 2 && distance !== 4);
            }
        }
    }
    const centers = ALIGNMENT[version - 1];
    centers.forEach((centerX, column) => {
        centers.forEach((centerY, row) => {
            const last = centers.length - 1;
            if ((column === 0 && row === 0) || (column === 0 && row === last) || (column === last && row === 0)) {
                return;
            }
            for (let dy = -2; dy <= 2; dy++) {
                for (let dx = -2; dx <= 2; dx++) {
                    set(centerX + dx, centerY + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
                }
            }
        });
    });
    const format = (mask: number, target: (x: number, y: number, dark: boolean) => void): void => {
        const bits = bch(0b01000 | mask, 10, 0x537) ^ 0x5412;
        const bit = (index: number): boolean => ((bits >>> index) & 1) === 1;
        for (let index = 0; index <= 5; index++) {
            target(8, index, bit(index));
        }
        target(8, 7, bit(6));
        target(8, 8, bit(7));
        target(7, 8, bit(8));
        for (let index = 9; index < 15; index++) {
            target(14 - index, 8, bit(index));
        }
        for (let index = 0; index < 8; index++) {
            target(size - 1 - index, 8, bit(index));
        }
        for (let index = 8; index < 15; index++) {
            target(8, size - 15 + index, bit(index));
        }
        target(8, size - 8, true);
    };
    format(0, set);
    if (version >= 7) {
        const bits = bch(version, 12, 0x1f25);
        for (let index = 0; index < 18; index++) {
            const dark = ((bits >>> index) & 1) === 1;
            set(size - 11 + (index % 3), Math.floor(index / 3), dark);
            set(Math.floor(index / 3), size - 11 + (index % 3), dark);
        }
    }

    const data = codewords(bytes, version);
    let index = 0;
    for (let right = size - 1; right >= 1; right -= 2) {
        if (right === 6) {
            right = 5;
        }
        for (let step = 0; step < size; step++) {
            for (let side = 0; side < 2; side++) {
                const x = right - side;
                const y = ((right + 1) & 2) === 0 ? size - 1 - step : step;
                if (!reserved[y][x] && index < data.length * 8) {
                    modules[y][x] = ((data[index >>> 3] >>> (7 - (index & 7))) & 1) === 1;
                    index++;
                }
            }
        }
    }

    let best: boolean[][] | null = null;
    let bestScore = Infinity;
    MASKS.forEach((mask, number) => {
        const masked = modules.map((row, y) => row.map((dark, x) => (reserved[y][x] ? dark : dark !== mask(x, y))));
        format(number, (x, y, dark) => {
            masked[y][x] = dark;
        });
        const score = penalty(masked);
        if (score < bestScore) {
            best = masked;
            bestScore = score;
        }
    });
    return best!;
}

// Two modules per character cell, always dark on white with a quiet zone, so a camera reads it on a
// dark terminal too.
export function qrTerminal(text: string): string {
    const matrix = qrMatrix(text);
    const quiet = 2;
    const size = matrix.length + quiet * 2;
    const dark = (x: number, y: number): boolean => matrix[y - quiet]?.[x - quiet] ?? false;
    const lines: string[] = [];
    for (let y = 0; y < size; y += 2) {
        let line = '';
        for (let x = 0; x < size; x++) {
            const top = dark(x, y);
            const bottom = dark(x, y + 1);
            line += top && bottom ? '█' : top ? '▀' : bottom ? '▄' : ' ';
        }
        lines.push(`\u001b[38;5;16;48;5;231m${line}\u001b[0m`);
    }
    return lines.join('\n');
}
