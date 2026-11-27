import { useEffect, useRef } from 'react';
import type { Beneficiary } from '../domain/types';
import { hi } from '../i18n';
import { PatientHeader } from './PatientHeader';
import { PrimaryButton } from './PrimaryButton';

type DraftSwitchDialogProps = {
  current: Beneficiary;
  error?: string;
  returnFocusTo: HTMLElement | null;
  onResume: () => void;
  onDiscard: () => void;
  onCancel: () => void;
};

export function DraftSwitchDialog({
  current, error, returnFocusTo, onResume, onDiscard, onCancel,
}: DraftSwitchDialogProps) {
  const dialogRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    const focusable = () => Array.from(dialog?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
    focusable()[0]?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
      if (event.key !== 'Tab') return;
      const buttons = focusable();
      const first = buttons[0]; const last = buttons.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', onKey);
      // Wait for the parent to remove inert before returning keyboard focus.
      requestAnimationFrame(() => {
        if (returnFocusTo?.isConnected) returnFocusTo.focus();
      });
    };
  }, [onCancel, returnFocusTo]);
  return <div className="modal-backdrop"><div ref={dialogRef} className="draft-dialog" role="dialog" aria-modal="true" aria-labelledby="draft-dialog-title" aria-describedby="draft-dialog-description"><h2 id="draft-dialog-title">{hi.draftSwitch}</h2><p id="draft-dialog-description">{hi.draftSwitchHelp}</p><PatientHeader beneficiary={current}/>{error && <p className="capture-error" role="alert">{error}</p>}<div className="button-stack"><PrimaryButton onClick={onResume}>{hi.resumeOld}</PrimaryButton><PrimaryButton variant="danger" onClick={onDiscard}>{hi.discardSwitch}</PrimaryButton><PrimaryButton variant="secondary" onClick={onCancel}>{hi.stay}</PrimaryButton></div></div></div>;
}
