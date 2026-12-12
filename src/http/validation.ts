import type { z } from 'zod';
import { validationFailed } from '../domain/errors.js';

/**
 * Validates input with a Zod schema; a failure becomes the 422 shape
 * `{ message, code: "validation_failed", errors: { field: [..] } }`.
 */
export function parse<T extends z.ZodType>(schema: T, value: unknown): z.output<T> {
  const result = schema.safeParse(value ?? {});
  if (result.success) return result.data;
  const errors: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const key = issue.path.length ? issue.path.map(String).join('.') : '_';
    (errors[key] ??= []).push(issue.message);
  }
  throw validationFailed(errors);
}
