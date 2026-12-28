import { ArrowLeft, Clock3, Timer, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from './api';
import { registerRecallNotifications, supportsRecallNotifications } from './tracking-push';
import { useData } from './use-data';

type Round = {
  id: string; day: string; activity: string; intervalMinutes: number;
  startedAt: number; dueAt: number; finishedAt: number | null; recallNote: string | null;
};
type TrackingStatus = { round: Round | null; serverNow: number; pushAvailable: boolean; notificationScheduled: boolean };
type DayTracking = { rounds: Round[]; serverNow: number };
const indiaTime = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: 'Asia/Kolkata' });
const indiaDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeZone: 'UTC' });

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
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [now, setNow] = useState(Date.now);
  const dialog = useRef<HTMLDialogElement>(null);
  const openedFor = useRef<string>(undefined);
  const startId = useRef<string>(undefined);
  const title = useId();
  const round = tracking.data?.round;
  const serverNow = tracking.data?.serverNow;
  const offset = useMemo(() => serverNow === undefined ? 0 : serverNow - Date.now(), [serverNow]);
  const remaining = round ? Math.max(0, round.dueAt - now - offset) : 0;
  const due = Boolean(round && remaining === 0);
  const canNotify = Boolean(tracking.data?.pushAvailable && supportsRecallNotifications());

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
    setNote('');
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
    if (busy || !round) return;
    setBusy(true);
    setError('');
    try {
      const updated = await api<TrackingStatus>(`/tracking/rounds/${round.id}/finish`, {
        method: 'POST', body: { note, ...(keepGoing && { nextId: crypto.randomUUID() }) },
      });
      setNow(Date.now());
      tracking.update(updated);
      setNote('');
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
    {mode && <dialog className="journal-reminder-dialog journal-tracking-dialog" ref={dialog} aria-labelledby={title}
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
          <label><span>Recall notes <small>(optional)</small></span><textarea value={note} maxLength={4000} rows={4} disabled={busy}
            onChange={(event) => setNote(event.target.value)} /></label>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="reminder-actions">
            {due && <button className="button primary" disabled={busy}>{busy ? 'Saving…' : 'Save & continue'}</button>}
            <button type="button" className={`button ${due ? 'secondary' : 'primary'}`} onClick={() => void finish(false)} disabled={busy}>
              Finish session
            </button>
          </div>
        </form>}
      </div>
    </dialog>}
  </div>;
}

export function JournalTimesheet() {
  const { day = '' } = useParams();
  const date = new Date(`${day}T00:00:00Z`);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === day;
  const history = useData<DayTracking>(valid ? `/tracking/days/${day}` : null);
  const rounds = history.data?.rounds;
  const now = history.data?.serverNow ?? Date.now();
  const total = (rounds ?? []).reduce((sum, row) => sum + (row.finishedAt ?? Math.min(now, row.dueAt)) - row.startedAt, 0);
  return <div className="journal-timesheet">
    <Link to={`/journal${valid ? `?day=${day}` : ''}`} className="text-link"><ArrowLeft size={16} aria-hidden="true" /> Study Journal</Link>
    <div className="page-heading"><h1>Timesheet</h1><p>{valid ? indiaDate.format(date) : 'Choose a date from the journal.'}</p></div>
    {history.error && <p className="error" role="alert">{history.error} <button className="text-link" onClick={history.retry}>Retry</button></p>}
    {valid && !rounds && !history.error && <p role="status">Loading timesheet…</p>}
    {rounds && (rounds.length ? <>
      <div className="timesheet-total"><span className="heading-icon"><Clock3 size={20} aria-hidden="true" /></span>
        <div><strong>{duration(total)}</strong><p>Total tracked · India time</p></div></div>
      <ol className="timesheet-rounds">{rounds.map((row) => <li className="panel timesheet-round" key={row.id}>
        <div className="section-heading"><div><h2>{row.activity || 'Tracking session'}</h2><p>
          {indiaTime.format(row.startedAt)} – {row.finishedAt === null ? (now >= row.dueAt ? 'Recall due' : 'In progress') : indiaTime.format(row.finishedAt)}
        </p></div><strong>{duration((row.finishedAt ?? Math.min(now, row.dueAt)) - row.startedAt)}</strong></div>
        {row.recallNote && <div className="timesheet-recall"><h3>Recall notes</h3><p dir="auto">{row.recallNote}</p></div>}
        {row.finishedAt === null && <Link to={`/journal?recall=${row.id}`} className="text-link">Open tracking</Link>}
      </li>)}</ol>
    </> : <p>No tracked time on this date.</p>)}
  </div>;
}
