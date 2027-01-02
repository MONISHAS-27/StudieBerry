import { BadgeCheck, BookOpen, Check, CircleCheck, Eye, EyeOff, Mail, Pencil, X } from 'lucide-react';
import { createContext, useContext, useEffect, useRef, useState, type ComponentPropsWithoutRef, type FormEvent, type ReactNode } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { api, ApiError, journalSecurityChannel, sessionChannel } from './api';
import { JournalPinDialog, type JournalPinMode } from './journal-pin-dialog';
import LoadingIndicator from './loading-indicator';
import { invalidateStudyReads } from './read-cache';
import { readReminderTime, ReminderTimePicker, reminderTimeValue, type ReminderTime } from './reminder-time-picker';
import { setTourPreference, tourPreference, type TourRouteState } from './tour-state';
import { useData, useStudyRead, type DataRead } from './use-data';

interface Account {
  id: string;
  email: string;
  displayName: string | null;
  emailVerified: boolean;
  journalPinSet?: boolean;
}

export interface AuthStatus {
  account: Account | null;
  mailConfigured: boolean;
}

const AuthContext = createContext<DataRead<AuthStatus> | null>(null);
const emailVerificationChannel = 'studieberry:email-verification';
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const displayNameMaxLength = 80;

export function AuthProvider({ children }: { children: ReactNode }) {
  const auth = useStudyRead<AuthStatus>('/auth/me', 'session');
  const { data, update } = auth;
  const account = data?.account;

  useEffect(() => {
    if (!data) return;
    let active = true;
    let pending = false;
    const channels = typeof BroadcastChannel === 'undefined' ? [] :
      [new BroadcastChannel(emailVerificationChannel), new BroadcastChannel(sessionChannel)];
    const journal = typeof BroadcastChannel === 'undefined' ? undefined : new BroadcastChannel(journalSecurityChannel);

    async function refresh() {
      if (pending) return;
      pending = true;
      const status = await api<AuthStatus>('/auth/me', { signal: AbortSignal.timeout(15_000) }).catch(() => undefined);
      pending = false;
      if (!active || !status) return;
      if (status.account?.id !== account?.id) {
        invalidateStudyReads();
        update(status);
      } else if (status.account?.emailVerified !== account?.emailVerified || status.account?.journalPinSet !== account?.journalPinSet) {
        update(status);
      }
    }

    function checkWhenVisible() {
      if (!document.hidden) void refresh();
    }

    for (const channel of channels) channel.addEventListener('message', refresh);
    journal?.addEventListener('message', () => {
      invalidateStudyReads((path) => path.startsWith('/diary'));
      void refresh();
    });
    window.addEventListener('focus', checkWhenVisible);
    document.addEventListener('visibilitychange', checkWhenVisible);
    return () => {
      active = false;
      for (const channel of channels) channel.close();
      journal?.close();
      window.removeEventListener('focus', checkWhenVisible);
      document.removeEventListener('visibilitychange', checkWhenVisible);
    };
  }, [account, data, update]);

  return <AuthContext.Provider value={auth}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const auth = useContext(AuthContext);
  if (!auth) throw new Error('Account state is unavailable.');
  return auth;
}

function AccountCard({ title, children }: { title: string; children: ReactNode }) {
  return <section className="panel account-card" aria-labelledby="account-heading">
    <div className="account-card-heading"><span className="heading-icon"><BookOpen size={22} aria-hidden="true" /></span>
      <h1 id="account-heading">{title}</h1>
    </div>
    {children}
  </section>;
}

function PasswordField({ label, id, ...input }: ComponentPropsWithoutRef<'input'> & { label: string; id: string }) {
  const [visible, setVisible] = useState(false);
  return <>
    <label htmlFor={id}>{label}</label>
    <div className="password-field">
      <input {...input} id={id} type={visible ? 'text' : 'password'} />
      <button type="button" className="password-toggle" aria-controls={id}
        aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
        disabled={input.disabled} onClick={() => setVisible(!visible)}>
        {visible ? <EyeOff size={18} aria-hidden="true" /> : <Eye size={18} aria-hidden="true" />}
      </button>
    </div>
  </>;
}

export function SignInPage({ signup = false }: { signup?: boolean }) {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (auth.data?.account) return <Navigate to={signup ? '/account' : '/'} replace />;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    const fields = new FormData(event.currentTarget);
    const email = String(fields.get('email') ?? '').trim();
    const password = String(fields.get('password') ?? '');
    const displayName = String(fields.get('display-name') ?? '').trim() || undefined;
    if (!emailPattern.test(email)) {
      setError('Enter a valid email address.');
      return;
    }
    if (password.length < (signup ? 8 : 1) || password.length > 128) {
      setError(signup ? 'Use a password with 8 to 128 characters.' : 'Enter your password.');
      return;
    }
    if (signup && password !== fields.get('confirm-password')) {
      setError('The passwords do not match.');
      return;
    }
    setBusy(true);
    try {
      const result = await api<AuthStatus>(signup ? '/auth/signup' : '/auth/signin', { method: 'POST', body: { email, password, displayName } });
      if (result.account && !tourPreference(result.account.id, 'app')) setTourPreference(result.account.id, 'app-pending');
      auth.update(result);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <AccountCard title={signup ? 'Create your account' : 'Sign in to StudieBerry'}>
    <p>{signup ? 'Keep your classrooms, progress, and diary together in one account.' : 'Pick up your study plan, progress, and diary.'}</p>
    <form className="account-form" onSubmit={submit} noValidate>
      {signup && <>
        <label htmlFor="signup-display-name">Display name (optional)</label>
        <input id="signup-display-name" name="display-name" autoComplete="nickname" maxLength={displayNameMaxLength} disabled={busy} />
      </>}
      <label htmlFor="account-email">Email address</label>
      <input id="account-email" name="email" type="email" autoComplete="email"
        required maxLength={254} disabled={busy} />
      <PasswordField label="Password" id="account-password" name="password" autoComplete={signup ? 'new-password' : 'current-password'}
        required minLength={signup ? 8 : undefined}
        maxLength={128} disabled={busy} aria-describedby={signup ? 'password-help' : undefined} />
      {signup ? <>
        <p id="password-help" className="field-hint">Use at least 8 characters.</p>
        <PasswordField label="Confirm password" id="account-confirm" name="confirm-password" autoComplete="new-password"
          required maxLength={128} disabled={busy} />
      </> : <Link className="text-link forgot-password-link" to="/forgot-password">Forgot password?</Link>}
      {error && <p className="error" role="alert">{error}</p>}
      <button className="button primary" disabled={busy || !auth.data}>{busy ? 'Please wait…' : signup ? 'Create account' : 'Sign in'}</button>
      {auth.error && <button className="button secondary" type="button" onClick={auth.retry}>Retry connection</button>}
    </form>
    <p className="account-alternate">{signup ? 'Already have an account?' : 'New to StudieBerry?'}{' '}
      <Link className="text-link" to={signup ? '/signin' : '/signup'}>{signup ? 'Sign in' : 'Create an account'}</Link>
    </p>
  </AccountCard>;
}

export function ForgotPasswordPage() {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const [requested, setRequested] = useState(false);
  const [error, setError] = useState('');
  const [noAccount, setNoAccount] = useState(false);
  const mailConfigured = auth.data?.mailConfigured;
  const submitDisabled = busy || !mailConfigured || noAccount;

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitDisabled) return;
    const email = String(new FormData(event.currentTarget).get('email') ?? '').trim();
    if (!emailPattern.test(email)) {
      setError('Enter a valid email address.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      await api('/auth/forgot-password', { method: 'POST', body: { email } });
      setRequested(true);
    } catch (failure) {
      setError((failure as Error).message);
      setNoAccount(failure instanceof ApiError && failure.status === 404);
    } finally {
      setBusy(false);
    }
  }

  return <AccountCard title="Forgot your password?">
    {requested ? <p className="success" role="status">Password reset requested. Check your inbox and spam folder for the reset link.</p> : <>
      <p>Enter the email address you use for StudieBerry. The reset link expires in 30 minutes.</p>
      <form className="account-form" onSubmit={submit} noValidate>
        <label htmlFor="forgot-email">Email address</label>
        <input id="forgot-email" name="email" type="email" autoComplete="email" required maxLength={254} disabled={busy}
          onChange={() => { setNoAccount(false); setError(''); }} />
        {mailConfigured === false && <p className="error" role="alert">Password reset by email is unavailable. Contact the StudieBerry administrator.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button primary" disabled={submitDisabled}>{busy ? 'Requesting…' : 'Send reset link'}</button>
        {auth.error && <button className="button secondary" type="button" onClick={auth.retry}>Retry connection</button>}
      </form>
    </>}
    <Link className="text-link" to="/signin">Back to sign in</Link>
  </AccountCard>;
}

export function ResetPasswordPage() {
  const { hash } = useLocation();
  const auth = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [reset, setReset] = useState(false);
  const [error, setError] = useState('');
  const token = hash.slice(1);
  const hasLink = /^[\w-]{43}$/.test(token);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const password = String(fields.get('password') ?? '');
    if (password.length < 8 || password.length > 128) {
      setError('Use a password with 8 to 128 characters.');
      return;
    }
    if (password !== fields.get('confirm-password')) {
      setError('The passwords do not match.');
      return;
    }
    setError('');
    setBusy(true);
    try {
      const status = await api<AuthStatus>('/auth/reset-password', { method: 'POST', body: { token, password } });
      auth.update(status);
      setReset(true);
      navigate('/reset-password', { replace: true });
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <AccountCard title="Reset your password">
    {reset ? <p className="success" role="status"><CircleCheck size={18} aria-hidden="true" /> Password updated. Sign in with your new password.</p>
      : hasLink ? <form className="account-form" onSubmit={submit} noValidate>
        <PasswordField label="New password" id="reset-password" name="password" autoComplete="new-password"
          required minLength={8} maxLength={128} disabled={busy} aria-describedby="reset-password-help" />
        <p id="reset-password-help" className="field-hint">Use at least 8 characters.</p>
        <PasswordField label="Confirm password" id="reset-confirm" name="confirm-password" autoComplete="new-password"
          required maxLength={128} disabled={busy} />
        {error && <p className="error" role="alert">{error}</p>}
        <button className="button primary" disabled={busy}>{busy ? 'Updating…' : 'Update password'}</button>
      </form> : <p>Open the reset link from your email, or request a new one.</p>}
    <div className="account-footer">
      <Link className="text-link" to="/signin">Back to sign in</Link>
      {!reset && <Link className="text-link" to="/forgot-password">Request a new link</Link>}
    </div>
  </AccountCard>;
}

export function AccountPage() {
  const auth = useAuth();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const [nameDraft, setNameDraft] = useState<string>();
  const [nameFeedback, setNameFeedback] = useState<{ message: string; error?: boolean }>();
  const [pinMode, setPinMode] = useState<Extract<JournalPinMode, 'set' | 'change'>>();
  const [pinUpdated, setPinUpdated] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const editNameButton = useRef<HTMLButtonElement>(null);
  const wasEditingName = useRef(false);
  const editingName = nameDraft !== undefined;

  useEffect(() => {
    if (editingName) nameInput.current?.focus();
    else if (wasEditingName.current) editNameButton.current?.focus();
    wasEditingName.current = editingName;
  }, [editingName]);

  if (!auth.data) return <div className="account-page">{auth.error ? <button className="button secondary" onClick={auth.retry}>Retry connection</button> : <LoadingIndicator label="Loading account…" />}</div>;
  if (!auth.data.account) return <Navigate to="/signin" replace />;
  const { account, mailConfigured } = auth.data;
  const displayName = nameDraft?.trim();
  const canSaveName = !busy && !!displayName && displayName !== account.displayName;

  function cancelNameEdit() {
    setNameDraft(undefined);
    setNameFeedback(undefined);
  }

  async function saveDisplayName(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!canSaveName) return;
    setBusy(true);
    setNameFeedback(undefined);
    try {
      auth.update(await api<AuthStatus>('/auth/profile', { method: 'PUT', body: { displayName } }));
      setNameDraft(undefined);
      setNameFeedback({ message: 'Display name saved.' });
    } catch (failure) {
      setNameFeedback({ message: (failure as Error).message, error: true });
    } finally {
      setBusy(false);
    }
  }

  async function action(task: 'send-verification' | 'signout') {
    setBusy(true);
    setStatus('');
    setError('');
    try {
      if (task === 'signout') {
        auth.update(await api<AuthStatus>('/auth/signout', { method: 'POST' }));
      } else {
        await api('/auth/send-verification', { method: 'POST' });
        setStatus('Verification email sent. Open the link in your inbox to confirm your address.');
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <section className="account-page" aria-labelledby="account-heading">
    <h1 id="account-heading">Your account</h1>
    <div className="panel account-details">
      <div className="account-detail">
        {editingName ? <form className="account-name-row" onSubmit={saveDisplayName} onKeyDown={(event) => {
          if (event.key === 'Escape' && !busy) cancelNameEdit();
        }}>
          <div className="account-name-field">
            <label className="account-detail-label" htmlFor="profile-display-name">Display name</label>
            <input ref={nameInput} id="profile-display-name" autoComplete="nickname" value={nameDraft} required
              maxLength={displayNameMaxLength} readOnly={busy} onChange={(event) => {
                setNameDraft(event.target.value);
                setNameFeedback(undefined);
              }} />
          </div>
          <div className="account-name-actions">
            <button className="button primary account-icon-button" type="submit" aria-label="Save display name" disabled={!canSaveName}>
              <Check size={18} aria-hidden="true" />
            </button>
            <button className="button secondary account-icon-button" type="button" aria-label="Cancel editing" onClick={cancelNameEdit} disabled={busy}>
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </form> : <div className="account-name-row">
          <dl>
            <dt className="account-detail-label">Display name</dt>
            <dd className="account-name-value" dir="auto">{account.displayName ?? 'Not set'}</dd>
          </dl>
          <button ref={editNameButton} className="button secondary account-icon-button" type="button" aria-label="Edit display name"
            disabled={busy} onClick={() => {
              setNameDraft(account.displayName ?? '');
              setNameFeedback(undefined);
            }}>
            <Pencil size={18} aria-hidden="true" />
          </button>
        </div>}
        {nameFeedback && <p className={nameFeedback.error ? 'error' : 'success'}
          role={nameFeedback.error ? 'alert' : 'status'}>{nameFeedback.message}</p>}
      </div>
      <div className="account-detail">
        <dl>
          <dt className="account-detail-label account-email-heading">Email address
            {account.emailVerified && <span className="account-verified"><BadgeCheck size={13} aria-hidden="true" /> Verified</span>}
          </dt>
          <dd className="account-email-value" dir="ltr">{account.email}</dd>
        </dl>
        {!account.emailVerified && <>
          {mailConfigured ? <button className="button secondary" type="button" onClick={() => action('send-verification')} disabled={busy}>Send verification email</button>
            : <p>Email delivery is unavailable until SMTP is configured.</p>}
          {status && <p className="success" role="status">{status}</p>}
        </>}
      </div>
      <div className="account-detail">
        <h2 className="account-detail-label">Journal PIN</h2>
        <p>Lock journal notes with a four-digit PIN.</p>
        <button className="button secondary" type="button" disabled={busy} onClick={() => {
          setPinUpdated(false);
          setPinMode(account.journalPinSet ? 'change' : 'set');
        }}>{account.journalPinSet ? 'Change journal PIN' : 'Set journal PIN'}</button>
        {pinUpdated && <p className="success" role="status">Journal PIN saved.</p>}
      </div>
    </div>
    {pinMode && <JournalPinDialog mode={pinMode} onClose={() => setPinMode(undefined)} onSubmit={async (pin, currentPin) => {
      auth.update(await api<AuthStatus>('/auth/journal-pin', { method: 'PUT', accountId: account.id, body: { pin, currentPin } }));
      setPinUpdated(true);
    }} />}
    {error && <p className="error" role="alert">{error}</p>}
    <div className="account-footer"><Link className="text-link" to="/">Back to dashboard</Link>
      <Link className="text-link" to="/" state={{ appTourStep: 0 } satisfies TourRouteState}>Replay app tour</Link>
      <button className="text-link" type="button" onClick={() => action('signout')} disabled={busy}>Sign out</button>
    </div>
  </section>;
}

export function VerifyEmailPage() {
  const { hash } = useLocation();
  const auth = useAuth();
  const navigate = useNavigate();
  const [busy, setBusy] = useState(false);
  const [verified, setVerified] = useState(false);
  const [error, setError] = useState('');
  const token = hash.slice(1);

  async function verify() {
    setBusy(true);
    setError('');
    try {
      await api('/auth/verify-email', { method: 'POST', body: { token } });
      setVerified(true);
      navigate('/verify-email', { replace: true });
      if (typeof BroadcastChannel !== 'undefined') {
        const channel = new BroadcastChannel(emailVerificationChannel);
        channel.postMessage(null);
        channel.close();
      }
      const status = await api<AuthStatus>('/auth/me').catch(() => undefined);
      if (status) auth.update(status);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <AccountCard title="Verify your email">
    {verified ? <p className="success" role="status"><CircleCheck size={18} aria-hidden="true" /> Your email is verified.</p> : <>
      <p>{token ? 'Confirm this email address for StudieBerry study reminders.' : 'Open the verification link from your email.'}</p>
      {token && <button className="button primary" onClick={verify} disabled={busy}>{busy ? 'Verifying…' : 'Confirm email'}</button>}
    </>}
    {error && <p className="error" role="alert">{error}</p>}
    <Link className="text-link" to="/account">Continue to account</Link>
  </AccountCard>;
}

function ReminderSettings({ id, active, mailConfigured, email }: { id: string; active: boolean; mailConfigured: boolean; email: string }) {
  const path = `/classrooms/${id}/reminder`;
  const reminder = useData<{ time: string | null }>(path);
  const [selection, setSelection] = useState<ReminderTime>();
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const selectedTime = selection ?? readReminderTime(reminder.data?.time ?? '18:00');
  const time = reminderTimeValue(selectedTime);
  const canSchedule = active && mailConfigured;

  async function save(next: string | null) {
    setBusy(true);
    setError('');
    setStatus('');
    try {
      reminder.update(await api<{ time: string | null }>(path, { method: 'PUT', body: { time: next } }));
      setSelection(undefined);
      setStatus(next === null ? 'Reminder turned off.' : 'Reminder saved.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!reminder.data) return reminder.error ? <>
    <p role="alert">{reminder.error}</p>
    <button className="text-link" onClick={reminder.retry}>Retry reminder</button>
  </> : <LoadingIndicator label="Loading reminder…" />;
  return <>
    {reminder.data.time ? <p className="reminder-email">Daily at {reminder.data.time} India time · {email}</p> :
      canSchedule && <p className="reminder-email">Send your study plan to {email}.</p>}
    {!active && <p>Reminders are paused while this classroom is archived or complete.</p>}
    {!mailConfigured && <p>Email delivery is unavailable until SMTP is configured.</p>}
    <form className="reminder-form" onSubmit={(event) => {
      event.preventDefault();
      if (canSchedule && !busy && time) void save(time);
    }}>
      {canSchedule && <ReminderTimePicker value={selectedTime} disabled={busy}
        onChange={(change) => setSelection((current) => ({ ...(current ?? selectedTime), ...change }))} />}
      <div className="reminder-actions">
        {canSchedule && <button className="button primary" disabled={busy || !time}>Save reminder</button>}
        {reminder.data.time && <button className="button secondary" type="button" onClick={() => save(null)} disabled={busy}>Turn off</button>}
      </div>
    </form>
    {status && <p className="success" role="status">{status}</p>}
    {error && <p className="error" role="alert">{error}</p>}
  </>;
}

export function ClassroomReminder({ id, active }: { id: string; active: boolean }) {
  const { data } = useAuth();
  if (!data || (!active && !data.account?.emailVerified)) return null;
  const { account, mailConfigured } = data;
  return <section className="panel reminder-panel" aria-labelledby="reminder-heading">
    <div className="section-heading"><h2 id="reminder-heading">Daily email reminder</h2><span className="heading-icon"><Mail size={19} aria-hidden="true" /></span></div>
    {!account ? <Link className="text-link" to="/signin">Sign in to set a reminder</Link> :
      account.emailVerified ? <ReminderSettings key={id} id={id} active={active} mailConfigured={mailConfigured} email={account.email} /> :
      mailConfigured ? <Link className="text-link" to="/account">Verify your email to set a reminder</Link> :
      <p>Email delivery is unavailable until SMTP is configured.</p>}
  </section>;
}
