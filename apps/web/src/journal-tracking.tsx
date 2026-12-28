import { ArrowLeft, Clock3, Timer, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api, type DiaryFormat } from './api';
import { FormattedEntry, JournalEditor, type JournalContent } from './journal-editor';
import { registerRecallNotifications, supportsRecallNotifications } from './tracking-push';
import { useData } from './use-data';

type Round = {
  id: string; day: string; activity: string; intervalMinutes: number;
  startedAt: number; dueAt: number; finishedAt: number | null; recallNote: string | null;
  recallFormat?: DiaryFormat;
};
type TrackingStatus = { round: Round | null; serverNow: number; pushAvailable: boolean; notificationScheduled: boolean };
type DayTracking = { rounds: Round[]; serverNow: number; startAt: number; endAt: number };
const indiaTime = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const indiaDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeZone: 'UTC' });
const timelineTime = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'Asia/Kolkata' });
const weekday = new Intl.DateTimeFormat('en-IN', { weekday: 'short', timeZone: 'UTC' });
const emptyRecall: JournalContent = { note: '' };

function countdown(milliseconds: number) {
  const seconds = Math.ceil(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}

function duration(milliseconds: number) {
  const seconds = Math.floor(Math.max(0, milliseconds) / 1000);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor(seconds / 60) % 60;
  if (hours) return `${hours} h ${minutes} min`;
  return minutes ? `${minutes} min` : `${seconds} sec`;
}

export function JournalTracker() {
  const tracking = useData<TrackingStatus>('/tracking/active');
  const [mode, setMode] = useState<'start' | 'recall'>();
  const [minutes, setMinutes] = useState('30');
  const [activity, setActivity] = useState('');
  const [notify, setNotify] = useState(true);
  const [recall, setRecall] = useState<JournalContent>(emptyRecall);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [now, setNow] = useState(Date.now);
  const dialog = useRef<HTMLDialogElement>(null);
  const recallEditor = useRef<HTMLDivElement>(null);
  const openedFor = useRef<string>(undefined);
  const startId = useRef<string>(undefined);
  const title = useId();
  const round = tracking.data?.round;
  const serverNow = tracking.data?.serverNow;
  const offset = useMemo(() => serverNow === undefined ? 0 : serverNow - Date.now(), [serverNow]);
  const remaining = round ? Math.max(0, round.dueAt - now - offset) : 0;
  const due = Boolean(round && remaining === 0);
  const canNotify = Boolean(tracking.data?.pushAvailable && supportsRecallNotifications());
  const recallTooLong = recall.note.length > 4000;

  useEffect(() => {
    if (!round) return;
    const tick = () => setNow(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [round]);

  useEffect(() => {
    if (!round || !due || mode || openedFor.current === round.id) return;
    const openWhenVisible = () => {
      if (document.hidden) return;
      openedFor.current = round.id;
      setError('');
      setMode('recall');
    };
    openWhenVisible();
    document.addEventListener('visibilitychange', openWhenVisible);
    return () => document.removeEventListener('visibilitychange', openWhenVisible);
  }, [round, due, mode]);

  useEffect(() => {
    if (mode && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [mode]);

  function openStart() {
    setMinutes('30');
    setActivity('');
    setNotify(true);
    setRecall(emptyRecall);
    setError('');
    setFeedback('');
    startId.current = crypto.randomUUID();
    setMode('start');
  }

  function openRecall() {
    if (round && due) openedFor.current = round.id;
    setError('');
    setMode('recall');
  }

  async function start(event: FormEvent) {
    event.preventDefault();
    if (busy || !startId.current) return;
    setBusy(true);
    setError('');
    try {
      const wantsPush = notify && canNotify;
      const pushId = wantsPush ? await registerRecallNotifications().catch(() => undefined) : undefined;
      const updated = await api<TrackingStatus>('/tracking/start', {
        method: 'POST', body: { id: startId.current, intervalMinutes: Number(minutes), activity, pushId },
      });
      setNow(Date.now());
      tracking.update(updated);
      setFeedback(wantsPush && !updated.notificationScheduled ? 'Phone alert could not be scheduled. Your recall will still appear here.' : '');
      dialog.current?.close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function finish(keepGoing: boolean) {
    if (busy || !round || recallTooLong) return;
    setBusy(true);
    setError('');
    try {
      const updated = await api<TrackingStatus>(`/tracking/rounds/${round.id}/finish`, {
        method: 'POST', body: { ...recall, ...(keepGoing && { nextId: crypto.randomUUID() }) },
      });
      setNow(Date.now());
      tracking.update(updated);
      setRecall(emptyRecall);
      setFeedback(keepGoing ? 'Next round started.' : 'Tracking saved to your timesheet.');
      dialog.current?.close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="journal-tracking">
    {!tracking.data && (tracking.error
      ? <button className="button secondary" onClick={tracking.retry}>Retry tracking</button>
      : <button className="button secondary" disabled><Timer size={17} aria-hidden="true" /> Start tracking</button>)}
    {tracking.data && (round ? <div className="journal-tracking-active">
      <div className="journal-tracking-summary"><Timer size={18} aria-hidden="true" /><div>
        <strong>{round.activity || 'Tracking session'}</strong>
        <small>{due ? 'Recall time' : `Recall at ${indiaTime.format(round.dueAt)} India time`}</small>
      </div></div>
      {!due && <time className="journal-countdown" role="timer" aria-label="Time until recall">{countdown(remaining)}</time>}
      <button className="button secondary" onClick={openRecall}>{due ? 'Open recall' : 'Finish tracking'}</button>
    </div> : <button className="button primary" onClick={openStart}><Timer size={17} aria-hidden="true" /> Start tracking</button>)}
    {feedback && <p className="journal-tracking-feedback" role="status">{feedback}</p>}
    {mode && <dialog className={`journal-reminder-dialog journal-tracking-dialog${mode === 'recall' ? ' journal-recall-dialog' : ''}`} ref={dialog} aria-labelledby={title}
      onClose={() => setMode(undefined)} onCancel={(event) => { if (busy) event.preventDefault(); }}>
      <div className="journal-reminder-content">
        <div className="journal-reminder-header">
          <h2 id={title}>{mode === 'start' ? 'Start tracking' : due ? 'Time to recall' : 'Finish tracking'}</h2>
          <button className="button secondary" type="button" aria-label="Close tracking dialog" disabled={busy}
            onClick={() => dialog.current?.close()}><X size={18} aria-hidden="true" /></button>
        </div>
        {mode === 'start' ? <form className="tracking-form" onSubmit={start}>
          <label><span>Activity <small>(optional)</small></span><input value={activity} maxLength={120} disabled={busy} placeholder="e.g. Read a chapter"
            onChange={(event) => setActivity(event.target.value)} /></label>
          <label><span>Recall break time <small>(minutes)</small></span><input type="number" inputMode="numeric" required min={1} max={1440}
            value={minutes} disabled={busy} onChange={(event) => setMinutes(event.target.value)} /></label>
          {canNotify ? <label className="tracking-notification-option"><input type="checkbox" checked={notify} disabled={busy}
            onChange={(event) => setNotify(event.target.checked)} /> Send a phone notification at recall time</label>
            : <p>Recall will appear in the journal. Phone notifications are unavailable here.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="reminder-actions"><button className="button primary" disabled={busy}>{busy ? 'Starting…' : 'Start'}</button>
            <button type="button" className="button secondary" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button></div>
        </form> : <form className="tracking-form" onSubmit={(event) => { event.preventDefault(); void finish(due); }}>
          <p>What do you remember from the start of this round?</p>
          <div className="recall-editor"><p className="recall-editor-label">Recall notes <small>(optional)</small></p>
            <JournalEditor content={recall} onChange={setRecall} editorRef={recallEditor} label="Recall notes (optional)"
              placeholder="Write what you remember…" disabled={busy} />
          </div>
          {recallTooLong && <p className="error" role="alert">Recall notes can contain up to 4,000 characters.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="reminder-actions">
            {due && <button className="button primary" disabled={busy || recallTooLong}>{busy ? 'Saving…' : 'Save & continue'}</button>}
            <button type="button" className={`button ${due ? 'secondary' : 'primary'}`} onClick={() => void finish(false)} disabled={busy || recallTooLong}>
              Finish session
            </button>
          </div>
        </form>}
      </div>
    </dialog>}
  </div>;
}

type TrackedBlock = { kind: 'tracked'; start: number; end: number; round: Round; tone: number };
type TimelineBlock = TrackedBlock | { kind: 'idle'; start: number; end: number };
const activityName = (round: Round) => round.activity || 'Tracking session';

function dayTimeline({ rounds, startAt, endAt }: DayTracking, now: number) {
  const blocks: TimelineBlock[] = [];
  const colors = new Map<string, number>();
  let cursor = startAt;
  for (const round of rounds) {
    const start = Math.max(cursor, round.startedAt);
    const end = Math.min(endAt, round.finishedAt ?? Math.min(now, round.dueAt));
    if (end <= start) continue;
    if (start > cursor) blocks.push({ kind: 'idle', start: cursor, end: start });
    const key = activityName(round).toLowerCase();
    if (!colors.has(key)) colors.set(key, colors.size % 6);
    blocks.push({ kind: 'tracked', start, end, round, tone: colors.get(key)! });
    cursor = end;
  }
  if (cursor < endAt) blocks.push({ kind: 'idle', start: cursor, end: endAt });
  return blocks;
}

function timeRange(start: number, end: number, endOfDay: number) {
  return `${timelineTime.format(start)} – ${end === endOfDay ? '24:00' : timelineTime.format(end)}`;
}

function TimesheetTimeline({ day, data }: { day: Date; data: DayTracking }) {
  const [clock, setClock] = useState(Date.now);
  const offset = useMemo(() => data.serverNow - Date.now(), [data.serverNow]);
  const now = Math.max(data.serverNow, clock + offset);
  const active = data.rounds.find((round) => round.finishedAt === null);
  const running = Boolean(active && active.dueAt > now);
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setClock(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [running]);
  const blocks = dayTimeline(data, now);
  const tracked = blocks.filter((block) => block.kind === 'tracked');
  const total = tracked.reduce((sum, block) => sum + block.end - block.start, 0);
  const dayLength = data.endAt - data.startAt;

  return <section className="panel timesheet-timeline" aria-labelledby="timesheet-timeline-heading">
    <div className="section-heading">
      <div><h2 id="timesheet-timeline-heading">Daily timeline</h2><p>India time</p></div>
      <div className="timesheet-total"><Clock3 size={16} aria-hidden="true" /><strong>{duration(total)}</strong> tracked</div>
    </div>
    <div className="timesheet-chart">
      <div className="timesheet-day-marker" aria-hidden="true"><strong>{day.getUTCDate()}</strong><span>{weekday.format(day)}</span></div>
      <div className="timesheet-chart-body">
        <div className="timesheet-axis" aria-hidden="true"><span>00:00</span><span>06:00</span><span>12:00</span><span>18:00</span><span>24:00</span></div>
        <ol className="timesheet-blocks" aria-label="Tracked and idle periods">
          {blocks.map((block) => {
            const label = block.kind === 'idle' ? 'Idle' : activityName(block.round);
            const title = `${label}, ${timeRange(block.start, block.end, data.endAt)}`;
            return <li className="timesheet-block" key={block.start} data-kind={block.kind}
              data-tone={block.kind === 'tracked' ? block.tone : undefined} aria-label={title} title={title}
              style={{ width: `${(block.end - block.start) * 100 / dayLength}%` }}><span>{label}</span></li>;
          })}
        </ol>
      </div>
    </div>
    {!!tracked.length && <ul className="timesheet-activities" aria-label="Tracked activities">
      {tracked.map(({ round, start, end, tone }) => <li key={round.id} data-tone={tone}>
        <div className="timesheet-activity-name"><i aria-hidden="true" /><strong dir="auto">{activityName(round)}</strong></div>
        <span>{timeRange(start, end, data.endAt)} · {duration(end - start)}</span>
      </li>)}
    </ul>}
    {active && now >= active.startedAt && now < data.endAt && <Link to={`/journal?recall=${active.id}`} className="text-link timesheet-open-tracking">
      {running ? 'Open tracking' : 'Open recall'}
    </Link>}
  </section>;
}

export function JournalTimesheet() {
  const { day = '' } = useParams();
  const date = new Date(`${day}T00:00:00Z`);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
  const history = useData<DayTracking>(valid ? `/tracking/days/${day}` : null);
  const notes = history.data?.rounds.filter((round) => round.day === day && Boolean(round.recallNote?.trim()));
  return <div className="journal-timesheet">
    <Link to={`/journal${valid ? `?day=${day}` : ''}`} className="text-link"><ArrowLeft size={16} aria-hidden="true" /> Study Journal</Link>
    <div className="page-heading"><h1>Timesheet</h1><p>{valid ? indiaDate.format(date) : 'Choose a date from the journal.'}</p></div>
    {history.error && <p className="error" role="alert">{history.error} <button className="text-link" onClick={history.retry}>Retry</button></p>}
    {valid && !history.data && !history.error && <p role="status">Loading timesheet…</p>}
    {history.data && <TimesheetTimeline day={date} data={history.data} />}
    {!!notes?.length && <section className="timesheet-notes" aria-labelledby="timesheet-notes-heading">
      <h2 id="timesheet-notes-heading">Recall notes</h2>
      <ol>{notes.map((round) => <li key={round.id}>
        <div className="timesheet-note-heading"><h3 dir="auto">{activityName(round)}</h3><time>{indiaTime.format(round.startedAt)}</time></div>
        <div className="diary-page-window"><article className="diary-page-paper" aria-label={`Recall notes for ${activityName(round)}`}>
          {round.recallFormat ? <FormattedEntry format={round.recallFormat} /> : <p className="diary-page-text" dir="auto">{round.recallNote}</p>}
        </article></div>
      </li>)}</ol>
    </section>}
  </div>;
}
