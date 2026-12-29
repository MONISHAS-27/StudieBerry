import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react';

export type TourStep = { title: string; description: string; anchor: string };

export function TourDialog({ label, steps, index, finishLabel, ready = true, onStep, onSkip, onFinish, children }: {
  label: string; steps: readonly TourStep[]; index: number; finishLabel: string; ready?: boolean;
  onStep: (index: number) => void; onSkip: () => void; onFinish: () => void;
  children?: ReactNode;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const descriptionId = useId();
  const step = steps[index];
  const last = index === steps.length - 1;

  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current!;
    let anchor: HTMLElement | null = null;
    const edge = 16;

    function position() {
      const next = Array.from(document.querySelectorAll<HTMLElement>(`[data-tour-anchor="${step.anchor}"]`))
        .find((item) => item.getClientRects().length) ?? null;
      if (next !== anchor) {
        anchor?.classList.remove('tour-anchor-active');
        anchor = next;
        anchor?.classList.add('tour-anchor-active');
        anchor?.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
      if (!anchor?.getClientRects().length) {
        dialog.removeAttribute('data-anchored');
        return;
      }
      const target = anchor.getBoundingClientRect();
      const { offsetWidth: width, offsetHeight: height } = dialog;
      const side = target.right + width + 2 * edge <= window.innerWidth;
      const below = target.bottom + height + 2 * edge <= window.innerHeight;
      const left = side ? target.right + edge : target.left;
      const top = side ? target.top : below ? target.bottom + edge : target.top - height - edge;
      dialog.style.setProperty('--tour-left', `${Math.max(edge, Math.min(left, window.innerWidth - width - edge))}px`);
      dialog.style.setProperty('--tour-top', `${Math.max(edge, Math.min(top, window.innerHeight - height - edge))}px`);
      dialog.setAttribute('data-anchored', '');
    }

    heading.current?.focus({ preventScroll: true });
    position();
    const observer = new MutationObserver(position);
    const content = document.getElementById('main-content');
    if (content) observer.observe(content, { childList: true, subtree: true });
    window.addEventListener('resize', position);
    window.addEventListener('scroll', position, { passive: true });
    return () => {
      anchor?.classList.remove('tour-anchor-active');
      observer.disconnect();
      window.removeEventListener('resize', position);
      window.removeEventListener('scroll', position);
    };
  }, [step]);

  return <dialog ref={dialogRef} className="tour-dialog" aria-label={label} aria-describedby={descriptionId}
    onCancel={(event) => { event.preventDefault(); onSkip(); }}>
    <p className="tour-progress" role="status">Step {index + 1} of {steps.length}</p>
    <h2 ref={heading} tabIndex={-1}>{step.title}</h2>
    <p id={descriptionId}>{step.description}</p>
    {children}
    <div className="tour-actions">
      <button className="text-link" type="button" onClick={onSkip}>Skip tour</button>
      <div>
        {index > 0 && <button className="button secondary" type="button" onClick={() => onStep(index - 1)}>Back</button>}
        <button className="button primary" type="button" disabled={last && !ready}
          onClick={last ? onFinish : () => onStep(index + 1)}>{last ? finishLabel : 'Next'}</button>
      </div>
    </div>
  </dialog>;
}
