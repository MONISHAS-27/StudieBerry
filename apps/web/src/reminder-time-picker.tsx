import { useId, useLayoutEffect, useRef } from 'react';

type Period = 'AM' | 'PM';
export type ReminderTime = { hour: number; minute: number; period: Period };

const hours = Array.from({ length: 12 }, (_, index) => index + 1);
const minutes = Array.from({ length: 60 }, (_, index) => index);
const twoDigits = (value: number) => String(value).padStart(2, '0');

export function readReminderTime(time: string): ReminderTime {
  const [hour, minute] = time.split(':').map(Number);
  return { hour: hour % 12 || 12, minute, period: hour < 12 ? 'AM' : 'PM' };
}

export function reminderTimeValue({ hour, minute, period }: ReminderTime) {
  return `${twoDigits(hour % 12 + (period === 'PM' ? 12 : 0))}:${twoDigits(minute)}`;
}

function positionWheel(wheel: HTMLDivElement, index: number) {
  const rowHeight = wheel.firstElementChild?.getBoundingClientRect().height;
  if (rowHeight) wheel.scrollTop = index * rowHeight;
}

function TimeWheel({ label, options, value, disabled, onChange }: {
  label: 'Hour' | 'Minute'; options: number[]; value: number; disabled: boolean; onChange: (value: number) => void;
}) {
  const id = useId();
  const wheel = useRef<HTMLDivElement>(null);
  const index = options.indexOf(value);
  const currentIndex = useRef(index);
  const scrolledIndex = useRef<number>(undefined);

  useLayoutEffect(() => {
    currentIndex.current = index;
    // Let a native swipe keep its momentum while the selected value follows the wheel.
    if (wheel.current && scrolledIndex.current !== index) positionWheel(wheel.current, index);
    scrolledIndex.current = undefined;
  }, [index]);

  useLayoutEffect(() => {
    const element = wheel.current;
    if (!element) return;
    // The journal dialog is initially hidden and has no measurable rows until it opens.
    const observer = new ResizeObserver(() => positionWheel(element, currentIndex.current));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  function select(next: number) {
    if (next === index) return;
    if (wheel.current) positionWheel(wheel.current, next);
    onChange(options[next]);
  }

  return <div className="reminder-time-part">
    <span id={`${id}-label`} className="reminder-wheel-label">{label}</span>
    <div ref={wheel} className="reminder-wheel" role="listbox" aria-labelledby={`${id}-label`}
      aria-activedescendant={`${id}-${value}`} aria-disabled={disabled} tabIndex={disabled ? -1 : 0}
      onScroll={(event) => {
        const { scrollTop, firstElementChild } = event.currentTarget;
        const rowHeight = firstElementChild?.getBoundingClientRect().height;
        if (disabled || !rowHeight) return;
        const next = Math.round(scrollTop / rowHeight);
        if (next === index || options[next] === undefined) return;
        scrolledIndex.current = next;
        onChange(options[next]);
      }}
      onKeyDown={(event) => {
        if (disabled) return;
        const last = options.length - 1;
        const steps: Record<string, number | undefined> = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5 };
        const step = steps[event.key];
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? last : step === undefined ? undefined : index + step;
        if (next === undefined) return;
        event.preventDefault();
        select(Math.max(0, Math.min(last, next)));
      }}>
      {options.map((option, optionIndex) => <div key={option} id={`${id}-${option}`} role="option"
        aria-selected={value === option} className="reminder-wheel-option" onClick={() => {
          if (disabled) return;
          wheel.current?.focus({ preventScroll: true });
          select(optionIndex);
        }}>
        {label === 'Minute' ? twoDigits(option) : option}
      </div>)}
    </div>
  </div>;
}

export function ReminderTimePicker({ value, onChange, disabled }: {
  value: ReminderTime; onChange: (change: Partial<ReminderTime>) => void; disabled: boolean;
}) {
  return <fieldset className="reminder-time-picker" disabled={disabled} aria-label="Reminder time in India">
    <div className="reminder-time-controls">
      <div className="reminder-wheels">
        <TimeWheel label="Hour" options={hours} value={value.hour} disabled={disabled} onChange={(hour) => onChange({ hour })} />
        <span className="reminder-wheel-separator" aria-hidden="true">:</span>
        <TimeWheel label="Minute" options={minutes} value={value.minute} disabled={disabled} onChange={(minute) => onChange({ minute })} />
      </div>
      <div className="reminder-period" role="group" aria-label="AM or PM">
        {(['AM', 'PM'] as const).map((period) => <button type="button" key={period} aria-pressed={value.period === period}
          onClick={() => onChange({ period })}>{period}</button>)}
      </div>
    </div>
  </fieldset>;
}
