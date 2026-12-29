import { createECDH, randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { generateRequestDetails } from 'web-push';
import { createApp } from '../src/app';
import type { ReminderJobs } from '../src/reminder-jobs';
import type { TrackingPushSender } from '../src/tracking-notifications';

const signup = (email: string) => ({ email, password: 'test-password-2026' });

it('tracks a general activity across restart and keeps recall notes optional and private', async () => {
  const temporary = mkdtempSync(join(tmpdir(), 'studieberry-tracking-'));
  let now = new Date('2026-12-28T13:00:00Z');
  const options = { databasePath: join(temporary, 'tracking.sqlite'), quiet: true, clock: () => now };
  let app = await createApp(options);
  try {
    const api = request(app.getHttpServer());
    const { headers } = await api.post('/api/auth/signup').send(signup('tracking@example.test')).expect(201);
    const login = String(headers['set-cookie'][0]).split(';')[0];
    const other = request.agent(app.getHttpServer());
    await other.post('/api/auth/signup').send(signup('other@example.test')).expect(201);
    await api.get('/api/tracking/active').expect(401);
    const start = (id: string, intervalMinutes = 30) => api.post('/api/tracking/start').set('Cookie', login)
      .send({ id, activity: 'Read a book', intervalMinutes });
    const id = randomUUID();
    await start(id, 0).expect(400);
    const opened = await start(id).expect(201);
    expect(opened.body.round).toMatchObject({ id, day: '2026-12-28', activity: 'Read a book', intervalMinutes: 30,
      startedAt: now.getTime(), dueAt: now.getTime() + 30 * 60_000, finishedAt: null });
    expect((await start(id).expect(201)).body.round).toEqual(opened.body.round);
    await start(randomUUID()).expect(409);
    await other.get('/api/tracking/days/2026-12-28').expect(200).expect(({ body }) => expect(body.rounds).toEqual([]));
    await other.post(`/api/tracking/rounds/${id}/finish`).send({}).expect(404);
    const nextId = randomUUID();
    await api.post(`/api/tracking/rounds/${id}/finish`).set('Cookie', login).send({ nextId }).expect(409);

    await app.close();
    const older = new DatabaseSync(options.databasePath);
    older.exec(`
      ALTER TABLE journal_tracking_rounds DROP COLUMN recall_format;
      ALTER TABLE journal_tracking_rounds DROP COLUMN push_count;
    `);
    older.close();
    app = await createApp(options);
    now = new Date('2026-12-28T13:40:00Z');
    const resumed = request(app.getHttpServer());
    expect((await resumed.get('/api/tracking/active').set('Cookie', login).expect(200)).body.round).toEqual(opened.body.round);
    const finish = (roundId: string, input: object) => resumed.post(`/api/tracking/rounds/${roundId}/finish`).set('Cookie', login).send(input);
    const note = 'Practice recalling the first chapter.';
    const format = [{ insert: note, attributes: { bold: true } }, { insert: '\n' }];
    await finish(id, { nextId, note: 'Does not match the formatting', format }).expect(400);
    const continued = await finish(id, { nextId, note, format }).expect(200);
    expect(continued.body.round).toMatchObject({ id: nextId, activity: 'Read a book', startedAt: now.getTime() });
    expect((await finish(id, { nextId }).expect(200)).body.round).toEqual(continued.body.round);
    now = new Date('2026-12-28T13:45:00Z');
    await finish(nextId, { note: '  ', format: [{ insert: '  ', attributes: { italic: true } }, { insert: '\n' }] })
      .expect(200).expect(({ body }) => expect(body.round).toBeNull());
    const { body } = await resumed.get('/api/tracking/days/2026-12-28').set('Cookie', login).expect(200);
    expect(body.rounds).toMatchObject([
      { id, finishedAt: Date.parse('2026-12-28T13:30:00Z'), recallNote: note, recallFormat: format },
      { id: nextId, finishedAt: now.getTime(), recallNote: null },
    ]);
    expect(body.rounds[1].recallFormat).toBeUndefined();
    expect(body.endAt - body.startAt).toBe(24 * 60 * 60_000);

    now = new Date('2026-12-28T18:25:00Z'); // 23:55 in India.
    const overnightId = randomUUID();
    await resumed.post('/api/tracking/start').set('Cookie', login).send({ id: overnightId, intervalMinutes: 15 }).expect(201);
    now = new Date('2026-12-28T18:40:00Z');
    await finish(overnightId, { note: 'Finished after midnight' }).expect(200);
    const overnight = await resumed.get('/api/tracking/days/2026-12-29').set('Cookie', login).expect(200);
    expect(overnight.body.startAt).toBe(Date.parse('2026-12-28T18:30:00Z'));
    expect(overnight.body.rounds).toMatchObject([{ id: overnightId, day: '2026-12-28' }]);
  } finally {
    await app.close();
    rmSync(temporary, { recursive: true, force: true });
  }
});

it('sends two five-minute recall follow-ups and stops on response or sign-out', async () => {
  let now = new Date('2026-12-28T13:00:00Z');
  const jobs: ReminderJobs = {
    enqueue: vi.fn<ReminderJobs['enqueue']>().mockResolvedValue(undefined),
    authorizeWake: async (signature, body) => signature === 'signed' && body === '{}',
    authorizeRecovery: () => false,
  };
  const send = vi.fn<TrackingPushSender>(async (subscription, payload, options) => {
    const prepared = generateRequestDetails(subscription, payload, options);
    expect(prepared.headers['Content-Encoding']).toBe('aes128gcm');
  });
  const app = await createApp({ databasePath: ':memory:', clock: () => now, quiet: true,
    reminderJobs: jobs, hostedReminders: true, trackingPushSubject: 'https://studieberry.example.test', trackingPushSender: send });
  try {
    const owner = request.agent(app.getHttpServer());
    const api = request(app.getHttpServer());
    await owner.post('/api/auth/signup').send(signup('recall@example.test')).expect(201);
    const { body: keys } = await owner.get('/api/tracking/push').expect(200);
    expect(Object.keys(keys)).toEqual(['publicKey']);
    const client = createECDH('prime256v1');
    const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/test-recall-endpoint',
      keys: { p256dh: client.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') } };
    await owner.put('/api/tracking/push').send({ ...subscription, endpoint: 'https://127.0.0.1' }).expect(400);
    const device = await owner.put('/api/tracking/push').send(subscription).expect(200);
    const id = randomUUID();
    const started = await owner.post('/api/tracking/start').send({ id, intervalMinutes: 30, pushId: device.body.id }).expect(201);
    expect(started.body.notificationScheduled).toBe(true);
    const due = Date.parse('2026-12-28T13:30:00Z');
    const fiveMinutes = 5 * 60_000;
    expect(started.body.recallFollowUps).toEqual([due + fiveMinutes, due + 2 * fiveMinutes]);
    expect(jobs.enqueue).toHaveBeenLastCalledWith([due, due + fiveMinutes, due + 2 * fiveMinutes]);
    const wake = () => api.post('/api/jobs/reminders').set('Upstash-Signature', 'signed').send({}).expect(200);
    await wake();
    expect(send).not.toHaveBeenCalled();
    now = new Date(due);
    await api.post('/api/jobs/reminders').send({}).expect(401);
    await Promise.all([wake(), wake()]);
    expect(send).toHaveBeenCalledExactlyOnceWith(subscription, JSON.stringify({ roundId: id }), expect.objectContaining({
      vapidDetails: expect.objectContaining({ publicKey: keys.publicKey }),
    }));
    for (const repeat of [1, 2]) {
      now = new Date(due + repeat * fiveMinutes - 1);
      await wake();
      expect(send).toHaveBeenCalledTimes(repeat);
      now = new Date(due + repeat * fiveMinutes);
      await Promise.all([wake(), wake()]);
      expect(send).toHaveBeenCalledTimes(repeat + 1);
      expect(send.mock.lastCall?.[1]).toEqual(JSON.stringify({ roundId: id }));
    }
    now = new Date(due + 3 * fiveMinutes);
    await wake();
    expect(send).toHaveBeenCalledTimes(3);

    const next = await owner.post(`/api/tracking/rounds/${id}/finish`).send({ nextId: randomUUID() }).expect(200);
    expect(next.body.notificationScheduled).toBe(true);
    const nextDue = next.body.round.dueAt as number;
    now = new Date(nextDue);
    send.mockRejectedValueOnce(Object.assign(new Error('Push service temporarily unavailable'), { statusCode: 503 }));
    await wake();
    expect(send).toHaveBeenCalledTimes(4);
    expect(jobs.enqueue).toHaveBeenLastCalledWith([nextDue + 60_000]);
    now = new Date(nextDue + 60_000);
    await wake();
    expect(send).toHaveBeenCalledTimes(5);
    expect(jobs.enqueue).toHaveBeenLastCalledWith([nextDue + fiveMinutes + 60_000]);
    now = new Date(nextDue + fiveMinutes);
    await wake();
    expect(send).toHaveBeenCalledTimes(5);

    const third = await owner.post(`/api/tracking/rounds/${next.body.round.id}/finish`).send({ nextId: randomUUID() }).expect(200);
    now = new Date(nextDue + fiveMinutes + 60_000);
    await wake();
    expect(send).toHaveBeenCalledTimes(5);
    now = new Date(third.body.round.dueAt);
    await wake();
    expect(send).toHaveBeenCalledTimes(6);
    await owner.post('/api/auth/signout').send({}).expect(200);
    now = new Date(third.body.round.dueAt + fiveMinutes);
    await wake();
    expect(send).toHaveBeenCalledTimes(6);
  } finally {
    await app.close();
  }
});
