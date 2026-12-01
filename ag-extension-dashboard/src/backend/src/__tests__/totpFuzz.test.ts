/**
 * The fuzz harness from docs/ADR-001: random and mutated secrets and codes into the login-code
 * checks, which must fail closed (throw, null or false), never crash, never hang, and never give
 * a code for a secret that is not strict Base32 of at least 80 bits. Seeded, so a failure can be
 * replayed: FUZZ_SEED and FUZZ_RUNS override the defaults.
 */
import { base32Decode, base32Encode, generateTotpCode, matchTotpStep, verifyTotp } from '@/services/mfaService';

const SEED = Number(process.env.FUZZ_SEED ?? 20261201);
const RUNS = Number(process.env.FUZZ_RUNS ?? 20000);
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STRICT = /^[A-Za-z2-7]+$/;

/** mulberry32: small, fast and the same on every machine. */
function prng(seed: number) {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const random = prng(SEED);
const int = (max: number) => Math.floor(random() * max);
const pick = (text: string) => text[int(text.length)];
/** Characters that upper-case into Base32 letters or are otherwise tricky (ligatures, dotless i, full width, controls). */
const TRICKY = ['ß', 'ﬀ', 'ﬁ', 'ı', 'ſ', 'Ａ', '２', '\u0000', '​', '=', '-', '0', '1', '8', '9', '/', '+', ' ', '\t', '\n', 'é', '𝔸'];

function validSecret(): string {
    return Array.from({ length: 16 + int(24) }, () => pick(BASE32)).join('');
}

function mutate(secret: string): string {
    const chars = Array.from(secret);
    const at = int(chars.length);
    switch (int(4)) {
        case 0: chars[at] = TRICKY[int(TRICKY.length)]; break;
        case 1: chars.splice(at, 0, String.fromCodePoint(int(0x2ffff))); break;
        case 2: chars.splice(at, 1); break;
        default: chars[at] = chars[at].toLowerCase();
    }
    return chars.join('');
}

function anyString(): string {
    const length = int(4) === 0 ? int(400) : int(40);
    return Array.from({ length }, () => (int(3) === 0 ? TRICKY[int(TRICKY.length)] : String.fromCodePoint(int(0x2ffff)))).join('');
}

/** What base32Decode may accept: strict Base32 letters (any case), whitespace, and trailing padding. */
const acceptable = (input: string) => STRICT.test(input.replace(/=+$/, '').replace(/\s+/g, ''));

describe(`login-code checks under fuzzing (seed ${SEED}, ${RUNS} inputs per property)`, () => {
    it('decodes only strict Base32, and round-trips what it decodes', () => {
        for (let i = 0; i < RUNS; i++) {
            const input = i % 2 === 0 ? mutate(validSecret()) : anyString();
            let decoded: Buffer | null = null;
            try {
                decoded = base32Decode(input);
            } catch (error) {
                expect(error).toBeInstanceOf(Error);
            }
            if (decoded) {
                expect({ input, acceptable: acceptable(input) }).toEqual({ input, acceptable: true });
                expect(decoded.length).toBeGreaterThan(0);
            }
        }
        for (let i = 0; i < RUNS / 10; i++) {
            const bytes = Buffer.from(Array.from({ length: 5 * (1 + int(8)) }, () => int(256)));
            expect(base32Decode(base32Encode(bytes)).equals(bytes)).toBe(true);
        }
    });

    it('gives a six-digit code only for a strict secret of 80 bits or more', () => {
        for (let i = 0; i < RUNS; i++) {
            const secret = i % 3 === 0 ? validSecret() : i % 3 === 1 ? mutate(validSecret()) : anyString();
            const at = int(2 ** 40) * 1000;
            let code: string | null = null;
            try {
                code = generateTotpCode(secret, 30, at);
            } catch (error) {
                expect(error).toBeInstanceOf(Error);
            }
            if (code !== null) {
                expect(code).toMatch(/^\d{6}$/);
                expect(acceptable(secret)).toBe(true);
                expect(base32Decode(secret).length).toBeGreaterThanOrEqual(10);
            }
        }
    });

    it('never throws or accepts on malformed codes, secrets, windows or times, and stays fast', () => {
        const started = Date.now();
        for (let i = 0; i < RUNS / 4; i++) {
            const secret = int(2) === 0 ? validSecret() : anyString();
            const token = int(3) === 0 ? String(int(1_000_000)).padStart(6, '0') : anyString();
            const at = [0, -1, Number.NaN, Number.POSITIVE_INFINITY, int(2 ** 40) * 1000][int(5)];
            const step = [30, 0, -30, Number.NaN, 1 + int(120)][int(5)];
            const window = int(4);
            const verified = verifyTotp(token, secret, window, step, at);
            const matched = matchTotpStep(token, secret, window, step, at);
            expect(typeof verified).toBe('boolean');
            if (!acceptable(secret) || !/^\s*\d{6}\s*$/.test(token)) {
                expect(verified).toBe(false);
                expect(matched).toBeNull();
            }
        }
        // About 3 ms a call would be a sign of a pathological input; the whole run takes well under that.
        expect(Date.now() - started).toBeLessThan(RUNS * 3);
    });

    it('accepts the right code in its window and refuses it outside, for valid secrets', () => {
        for (let i = 0; i < RUNS / 10; i++) {
            const secret = validSecret();
            const at = int(2 ** 40) * 1000;
            const code = generateTotpCode(secret, 30, at);
            expect(verifyTotp(code, secret, 1, 30, at + 30_000)).toBe(true);
            expect(matchTotpStep(code, secret, 1, 30, at)).toBe(Math.floor(at / 30_000));
            expect(matchTotpStep(code, secret, 0, 30, at + 90_000)).not.toBe(Math.floor(at / 30_000));
        }
    });
});
