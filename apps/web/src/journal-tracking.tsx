import { ArrowLeft, ChevronLeft, ChevronRight, Clock3, Timer, X } from 'lucide-react';
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { api, type DiaryFormat } from './api';
import { FormattedEntry, JournalEditor, type JournalContent } from './journal-editor';
import LoadingIndicator from './loading-indicator';
import { registerRecallNotifications, supportsRecallNotifications } from './tracking-push';
import type { TourRouteState } from './tour-state';
import { useData, type DataRead } from './use-data';

type Round = {
  id: string; day: string; activity: string; intervalMinutes: number;
  startedAt: number; dueAt: number; finishedAt: number | null; recallNote: string | null;
  recallFormat?: DiaryFormat;
};
export type TrackingStatus = {
  round: Round | null; serverNow: number; recallFollowUps?: number[]; pushAvailable: boolean; notificationScheduled: boolean;
};
type DayTracking = { rounds: Round[]; serverNow: number; startAt: number; endAt: number };
const indiaTime = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hourCycle: 'h12', timeZone: 'Asia/Kolkata' });
const indiaDate = new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeZone: 'UTC' });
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

export function JournalTracker({ accountId, initial }: { accountId: string; initial?: DataRead<TrackingStatus> }) {
  const current = useData<TrackingStatus>(initial ? null : '/tracking/active', 15_000, accountId);
  const tracking = initial ?? current;
  const location = useLocation();
  const navigate = useNavigate();
  const tourState = location.state as TourRouteState | null;
  const duringTour = tourState?.appTourStep !== undefined;
  const handledTourStart = useRef<string>(undefined);
  const [mode, setMode] = useState<'start' | 'recall'>();
  const [minutes, setMinutes] = useState('30');
  const [activity, setActivity] = useState('');
  const [notify, setNotify] = useState(true);
  const [recall, setRecall] = useState<JournalContent>(emptyRecall);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [feedback, setFeedback] = useState('');
  const [followUp, setFollowUp] = useState<{ roundId: string; number: number }>();
  const [now, setNow] = useState(Date.now);
  const dialog = useRef<HTMLDialogElement>(null);
  const recallEditor = useRef<HTMLDivElement>(null);
  const openedFor = useRef<string>(undefined);
  const startId = useRef<string>(undefined);
  const title = useId();
  const round = tracking.data?.round;
  const serverNow = tracking.data?.serverNow;
  const receivedAt = tracking.receivedAt;
  const followUps = tracking.data?.recallFollowUps;
  const updateTracking = tracking.update;
  const offset = serverNow === undefined || receivedAt === undefined ? 0 : serverNow - receivedAt;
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
    if (!round || !due || mode || duringTour || openedFor.current === round.id) return;
    const openWhenVisible = () => {
      if (document.hidden) return;
      openedFor.current = round.id;
      setError('');
      setMode('recall');
    };
    openWhenVisible();
    document.addEventListener('visibilitychange', openWhenVisible);
    return () => document.removeEventListener('visibilitychange', openWhenVisible);
  }, [round, due, mode, duringTour]);

  useEffect(() => {
    if (mode && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [mode]);

  useEffect(() => {
    if (!round || !followUps?.length || busy || duringTour) return;
    const interval = followUps[0] - round.dueAt;
    let active = true;
    const timers: number[] = [];
    for (const [index, time] of followUps.entries()) {
      const delay = time - (Date.now() + offset);
      if (delay <= 0) continue;
      timers.push(window.setTimeout(async () => {
        if (document.hidden || Date.now() + offset >= time + interval) return;
        // Another device may have answered while this journal was open.
        const latest = await api<TrackingStatus>('/tracking/active', { accountId }).catch(() => undefined);
        if (!active || document.hidden) return;
        if (latest && latest.round?.id !== round.id) {
          dialog.current?.close();
          setRecall(emptyRecall);
          updateTracking(latest);
          return;
        }
        openedFor.current = round.id;
        setFollowUp({ roundId: round.id, number: index + 1 });
        setMode('recall');
      }, delay));
    }
    return () => {
      active = false;
      timers.forEach((timer) => window.clearTimeout(timer));
    };
  }, [round, followUps, offset, busy, duringTour, updateTracking, accountId]);

  const openStart = useCallback(() => {
    setMinutes('30');
    setActivity('');
    setNotify(true);
    setRecall(emptyRecall);
    setError('');
    setFeedback('');
    startId.current = crypto.randomUUID();
    setMode('start');
  }, []);

  useEffect(() => {
    if (!tourState?.startTrackingFromTour || !tracking.data || handledTourStart.current === location.key) return;
    handledTourStart.current = location.key;
    if (!tracking.data.round) openStart();
    navigate(`${location.pathname}${location.search}${location.hash}`, { replace: true, state: null });
  }, [location, navigate, openStart, tourState, tracking.data]);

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
        method: 'POST', accountId, body: { id: startId.current, intervalMinutes: Number(minutes), activity, pushId },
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
        method: 'POST', accountId, body: { ...recall, ...(keepGoing && { nextId: crypto.randomUUID() }) },
      });
      setNow(Date.now());
      tracking.update(updated);
      setRecall(emptyRecall);
      setFeedback(keepGoing ? 'Next round started.' : 'Tracking saved to BerryTrack.');
      dialog.current?.close();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <div className="journal-tracking" data-tour-anchor="tracking">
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
            onChange={(event) => setNotify(event.target.checked)} /> Send recall notifications on this device</label>
            : <p>Recall will appear in the journal. Phone notifications are unavailable here.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="reminder-actions"><button className="button primary" disabled={busy}>{busy ? 'Starting…' : 'Start'}</button>
            <button type="button" className="button secondary" disabled={busy} onClick={() => dialog.current?.close()}>Cancel</button></div>
        </form> : <form className="tracking-form" onSubmit={(event) => { event.preventDefault(); void finish(due); }}>
          {followUp && followUp.roundId === round?.id && <p className="notice" role="alert">Recall reminder {followUp.number} of {followUps?.length}</p>}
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

type TrackedSession = { start: number; end: number; round: Round; tone: number };
const activityName = (round: Round) => round.activity || 'Tracking session';

function trackedSessions({ rounds, startAt, endAt }: DayTracking, now: number) {
  const sessions: TrackedSession[] = [];
  const colors = new Map<string, number>();
  let cursor = startAt;
  for (const round of rounds) {
    const start = Math.max(cursor, round.startedAt);
    const end = Math.min(endAt, round.finishedAt ?? Math.min(now, round.dueAt));
    if (end <= start) continue;
    const key = activityName(round).toLowerCase();
    const tone = colors.get(key) ?? colors.size % 6;
    colors.set(key, tone);
    sessions.push({ start, end, round, tone });
    cursor = end;
  }
  return sessions;
}

function TrackedTimeline({ data }: { data: DayTracking }) {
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
  const sessions = trackedSessions(data, now);
  const total = sessions.reduce((sum, session) => sum + session.end - session.start, 0);

  return <section className="panel timesheet-timeline" aria-labelledby="timesheet-timeline-heading">
    <div className="section-heading">
      <div><h2 id="timesheet-timeline-heading">Tracked sessions</h2><p>India time</p></div>
      <div className="timesheet-total"><Clock3 size={16} aria-hidden="true" /><span><strong>{duration(total)}</strong> tracked</span></div>
    </div>
    {sessions.length ? <ol className="timesheet-activities" aria-labelledby="timesheet-timeline-heading">
      {sessions.map(({ round, start, end, tone }) => <li key={round.id} data-tone={tone}>
        <time className="timesheet-start" dateTime={new Date(start).toISOString()}>{indiaTime.format(start)}</time>
        <span className="timesheet-marker" aria-hidden="true" />
        <div className="timesheet-activity"><strong dir="auto">{activityName(round)}</strong><span>{duration(end - start)}</span></div>
      </li>)}
    </ol> : <p className="timesheet-empty">No sessions tracked on this date.</p>}
    {active && now >= active.startedAt && now < data.endAt && <Link to={`/journal?recall=${active.id}`} className="text-link timesheet-open-tracking">
      {running ? 'Open tracking' : 'Open recall'}
    </Link>}
  </section>;
}

function RecallNotebook({ notes }: { notes: Round[] }) {
  const [page, setPage] = useState<{ index: number; turn?: 'forward' | 'backward' }>({ index: 0 });
  const index = Math.min(page.index, notes.length - 1);
  const note = notes[index];
  const savedAt = note.finishedAt ?? note.startedAt;

  function turnPage(direction: -1 | 1) {
    setPage((current) => {
      const currentIndex = Math.min(current.index, notes.length - 1);
      const nextIndex = currentIndex + direction;
      return nextIndex < 0 || nextIndex >= notes.length ? current : { index: nextIndex, turn: direction === 1 ? 'forward' : 'backward' };
    });
  }

  return <section className="timesheet-notes" aria-labelledby="timesheet-notes-heading">
    <h2 id="timesheet-notes-heading">Recall notes</h2>
    <div className="diary-page-spread" role="group" aria-label="Recall notebook pages">
      {notes.length > 1 && <button type="button" className="diary-page-edge diary-page-previous" aria-label="Previous page"
        aria-disabled={index === 0} onClick={() => turnPage(-1)}><ChevronLeft size={15} aria-hidden="true" /></button>}
      <div className="diary-page-window">
        <div className="timesheet-note-heading"><h3 dir="auto">{activityName(note)}</h3>
          <time dateTime={new Date(savedAt).toISOString()}>{indiaTime.format(savedAt)}</time></div>
        <article className="diary-page-paper" key={note.id} data-turn={page.turn} aria-label={`Recall notes for ${activityName(note)}`}>
          {note.recallFormat ? <FormattedEntry format={note.recallFormat} /> : <p className="diary-page-text" dir="auto">{note.recallNote}</p>}
        </article>
      </div>
      {notes.length > 1 && <button type="button" className="diary-page-edge diary-page-next" aria-label="Next page"
        aria-disabled={index === notes.length - 1} onClick={() => turnPage(1)}><ChevronRight size={15} aria-hidden="true" /></button>}
    </div>
    <p className="diary-page-number" role="status">Page {index + 1} of {notes.length}</p>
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
    <div className="page-heading"><h1>BerryTrack</h1><p>{valid ? indiaDate.format(date) : 'Choose a date from the journal.'}</p></div>
    {history.error && <p className="error" role="alert">{history.error} <button className="text-link" onClick={history.retry}>Retry</button></p>}
    {valid && !history.data && !history.error && <LoadingIndicator label="Loading BerryTrack…" />}
    {history.data && <TrackedTimeline data={history.data} />}
    {notes && notes.length > 0 && <RecallNotebook key={day} notes={notes} />}
  </div>;
}
