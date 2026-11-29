import { describe, expect, it } from 'vitest';
import { totpAt, verifyTotp } from '../src/lib/totp.js';

// RFC 6238 Appendix B test secret "12345678901234567890" in base32.
const SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('totp', () => {
  it('matches RFC 6238 SHA-1 vectors (last 6 digits)', () => {
    expect(totpAt(SECRET, Math.floor(59 / 30))).toBe('287082');
    expect(totpAt(SECRET, Math.floor(1111111109 / 30))).toBe('081804');
    expect(totpAt(SECRET, Math.floor(1234567890 / 30))).toBe('005924');
    expect(totpAt(SECRET, Math.floor(2000000000 / 30))).toBe('279037');
  });

  it('accepts one step of drift and rejects garbage', () => {
    const now = 1234567890_000;
    const step = Math.floor(now / 30000);
    expect(verifyTotp(SECRET, totpAt(SECRET, step - 1), now)).toBe(step - 1);
    expect(verifyTotp(SECRET, totpAt(SECRET, step + 2), now)).toBeNull();
    expect(verifyTotp(SECRET, 'abcdef', now)).toBeNull();
  });
});
