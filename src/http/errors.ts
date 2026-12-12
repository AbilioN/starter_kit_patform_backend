import type { FastifyError, FastifyInstance } from 'fastify';
import { AppError } from '../domain/errors.js';

/** Every error leaves as `{ message, code }` (docs/29 §3.1). */
export function registerErrorHandling(app: FastifyInstance): void {
  app.setErrorHandler((error: FastifyError | AppError | Error, request, reply) => {
    if (error instanceof AppError) {
      return reply.status(error.status).send({ message: error.message, code: error.code, ...error.details });
    }

    const status = 'statusCode' in error && typeof error.statusCode === 'number' ? error.statusCode : 500;
    if (status >= 400 && status < 500) {
      return reply.status(status).send({ message: clientMessage(status, error), code: clientCode(status) });
    }

    request.log.error({ err: error }, 'Unhandled error');
    return reply.status(500).send({ message: 'Something went wrong.', code: 'server_error' });
  });

  app.setNotFoundHandler((_request, reply) => {
    reply.status(404).send({ message: 'Not found.', code: 'not_found' });
  });
}

function clientCode(status: number): string {
  switch (status) {
    case 400:
      return 'bad_request';
    case 404:
      return 'not_found';
    case 405:
      return 'method_not_allowed';
    case 413:
      return 'payload_too_large';
    case 415:
      return 'unsupported_media_type';
    case 429:
      return 'too_many_requests';
    default:
      return 'bad_request';
  }
}

function clientMessage(status: number, error: Error): string {
  if (status === 400 && error.message) return error.message;
  if (status === 413) return 'The request body is too large.';
  if (status === 415) return 'Send the request body as application/json.';
  return error.message || 'The request could not be handled.';
}
