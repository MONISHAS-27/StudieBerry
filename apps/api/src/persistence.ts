import { Logger } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import type { SQLInputValue } from 'node:sqlite';
import { openSqliteFile } from './database';
import { maxDailyStudyMinutes, tableSchema, trackingSchema } from './schema';

type Row = Record<string, unknown>;
type Values = SQLInputValue[];
type Changes = { changes: number };

export interface DatabaseSession {
  dialect: 'sqlite' | 'postgres';
  insertionOrder: 'rowid' | 'sequence_id';
  get<T = Row>(sql: string, ...values: Values): Promise<T | undefined>;
  all<T = Row>(sql: string, ...values: Values): Promise<T[]>;
  run(sql: string, ...values: Values): Promise<Changes>;
}

export interface Database extends DatabaseSession {
  transaction<T>(work: (tx: DatabaseSession) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function openSqlite(path: string): Database {
  const sqlite = openSqliteFile(path);
  const session: DatabaseSession = {
    dialect: 'sqlite',
    insertionOrder: 'rowid',
    async get<T>(sql: string, ...values: Values) {
      return sqlite.prepare(sql).get(...values) as T | undefined;
    },
    async all<T>(sql: string, ...values: Values) {
      return sqlite.prepare(sql).all(...values) as T[];
    },
    async run(sql, ...values) {
      return { changes: Number(sqlite.prepare(sql).run(...values).changes) };
    },
  };
  // Other requests must wait while an async transaction owns this SQLite connection.
  let tail = Promise.resolve();
  function queue<T>(work: () => T | Promise<T>) {
    const result = tail.then(work);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }
  return {
    ...session,
    get: (sql, ...values) => queue(() => session.get(sql, ...values)),
    all: (sql, ...values) => queue(() => session.all(sql, ...values)),
    run: (sql, ...values) => queue(() => session.run(sql, ...values)),
    transaction: (work) => queue(async () => {
      sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await work(session);
        sqlite.exec('COMMIT');
        return result;
      } catch (error) {
        sqlite.exec('ROLLBACK');
        throw error;
      }
    }),
    close: () => queue(() => sqlite.close()),
  };
}

function pgSession(connection: Pool | PoolClient): DatabaseSession {
  // Repository queries use ? for positional parameters and avoid literal ? operators.
  function query(sql: string, values: Values) {
    let position = 0;
    return connection.query(sql.replace(/\?/g, () => '$' + ++position), values);
  }
  return {
    dialect: 'postgres',
    insertionOrder: 'sequence_id',
    async get<T>(sql: string, ...values: Values) {
      return (await query(sql, values)).rows[0] as T | undefined;
    },
    async all<T>(sql: string, ...values: Values) {
      return (await query(sql, values)).rows as T[];
    },
    async run(sql, ...values) {
      return { changes: (await query(sql, values)).rowCount ?? 0 };
    },
  };
}

async function postgresTransaction<T>(pool: Pool, work: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  let discard = false;
  try {
    await client.query('BEGIN');
    try {
      const result = await work(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      try {
        await client.query('ROLLBACK');
      } catch {
        discard = true;
      }
      throw error;
    }
  } finally {
    client.release(discard);
  }
}

const postgresSchemaVersion = 8;

async function initializePostgres(pool: Pool) {
  await postgresTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(1948491071)');
    await client.query('CREATE TABLE IF NOT EXISTS studieberry_schema_migrations (version INTEGER PRIMARY KEY)');
    const { rows: [migration] } = await client.query<{ version: number }>(
      'SELECT version FROM studieberry_schema_migrations ORDER BY version DESC LIMIT 1',
    );
    const version = migration?.version ?? 0;
    if (version < 1) {
      await client.query(tableSchema('postgres'));
      await client.query(`
      CREATE OR REPLACE FUNCTION studieberry_clear_study_plan() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_TABLE_NAME = 'completions' THEN
          DELETE FROM study_plans WHERE classroom_id = NEW.classroom_id;
        ELSE
          DELETE FROM study_plans WHERE classroom_id = NEW.id;
        END IF;
        RETURN NEW;
      END
      $$;
      CREATE OR REPLACE TRIGGER clear_plan_on_settings_change
        AFTER UPDATE OF goal, daily_minutes ON classrooms FOR EACH ROW
        WHEN (OLD.goal IS DISTINCT FROM NEW.goal OR OLD.daily_minutes IS DISTINCT FROM NEW.daily_minutes)
        EXECUTE FUNCTION studieberry_clear_study_plan();
      CREATE OR REPLACE TRIGGER clear_plan_on_completion
        AFTER INSERT ON completions FOR EACH ROW EXECUTE FUNCTION studieberry_clear_study_plan();
      INSERT INTO studieberry_schema_migrations (version) VALUES (1);
      `);
    }
    if (version < 2) {
      // SQLite INTEGER PRIMARY KEY values are signed 64-bit integers.
      await client.query('ALTER TABLE quiz_attempts ALTER COLUMN id TYPE BIGINT');
      await client.query('INSERT INTO studieberry_schema_migrations (version) VALUES (2)');
    }
    if (version < 3) {
      await client.query(trackingSchema('postgres'));
      await client.query('INSERT INTO studieberry_schema_migrations (version) VALUES (3)');
    }
    if (version < 4) {
      await client.query('ALTER TABLE journal_tracking_rounds ADD COLUMN IF NOT EXISTS recall_format TEXT');
      await client.query('INSERT INTO studieberry_schema_migrations (version) VALUES (4)');
    }
    if (version < 5) {
      await client.query('ALTER TABLE journal_tracking_rounds ADD COLUMN IF NOT EXISTS push_count INTEGER NOT NULL DEFAULT 0');
      await client.query('INSERT INTO studieberry_schema_migrations (version) VALUES (5)');
    }
    if (version < 6) {
      await client.query(`ALTER TABLE classrooms
        DROP CONSTRAINT IF EXISTS classrooms_daily_minutes_check,
        ADD CONSTRAINT classrooms_daily_minutes_check CHECK (daily_minutes BETWEEN 1 AND ${maxDailyStudyMinutes})`);
      await client.query('INSERT INTO studieberry_schema_migrations (version) VALUES (6)');
    }
    if (version < 7) {
      await client.query('ALTER TABLE accounts ADD COLUMN IF NOT EXISTS journal_pin_hash TEXT');
      await client.query('ALTER TABLE diary_entries ADD COLUMN IF NOT EXISTS locked INTEGER NOT NULL DEFAULT 0 CHECK (locked IN (0, 1))');
      await client.query('INSERT INTO studieberry_schema_migrations (version) VALUES (7)');
    }
    if (version < 8) {
      await client.query('ALTER TABLE diary_entries ADD COLUMN IF NOT EXISTS updated_at TEXT');
      await client.query('INSERT INTO studieberry_schema_migrations (version) VALUES (8)');
    }
  });
}

export interface PostgresOptions {
  maxConnections?: number;
  attachPool?: (pool: Pool) => void;
  schema?: 'migrate' | 'verify';
  onSchemaCheck?: (milliseconds: number) => void;
}

export async function openPostgres(connectionString: string, options: PostgresOptions = {}): Promise<Database> {
  const pool = new Pool({ connectionString, connectionTimeoutMillis: 10_000, max: options.maxConnections });
  pool.on('error', () => new Logger('PostgreSQL').error('An idle PostgreSQL connection failed.'));
  try {
    if (options.schema === 'verify') {
      const start = performance.now();
      try {
        const { rows: [schema] } = await pool.query<{ version: number }>(
          'SELECT version FROM studieberry_schema_migrations ORDER BY version DESC LIMIT 1',
        );
        if ((schema?.version ?? 0) < postgresSchemaVersion) throw new Error('StudieBerry database migration required.');
      } catch (error) {
        if ((error as { code?: string }).code === '42P01') throw new Error('StudieBerry database migration required.', { cause: error });
        throw error;
      }
      options.onSchemaCheck?.(performance.now() - start);
    } else {
      await initializePostgres(pool);
    }
    options.attachPool?.(pool);
  } catch (error) {
    await pool.end();
    throw error;
  }
  return {
    ...pgSession(pool),
    transaction: (work) => postgresTransaction(pool, (client) => work(pgSession(client))),
    close: () => pool.end(),
  };
}
