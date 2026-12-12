import nodemailer, { type Transporter } from 'nodemailer';
import type { OutgoingMail } from './messages.js';

export interface Mailer {
  send(mail: OutgoingMail): Promise<void>;
}

export class SmtpMailer implements Mailer {
  private readonly transport: Transporter;

  constructor(
    options: { host: string; port: number; secure: boolean; user?: string | undefined; password?: string | undefined },
    private readonly from: string,
  ) {
    this.transport = nodemailer.createTransport({
      host: options.host,
      port: options.port,
      secure: options.secure,
      ...(options.user ? { auth: { user: options.user, pass: options.password ?? '' } } : {}),
    });
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.transport.sendMail({ from: this.from, ...mail });
  }
}

/** Keeps every message in memory. Used by the tests. */
export class MemoryMailer implements Mailer {
  readonly sent: OutgoingMail[] = [];

  send(mail: OutgoingMail): Promise<void> {
    this.sent.push(mail);
    return Promise.resolve();
  }

  last(to?: string): OutgoingMail | undefined {
    const matching = to ? this.sent.filter((mail) => mail.to === to) : this.sent;
    return matching[matching.length - 1];
  }

  clear(): void {
    this.sent.length = 0;
  }
}
