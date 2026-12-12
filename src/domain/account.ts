import { randomBytes } from 'node:crypto';
import type { Locale } from './locale.js';

export interface Account {
  id: string;
  email: string;
  name: string;
  passwordHash: string;
  locale: Locale;
  emailVerifiedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

/** What the API shows of an account (`GET /v1/me`). */
export interface AccountView {
  id: string;
  name: string;
  email: string;
  email_verified: boolean;
  locale: Locale;
}

export function toAccountView(account: Account): AccountView {
  return {
    id: account.id,
    name: account.name,
    email: account.email,
    email_verified: account.emailVerifiedAt !== null,
    locale: account.locale,
  };
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

const BASE62 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';

/** Uniform random base62 string (rejection sampling, so no modulo bias). */
export function randomBase62(length: number): string {
  let out = '';
  while (out.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248) out += BASE62[byte % 62];
      if (out.length === length) break;
    }
  }
  return out;
}

/** `platform_account_id`: opaque, never reused (docs/29 §3). */
export function newAccountId(): string {
  return `acc_${randomBase62(24)}`;
}
