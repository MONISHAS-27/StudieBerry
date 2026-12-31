import { attachDatabasePool, waitUntil } from '@vercel/functions';
import type { Express } from 'express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { createApp } from './app';
import { aiErrorStatus, aiTimedOut, invalidAIOutput, serverAI } from './ai';
import { smtpMailer, type Mailer } from './mail';
import { qstashReminderJobs } from './reminder-jobs';

let application: Promise<Express> | undefined;
let startingAt: number | undefined;
let schemaDuration: number | undefined;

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
  const ai = serverAI();
  const app = await createApp({
    databaseUrl,
    postgres: {
      maxConnections: 2, attachPool: attachDatabasePool, schema: 'verify',
      onSchemaCheck: (duration) => { schemaDuration = duration; },
    },
    mailer,
    reminderJobs: origin ? qstashReminderJobs(origin) : undefined,
    trackingPushSubject: origin?.origin,
    hostedReminders: true,
    studyAI: ai && {
      provider: ai.provider,
      async generate(request) {
        const start = performance.now();
        try {
          return await ai.generate(request);
        } catch (error) {
          console.warn('StudieBerry study generation failed', {
            provider: ai.provider, operation: request.name, status: aiErrorStatus(error),
            timeout: aiTimedOut(error), invalidOutput: invalidAIOutput(error),
          });
          throw error;
        } finally {
          console.info('StudieBerry AI provider timing', {
            provider: ai.provider, operation: request.name, milliseconds: Math.round(performance.now() - start),
          });
        }
      },
    },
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
  if (!application) {
    startingAt = performance.now();
    schemaDuration = undefined;
    application = initialize(databaseUrl).catch((error: unknown) => {
      application = undefined;
      throw error;
    }).finally(() => { startingAt = undefined; });
  }
  const coldStart = startingAt;
  let server: Express;
  try {
    server = await application;
  } catch {
    console.error('StudieBerry could not initialize the API. Check the database connection and run the release migration if needed.');
    res.writeHead(503, { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' });
    res.end(JSON.stringify({ message: 'StudieBerry is temporarily unavailable.' }));
    return;
  }
  if (coldStart !== undefined) {
    const timings = [`init;dur=${(performance.now() - coldStart).toFixed(1)}`];
    if (schemaDuration !== undefined) timings.push(`schema;dur=${schemaDuration.toFixed(1)}`);
    res.setHeader('Server-Timing', timings.join(', '));
  }
  return server(req, res);
};
