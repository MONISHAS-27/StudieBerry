import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react';

export type JournalPinMode = 'set' | 'change' | 'unlock' | 'save';

const copy = {
  set: { title: 'Set journal PIN', description: 'Choose a four-digit PIN to use for all locked journal notes.', action: 'Save PIN' },
  change: { title: 'Change journal PIN', description: 'Use your current PIN to set a new one for your locked notes.', action: 'Save PIN' },
  unlock: { title: 'Unlock note', description: 'Enter your four-digit journal PIN to view this note. It locks again when you leave it.', action: 'View note' },
  save: { title: 'Save locked note', description: 'Confirm your journal PIN to save your changes.', action: 'Save changes' },
};

export function JournalPinDialog({ mode, onClose, onSubmit }: {
  mode: JournalPinMode; onClose: () => void; onSubmit: (pin: string, currentPin?: string) => Promise<void>;
}) {
  const id = useId();
  const ref = useRef<HTMLDialogElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const { title, description, action } = copy[mode];
  const requiresConfirmation = mode === 'set' || mode === 'change';

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const fields = new FormData(event.currentTarget);
    const pin = String(fields.get('pin'));
    if (requiresConfirmation && pin !== fields.get('confirm')) {
      setError('The PINs do not match.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await onSubmit(pin, mode === 'change' ? String(fields.get('current')) : undefined);
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return <dialog ref={ref} className="journal-pin-dialog" aria-labelledby={`${id}-heading`} aria-describedby={`${id}-description`}
    onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
    <h2 id={`${id}-heading`}>{title}</h2>
    <p id={`${id}-description`}>{description}</p>
    <form className="account-form" onSubmit={submit}>
      {mode === 'change' && <label>Current PIN<input name="current" type="password" inputMode="numeric"
        autoComplete="off" pattern="[0-9]{4}" maxLength={4} required autoFocus disabled={busy} /></label>}
      <label>{requiresConfirmation ? 'New PIN' : 'Journal PIN'}<input name="pin" type="password" inputMode="numeric"
        autoComplete="off" pattern="[0-9]{4}" maxLength={4} required autoFocus={mode !== 'change'} disabled={busy} /></label>
      {requiresConfirmation && <label>Confirm PIN<input name="confirm" type="password" inputMode="numeric"
        autoComplete="off" pattern="[0-9]{4}" maxLength={4} required disabled={busy} /></label>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="reminder-actions">
        <button className="button secondary" type="button" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="button primary" disabled={busy}>{busy ? mode === 'unlock' ? 'Checking PIN…' : 'Saving…' : action}</button>
      </div>
    </form>
  </dialog>;
}
