import { useEffect, useRef, type ReactNode } from 'react';
import { hi } from '../i18n';
import { PrimaryButton } from './PrimaryButton';

type Props = {
  title: string;
  description: string;
  confirmLabel: string;
  returnFocusTo: HTMLElement | null;
  onConfirm: () => void;
  onCancel: () => void;
  children?: ReactNode;
};

export function ConfirmActionDialog({ title, description, confirmLabel, returnFocusTo, onConfirm, onCancel, children }: Props) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const controls = () => [...(ref.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    controls().at(-1)?.focus();
    const handleKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); onCancel(); }
      if (event.key !== 'Tab') return;
      const first = controls()[0];
      const last = controls().at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', handleKey);
    return () => {
      document.body.style.overflow = previousOverflow;
      document.removeEventListener('keydown', handleKey);
      requestAnimationFrame(() => { if (returnFocusTo?.isConnected) returnFocusTo.focus(); });
    };
  }, [onCancel, returnFocusTo]);
  return <div className="modal-backdrop">
    <div ref={ref} className="draft-dialog" role="alertdialog" aria-modal="true" aria-labelledby="action-title" aria-describedby="action-description">
      <h2 id="action-title">{title}</h2>
      <p id="action-description">{description}</p>
      {children}
      <div className="button-stack">
        <PrimaryButton variant="danger" onClick={onConfirm}>{confirmLabel}</PrimaryButton>
        <PrimaryButton variant="secondary" onClick={onCancel}>{hi.stay}</PrimaryButton>
      </div>
    </div>
  </div>;
}
