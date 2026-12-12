/**
 * An error the API answers with on purpose. Every error leaves the platform
 * as `{ message, code }` (docs/29 §3.1); `details` adds fields beside them,
 * such as `errors` for a validation failure.
 */
export class AppError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const unauthenticated = (message = 'Unauthenticated.') =>
  new AppError(401, 'unauthenticated', message);

export const notFound = (code: string, message: string) => new AppError(404, code, message);

export const validationFailed = (errors: Record<string, string[]>, message = 'The given data was invalid.') =>
  new AppError(422, 'validation_failed', message, { errors });
