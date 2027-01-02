import { ConflictException, Logger, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import type { Database } from './persistence';
import { indiaDay } from './database';
import type { Learning } from './learning';
import type { Mailer } from './mail';
import type { ReminderJobs } from './reminder-jobs';

const indiaTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const claimDuration = 120_000;
const retryDelay = 5 * 60_000;
const maxAttempts = 3;
const dayMs = 86_400_000;
const diaryReminderSubjects = [
  'Hey, your past self has something to tell you!',
  "You've got a little message from yourself.",
  'Special delivery from your past self!',
  'You wrote it for a reason. Make it happen!',
  'Some thoughts deserve a second visit.',
];

type DueReminder = { classroom_id: string; session_id: string; email: string };
type PendingDelivery = { retry_at: number | string; lease_until: number | string };

function indiaTimestamp(day: string, time: string) {
  return Date.parse(`${day}T${time}:00+05:30`);
}

export class Reminders {
  private readonly logger = new Logger(Reminders.name);
  private timer?: NodeJS.Timeout;
  private sending?: Promise<void>;
  private closed = false;

  constructor(private db: Database, private learning: Learning, private mailer?: Mailer,
    private clock = () => new Date(), private jobs?: ReminderJobs, private hosted = false) {}

  private requireDelivery() {
    if (!this.mailer) throw new ServiceUnavailableException('Email delivery is not configured.');
    if (this.hosted && !this.jobs) throw new ServiceUnavailableException('Scheduled reminders are not configured.');
  }

  private async enqueue(times: number[]) {
    if (!this.jobs || times.length === 0) return;
    try {
      await this.jobs.enqueue(times);
    } catch {
      this.logger.warn('The reminder scheduler did not accept a wake-up.');
      throw new ServiceUnavailableException('The reminder scheduler is unavailable. Try again shortly.');
    }
  }

  async get(sessionId: string, classroomId: string) {
    await this.learning.savedClassroom(sessionId, classroomId);
    const saved = await this.db.get('SELECT reminder_time FROM study_reminders WHERE classroom_id = ?', classroomId);
    return { time: typeof saved?.reminder_time === 'string' ? saved.reminder_time : null };
  }

  async set(sessionId: string, classroomId: string, time: string | null, emailVerified: boolean) {
    await this.db.transaction(async (tx) => {
      const classroom = await this.learning.savedClassroom(sessionId, classroomId, tx);
      if (time === null) {
        await tx.run('DELETE FROM study_reminders WHERE classroom_id = ?', classroomId);
      } else {
        this.requireDelivery();
        if (!emailVerified) throw new ConflictException('Verify your email before scheduling reminders.');
        if (classroom.archived || (await this.learning.summary(classroom, undefined, tx)).isComplete) {
          throw new ConflictException('Reminders are available for classrooms you are still studying.');
        }
        await tx.run(`
          INSERT INTO study_reminders (classroom_id, reminder_time) VALUES (?, ?)
          ON CONFLICT(classroom_id) DO UPDATE SET reminder_time = excluded.reminder_time
        `, classroomId, time);
        if (this.jobs) {
          const now = this.clock();
          const tomorrow = new Date(now.getTime() + dayMs);
          await this.enqueue([indiaTimestamp(indiaDay(now), time), indiaTimestamp(indiaDay(tomorrow), time)]);
        }
      }
    });
    return { time };
  }

  async setDiary(sessionId: string, day: string, noteId: string, time: string | null, emailVerified: boolean) {
    await this.db.transaction(async (tx) => {
      const entry = await tx.get('SELECT locked FROM diary_entries WHERE id = ? AND session_id = ? AND day = ?', noteId, sessionId, day);
      if (!entry) throw new NotFoundException('Diary note not found.');
      if (Number(entry.locked)) throw new ConflictException('Unlock this note before changing its reminder.');
      const now = this.clock();
      const today = indiaDay(now);
      const stamp = now.getTime();
      if (day < today) throw new ConflictException('Diary reminders are available for today and future dates.');
      const deliveryStarted = 'This reminder has already been sent or is being sent.';

      if (time === null) {
        const { changes } = await tx.run('DELETE FROM diary_reminders WHERE note_id = ? AND sent_at IS NULL AND lease_until <= ?', noteId, stamp);
        if (!changes && await tx.get('SELECT 1 FROM diary_reminders WHERE note_id = ?', noteId)) {
          throw new ConflictException(deliveryStarted);
        }
        return;
      }
      if (day === today && time <= indiaTime.format(now)) {
        throw new ConflictException('Choose a reminder time later than the current time in India.');
      }
      this.requireDelivery();
      if (!emailVerified) throw new ConflictException('Verify your email before scheduling reminders.');
      const { changes } = await tx.run(`
        INSERT INTO diary_reminders (note_id, reminder_time) VALUES (?, ?)
        ON CONFLICT(note_id) DO UPDATE SET reminder_time = excluded.reminder_time, sent_at = NULL,
          attempts = 0, lease_until = 0, retry_at = 0
        WHERE diary_reminders.lease_until <= ?
      `, noteId, time, stamp);
      if (!changes) throw new ConflictException('This reminder is being sent. Try again shortly.');
      const due = indiaTimestamp(day, time);
      if (this.jobs && due - stamp <= 2 * dayMs) await this.enqueue([due]);
    });
    return this.learning.diaryDay(sessionId, day);
  }

  async runHosted(recover = false) {
    if (!this.jobs) throw new ServiceUnavailableException('Scheduled reminders are not configured.');
    await this.sendDue();
    const now = this.clock();
    const today = indiaDay(now);
    const pending = await this.db.all<PendingDelivery>(`
      SELECT retry_at, lease_until FROM reminder_deliveries
      WHERE day = ? AND sent_at IS NULL AND attempts < ?
      UNION ALL
      SELECT reminder.retry_at, reminder.lease_until FROM diary_reminders AS reminder
      JOIN diary_entries AS entry ON entry.id = reminder.note_id
      WHERE entry.day = ? AND reminder.sent_at IS NULL AND reminder.attempts > 0 AND reminder.attempts < ?
    `, today, maxAttempts, today, maxAttempts);
    const times = pending.map(({ retry_at, lease_until }) => Math.max(Number(retry_at), Number(lease_until)));
    if (recover) {
      const tomorrow = indiaDay(new Date(now.getTime() + dayMs));
      const [daily, diary] = await Promise.all([
        this.db.all<{ reminder_time: string }>('SELECT DISTINCT reminder_time FROM study_reminders'),
        this.db.all<{ day: string; reminder_time: string }>(`
          SELECT DISTINCT entry.day, reminder.reminder_time FROM diary_reminders AS reminder
          JOIN diary_entries AS entry ON entry.id = reminder.note_id
          WHERE entry.day IN (?, ?) AND reminder.sent_at IS NULL AND reminder.attempts = 0
        `, today, tomorrow),
      ]);
      for (const { reminder_time } of daily) {
        times.push(indiaTimestamp(today, reminder_time), indiaTimestamp(tomorrow, reminder_time));
      }
      for (const { day, reminder_time } of diary) times.push(indiaTimestamp(day, reminder_time));
    }
    await this.enqueue([...new Set(times.filter((time) => time > now.getTime()))]);
  }

  start() {
    if (!this.mailer || this.timer) return;
    const check = () => { void this.sendDue().catch(() => this.logger.error('The study reminder check failed.')); };
    this.timer = setInterval(check, 30_000);
    this.timer.unref();
    check();
  }

  async close() {
    this.closed = true;
    clearInterval(this.timer);
    await this.sending?.catch(() => undefined);
  }

  sendDue() {
    if (!this.mailer || this.closed) return Promise.resolve();
    return this.sending ??= Promise.allSettled([this.deliver(this.mailer), this.deliverDiary(this.mailer)])
      .then((results) => {
        for (const result of results) {
          if (result.status === 'rejected') throw result.reason;
        }
      }).finally(() => { this.sending = undefined; });
  }

  private async deliverDiary(mailer: Mailer) {
    const now = this.clock();
    const day = indiaDay(now);
    const due = await this.db.all<{ note_id: string }>(`
      SELECT reminder.note_id FROM diary_reminders AS reminder
      JOIN diary_entries AS entry ON entry.id = reminder.note_id
      JOIN accounts ON accounts.session_id = entry.session_id
      WHERE entry.day = ? AND reminder.reminder_time <= ? AND accounts.verified_at IS NOT NULL
        AND reminder.sent_at IS NULL AND reminder.attempts < ? AND reminder.lease_until <= ? AND reminder.retry_at <= ?
      ORDER BY reminder.reminder_time
    `, day, indiaTime.format(now), maxAttempts, now.getTime(), now.getTime());
    const claim = `
      UPDATE diary_reminders SET attempts = attempts + 1, lease_until = ?
      WHERE note_id = ? AND reminder_time <= ? AND sent_at IS NULL AND attempts < ? AND lease_until <= ? AND retry_at <= ?
      RETURNING reminder_time
    `;
    const entry = `
      SELECT CASE WHEN diary_entries.locked = 1 THEN 'Open Study Journal and enter your PIN to read this note.'
        ELSE diary_entries.note END AS note, accounts.email FROM diary_entries
      JOIN accounts ON accounts.session_id = diary_entries.session_id
      WHERE diary_entries.id = ? AND accounts.verified_at IS NOT NULL
    `;

    for (const { note_id: id } of due) {
      const attemptTime = this.clock();
      if (this.closed || indiaDay(attemptTime) !== day) break;
      const stamp = attemptTime.getTime();
      const lease = stamp + claimDuration;
      const saved = await this.db.get(entry, id);
      if (!saved) continue;
      const claimed = await this.db.get<{ reminder_time: string }>(claim, lease, id, indiaTime.format(attemptTime), maxAttempts, stamp, stamp);
      if (!claimed) continue;
      try {
        const subjectIndex = Number.parseInt(String(id).slice(0, 8), 16) % diaryReminderSubjects.length;
        await mailer.send({ to: String(saved.email), subject: diaryReminderSubjects[subjectIndex],
          text: `Hey, future me!\n\nHere's what I wanted you to remember.\n\n${saved.note}\n\n— Your past self\n\nSent by StudieBerry for your ${day} diary entry.`,
          messageId: `<learnmate-diary-${id}-${claimed.reminder_time.replace(':', '')}@${mailer.baseUrl.hostname}>`,
        });
        await this.db.run('UPDATE diary_reminders SET sent_at = ?, lease_until = 0 WHERE note_id = ? AND lease_until = ?', this.clock().getTime(), id, lease);
      } catch {
        await this.db.run('UPDATE diary_reminders SET retry_at = ?, lease_until = 0 WHERE note_id = ? AND lease_until = ?', this.clock().getTime() + retryDelay, id, lease);
        this.logger.warn('The SMTP server could not deliver a study diary reminder.');
      }
    }
  }

  private async deliver(mailer: Mailer) {
    const now = this.clock();
    const day = indiaDay(now);
    const due = await this.db.all<DueReminder>(`
      SELECT reminders.classroom_id, classrooms.session_id, accounts.email FROM study_reminders AS reminders
      JOIN classrooms ON classrooms.id = reminders.classroom_id
      JOIN accounts ON accounts.session_id = classrooms.session_id
      LEFT JOIN archived_classrooms ON archived_classrooms.classroom_id = classrooms.id
      LEFT JOIN reminder_deliveries AS delivery ON delivery.classroom_id = reminders.classroom_id AND delivery.day = ?
      WHERE reminders.reminder_time <= ? AND accounts.verified_at IS NOT NULL AND archived_classrooms.classroom_id IS NULL
        AND (delivery.classroom_id IS NULL OR (delivery.sent_at IS NULL AND delivery.attempts < ?
          AND delivery.lease_until <= ? AND delivery.retry_at <= ?))
    `, day, indiaTime.format(now), maxAttempts, now.getTime(), now.getTime());

    for (const { classroom_id: id, session_id: session, email } of due) {
      if (this.closed || indiaDay(this.clock()) !== day) break;
      const plan = await this.learning.reminderPlan(session, id).catch((error: unknown) => {
        if (!(error instanceof NotFoundException)) throw error;
      });
      if (!plan || this.closed) continue;
      const attemptTime = this.clock();
      if (indiaDay(attemptTime) !== day) break;
      const stamp = attemptTime.getTime();
      const lease = stamp + claimDuration;
      const claim = await this.db.get(`
        INSERT INTO reminder_deliveries (classroom_id, day, attempts, lease_until, retry_at)
        SELECT classroom_id, ?, 1, ?, 0 FROM study_reminders WHERE classroom_id = ? AND reminder_time <= ?
          AND NOT EXISTS (SELECT 1 FROM archived_classrooms WHERE archived_classrooms.classroom_id = study_reminders.classroom_id)
        ON CONFLICT(classroom_id, day) DO UPDATE SET attempts = reminder_deliveries.attempts + 1, lease_until = excluded.lease_until
        WHERE reminder_deliveries.sent_at IS NULL AND reminder_deliveries.attempts < ?
          AND reminder_deliveries.lease_until <= ? AND reminder_deliveries.retry_at <= ?
        RETURNING attempts
      `, day, lease, id, indiaTime.format(attemptTime), maxAttempts, stamp, stamp);
      if (!claim) continue;

      try {
        const url = new URL(`/classrooms/${id}`, mailer.baseUrl);
        const steps = plan.steps.map(({ minutes, task }, index) => `${index + 1}. ${minutes} min — ${task}`).join('\n');
        await mailer.send({ to: email, subject: `StudieBerry reminder for ${plan.subject}`,
          text: `Your ${plan.subject} study plan for ${day}\n\nGoal: ${plan.goal}\n\n${steps}\n\nOpen your classroom to study or turn off reminders.\n${url.href}`,
          messageId: `<learnmate-${id}-${day}@${mailer.baseUrl.hostname}>`,
        });
        await this.db.run('UPDATE reminder_deliveries SET sent_at = ?, lease_until = 0 WHERE classroom_id = ? AND day = ? AND lease_until = ?', this.clock().getTime(), id, day, lease);
      } catch {
        await this.db.run('UPDATE reminder_deliveries SET retry_at = ?, lease_until = 0 WHERE classroom_id = ? AND day = ? AND lease_until = ?', this.clock().getTime() + retryDelay, id, day, lease);
        this.logger.warn('The SMTP server could not deliver a study reminder.');
      }
    }
  }
}
