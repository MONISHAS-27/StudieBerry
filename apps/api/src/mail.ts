import nodemailer from 'nodemailer';
import { z } from 'zod';

export interface Delivery {
  to: string;
  subject: string;
  text: string;
  messageId?: string;
}

export interface Mailer {
  baseUrl: URL;
  send(message: Delivery): Promise<void>;
}

const mailSettings = z.object({
  host: z.string().trim().min(1),
  port: z.coerce.number().int().min(1).max(65535),
  from: z.string().trim().pipe(z.email()),
  url: z.string().trim().pipe(z.url({ protocol: /^https?$/ })),
});

export function smtpMailer(env: NodeJS.ProcessEnv = process.env): Mailer | undefined {
  if (!env.SMTP_HOST && !env.SMTP_FROM) return;
  const { host, port, from, url } = mailSettings.parse({
    host: env.SMTP_HOST, port: env.SMTP_PORT || 587, from: env.SMTP_FROM, url: env.APP_BASE_URL,
  });
  const gmail = host.toLowerCase() === 'smtp.gmail.com';
  const user = env.SMTP_USER?.trim();
  const pass = gmail ? env.SMTP_PASS?.replace(/\s/g, '') : env.SMTP_PASS;
  if (Boolean(user) !== Boolean(pass)) throw new Error('Set SMTP_USER and SMTP_PASS together.');
  if (gmail && !user) throw new Error('Set SMTP_USER and the Gmail App Password in SMTP_PASS.');

  const secure = port === 465;
  const local = ['localhost', '127.0.0.1', '::1'].includes(host);
  const transport = nodemailer.createTransport({
    host, port, secure, requireTLS: !secure && !local,
    auth: user && pass ? { user, pass } : undefined,
    dnsTimeout: 6_000, connectionTimeout: 8_000, greetingTimeout: 6_000, socketTimeout: 12_000,
  });
  return {
    baseUrl: new URL(url),
    async send(message) {
      try {
        const result = await transport.sendMail({ from, ...message });
        if (result.accepted.length === 0) throw new Error('The SMTP server rejected the recipient.');
      } catch (error) {
        // SMTP response text can contain addresses and other private delivery details.
        const failure = error instanceof Error ? error as Error & { code?: unknown; responseCode?: unknown } : undefined;
        const code = failure?.code;
        const responseCode = failure?.responseCode;
        console.warn('StudieBerry SMTP delivery failed.', {
          code: typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,31}$/.test(code) ? code : 'UNKNOWN',
          responseCode: typeof responseCode === 'number' && responseCode >= 400 && responseCode < 600 ? responseCode : undefined,
        });
        throw error;
      }
    },
  };
}
