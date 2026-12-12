import { pino, stdSerializers, type Logger } from 'pino';

/** Invitation tokens travel in URLs; they must never reach a log line. */
export function redactUrl(url: string | undefined): string | undefined {
  return url?.replace(/(\/v1\/invitations\/)[^/?#]+/, '$1[redacted]');
}

export function createLogger(level: string): Logger {
  return pino({
    level,
    redact: ['req.headers.authorization'],
    serializers: {
      req: (request: { method?: string; url?: string; ip?: string; id?: string }) => ({
        method: request.method,
        url: redactUrl(request.url),
        ip: request.ip,
      }),
      res: (reply: { statusCode?: number }) => ({ statusCode: reply.statusCode }),
      err: stdSerializers.err,
    },
  });
}
