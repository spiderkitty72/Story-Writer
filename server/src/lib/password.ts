import { hash, verify } from '@node-rs/argon2';
import { randomBytes } from 'node:crypto';

// OWASP-recommended Argon2id parameters (m=19 MiB, t=2, p=1).
const OPTIONS = { memoryCost: 19456, timeCost: 2, parallelism: 1 } as const;

export const PASSWORD_MIN = 12;
export const PASSWORD_MAX = 256;

export function hashPassword(password: string): Promise<string> {
  return hash(password, OPTIONS);
}

export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  try {
    return await verify(stored, password);
  } catch {
    return false;
  }
}

let dummyHash: Promise<string> | undefined;
/** Burn the same time as a real check so unknown usernames can't be detected by timing. */
export async function fakeVerify(password: string): Promise<void> {
  dummyHash ??= hashPassword(randomBytes(16).toString('hex'));
  await verifyPassword(await dummyHash, password);
}

// A short list of the most common passwords of 12+ characters. A full breached-password
// check (e.g. a k-anonymity lookup) can be added later; this blocks the obvious ones offline.
const COMMON = new Set(
  [
    '123456789012', '1234567890123', '12345678910', 'password1234', 'password12345', 'passwordpassword',
    'qwertyuiop12', 'qwertyuiopas', 'qwerty123456', '1q2w3e4r5t6y', '1qaz2wsx3edc', 'iloveyou1234',
    'administrator', 'changeme1234', 'letmein12345', 'welcome12345', 'abcdefghijkl', 'abc123456789',
    '111111111111', '000000000000', 'aaaaaaaaaaaa', 'football1234', 'baseball1234', 'superman1234',
    'trustno11234', 'monkey123456', 'dragon123456', 'sunshine1234', 'princess1234', 'starwars1234',
    'storywriter1', 'storywriter12', 'storywriter123',
  ].map((p) => p.toLowerCase()),
);

/** Returns an error message, or null when the password is acceptable. */
export function checkPasswordPolicy(password: string, username?: string): string | null {
  if (password.length < PASSWORD_MIN) return `Password must be at least ${PASSWORD_MIN} characters.`;
  if (password.length > PASSWORD_MAX) return `Password must be at most ${PASSWORD_MAX} characters.`;
  const lower = password.toLowerCase();
  if (COMMON.has(lower)) return 'That password is too common. Pick something less guessable.';
  if (/^(.)\1+$/.test(password)) return 'Password cannot be one repeated character.';
  if (username && lower.includes(username.toLowerCase()) && username.length >= 4)
    return 'Password cannot contain your username.';
  return null;
}

/** Readable temporary password for admin-created accounts and resets. */
export function generateTempPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(20);
  let out = '';
  for (let i = 0; i < 20; i++) {
    out += alphabet[bytes[i]! % alphabet.length];
    if (i % 5 === 4 && i < 19) out += '-';
  }
  return out;
}
