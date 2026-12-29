import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { PushSubscription, SendResult, WebPushError, sendNotification } from 'web-push';
import type { Database } from './persistence';
import type { ReminderJobs } from './reminder-jobs';

type StoredKeys = { public_key: string; private_key: string };
type Device = { push_id: string; login_hash: string; endpoint: string; p256dh: string; auth: string };
type PendingPush = Device & { round_id: string; push_count: number; push_attempts: number };
export type TrackingPushSender = (subscription: PushSubscription, payload: string, options: Parameters<typeof sendNotification>[2]) => Promise<SendResult | void>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const retryMs = 60_000;
const followUpMs = 5 * 60_000;
const maxPushes = 3;
const maxAttempts = 3;
const messageLifetimeMs = 60 * 60_000;

export function recallFollowUps(due: number) {
  return [due + followUpMs, due + 2 * followUpMs];
}

function allowedEndpoint(endpoint: string) {
  const url = new URL(endpoint);
  const host = url.hostname;
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash && (
    host === 'fcm.googleapis.com' || host === 'updates.push.services.mozilla.com' ||
    host.endsWith('.push.apple.com') || host.endsWith('.notify.windows.com')
  );
}

export class TrackingNotifications {
  constructor(private db: Database, private jobs?: ReminderJobs, private subject?: string,
    private send?: TrackingPushSender) {}

  get available() { return Boolean(this.jobs && this.subject); }

  private async keys(): Promise<StoredKeys> {
    const lookup = 'SELECT public_key, private_key FROM journal_push_keys WHERE id = 1';
    const stored = await this.db.get<StoredKeys>(lookup);
    if (stored) return stored;
    // The Vercel handler is CommonJS and web-push is an ES module.
    const { generateVAPIDKeys } = await import('web-push');
    const { publicKey, privateKey } = generateVAPIDKeys();
    await this.db.run('INSERT INTO journal_push_keys (id, public_key, private_key) VALUES (1, ?, ?) ON CONFLICT(id) DO NOTHING', publicKey, privateKey);
    return (await this.db.get<StoredKeys>(lookup))!;
  }

  async publicKey() {
    if (!this.available) throw new ServiceUnavailableException('Phone notifications are unavailable.');
    return { publicKey: (await this.keys()).public_key };
  }

  async register(sessionId: string, login: string, subscription: Pick<PushSubscription, 'endpoint' | 'keys'>) {
    if (!this.available) throw new ServiceUnavailableException('Phone notifications are unavailable.');
    const { endpoint, keys } = subscription;
    if (!allowedEndpoint(endpoint)) throw new BadRequestException('This browser’s notification service is unsupported.');
    const id = hash(endpoint);
    await this.db.run(`
      INSERT INTO journal_push_subscriptions (id, session_id, login_hash, endpoint, p256dh, auth) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET session_id = excluded.session_id, login_hash = excluded.login_hash,
        p256dh = excluded.p256dh, auth = excluded.auth
    `, id, sessionId, hash(login), endpoint, keys.p256dh, keys.auth);
    return { id };
  }

  async ownedDevice(sessionId: string, login: string, pushId?: string) {
    if (!this.available || !pushId) return null;
    const device = await this.db.get('SELECT 1 FROM journal_push_subscriptions WHERE id = ? AND session_id = ? AND login_hash = ?',
      pushId, sessionId, hash(login));
    return device ? pushId : null;
  }

  async schedule(pushId: string | null, due: number) {
    return pushId ? this.enqueue([due, ...recallFollowUps(due)]) : false;
  }

  private async enqueue(times: number[]) {
    if (!this.jobs) return false;
    try {
      await this.jobs.enqueue(times);
      return true;
    } catch {
      console.warn('StudieBerry could not schedule a recall notification.');
      return false;
    }
  }

  async sendDue(now: number) {
    if (!this.subject || !this.jobs) return;
    const recipients = await this.db.all<PendingPush>(`
      SELECT r.id AS round_id, r.push_count, r.push_attempts, s.id AS push_id, s.login_hash, s.endpoint, s.p256dh, s.auth
      FROM journal_tracking_rounds r JOIN journal_push_subscriptions s ON s.id = r.push_id AND s.session_id = r.session_id
      JOIN auth_sessions a ON a.token_hash = s.login_hash AND a.expires_at > ?
      WHERE r.finished_at IS NULL AND r.due_at <= ? AND r.due_at > ?
        AND r.push_sent_at IS NULL AND r.push_count < ? AND r.push_attempts < ? AND r.push_after <= ?
      ORDER BY r.due_at LIMIT 20
    `, now, now, now - messageLifetimeMs, maxPushes, maxAttempts, now);
    if (!recipients.length) return;
    const keys = await this.keys();
    const subject = this.subject;
    const send = this.send ?? (await import('web-push')).sendNotification;
    const wakeTimes = await Promise.all(recipients.map(async ({ round_id, push_count, push_attempts, push_id, login_hash, endpoint, p256dh, auth }) => {
      const retryAt = now + retryMs;
      const { changes } = await this.db.run(`
        UPDATE journal_tracking_rounds SET push_attempts = push_attempts + 1, push_after = ?
        WHERE id = ? AND finished_at IS NULL AND push_sent_at IS NULL AND push_count = ? AND push_attempts = ? AND push_after <= ?
      `, retryAt, round_id, push_count, push_attempts, now);
      if (!changes) return;
      try {
        await send({ endpoint, keys: { p256dh, auth } }, JSON.stringify({ roundId: round_id }), {
          TTL: followUpMs / 1000, timeout: 8000, vapidDetails: { subject, publicKey: keys.public_key, privateKey: keys.private_key },
        });
      } catch (error) {
        const status = (error as Partial<WebPushError> | null)?.statusCode;
        if (status === 404 || status === 410) {
          await this.db.run('DELETE FROM journal_push_subscriptions WHERE id = ? AND login_hash = ?', push_id, login_hash);
          return;
        }
        console.warn('StudieBerry recall notification failed.', { status: Number.isInteger(status) ? status : undefined });
        return push_attempts + 1 < maxAttempts ? retryAt : undefined;
      }
      const complete = push_count + 1 === maxPushes;
      const nextAt = now + followUpMs;
      const updated = await this.db.run(`
        UPDATE journal_tracking_rounds SET push_count = push_count + 1, push_attempts = 0, push_after = ?, push_sent_at = ?
        WHERE id = ? AND finished_at IS NULL AND push_sent_at IS NULL AND push_count = ? AND push_after = ?
      `, nextAt, complete ? now : null, round_id, push_count, retryAt);
      return !complete && updated.changes ? nextAt : undefined;
    }));
    if (recipients.length === 20) wakeTimes.push(now + retryMs);
    const times = wakeTimes.filter((time) => time !== undefined);
    if (times.length) await this.enqueue(times);
  }
}
