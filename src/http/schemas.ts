import { z } from 'zod';
import { LOCALES } from '../domain/locale.js';

/** Request shapes for `/v1` (docs/29 §4.2). */

export const email = z.string().trim().toLowerCase().max(254).pipe(z.email());
export const password = z.string().min(8).max(200);
export const personName = z.string().trim().min(1).max(120);
export const locale = z.enum(LOCALES);
const code = z.string().trim().min(1).max(20);
const refreshToken = z.string().min(1).max(200);

export const registerBody = z.object({ name: personName, email, password, locale: locale.optional() });
export const verifyBody = z.object({ email, code });
export const emailBody = z.object({ email });
export const loginBody = z.object({ email: z.string().trim().min(1).max(254), password: z.string().min(1).max(200) });
export const refreshBody = z.object({ refresh_token: refreshToken });
export const resetBody = z.object({ email, code, password });
export const updateMeBody = z.object({ name: personName.optional(), locale: locale.optional() });

export const directoryQuery = z.object({
  q: z.string().max(100).optional(),
  kind: z.string().max(100).optional(),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export const inquiryBody = z.object({
  message: z.string().trim().min(1).max(2000),
  phone: z
    .string()
    .trim()
    .max(40)
    .nullish()
    .transform((value) => (value ? value : undefined)),
});

/** A tenant is a subdomain label; anything else cannot name a business. */
export const TENANT_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** A client-chosen Idempotency-Key (forwarded to the CRM, namespaced by account). */
export const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;
