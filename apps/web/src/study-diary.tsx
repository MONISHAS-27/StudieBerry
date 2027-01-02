import { Bell, CalendarDays, ChevronLeft, ChevronRight, Lock, LockOpen, Pencil, Plus, X } from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent, type KeyboardEvent, type PointerEvent } from 'react';
import { flushSync } from 'react-dom';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth, type AuthStatus } from './account';
import { api, journalSecurityChannel, type DiaryDayCount, type DiaryEntry, type DiaryToday } from './api';
import { indiaDay } from './india-date';
import { FormattedEntry, JournalEditor, type JournalContent } from './journal-editor';
import { JournalTracker, type TrackingStatus } from './journal-tracking';
import { JournalPinDialog } from './journal-pin-dialog';
import LoadingIndicator from './loading-indicator';
import { readReminderTime, ReminderTimePicker, reminderTimeValue, type ReminderTime } from './reminder-time-picker';
import { setTourPreference, tourPreference } from './tour-state';
import { useStudyRead, type DataRead } from './use-data';

const monthLabel = new Intl.DateTimeFormat('en-IN', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const dayLabel = new Intl.DateTimeFormat('en-IN', { dateStyle: 'full', timeZone: 'UTC' });
const entryDate = new Intl.DateTimeFormat('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const indiaTime = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const savedTime = new Intl.DateTimeFormat('en-IN', { timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const savedDateTime = new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
const weekdays = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const arrowDays: Record<string, number | undefined> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 };

type NotebookView = { entryId?: string; composing?: 'new' | 'edit'; turn?: 'forward' | 'backward' };
type JournalLocationState = { journalComposer?: NotebookView };

function calendarDate(day: string) {
  return new Date(`${day}T00:00:00Z`);
}

function noteCount(count: number) {
  return `${count} ${count === 1 ? 'note' : 'notes'}`;
}

function EntryTime({ entry }: { entry: DiaryEntry }) {
  const stamp = entry.updatedAt ?? entry.createdAt;
  const time = stamp ? Date.parse(stamp) : NaN;
  return Number.isFinite(time) ? <time dateTime={stamp}
    title={`${entry.updatedAt ? 'Last edited' : 'Saved'} ${savedDateTime.format(time)}`}>{savedTime.format(time)}</time> : null;
}

export default function StudyDiary({ today: localToday = indiaDay(), standalone = false, initial, tracking }: {
  today?: string; standalone?: boolean; initial?: DataRead<DiaryToday>; tracking?: DataRead<TrackingStatus>;
}) {
  const { data: auth, update: updateAuth } = useAuth();
  const accountId = auth?.account?.id;
  const scopedToday = initial?.data?.accountId === accountId ? initial?.data : undefined;
  const today = scopedToday?.today ?? localToday;
  const navigate = useNavigate();
  const location = useLocation();
  const [search, setSearch] = useSearchParams();
  const requestedComposer = standalone ? (location.state as JournalLocationState | null)?.journalComposer : undefined;
  const requestedDay = standalone ? search.get('day') ?? '' : '';
  const [selection, setSelectedDay] = useState(() => /^\d{4}-\d{2}-\d{2}$/.test(requestedDay)
    && Number.isFinite(calendarDate(requestedDay).getTime()) ? requestedDay : undefined);
  const selectedDay = selection ?? today;
  const [drafts, setDrafts] = useState<Record<string, { title?: string; content?: JournalContent } | undefined>>({});
  const [view, setView] = useState<NotebookView>(() => requestedComposer ?? {});
  const [reminder, setReminder] = useState<{ id: string; time: ReminderTime }>();
  const reminderDialog = useRef<HTMLDialogElement>(null);
  const reminderDialogId = useId();
  const reminderTitleId = useId();
  const [reminderClock, setReminderClock] = useState(Date.now);
  const [reminderError, setReminderError] = useState('');
  const [reminderTipSeen, setReminderTipSeen] = useState(false);
  const [pending, setPending] = useState<'note' | 'reminder' | 'lock'>();
  const [pinAction, setPinAction] = useState<{ mode: 'unlock' | 'set' | 'save'; id: string }>();
  const [openedNote, setOpenedNote] = useState<{ entry: DiaryEntry; accountId?: string }>();
  const protectedRequest = useRef<AbortController>(undefined);
  const [lockError, setLockError] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const selectedButton = useRef<HTMLButtonElement>(null);
  const focusSelected = useRef(false);
  const editor = useRef<HTMLDivElement>(null);
  const focusEditor = useRef(Boolean(requestedComposer?.composing));
  const notebookPaper = useRef<HTMLElement>(null);
  const focusPaper = useRef(false);
  const swipeStart = useRef<{ id: number; x: number; y: number }>(undefined);
  const previousPage = useRef<HTMLButtonElement>(null);
  const nextPage = useRef<HTMLButtonElement>(null);
  const focusEdge = useRef<'previous' | 'next'>(undefined);

  const month = selectedDay.slice(0, 7);
  const first = calendarDate(`${month}-01`);
  const startColumn = (first.getUTCDay() + 6) % 7;
  const monthEnd = new Date(first);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  const monthDays = Array.from({ length: monthEnd.getUTCDate() }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`);
  const monthFromToday = initial && month === today.slice(0, 7);
  const dayFromToday = initial && selectedDay === today;
  const scope = accountId ?? 'guest';
  const monthRead = useStudyRead<DiaryDayCount[]>(monthFromToday ? null : `/diary?month=${month}`, scope, accountId);
  const dayPath = `/diary/${selectedDay}`;
  const dayRead = useStudyRead<DiaryEntry[]>(dayFromToday ? null : dayPath, scope, accountId);
  const monthData = monthFromToday && initial ? { ...initial, data: scopedToday?.counts } : monthRead;
  const dayData = dayFromToday && initial ? { ...initial, data: scopedToday?.entries } : dayRead;
  const counts = new Map(monthData.data?.map(({ day, count }) => [day, count]));
  const entries = dayData.data ?? [];
  // The API returns each day's entries in save order, including notes saved before the redesign.
  const pageIndex = Math.max(0, entries.findIndex(({ id }) => id === view.entryId));
  const selectedEntry = entries[pageIndex];
  const visibleNote = openedNote?.accountId === accountId ? openedNote?.entry : undefined;
  const entry = selectedEntry?.id === visibleNote?.id ? visibleNote : selectedEntry;
  const noteLocked = Boolean(entry?.locked && entry.id !== visibleNote?.id);
  const reminderLabel = entry?.reminderSent ? 'Set another reminder' : entry?.reminderTime ? 'Edit reminder' : 'Set reminder';
  const editingEntry = view.composing === 'edit' && entry?.id === view.entryId && !noteLocked ? entry : undefined;
  const editingId = editingEntry?.id;
  const draftKey = editingId ?? selectedDay;
  const showEditor = Boolean(standalone && dayData.data && (!entry || view.composing === 'new' || editingEntry));
  const content = drafts[draftKey]?.content ?? editingEntry ?? { note: '' };
  const noteTooLong = content.note.length > 4000;
  const title = drafts[draftKey]?.title ?? editingEntry?.title ?? '';
  const busy = pending !== undefined;
  const currentIndiaDate = indiaDay(reminderClock);
  const reminderDateAllowed = selectedDay >= today && selectedDay >= currentIndiaDate;
  const earliestTime = selectedDay === currentIndiaDate ? indiaTime.format(reminderClock + 60_000) : undefined;
  const noTimesToday = earliestTime === '00:00';
  const canSchedule = auth?.mailConfigured && auth.account?.emailVerified;
  const canChooseTime = canSchedule && !noTimesToday;
  const showReminderTip = accountId && canChooseTime && reminderLabel === 'Set reminder' && !reminderTipSeen && !tourPreference(accountId, 'reminder');
  const reminderId = reminder?.id;
  const timeToSave = reminder ? reminderTimeValue(reminder.time) : '';
  const timeTooEarly = Boolean(timeToSave && earliestTime && timeToSave < earliestTime);

  const closeProtectedNote = useCallback(() => {
    protectedRequest.current?.abort();
    setOpenedNote(undefined);
    const id = openedNote?.entry.id;
    if (id) {
      setDrafts((current) => ({ ...current, [id]: undefined }));
      setView((current) => current.entryId === id && current.composing === 'edit' ? { entryId: id } : current);
    }
  }, [openedNote?.entry.id]);

  useEffect(() => {
    function clearProtectedView() {
      closeProtectedNote();
      setPinAction(undefined);
    }
    function pageHide() {
      // Clear the rendered note before the browser can restore this document from its back-forward cache.
      flushSync(clearProtectedView);
    }
    const channel = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(journalSecurityChannel);
    channel?.addEventListener('message', clearProtectedView);
    window.addEventListener('pagehide', pageHide);
    return () => {
      channel?.close();
      window.removeEventListener('pagehide', pageHide);
    };
  }, [closeProtectedNote]);

  useEffect(() => () => protectedRequest.current?.abort(), [accountId]);

  useEffect(() => {
    if (requestedComposer) setSearch(search, { replace: true, state: null });
  }, [requestedComposer, search, setSearch]);

  useEffect(() => {
    if (focusSelected.current) {
      selectedButton.current?.focus();
      focusSelected.current = false;
    }
  }, [selectedDay]);

  useEffect(() => {
    if (focusPaper.current && notebookPaper.current) {
      notebookPaper.current.focus();
      focusPaper.current = false;
    }
    if (focusEdge.current) {
      const edge = focusEdge.current === 'previous' ? previousPage : nextPage;
      edge.current?.focus();
      focusEdge.current = undefined;
    }
  }, [view, entry]);

  useEffect(() => {
    if (!reminderId || !reminderDateAllowed) return;
    const dialog = reminderDialog.current;
    if (dialog && !dialog.open) dialog.showModal();
    const timer = setInterval(() => setReminderClock(Date.now()), 10_000);
    return () => clearInterval(timer);
  }, [reminderId, reminderDateAllowed]);

  function resetFeedback() {
    setReminderClock(Date.now());
    setReminder(undefined);
    setReminderError('');
    setError('');
    setLockError('');
    setMessage('');
  }

  function select(day: string, entryId?: string) {
    if (entryId !== visibleNote?.id) closeProtectedNote();
    focusPaper.current = Boolean(entryId);
    setSelectedDay(day);
    setView({ entryId });
    resetFeedback();
  }

  function changeMonth(offset: number) {
    const destination = new Date(first);
    destination.setUTCMonth(destination.getUTCMonth() + offset);
    const day = destination.toISOString().slice(0, 10);
    select(day.slice(0, 7) === today.slice(0, 7) ? today : day);
  }

  function moveDay(event: KeyboardEvent<HTMLButtonElement>) {
    const offset = arrowDays[event.key];
    if (offset === undefined) return;
    event.preventDefault();
    const next = calendarDate(selectedDay);
    next.setUTCDate(next.getUTCDate() + offset);
    if (next.getUTCFullYear() < 0 || next.getUTCFullYear() > 9999) return;
    focusSelected.current = true;
    select(next.toISOString().slice(0, 10));
  }

  function turnPage(offset: -1 | 1) {
    const nextIndex = pageIndex + offset;
    const nextEntry = entries[nextIndex];
    if (!nextEntry || busy) return;
    if (nextIndex === 0 && document.activeElement === previousPage.current) focusEdge.current = 'next';
    if (nextIndex === entries.length - 1 && document.activeElement === nextPage.current) focusEdge.current = 'previous';
    closeProtectedNote();
    setView({ entryId: nextEntry.id, turn: offset === 1 ? 'forward' : 'backward' });
    resetFeedback();
  }

  function startPageSwipe(event: PointerEvent<HTMLDivElement>) {
    if (event.pointerType !== 'touch') return;
    swipeStart.current = event.isPrimary && !busy ? { id: event.pointerId, x: event.clientX, y: event.clientY } : undefined;
  }

  function finishPageSwipe(event: PointerEvent<HTMLDivElement>) {
    const start = swipeStart.current;
    if (start?.id !== event.pointerId) return;
    swipeStart.current = undefined;
    const x = event.clientX - start.x;
    const y = event.clientY - start.y;
    if (Math.abs(x) < 48 || Math.abs(x) <= Math.abs(y) * 1.5) return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode)) return;
    turnPage(x < 0 ? 1 : -1);
  }

  function compose(composing: 'new' | 'edit') {
    const journalComposer = { entryId: entry?.id, composing };
    if (!standalone) {
      navigate(`/journal?day=${selectedDay}`, { state: { journalComposer } satisfies JournalLocationState });
      return;
    }
    if (composing === 'new') closeProtectedNote();
    focusEditor.current = true;
    setView(journalComposer);
    resetFeedback();
  }

  function clearDraft() {
    setDrafts((current) => ({ ...current, [draftKey]: undefined }));
  }

  function updateEntries(updated: DiaryEntry[], noteChanged: boolean) {
    const counts = monthData.data;
    const updatedCounts = counts && noteChanged
      ? [...counts.filter(({ day }) => day !== selectedDay), { day: selectedDay, count: updated.length }]
      : counts;
    if (dayFromToday && initial && scopedToday) {
      initial.update({ ...scopedToday, entries: updated, counts: updatedCounts ?? scopedToday.counts });
    } else {
      dayRead.update(updated);
      if (!monthFromToday && updatedCounts && noteChanged) monthRead.update(updatedCounts);
    }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!dayData.data || !content.note.trim() || noteTooLong || busy) return;
    if (editingEntry?.locked) {
      setPinAction({ mode: 'save', id: editingEntry.id });
      return;
    }
    setPending('note');
    setError('');
    setMessage('');
    try {
      const updatedEntries = await api<DiaryEntry[]>(editingId ? `${dayPath}/${editingId}` : dayPath, {
        method: editingId ? 'PUT' : 'POST', accountId, body: { note: content.note, format: content.format, title },
      });
      updateEntries(updatedEntries, true);
      clearDraft();
      setView({ entryId: editingId ?? updatedEntries.at(-1)?.id });
      setMessage(editingId ? 'Note updated.' : 'Note saved.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setPending(undefined);
    }
  }

  async function saveReminder(id: string, time: string | null) {
    if (busy) return;
    setPending('reminder');
    setMessage('');
    setReminderError('');
    try {
      const entries = await api<DiaryEntry[]>(`${dayPath}/${id}/reminder`, { method: 'PUT', accountId, body: { time } });
      updateEntries(entries, false);
      reminderDialog.current?.close();
      setReminder(undefined);
      setMessage(time === null ? 'Reminder removed.' : 'Reminder saved.');
    } catch (failure) {
      setReminderError((failure as Error).message);
    } finally {
      setPending(undefined);
    }
  }

  async function lockNote(id: string) {
    updateEntries(await api<DiaryEntry[]>(`${dayPath}/${id}/lock`, {
      method: 'PUT', accountId, body: { locked: true },
    }), false);
    setMessage('Note locked.');
  }

  async function requestNoteLock(note: DiaryEntry) {
    if (busy || showEditor) return;
    setLockError('');
    setMessage('');
    if (note.id === visibleNote?.id) {
      closeProtectedNote();
      setMessage('Note locked.');
      return;
    }
    if (note.locked) {
      if (entry?.id !== note.id) select(selectedDay, note.id);
      setPinAction({ mode: 'unlock', id: note.id });
      return;
    }
    if (!auth?.account?.journalPinSet) {
      setPinAction({ mode: 'set', id: note.id });
      return;
    }
    setPending('lock');
    try {
      await lockNote(note.id);
    } catch (failure) {
      setLockError((failure as Error).message);
    } finally {
      setPending(undefined);
    }
  }

  async function submitNotePin(pin: string) {
    if (!pinAction) return;
    setPending('lock');
    try {
      if (pinAction.mode === 'set') {
        if (!auth?.account?.journalPinSet) {
          updateAuth(await api<AuthStatus>('/auth/journal-pin', { method: 'PUT', accountId, body: { pin } }));
        }
        await lockNote(pinAction.id);
        return;
      }
      const saving = pinAction.mode === 'save';
      const controller = new AbortController();
      protectedRequest.current = controller;
      const opened = await api<DiaryEntry>(`${dayPath}/${pinAction.id}/protected`, {
        method: saving ? 'PUT' : 'POST', accountId, signal: controller.signal,
        body: saving ? { pin, note: content.note, title, format: content.format } : { pin },
      });
      if (controller.signal.aborted) return;
      setOpenedNote({ entry: opened, accountId });
      if (saving) {
        updateEntries(entries.map((item) => item.id === opened.id ? { ...item, updatedAt: opened.updatedAt } : item), false);
        clearDraft();
      }
      const editRequested = !saving && view.composing === 'edit' && view.entryId === opened.id;
      focusPaper.current = !editRequested;
      setView({ entryId: opened.id, composing: editRequested ? 'edit' : undefined });
      setMessage(saving ? 'Note updated.' : 'Note opened.');
    } finally {
      protectedRequest.current = undefined;
      setPending(undefined);
    }
  }

  return <section className={`study-diary ${standalone ? 'diary-standalone' : 'panel'}`} id="study-diary" aria-labelledby="study-diary-heading">
    <div className="journal-toolbar">
      <h2 id="study-diary-heading" className={standalone ? 'sr-only' : undefined}>Study Journal</h2>
      {accountId && <JournalTracker accountId={accountId} initial={tracking} />}
    </div>
    <div className="diary-layout">
        <div className="diary-calendar" data-tour-anchor="journal-calendar">
          <div className="diary-month-controls">
            <button className="button secondary" type="button" aria-label="Previous month" onClick={() => changeMonth(-1)} disabled={busy || month === '0000-01'}><ChevronLeft size={18} /></button>
            <h3 id="diary-month-heading" aria-live="polite">{monthLabel.format(first)}</h3>
            <button className="button secondary" type="button" aria-label="Next month" onClick={() => changeMonth(1)} disabled={busy || month === '9999-12'}><ChevronRight size={18} /></button>
          </div>
          <div className="diary-weekdays" aria-hidden="true">{weekdays.map((day) => <span key={day}>{day}</span>)}</div>
          <div className="diary-days" id="journal-date-picker" role="group" aria-labelledby="diary-month-heading">
            {monthDays.map((day, index) => {
              const count = counts.get(day) ?? 0;
              const selected = day === selectedDay;
              const isToday = day === today;
              return <button className="diary-day" key={day} type="button" ref={selected ? selectedButton : undefined}
                tabIndex={selected ? 0 : -1} aria-pressed={selected} aria-current={isToday ? 'date' : undefined}
                aria-label={[dayLabel.format(calendarDate(day)), isToday && 'today', monthData.data && noteCount(count)].filter(Boolean).join(', ')}
                data-level={Math.min(count, 4)}
                style={index === 0 ? { gridColumnStart: startColumn + 1 } : undefined}
                onClick={() => select(day)} onDoubleClick={() => { if (auth?.account) navigate(`/journal/timesheet/${day}`); }}
                onKeyDown={moveDay} disabled={busy}>
                <span>{index + 1}</span>
                {isToday && <small className="today-label" aria-hidden="true">Today</small>}
                {!isToday && count > 0 && <small className="diary-count" aria-hidden="true">{count}</small>}
              </button>;
            })}
          </div>
          <div className="diary-calendar-footer">
            <button className="button secondary" type="button" onClick={() => select(today)} disabled={busy}>Today</button>
            {auth?.account && <Link className="button secondary" data-tour-anchor="berrytrack" to={`/journal/timesheet/${selectedDay}`}>BerryTrack</Link>}
            <span className="diary-legend"><i aria-hidden="true" /> Saved entries</span>
          </div>
          {monthData.error && <p className="error" role="alert">Calendar counts could not load. <button className="text-link" onClick={monthData.retry}>Retry</button></p>}
        </div>
        {standalone && <section className="panel diary-index" aria-labelledby="diary-index-heading">
          <h3 id="diary-index-heading">Entries</h3>
          <p className="diary-index-date"><time dateTime={selectedDay}>{entryDate.format(calendarDate(selectedDay))}</time></p>
          {dayData.error ? <p className="error" role="alert">Entries could not load. <button className="text-link" onClick={dayData.retry}>Retry</button></p>
            : !dayData.data ? <LoadingIndicator label="Loading entries…" />
            : !entries.length ? <p>No entries on this date.</p>
            : <ul>{entries.map((item) => {
              const displayed = item.id === visibleNote?.id ? visibleNote : item;
              const locked = Boolean(item.locked && displayed === item);
              const lockLabel = locked ? 'Unlock note' : 'Lock note';
              return <li key={item.id}>
                <button className="diary-index-entry" type="button" disabled={busy || (locked && showEditor)}
                  onClick={() => locked ? void requestNoteLock(item) : select(selectedDay, item.id)}
                  aria-haspopup={locked ? 'dialog' : undefined}
                  aria-current={item.id === entry?.id && !showEditor ? 'page' : undefined}>
                  <span><strong dir="auto">{locked ? 'Locked note' : displayed.title || displayed.note.trim().replace(/\s+/g, ' ').slice(0, 80) || 'Untitled note'}</strong>
                    <small><EntryTime entry={displayed} /></small>
                  </span>
                  <ChevronRight size={16} aria-hidden="true" />
                </button>
                <button className="button secondary diary-lock-button" type="button" disabled={busy || showEditor}
                  aria-label={lockLabel} title={lockLabel} data-locked={locked}
                  aria-haspopup={locked || !auth?.account?.journalPinSet ? 'dialog' : undefined} onClick={() => void requestNoteLock(item)}>
                  {locked ? <Lock size={18} aria-hidden="true" /> : <LockOpen size={18} aria-hidden="true" />}
                </button>
              </li>;
            })}</ul>}
          {lockError && <p className="error" role="alert">{lockError}</p>}
        </section>}
      <section className="diary-notes" aria-labelledby="diary-day-heading" aria-busy={busy}>
        <div className="section-heading diary-date-heading">
          <span className="heading-icon"><CalendarDays size={19} aria-hidden="true" /></span>
          <div><h3 id="diary-day-heading"><time dateTime={selectedDay}>{dayLabel.format(calendarDate(selectedDay))}</time></h3>
            {view.composing !== 'new' && entry && <p><EntryTime entry={entry} /></p>}
          </div>
          {entry && !showEditor && <span className="diary-page-number" role="status">Page {pageIndex + 1} of {entries.length}</span>}
        </div>
        {dayData.error && <p className="error" role="alert">Notes could not load. <button className="text-link" onClick={dayData.retry}>Retry</button></p>}
        {!dayData.data && !dayData.error && <LoadingIndicator label="Loading notes…" />}
        {showEditor && <form className="diary-form" onSubmit={save}>
          <label htmlFor="diary-title">Entry title <span>(optional)</span></label>
          <input id="diary-title" type="text" value={title} maxLength={80} dir="auto" disabled={busy}
            onChange={(event) => {
              const value = event.currentTarget.value;
              setDrafts((current) => ({ ...current, [draftKey]: { ...current[draftKey], title: value } }));
            }} />
          <JournalEditor content={content} editorRef={editor} label={editingId ? 'Edit note' : 'Add a note'} disabled={busy}
            onReady={() => {
              if (focusEditor.current) {
                editor.current?.focus({ preventScroll: true });
                editor.current?.closest('form')?.scrollIntoView({ block: 'start' });
              }
              focusEditor.current = false;
            }}
            onChange={(value) => setDrafts((current) => ({ ...current, [draftKey]: { ...current[draftKey], content: value } }))} />
          {noteTooLong && <p className="error" role="alert">Entries can contain up to 4,000 characters.</p>}
          {error && <p className="error" role="alert">{error}</p>}
          <div className="diary-actions">
            {entry && <button className="button secondary" type="button" disabled={busy} onClick={() => {
              clearDraft();
              setView({ entryId: entry.id });
              resetFeedback();
            }}>{editingId ? 'Cancel edit' : 'Cancel new entry'}</button>}
            <button className="button primary" disabled={busy || !dayData.data || !content.note.trim() || noteTooLong}>{pending === 'note' ? 'Saving…' : 'Save entry'}</button>
          </div>
        </form>}
        {entry && !showEditor && <div className="diary-reader">
          <div className="diary-page-spread" role="group" aria-label="Notebook pages">
            {pageIndex > 0 && <button type="button" className="diary-page-edge diary-page-previous" aria-label="Previous page"
              ref={previousPage} disabled={busy} onClick={() => turnPage(-1)}>
              <ChevronLeft size={15} aria-hidden="true" />
            </button>}
            <div className="diary-page-window" key={entry.id} role="region" aria-label="Notebook paper" tabIndex={0}
              onPointerDown={startPageSwipe} onPointerUp={finishPageSwipe}
              onPointerCancel={() => { swipeStart.current = undefined; }}>
              <article className="diary-page-paper" data-turn={view.turn} aria-label="Saved note" ref={notebookPaper} tabIndex={-1}>
                {noteLocked ? <div className="diary-locked-note">
                  <span className="diary-locked-icon"><Lock size={24} aria-hidden="true" /></span>
                  <h4>Locked note</h4>
                  <p>Enter your journal PIN to read or edit this entry.</p>
                  <button className="button primary" type="button" aria-haspopup="dialog" disabled={busy}
                    onClick={() => void requestNoteLock(entry)}><LockOpen size={16} aria-hidden="true" /> Unlock note</button>
                </div> : <>
                  {entry.title && <h4 dir="auto">{entry.title}</h4>}
                  {entry.format ? <FormattedEntry format={entry.format} /> : <p className="diary-page-text" dir="auto">{entry.note}</p>}
                </>}
              </article>
            </div>
            {pageIndex < entries.length - 1 && <button type="button" className="diary-page-edge diary-page-next" aria-label="Next page"
              ref={nextPage} disabled={busy} onClick={() => turnPage(1)}>
              <ChevronRight size={15} aria-hidden="true" />
            </button>}
          </div>
        </div>}
        {dayData.data && !showEditor && <>
          {!entry && <p>No notes on this date.</p>}
          <div className="diary-entry-actions">
            <button className="text-link" type="button" disabled={busy} onClick={() => compose('new')}><Plus size={14} aria-hidden="true" /> Add note</button>
            {entry && !noteLocked && <button className="text-link" type="button" onClick={() => compose('edit')} disabled={busy}><Pencil size={14} aria-hidden="true" /> Edit note</button>}
            {entry && !entry.locked && reminderDateAllowed && <button className="text-link" type="button" aria-haspopup="dialog"
              aria-controls={reminderId === entry.id ? reminderDialogId : undefined} disabled={busy}
              onClick={() => {
                if (accountId && showReminderTip) {
                  setTourPreference(accountId, 'reminder');
                  setReminderTipSeen(true);
                }
                const now = Date.now();
                const defaultTime = selectedDay === indiaDay(now) ? indiaTime.format(now + 60_000) : '18:00';
                setReminderClock(now);
                setReminder({ id: entry.id, time: readReminderTime((!entry.reminderSent && entry.reminderTime) || defaultTime) });
                setReminderError('');
                setMessage('');
              }}><Bell size={14} aria-hidden="true" /> {reminderLabel}</button>}
          </div>
        </>}
        {entry && !showEditor && <>
          {!entry.locked && reminderDateAllowed && showReminderTip && <div className="tour-inline-tip">
            <p>Use Set reminder to get this note by email at a time you choose.</p>
            <button className="text-link" type="button" onClick={() => {
              setTourPreference(accountId, 'reminder');
              setReminderTipSeen(true);
            }}>Dismiss tip</button>
          </div>}
          {reminderDateAllowed && entry.reminderTime && <small className="diary-reminder-time">
            {entry.reminderSent ? 'Email reminder sent' : `Email reminder at ${entry.reminderTime} India time`}
          </small>}
          {!entry.locked && reminderDateAllowed && reminder?.id === entry.id && <dialog className="journal-reminder-dialog" id={reminderDialogId}
            ref={reminderDialog} aria-labelledby={reminderTitleId} onClose={() => setReminder(undefined)}
            onCancel={(event) => { if (busy) event.preventDefault(); }}
            onClick={(event) => { if (!busy && event.target === event.currentTarget) event.currentTarget.close(); }}>
            <div className="journal-reminder-content">
              <div className="journal-reminder-header">
                <h2 id={reminderTitleId}>{reminderLabel}</h2>
                <button className="button secondary" type="button" aria-label="Close reminder" disabled={busy}
                  onClick={() => reminderDialog.current?.close()}><X size={17} aria-hidden="true" /></button>
              </div>
              <dl className="journal-reminder-date">
                <dt>Journal date</dt>
                <dd><CalendarDays size={16} aria-hidden="true" /><time dateTime={selectedDay}>{dayLabel.format(calendarDate(selectedDay))}</time></dd>
              </dl>
              <form className="reminder-form" onSubmit={(event) => {
                event.preventDefault();
                if (canChooseTime && !timeTooEarly && timeToSave) void saveReminder(entry.id, timeToSave);
              }}>
                {!auth?.mailConfigured ? <p>Email delivery is unavailable until SMTP is configured.</p> :
                  !auth.account?.emailVerified && <Link className="text-link" to="/account">Verify your email to set a reminder</Link>}
                {canSchedule && noTimesToday && <p>There are no reminder times left today.</p>}
                {canChooseTime && <div className="journal-reminder-time">
                  <h3>Time <small>India time</small></h3>
                  <ReminderTimePicker value={reminder.time} disabled={busy}
                    onChange={(change) => setReminder((current) => current && { ...current, time: { ...current.time, ...change } })} />
                </div>}
                {canChooseTime && timeTooEarly && <p className="reminder-time-hint" role="status">Choose a time from {earliestTime} India time.</p>}
                {reminderError && <p className="error" role="alert">{reminderError}</p>}
                <div className="reminder-actions">
                  {canChooseTime && <button className="button primary" disabled={busy || !timeToSave || timeTooEarly}>Save reminder</button>}
                  <button className="button secondary" type="button" disabled={busy} onClick={() => reminderDialog.current?.close()}>Cancel</button>
                  {entry.reminderTime && !entry.reminderSent && <button className="button secondary" type="button" disabled={busy}
                    onClick={() => void saveReminder(entry.id, null)}>Remove reminder</button>}
                </div>
              </form>
            </div>
          </dialog>}
        </>}
        <p className="diary-message" role="status">{message}</p>
      </section>
    </div>
    {pinAction && <JournalPinDialog mode={pinAction.mode} onClose={() => setPinAction(undefined)} onSubmit={submitNotePin} />}
  </section>;
}
