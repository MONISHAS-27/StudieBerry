import { Controller, Get, HttpCode, Inject, Post, Req, UnauthorizedException, type RawBodyRequest } from '@nestjs/common';
import { Client, Receiver } from '@upstash/qstash';
import type { Request } from 'express';
import { timingSafeEqual } from 'node:crypto';
import { Reminders } from './reminders';
import { JournalTracking } from './journal-tracking';

export const REMINDER_JOBS = 'REMINDER_JOBS';
const path = '/api/jobs/reminders';

export interface ReminderJobs {
  enqueue(times: readonly number[]): Promise<void>;
  authorizeWake(signature: string, body: string): Promise<boolean>;
  authorizeRecovery(authorization: string): boolean;
}

export function qstashReminderJobs(origin: URL, env = process.env): ReminderJobs | undefined {
  const { QSTASH_TOKEN, QSTASH_CURRENT_SIGNING_KEY, QSTASH_NEXT_SIGNING_KEY, CRON_SECRET } = env;
  if (!QSTASH_TOKEN || !QSTASH_CURRENT_SIGNING_KEY || !QSTASH_NEXT_SIGNING_KEY || !CRON_SECRET) return;
  const url = new URL(path, origin).href;
  const client = new Client({ token: QSTASH_TOKEN, baseUrl: env.QSTASH_URL || undefined, retry: false, devMode: false });
  const receiver = new Receiver({ currentSigningKey: QSTASH_CURRENT_SIGNING_KEY, nextSigningKey: QSTASH_NEXT_SIGNING_KEY, devMode: false });
  const expected = Buffer.from(`Bearer ${CRON_SECRET}`);
  return {
    async enqueue(times) {
      const earliest = Math.ceil(Date.now() / 1000) + 5;
      const seconds = [...new Set(times.map((time) => Math.max(earliest, Math.ceil(time / 1000))))];
      const messages = seconds.map((notBefore) => ({
        url, notBefore, body: {}, deduplicationId: `studieberry-${origin.hostname}-${notBefore}`,
      }));
      for (let offset = 0; offset < messages.length; offset += 50) {
        await client.batchJSON(messages.slice(offset, offset + 50));
      }
    },
    async authorizeWake(signature, body) {
      return !!signature && receiver.verify({ signature, body, url }).catch(() => false);
    },
    authorizeRecovery(authorization) {
      const actual = Buffer.from(authorization);
      return actual.length === expected.length && timingSafeEqual(actual, expected);
    },
  };
}

@Controller(path)
export class ReminderJobsController {
  constructor(@Inject(Reminders) private readonly reminders: Reminders,
    @Inject(REMINDER_JOBS) private readonly jobs: ReminderJobs,
    @Inject(JournalTracking) private readonly tracking: JournalTracking) {}

  @Get()
  async recover(@Req() req: Request) {
    if (!this.jobs.authorizeRecovery(req.get('authorization') ?? '')) throw new UnauthorizedException();
    await Promise.all([this.reminders.runHosted(true), this.tracking.sendDue()]);
    return { status: 'ok' };
  }

  @Post()
  @HttpCode(200)
  async wake(@Req() req: RawBodyRequest<Request>) {
    if (!req.rawBody || !await this.jobs.authorizeWake(req.get('upstash-signature') ?? '', req.rawBody.toString('utf8'))) {
      throw new UnauthorizedException();
    }
    await Promise.all([this.reminders.runHosted(), this.tracking.sendDue()]);
    return { status: 'ok' };
  }
}
