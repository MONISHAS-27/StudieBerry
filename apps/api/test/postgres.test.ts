import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { Client } from 'pg';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { expect, it } from 'vitest';
import { createApp } from '../src/app';
import { importSqlite } from '../src/import-sqlite';
import { openPostgres } from '../src/persistence';
import type { Delivery, Mailer } from '../src/mail';
import { Reminders } from '../src/reminders';

const postgresUrl = process.env.TEST_DATABASE_URL;

it.skipIf(!postgresUrl)('imports existing SQLite data and serves it through PostgreSQL', async () => {
  const schema = 'studieberry_test_' + randomUUID().replaceAll('-', '');
  const admin = new Client({ connectionString: postgresUrl });
  const databaseUrl = new URL(postgresUrl!);
  databaseUrl.searchParams.set('options', `-c search_path=${schema}`);
  const directory = mkdtempSync(join(tmpdir(), 'studieberry-import-'));
  const databasePath = join(directory, 'backup.sqlite');
  let app: INestApplication | undefined;
  let replica: INestApplication | undefined;
  let schemaCreated = false;
  const messages: Delivery[] = [];
  const mailer: Mailer = {
    baseUrl: new URL('https://studieberry.example.test'),
    async send(message) { messages.push(message); },
  };
  let now = new Date('2026-12-24T08:00:00Z'); // 13:30 in India.
  const clock = () => now;
  const credentials = { email: 'learner@example.test', password: 'studieberry-test-password', displayName: 'Study learner' };
  const notePath = '/api/diary/2026-12-24';

  try {
    app = await createApp({ databasePath, clock, mailer, quiet: true });
    const learner = request.agent(app.getHttpServer());
    const signup = await learner.post('/api/auth/signup').send(credentials).expect(201);
    const accountCookie = String(signup.headers['set-cookie'][0]).split(';')[0];
    await learner.post('/api/auth/send-verification').send({}).expect(200);
    const token = messages.shift()?.text.match(/#([\w-]{43})/)?.[1];
    expect(token).toBeTruthy();
    await learner.post('/api/auth/verify-email').send({ token }).expect(200);

    const classroom = await learner.post('/api/classrooms')
      .send({ subjectId: 'python', dailyMinutes: 15, goal: 'Review Python' }).expect(201);
    const classroomPath = '/api/classrooms/' + classroom.body.id;
    const first = await learner.post(notePath).send({ title: 'Plan', note: 'Review Python today.' }).expect(201);
    const second = await learner.post(notePath).send({ note: 'Review again tomorrow.' }).expect(201);
    const noteIds = second.body.map(({ id }: { id: string }) => id);
    await learner.put(`${notePath}/${first.body[0].id}/reminder`).send({ time: '14:00' }).expect(200);
    await learner.put(classroomPath + '/reminder').send({ time: '14:00' }).expect(200);
    await learner.put(classroomPath + '/lessons/python-1/completion').send({}).expect(200);
    await learner.post(classroomPath + '/quiz-attempts').send({ answers: [1, 2, 0] }).expect(200);
    const plan = await learner.post(classroomPath + '/study-plan').send({}).expect(200);
    const trackingId = randomUUID();
    await learner.post('/api/tracking/start').send({ id: trackingId, activity: 'Read a book', intervalMinutes: 30 }).expect(201);
    now = new Date('2026-12-24T08:05:00Z');
    const recallNote = 'Remembered the first chapter.';
    const recallFormat = [{ insert: recallNote, attributes: { italic: true } }, { insert: '\n' }];
    await learner.post(`/api/tracking/rounds/${trackingId}/finish`).send({ note: recallNote, format: recallFormat }).expect(200);
    await app.close();
    app = undefined;

    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    schemaCreated = true;

    // Reproduce a backup with an older diary schema and a late foreign key failure.
    const source = new DatabaseSync(databasePath, { enableForeignKeyConstraints: false });
    const lastAttemptId = 9_007_199_254_740_993n;
    source.exec(`
      ALTER TABLE diary_entries DROP COLUMN format;
      ALTER TABLE diary_entries DROP COLUMN locked;
      ALTER TABLE diary_entries DROP COLUMN updated_at;
      ALTER TABLE accounts DROP COLUMN journal_pin_hash;
      UPDATE quiz_attempts SET id = ${lastAttemptId};
      INSERT INTO reminder_deliveries VALUES ('missing-classroom', '2026-12-24', 1, 0, 0, NULL);
    `);
    const seed = source.prepare('INSERT INTO auth_limits VALUES (?, 1, ?)');
    for (let i = 0; i < 251; i++) seed.run(`migration-fixture-${i}`, 0);
    source.close();

    // Simulate a destination already initialized by the branch before the identity upgrade.
    const original = await openPostgres(databaseUrl.href);
    try {
      await original.run('ALTER TABLE quiz_attempts ALTER COLUMN id TYPE INTEGER');
      await original.run(`ALTER TABLE classrooms DROP CONSTRAINT classrooms_daily_minutes_check,
        ADD CONSTRAINT classrooms_daily_minutes_check CHECK (daily_minutes IN (15, 30, 45))`);
      await original.run('DROP TABLE journal_tracking_rounds, journal_push_keys, journal_push_subscriptions');
      await original.run('ALTER TABLE diary_entries DROP COLUMN locked');
      await original.run('ALTER TABLE diary_entries DROP COLUMN updated_at');
      await original.run('ALTER TABLE accounts DROP COLUMN journal_pin_hash');
      await original.run('DELETE FROM studieberry_schema_migrations WHERE version >= 2');
    } finally {
      await original.close();
    }

    const destination = await openPostgres(databaseUrl.href);
    try {
      await expect(importSqlite(databasePath, destination)).rejects.toThrow(/reminder_deliveries.*23503/);
      expect(await destination.get('SELECT COUNT(*) AS count FROM accounts')).toEqual({ count: '0' });
      expect(await destination.get('SELECT COUNT(*) AS count FROM quiz_attempts')).toEqual({ count: '0' });
      const repairedBackup = new DatabaseSync(databasePath);
      try {
        repairedBackup.exec("DELETE FROM reminder_deliveries WHERE classroom_id = 'missing-classroom'");
      } finally {
        repairedBackup.close();
      }

      expect(await importSqlite(databasePath, destination)).toMatchObject({
        accounts: 1, classrooms: 1, diary_entries: 2, diary_reminders: 1, journal_tracking_rounds: 1,
        completions: 1, quiz_attempts: 1, study_reminders: 1,
      });
      expect(await destination.get('SELECT COUNT(*) AS count FROM auth_limits WHERE expires_at = 0')).toEqual({ count: '251' });
      expect(await destination.get('SELECT id::text AS id FROM quiz_attempts')).toEqual({ id: String(lastAttemptId) });
      await expect(importSqlite(databasePath, destination)).rejects.toThrow('The destination already contains rows');
    } finally {
      await destination.close();
    }

    app = await createApp({ databaseUrl: databaseUrl.href, clock, mailer, quiet: true });
    const resumed = await request(app.getHttpServer()).get(classroomPath).set('Cookie', accountCookie).expect(200);
    expect(resumed.body.plan).toEqual(plan.body);
    const migrated = request.agent(app.getHttpServer());
    const login = await migrated.post('/api/auth/signin')
      .send({ email: credentials.email, password: credentials.password }).expect(200);
    expect(login.body.account).toMatchObject({ displayName: credentials.displayName, emailVerified: true });
    const notes = await migrated.get(notePath).expect(200);
    expect(notes.body.map(({ id }: { id: string }) => id)).toEqual(noteIds);
    expect(notes.body[0]).toMatchObject({ title: 'Plan', reminderTime: '14:00' });
    const timesheet = await migrated.get('/api/tracking/days/2026-12-24').expect(200);
    expect(timesheet.body.rounds).toMatchObject([{ id: trackingId, activity: 'Read a book', recallNote, recallFormat }]);
    const edited = await migrated.put(`${notePath}/${noteIds[0]}`).send({ note: 'Review Python variables today.' }).expect(200);
    expect(edited.body[0]).toMatchObject({ createdAt: notes.body[0].createdAt, updatedAt: now.toISOString() });
    await migrated.post(classroomPath + '/quiz-attempts').send({ answers: [1, 2, 0] }).expect(200);
    const dashboard = await migrated.get('/api/dashboard').expect(200);
    expect(dashboard.body.classrooms[0]).toMatchObject({
      completedIds: ['python-1'], bestScore: 3, quizMarks: [{ attempt: 1 }, { attempt: 2 }],
    });
    const nextAttempt = await admin.query(`SELECT MAX(id)::text AS id FROM ${schema}.quiz_attempts`);
    expect(nextAttempt.rows[0].id).toBe(String(lastAttemptId + 1n));

    now = new Date('2026-12-24T08:30:00Z');
    const reminders = app.get(Reminders);
    replica = await createApp({ databaseUrl: databaseUrl.href, clock, mailer, quiet: true });
    await Promise.all([reminders.sendDue(), replica.get(Reminders).sendDue()]);
    expect(messages).toHaveLength(2);
    expect(messages.some(({ text }) => text.includes('Review Python variables today.'))).toBe(true);
    expect((await migrated.get(notePath).expect(200)).body[0].reminderSent).toBe(true);
    await reminders.sendDue();
    expect(messages).toHaveLength(2);
    const customTime = await migrated.put(classroomPath + '/settings').send({ goal: 'Review Python', dailyMinutes: 47 }).expect(200);
    expect(customTime.body).toMatchObject({ dailyMinutes: 47, completedIds: ['python-1'] });
  } finally {
    await replica?.close();
    await app?.close();
    if (schemaCreated) await admin.query(`DROP SCHEMA ${schema} CASCADE`);
    await admin.end();
    rmSync(directory, { recursive: true, force: true });
  }
});
