import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { classroomTableSchema, tableSchema, trackingSchema } from './schema';

export function openSqliteFile(path: string) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA foreign_keys = OFF;
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
  `);
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(tableSchema('sqlite') + trackingSchema('sqlite'));
    const columns = db.prepare('PRAGMA table_info(accounts)').all();
    if (!columns.some(({ name }) => name === 'display_name')) {
      db.exec('ALTER TABLE accounts ADD COLUMN display_name TEXT');
    }
    if (!columns.some(({ name }) => name === 'journal_pin_hash')) {
      db.exec('ALTER TABLE accounts ADD COLUMN journal_pin_hash TEXT');
    }
    const classroomColumns = db.prepare('PRAGMA table_info(classrooms)').all();
    if (!classroomColumns.some(({ name }) => name === 'draft')) {
      db.exec('ALTER TABLE classrooms ADD COLUMN draft INTEGER NOT NULL DEFAULT 0 CHECK (draft IN (0, 1))');
    }
    const classroomSchema = db.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'classrooms'").get()?.sql;
    if (typeof classroomSchema === 'string' && /daily_minutes\s+IN\s*\(/i.test(classroomSchema)) {
      // Rebuild the table in place so dependent rows and the classroom insertion order survive the old CHECK removal.
      db.exec(`
        ${classroomTableSchema('sqlite', 'classrooms_with_custom_minutes')}
        INSERT INTO classrooms_with_custom_minutes (rowid, id, session_id, subject_id, goal, daily_minutes, created_at, draft)
        SELECT rowid, id, session_id, subject_id, goal, daily_minutes, created_at, draft FROM classrooms;
        DROP TABLE classrooms;
        ALTER TABLE classrooms_with_custom_minutes RENAME TO classrooms;
      `);
      if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error('Invalid foreign keys after updating classroom study times.');
    }
    db.exec(`
      CREATE TRIGGER IF NOT EXISTS clear_plan_on_settings_change
      AFTER UPDATE OF goal, daily_minutes ON classrooms
      WHEN OLD.goal <> NEW.goal OR OLD.daily_minutes <> NEW.daily_minutes
      BEGIN
        DELETE FROM study_plans WHERE classroom_id = NEW.id;
      END;

      CREATE TRIGGER IF NOT EXISTS clear_plan_on_completion
      AFTER INSERT ON completions
      BEGIN
        DELETE FROM study_plans WHERE classroom_id = NEW.classroom_id;
      END;
    `);
    const diaryColumns = db.prepare('PRAGMA table_info(diary_entries)').all();
    if (!diaryColumns.some(({ name }) => name === 'title')) {
      db.exec('ALTER TABLE diary_entries ADD COLUMN title TEXT');
    }
    if (!diaryColumns.some(({ name }) => name === 'format')) {
      db.exec('ALTER TABLE diary_entries ADD COLUMN format TEXT');
    }
    if (!diaryColumns.some(({ name }) => name === 'locked')) {
      db.exec('ALTER TABLE diary_entries ADD COLUMN locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1))');
    }
    if (!diaryColumns.some(({ name }) => name === 'updated_at')) {
      db.exec('ALTER TABLE diary_entries ADD COLUMN updated_at TEXT');
    }
    const trackingColumns = db.prepare('PRAGMA table_info(journal_tracking_rounds)').all();
    if (!trackingColumns.some(({ name }) => name === 'recall_format')) {
      db.exec('ALTER TABLE journal_tracking_rounds ADD COLUMN recall_format TEXT');
    }
    if (!trackingColumns.some(({ name }) => name === 'push_count')) {
      db.exec('ALTER TABLE journal_tracking_rounds ADD COLUMN push_count INTEGER NOT NULL DEFAULT 0');
    }
    db.exec('COMMIT; PRAGMA foreign_keys = ON;');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
  return db;
}

const indiaDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
});

export function indiaDay(date: Date) {
  return indiaDate.format(date);
}

export function activityDays(now: Date, completions: string[], passes: string[]) {
  const today = new Date(`${indiaDay(now)}T00:00:00Z`);
  const days = Array.from({ length: 7 }, (_, index) => {
    const date = new Date(today);
    date.setUTCDate(date.getUTCDate() - (6 - index));
    return { date: date.toISOString().slice(0, 10), lessons: 0, quizzes: 0 };
  });

  for (const [events, field] of [[completions, 'lessons'], [passes, 'quizzes']] as const) {
    for (const timestamp of events) {
      const eventDate = indiaDay(new Date(timestamp));
      const day = days.find(({ date }) => date === eventDate);
      if (day) day[field] += 1;
    }
  }
  return days;
}
