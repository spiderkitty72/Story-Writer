import { z } from 'zod';
import type { User } from '../db/schema.js';
import { PASSWORD_MAX } from './password.js';

export function publicUser(u: User) {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    displayName: u.displayName,
    role: u.role,
    theme: u.theme,
    totpEnabled: u.totpEnabled,
  };
}

export function adminUserView(u: User) {
  return {
    ...publicUser(u),
    disabled: u.disabled,
    mustChangePassword: u.mustChangePassword,
    lockedUntil: u.lockedUntil && u.lockedUntil.getTime() > Date.now() ? u.lockedUntil.toISOString() : null,
    createdAt: u.createdAt.toISOString(),
    lastLoginAt: u.lastLoginAt?.toISOString() ?? null,
  };
}

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters.')
  .max(32, 'Username must be at most 32 characters.')
  .regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/, 'Use letters, numbers, dots, dashes and underscores only.');

export const emailSchema = z
  .string()
  .trim()
  .max(254)
  .email('Enter a valid email address.')
  .optional()
  .or(z.literal('').transform(() => undefined));

export const displayNameSchema = z.string().trim().min(1, 'Display name is required.').max(80);
export const passwordInput = z.string().min(1, 'Password is required.').max(PASSWORD_MAX);

export function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
}
