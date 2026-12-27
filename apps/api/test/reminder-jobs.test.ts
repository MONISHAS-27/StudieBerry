import { createHash, createHmac } from 'node:crypto';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import type { Delivery } from '../src/mail';
import { qstashReminderJobs, type ReminderJobs } from '../src/reminder-jobs';

const endpoint = '/api/jobs/reminders';
const origin = new URL('https://studieberry.example.test');

it('validates QStash signatures against the configured URL and exact request body', async () => {
  const currentKey = 'qstash-test-current-key';
  const nextKey = 'qstash-test-next-key';
  const jobs = qstashReminderJobs(origin, {
    QSTASH_TOKEN: 'test-token', QSTASH_CURRENT_SIGNING_KEY: currentKey,
    QSTASH_NEXT_SIGNING_KEY: nextKey, CRON_SECRET: 'test-secret',
  })!;
  const body = '{}';
  function signature(key: string, url = new URL(endpoint, origin).href) {
    const now = Math.floor(Date.now() / 1000);
    const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
    const claims = Buffer.from(JSON.stringify({
      iss: 'Upstash', sub: url, exp: now + 60, nbf: now - 1,
      body: createHash('sha256').update(body).digest('base64url'),
    })).toString('base64url');
    const unsigned = `${header}.${claims}`;
    return `${unsigned}.${createHmac('sha256', key).update(unsigned).digest('base64url')}`;
  }
  await expect(jobs.authorizeWake(signature(currentKey), body)).resolves.toBe(true);
  await expect(jobs.authorizeWake(signature(nextKey), body)).resolves.toBe(true);
  await expect(jobs.authorizeWake(signature(currentKey, new URL('/different', origin).href), body)).resolves.toBe(false);
  await expect(jobs.authorizeWake(signature(currentKey), '{ }')).resolves.toBe(false);
  expect(jobs.authorizeRecovery('Bearer test-secret')).toBe(true);
  expect(jobs.authorizeRecovery('Bearer no-good-key')).toBe(false);
});

it('queues hosted reminders in India time and recovers, retries and deduplicates delivery', async () => {
  let now = new Date('2026-12-08T12:00:00Z');
  let failMail = false;
  const messages: Delivery[] = [];
  const jobs: ReminderJobs = {
    enqueue: vi.fn<ReminderJobs['enqueue']>().mockResolvedValue(undefined),
    authorizeWake: async (signature, body) => signature === 'signed' && body === '{}',
    authorizeRecovery: (authorization) => authorization === 'Bearer recovery-test-secret',
  };
  const mailer = { baseUrl: origin, async send(message: Delivery) {
    if (failMail) throw new Error('SMTP is temporarily unavailable');
    messages.push(message);
  } };
  const app = await createApp({
    databasePath: ':memory:', quiet: true, clock: () => now, hostedReminders: true, reminderJobs: jobs, mailer,
  });
  try {
    const server = app.getHttpServer();
    const api = request(server);
    const owner = request.agent(server);
    await owner.post('/api/auth/signup').send({ email: 'vercel-test@example.test', password: 'test-password-2026' }).expect(201);
    await owner.post('/api/auth/send-verification').send({}).expect(200);
    await owner.post('/api/auth/verify-email').send({ token: messages[0].text.split('#')[1].split(/\s/)[0] }).expect(200);
    messages.length = 0;
    const room = await owner.post('/api/classrooms').send({ subjectId: 'java', goal: 'Learn Java classes', dailyMinutes: 15 }).expect(201);
    const classroom = `/api/classrooms/${room.body.id}/reminder`;
    const diary = '/api/diary/2026-12-08';
    const note = await owner.post(diary).send({ note: 'Read my journal reminder' }).expect(201);
    const reminder = `${diary}/${note.body[0].id}/reminder`;
    const enqueue = vi.mocked(jobs.enqueue);

    await api.get(endpoint).expect(401);
    await api.post(endpoint).send({}).expect(401);
    enqueue.mockRejectedValueOnce(new Error('Queue temporarily unavailable'));
    await owner.put(reminder).send({ time: '18:00' }).expect(503);
    expect((await owner.get(diary).expect(200)).body[0].reminderTime).toBeNull();

    await owner.put(reminder).send({ time: '18:00' }).expect(200);
    expect(enqueue).toHaveBeenLastCalledWith([Date.parse('2026-12-08T12:30:00Z')]);
    await owner.put(classroom).send({ time: '18:30' }).expect(200);
    expect(enqueue).toHaveBeenLastCalledWith([
      Date.parse('2026-12-08T13:00:00Z'), Date.parse('2026-12-09T13:00:00Z'),
    ]);
    await api.get(endpoint).set('Authorization', 'Bearer recovery-test-secret').expect(200);
    expect(enqueue).toHaveBeenLastCalledWith(expect.arrayContaining([Date.parse('2026-12-09T13:00:00Z')]));

    now = new Date('2026-12-08T12:30:00Z');
    failMail = true;
    const wake = () => api.post(endpoint).set('Upstash-Signature', 'signed').send({}).expect(200);
    await wake();
    expect(enqueue).toHaveBeenLastCalledWith([Date.parse('2026-12-08T12:35:00Z')]);
    failMail = false;
    now = new Date('2026-12-08T12:35:00Z');
    await wake();
    await wake();
    expect(messages).toHaveLength(1);
    expect(messages[0].text).toContain('Read my journal reminder');

    now = new Date('2026-12-08T13:00:00Z');
    await wake();
    await wake();
    expect(messages).toHaveLength(2);
    expect(messages[1].subject).toBe('StudieBerry reminder for Java');
    await owner.put(classroom).send({ time: null }).expect(200);

    enqueue.mockRejectedValueOnce(new Error('Queue temporarily unavailable'));
    await owner.put(reminder).send({ time: '19:30' }).expect(503);
    expect((await owner.get(diary).expect(200)).body[0]).toMatchObject({ reminderTime: '18:00', reminderSent: true });
    expect((await owner.put(reminder).send({ time: '19:30' }).expect(200)).body[0])
      .toMatchObject({ reminderTime: '19:30', reminderSent: false });
    expect(enqueue).toHaveBeenLastCalledWith([Date.parse('2026-12-08T14:00:00Z')]);
    await wake();
    expect(messages).toHaveLength(2);
    now = new Date('2026-12-08T14:00:00Z');
    await wake();
    await wake();
    expect(messages).toHaveLength(3);
    expect(messages[2].text).toContain('Read my journal reminder');
    expect(messages[2].messageId).not.toBe(messages[0].messageId);

    now = new Date('2026-12-09T13:00:00Z');
    await wake();
    expect(messages).toHaveLength(3);

    const futureDay = '/api/diary/2026-12-14';
    const later = await owner.post(futureDay).send({ note: 'A reminder later this week.' }).expect(201);
    enqueue.mockClear();
    await owner.put(`${futureDay}/${later.body[0].id}/reminder`).send({ time: '09:15' }).expect(200);
    expect(enqueue).not.toHaveBeenCalled();
    now = new Date('2026-12-13T16:00:00Z');
    await api.get(endpoint).set('Authorization', 'Bearer recovery-test-secret').expect(200);
    expect(enqueue).toHaveBeenLastCalledWith([Date.parse('2026-12-14T03:45:00Z')]);
  } finally {
    await app.close();
  }
});
