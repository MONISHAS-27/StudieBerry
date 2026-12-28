import { attachDatabasePool, waitUntil } from '@vercel/functions';
import type { Express } from 'express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './app';
import { serverAI } from './ai';
import { smtpMailer, type Mailer } from './mail';
import { qstashReminderJobs } from './reminder-jobs';

let application: Promise<Express> | undefined;

async function initialize(databaseUrl: string) {
  const production = process.env.VERCEL_ENV !== 'preview';
  let mailer: Mailer | undefined;
  if (production) {
    try {
      mailer = smtpMailer();
    } catch {
      console.warn('StudieBerry email is disabled because its SMTP settings are invalid. Check the production SMTP variables and APP_BASE_URL.');
    }
  }
  const productionHost = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  const origin = production ? mailer?.baseUrl ?? URL.parse(process.env.APP_BASE_URL ?? '')
    ?? (productionHost ? URL.parse(`https://${productionHost}`) : null) : null;
  const app = await createApp({
    databaseUrl,
    postgres: { maxConnections: 2, attachPool: attachDatabasePool },
    mailer,
    reminderJobs: origin ? qstashReminderJobs(origin) : undefined,
    trackingPushSubject: origin?.origin,
    hostedReminders: true,
    studyAI: serverAI(),
    trustProxy: true,
    quiet: true,
    waitUntil,
  });
  return app.getHttpAdapter().getInstance() as Express;
}

export = async function handler(req: IncomingMessage, res: ServerResponse) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
    res.end(JSON.stringify({ message: 'The production database is not configured.' }));
    return;
  }
  application ??= initialize(databaseUrl).catch((error: unknown) => {
    application = undefined;
    throw error;
  });
  let server: Express;
  try {
    server = await application;
  } catch {
    console.error('StudieBerry could not initialize the API.');
    res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
    res.end(JSON.stringify({ message: 'StudieBerry is temporarily unavailable.' }));
    return;
  }
  return server(req, res);
};
