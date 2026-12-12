import type { FastifyBaseLogger } from 'fastify';
import { fetch, type Dispatcher } from 'undici';
import { AppError } from '../../domain/errors.js';
import type { TokenService } from '../tokens.js';

/**
 * Server-to-server calls to a business's CRM (docs/29 §5.2), each with a
 * fresh single-use server token. Errors are translated here, so no use case
 * ever forwards a CRM 401 to a client (which would sign the person out).
 */

export interface CrmClientOptions {
  /** Internal CRM address; `{tenant}` in it is replaced by the subdomain. */
  baseUrl: string;
  timeoutMs: number;
  tokens: TokenService;
  logger: FastifyBaseLogger;
  dispatcher?: Dispatcher | undefined;
}

export interface CrmRequest {
  tenant: string;
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
  /** Acting for this account (`sub`), or as the platform itself. */
  sub?: string | undefined;
  idempotencyKey?: string | undefined;
}

export interface InquiryInput {
  name: string;
  email: string;
  phone?: string | undefined;
  message: string;
  locale: string;
}

export interface InquiryResult {
  contact_ref: string;
  deal_ref: string;
}

export interface LinkResult {
  contact_ref: string;
  is_client: boolean;
}

/** The two calls the platform makes; tests replace the HTTP layer only. */
export interface CrmGateway {
  createInquiry(tenant: string, accountId: string, input: InquiryInput, idempotencyKey: string): Promise<InquiryResult>;
  linkContact(
    tenant: string,
    contactRef: string,
    input: { platform_account_id: string; invitation_id: string },
    idempotencyKey: string,
  ): Promise<LinkResult>;
}

/**
 * The URL for a tenant: `{tenant}` substituted when the base names it;
 * otherwise `?tenant=<subdomain>` appended unless the host already starts
 * with the tenant's subdomain (docs/29 §2, "Tenant in URLs").
 */
export function crmUrl(baseUrl: string, tenant: string, path: string): string {
  const base = baseUrl.replace(/\/+$/, '');
  if (base.includes('{tenant}')) {
    return base.replaceAll('{tenant}', tenant) + path;
  }
  const url = new URL(base + path);
  if (!url.hostname.startsWith(`${tenant}.`)) {
    url.searchParams.set('tenant', tenant);
  }
  return url.toString();
}

/** The address clients are told (no `?tenant=`; they append it themselves). */
export function crmPublicBase(baseUrl: string, tenant: string): string {
  return baseUrl.replace(/\/+$/, '').replaceAll('{tenant}', tenant);
}

export class CrmClient implements CrmGateway {
  constructor(private readonly options: CrmClientOptions) {}

  async createInquiry(tenant: string, accountId: string, input: InquiryInput, idempotencyKey: string): Promise<InquiryResult> {
    const body: Record<string, unknown> = {
      name: input.name,
      email: input.email,
      message: input.message,
      locale: input.locale,
    };
    if (input.phone) body.phone = input.phone;
    const result = await this.send({
      tenant,
      method: 'POST',
      path: '/api/platform/v1/inquiries',
      body,
      sub: accountId,
      idempotencyKey,
    });
    const data = unwrap(result);
    if (typeof data.contact_ref !== 'string' || typeof data.deal_ref !== 'string') {
      throw this.badResponse('inquiry', result);
    }
    return { contact_ref: data.contact_ref, deal_ref: data.deal_ref };
  }

  async linkContact(
    tenant: string,
    contactRef: string,
    input: { platform_account_id: string; invitation_id: string },
    idempotencyKey: string,
  ): Promise<LinkResult> {
    const result = await this.send({
      tenant,
      method: 'POST',
      path: `/api/platform/v1/contacts/${encodeURIComponent(contactRef)}/link`,
      body: input,
      idempotencyKey,
    });
    const data = unwrap(result);
    if (typeof data.is_client !== 'boolean') {
      throw this.badResponse('link', result);
    }
    return {
      contact_ref: typeof data.contact_ref === 'string' ? data.contact_ref : contactRef,
      is_client: data.is_client,
    };
  }

  async send(request: CrmRequest): Promise<unknown> {
    const url = crmUrl(this.options.baseUrl, request.tenant, request.path);
    const bodyBytes = request.body === undefined ? undefined : Buffer.from(JSON.stringify(request.body), 'utf8');
    const token = await this.options.tokens.signServerToken({
      tenant: request.tenant,
      sub: request.sub,
      body: bodyBytes,
    });
    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${token}`,
    };
    if (bodyBytes) headers['content-type'] = 'application/json';
    if (request.idempotencyKey) headers['idempotency-key'] = request.idempotencyKey;

    let status: number;
    let text: string;
    try {
      const response = await fetch(url, {
        method: request.method,
        headers,
        body: bodyBytes,
        signal: AbortSignal.timeout(this.options.timeoutMs),
        ...(this.options.dispatcher ? { dispatcher: this.options.dispatcher } : {}),
      });
      status = response.status;
      text = await response.text();
    } catch (error) {
      this.options.logger.warn({ err: error, url }, 'CRM unreachable');
      throw new AppError(502, 'crm_unavailable', 'The business could not be reached. Try again later.');
    }

    const payload = parseJson(text);
    if (status >= 200 && status < 300) return payload;
    throw this.translate(status, payload, url);
  }

  private translate(status: number, payload: unknown, url: string): AppError {
    const crmCode = isRecord(payload) && typeof payload.code === 'string' ? payload.code : undefined;
    const crmMessage = isRecord(payload) && typeof payload.message === 'string' ? payload.message : undefined;
    this.options.logger.warn({ status, code: crmCode, message: crmMessage, url }, 'CRM refused a platform call');

    if (status === 404) {
      return new AppError(404, crmCode ?? 'crm_not_found', crmMessage ?? 'Not found at the business.');
    }
    if (status === 409) {
      return new AppError(409, crmCode ?? 'crm_conflict', crmMessage ?? 'The business refused the change.');
    }
    if (status === 422) {
      const errors = isRecord(payload) && isRecord(payload.errors) ? payload.errors : undefined;
      return new AppError(
        422,
        crmCode ?? 'crm_validation_failed',
        crmMessage ?? 'The business rejected the data.',
        errors ? { errors } : {},
      );
    }
    if (status === 401 || status === 403) {
      // The CRM refused the platform's own credentials (key not trusted,
      // tenant mismatch, replay). That is a platform fault, never the person's.
      return new AppError(502, 'crm_rejected', 'The business refused the platform. Try again later.');
    }
    if (status === 408 || status === 429 || status >= 500) {
      return new AppError(502, 'crm_unavailable', 'The business could not be reached. Try again later.');
    }
    return new AppError(502, 'crm_rejected', 'The business refused the request.');
  }

  private badResponse(call: string, payload: unknown): AppError {
    this.options.logger.error({ call, payload }, 'Unexpected CRM response');
    return new AppError(502, 'crm_bad_response', 'The business answered in an unexpected way.');
  }
}

function parseJson(text: string): unknown {
  if (text.length === 0) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Accepts both `{ ... }` and Laravel's `{ success, data: { ... } }` envelope. */
function unwrap(payload: unknown): Record<string, unknown> {
  if (!isRecord(payload)) return {};
  if (isRecord(payload.data)) return payload.data;
  return payload;
}
