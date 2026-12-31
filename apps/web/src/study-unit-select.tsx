import { Check, ChevronDown } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';

const units = ['minutes', 'hours'] as const;
export type StudyTimeUnit = (typeof units)[number];
const labels = { minutes: 'Minutes', hours: 'Hours' };

export function StudyUnitSelect({ value, disabled, onChange }: {
  value: StudyTimeUnit; disabled: boolean; onChange: (unit: StudyTimeUnit) => void;
}) {
  const id = useId();
  const listId = `${id}-options`;
  const [activeUnit, setActiveUnit] = useState<StudyTimeUnit>();

  function select(unit: StudyTimeUnit) {
    setActiveUnit(undefined);
    onChange(unit);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    switch (event.key) {
      case 'ArrowDown':
        setActiveUnit(activeUnit ? 'hours' : value);
        break;
      case 'ArrowUp':
        setActiveUnit(activeUnit ? 'minutes' : value);
        break;
      case 'Home':
        setActiveUnit('minutes');
        break;
      case 'End':
        setActiveUnit('hours');
        break;
      case 'Enter':
      case ' ':
        if (activeUnit) select(activeUnit);
        else setActiveUnit(value);
        break;
      case 'Escape':
        if (!activeUnit) return;
        setActiveUnit(undefined);
        event.stopPropagation();
        break;
      default:
        return;
    }
    event.preventDefault();
  }

  return <div className="study-duration-control">
    <label id={`${id}-label`} htmlFor={id}>Unit</label>
    <button id={id} type="button" className="study-unit-trigger" role="combobox" disabled={disabled}
      aria-labelledby={`${id}-label`} aria-expanded={Boolean(activeUnit)} aria-controls={listId}
      aria-activedescendant={activeUnit ? `${listId}-${activeUnit}` : undefined}
      onKeyDown={onKeyDown} onBlur={() => setActiveUnit(undefined)} onClick={(event) => {
        event.currentTarget.focus({ preventScroll: true });
        setActiveUnit(activeUnit ? undefined : value);
      }}>
      {labels[value]} <ChevronDown size={16} aria-hidden="true" />
    </button>
    <ul id={listId} className="study-unit-options" role="listbox" aria-labelledby={`${id}-label`}
      hidden={!activeUnit} onMouseDown={(event) => event.preventDefault()}>
      {units.map(unit => <li key={unit} id={`${listId}-${unit}`} className="study-unit-option"
        role="option" aria-selected={value === unit} data-active={activeUnit === unit} onClick={() => select(unit)}>
        {labels[unit]} {value === unit && <Check size={15} aria-hidden="true" />}
      </li>)}
    </ul>
  </div>;
}
