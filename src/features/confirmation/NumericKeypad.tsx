import { useRef, useState, type FormEvent } from 'react';
import { PrimaryButton } from '../../components/PrimaryButton';
import { confirmationHi as copy } from '../../i18n/confirmation';

type Props = {
  field: 'bp' | 'monthsPregnant';
  onSubmit: (text: string) => void;
  disabled?: boolean;
};

export function NumericKeypad({ field, onSubmit, disabled = false }: Props) {
  const [systolic, setSystolic] = useState('');
  const [diastolic, setDiastolic] = useState('');
  const [months, setMonths] = useState('');
  const [activeSlot, setActiveSlot] = useState<'systolic' | 'diastolic' | 'months'>(field === 'bp' ? 'systolic' : 'months');
  const [error, setError] = useState<string | null>(null);
  const diastolicRef = useRef<HTMLInputElement>(null);
  const current = activeSlot === 'systolic' ? systolic : activeSlot === 'diastolic' ? diastolic : months;
  const update = (value: string) => {
    setError(null);
    if (activeSlot === 'systolic') setSystolic(value);
    else if (activeSlot === 'diastolic') setDiastolic(value);
    else setMonths(value);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (disabled) return;
    if (field === 'bp' && (!systolic.trim() || !diastolic.trim())) { setError(copy.incompleteBP); return; }
    if (field === 'monthsPregnant' && !months.trim()) { setError(copy.incompleteMonths); return; }
    onSubmit(field === 'bp' ? `${systolic} by ${diastolic}` : months);
  };

  return (
    <form className="numeric-keypad" onSubmit={submit} noValidate>
      <div className={field === 'bp' ? 'keypad-slots' : 'keypad-slots keypad-slots--single'}>
        {field === 'bp' ? <>
          <label className={activeSlot === 'systolic' ? 'keypad-slot is-active' : 'keypad-slot'}>
            {copy.systolic}
            <input inputMode="numeric" type="text" value={systolic} disabled={disabled}
              onFocus={() => setActiveSlot('systolic')}
              onChange={(event) => { setSystolic(event.target.value); setError(null); }} />
          </label>
          <label className={activeSlot === 'diastolic' ? 'keypad-slot is-active' : 'keypad-slot'}>
            {copy.diastolic}
            <input ref={diastolicRef} inputMode="numeric" type="text" value={diastolic} disabled={disabled}
              onFocus={() => setActiveSlot('diastolic')}
              onChange={(event) => { setDiastolic(event.target.value); setError(null); }} />
          </label>
        </> : <label className="keypad-slot is-active">
          {copy.months}
          <input inputMode="numeric" type="text" value={months} disabled={disabled}
            onFocus={() => setActiveSlot('months')}
            onChange={(event) => { setMonths(event.target.value); setError(null); }} />
        </label>}
      </div>
      <p className="small muted">{field === 'bp' ? copy.bpRange : copy.monthsRange}</p>
      <div className="keypad-grid" role="group" aria-label={copy.keypad}>
        {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
          <button key={digit} type="button" disabled={disabled} onClick={() => update(current + digit)}>{digit}</button>
        ))}
        <button type="button" disabled={disabled} onClick={() => update('')}>{copy.clear}</button>
        <button type="button" disabled={disabled} onClick={() => update(current + '0')}>0</button>
        <button type="button" disabled={disabled} onClick={() => update(current.slice(0, -1))}>{copy.backspace}</button>
      </div>
      {field === 'bp' && <PrimaryButton variant="secondary" disabled={disabled}
        onClick={() => { setActiveSlot('diastolic'); diastolicRef.current?.focus(); }}>{copy.next}</PrimaryButton>}
      {error && <p className="correction-error" role="alert">{error}</p>}
      <p className="small muted">{copy.readbackRequired}</p>
      <PrimaryButton type="submit" disabled={disabled}>{copy.keypadSubmit}</PrimaryButton>
    </form>
  );
}
