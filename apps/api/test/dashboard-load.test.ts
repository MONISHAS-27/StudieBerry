import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { Learning } from '../src/learning';
import { openPostgres, openSqlite, type Database } from '../src/persistence';

async function verifyReadBudget(db: Database) {
  const session = randomUUID();
  const otherSession = randomUUID();
  const now = '2026-12-30T10:00:00.000Z';
  const learning = new Learning(db, undefined, () => new Date(now));
  await db.run('INSERT INTO sessions (id) VALUES (?), (?)', session, otherSession);
  const all = vi.spyOn(db, 'all');
  const get = vi.spyOn(db, 'get');
  expect((await learning.dashboard(session)).classrooms).toEqual([]);
  expect(all.mock.calls.length + get.mock.calls.length).toBeLessThanOrEqual(4);

  const cutoff = 9_007_199_254_740_992n;
  const builtIn = await learning.create(session, { subjectId: 'python', goal: 'Learn Python', dailyMinutes: 15 });
  const other = await learning.create(otherSession, { subjectId: 'python', goal: 'Learn Python', dailyMinutes: 15 });
  for (let index = 0; index < 24; index++) {
    const id = `custom-${index}`;
    await db.run('INSERT INTO classrooms (id, session_id, subject_id, goal, daily_minutes, created_at, draft) VALUES (?, ?, ?, ?, ?, ?, ?)',
      id, session, id, 'Study for a test', 15, now, index === 23 ? 1 : 0);
    const lesson = { id: 'lesson-1', title: 'First lesson' };
    await db.run('INSERT INTO custom_subjects (classroom_id, session_id, topic_key, payload) VALUES (?, ?, ?, ?)', id, session, id,
      JSON.stringify({ id, source: null, title: `Custom ${index}`, category: 'Custom subjects', description: 'Test subject',
        lessons: [lesson], roadmap: [{ ...lesson, parentId: null }], quizAfterAttemptId: cutoff.toString() }));
    await db.run('INSERT INTO completions (classroom_id, lesson_id, completed_at) VALUES (?, ?, ?)', id, lesson.id, now);
  }
  await db.run('INSERT INTO archived_classrooms (classroom_id) VALUES (?)', 'custom-0');
  await db.run('INSERT INTO quiz_attempts (id, classroom_id, score, attempted_at) VALUES (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?), (?, ?, ?, ?)',
    cutoff, 'custom-0', 3, '2026-12-29T10:00:00.000Z', cutoff + 1n, 'custom-0', 2, now,
    cutoff - 1n, 'custom-1', 3, '2026-12-29T10:00:00.000Z', cutoff + 2n, 'custom-1', 1, now);

  all.mockClear();
  get.mockClear();
  const dashboard = await learning.dashboard(session);
  expect(all.mock.calls.length + get.mock.calls.length).toBeLessThanOrEqual(4);
  expect(dashboard.classrooms).toHaveLength(24);
  expect(dashboard.classrooms.map(({ id }) => id)).not.toContain(other.id);
  expect(dashboard.classrooms.find(({ id }) => id === builtIn.id)).toBeDefined();
  expect(dashboard.classrooms.find(({ id }) => id === 'custom-0')).toMatchObject({ archived: true, bestScore: 3, isComplete: true });
  expect(dashboard.classrooms.find(({ id }) => id === 'custom-1')).toMatchObject({ bestScore: 3, isComplete: false });
  expect(dashboard.days.at(-2)?.quizzes).toBe(2);
  expect(dashboard.days.at(-1)?.quizzes).toBe(0);

  all.mockClear();
  get.mockClear();
  expect(await learning.list(session)).toHaveLength(24);
  expect(all.mock.calls.length + get.mock.calls.length).toBeLessThanOrEqual(3);
}

it('keeps the dashboard and courses query counts fixed in SQLite', async () => {
  const db = openSqlite(':memory:');
  try {
    await verifyReadBudget(db);
  } finally {
    await db.close();
  }
});

const postgresUrl = process.env.TEST_DATABASE_URL;
it.skipIf(!postgresUrl)('verifies a release schema read-only and keeps query counts fixed in PostgreSQL', async () => {
  const schema = `studieberry_load_${randomUUID().replaceAll('-', '')}`;
  const admin = new Client({ connectionString: postgresUrl });
  const scoped = new URL(postgresUrl!);
  scoped.searchParams.set('options', `-c search_path=${schema}`);
  await admin.connect();
  try {
    await admin.query(`CREATE SCHEMA ${schema}`);
    await expect(openPostgres(scoped.href, { schema: 'verify' })).rejects.toThrow('migration required');
    const db = await openPostgres(scoped.href);
    try {
      await verifyReadBudget(db);
    } finally {
      await db.close();
    }
    scoped.searchParams.set('options', `-c search_path=${schema} -c default_transaction_read_only=on`);
    const verified = await openPostgres(scoped.href, { schema: 'verify' });
    await verified.close();
  } finally {
    await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin.end();
  }
});
