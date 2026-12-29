import { ConflictException, NotFoundException } from '@nestjs/common';
import { indiaDay } from './database';
import type { Database, DatabaseSession } from './persistence';
import { recallFollowUps, TrackingNotifications } from './tracking-notifications';

type RoundStart = { id: string; activity: string; intervalMinutes: number; pushId?: string };
type RoundEnd = { note: string; format?: object[]; nextId?: string };
type Row = {
  id: string; day: string; activity: string; interval_minutes: number;
  started_at: number | string; due_at: number | string; finished_at: number | string | null;
  recall_note: string | null; recall_format: string | null; push_id: string | null;
};

function view(row: Row) {
  return {
    id: row.id, day: row.day, activity: row.activity, intervalMinutes: row.interval_minutes,
    startedAt: Number(row.started_at), dueAt: Number(row.due_at),
    finishedAt: row.finished_at === null ? null : Number(row.finished_at), recallNote: row.recall_note,
    ...(row.recall_format ? { recallFormat: JSON.parse(row.recall_format) } : {}),
  };
}

export class JournalTracking {
  constructor(private db: Database, readonly notifications: TrackingNotifications, private clock = () => new Date()) {}

  private activeRound(db: DatabaseSession, sessionId: string) {
    return db.get<Row>('SELECT * FROM journal_tracking_rounds WHERE session_id = ? AND finished_at IS NULL', sessionId);
  }

  private status(row?: Row, notificationScheduled = false) {
    return {
      round: row ? view(row) : null, serverNow: this.clock().getTime(),
      recallFollowUps: row ? recallFollowUps(Number(row.due_at)) : [],
      pushAvailable: this.notifications.available, notificationScheduled,
    };
  }

  async active(sessionId: string) {
    return this.status(await this.activeRound(this.db, sessionId));
  }

  async day(sessionId: string, day: string) {
    const startAt = Date.parse(`${day}T00:00:00+05:30`);
    const endAt = startAt + 24 * 60 * 60_000;
    const previousDay = indiaDay(new Date(startAt - 1));
    const rows = await this.db.all<Row>(`
      SELECT * FROM journal_tracking_rounds WHERE session_id = ?
        AND (day = ? OR (day = ? AND COALESCE(finished_at, due_at) > ?))
      ORDER BY started_at, id
    `, sessionId, day, previousDay, startAt);
    return { rounds: rows.map(view), startAt, endAt, serverNow: this.clock().getTime() };
  }

  private async lock(tx: DatabaseSession, sessionId: string) {
    if (tx.dialect === 'postgres') await tx.get('SELECT id FROM sessions WHERE id = ? FOR UPDATE', sessionId);
  }

  private async insert(tx: DatabaseSession, sessionId: string, { id, activity, intervalMinutes }: RoundStart,
    now: Date, pushId: string | null) {
    const startedAt = now.getTime();
    const row = await tx.get<Row>(`
      INSERT INTO journal_tracking_rounds (id, session_id, day, activity, interval_minutes, started_at, due_at, push_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING RETURNING *
    `, id, sessionId, indiaDay(now), activity, intervalMinutes, startedAt, startedAt + intervalMinutes * 60_000, pushId);
    if (!row) throw new ConflictException('A tracking round already exists. Reopen the journal to see it.');
    return row;
  }

  async start(sessionId: string, login: string, input: RoundStart) {
    const device = await this.notifications.ownedDevice(sessionId, login, input.pushId);
    const row = await this.db.transaction(async (tx) => {
      await this.lock(tx, sessionId);
      const current = await this.activeRound(tx, sessionId);
      if (current?.id === input.id) return current;
      if (current) throw new ConflictException('Finish your current tracking round before starting another.');
      return this.insert(tx, sessionId, input, this.clock(), device);
    });
    const due = Number(row.due_at);
    const scheduled = this.clock().getTime() < due && await this.notifications.schedule(row.push_id, due);
    return this.status(row, scheduled);
  }

  async finish(sessionId: string, id: string, input: RoundEnd) {
    const next = await this.db.transaction(async (tx) => {
      await this.lock(tx, sessionId);
      const row = await tx.get<Row>('SELECT * FROM journal_tracking_rounds WHERE id = ? AND session_id = ?', id, sessionId);
      if (!row) throw new NotFoundException('Tracking round not found.');
      if (row.finished_at !== null) return this.activeRound(tx, sessionId);
      const now = this.clock();
      const due = Number(row.due_at);
      if (input.nextId && now.getTime() < due) throw new ConflictException('Wait for this round to end before continuing.');
      const end = Math.max(Number(row.started_at), Math.min(now.getTime(), due));
      const format = input.note.trim() && input.format ? JSON.stringify(input.format) : null;
      const note = format ? input.note : input.note.trim() || null;
      await tx.run('UPDATE journal_tracking_rounds SET finished_at = ?, recall_note = ?, recall_format = ? WHERE id = ?', end, note, format, id);
      if (!input.nextId) return;
      return this.insert(tx, sessionId, { id: input.nextId, activity: row.activity, intervalMinutes: row.interval_minutes }, now, row.push_id);
    });
    const scheduled = next ? await this.notifications.schedule(next.push_id, Number(next.due_at)) : false;
    return this.status(next, scheduled);
  }

  sendDue() { return this.notifications.sendDue(this.clock().getTime()); }
}
