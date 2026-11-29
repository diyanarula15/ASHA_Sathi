import { useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { PrimaryButton } from '../../components/PrimaryButton';
import type { Beneficiary, Visit } from '../../domain/types';
import { useLang } from '../../i18n/locale';
import { reviewCopy } from '../../i18n/review';
import { formatVisitHandoffSummary, shareOrCopyVisitSummary, type ShareSummaryOutcome } from './visitSummaryShare';

type Props = {
  visit: Visit;
  beneficiary?: Beneficiary;
};

/** 1-tap structured handoff summary share/copy control for WhatsApp, PHC, or paper register transfer. */
export function ShareSummaryAction({ visit, beneficiary }: Props) {
  const lang = useLang();
  const [outcome, setOutcome] = useState<ShareSummaryOutcome | null>(null);
  const [fallbackText, setFallbackText] = useState<string | null>(null);
  const clearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (clearTimerRef.current !== null) clearTimeout(clearTimerRef.current);
  }, []);

  const hasFlags = visit.flags.length > 0;
  const label = hasFlags ? reviewCopy.shareFlaggedSummary : reviewCopy.shareSummary;

  const handleShare = async () => {
    if (clearTimerRef.current !== null) {
      clearTimeout(clearTimerRef.current);
      clearTimerRef.current = null;
    }
    const text = formatVisitHandoffSummary(visit, beneficiary, lang);
    const result = await shareOrCopyVisitSummary(text, reviewCopy.summaryTitle);
    if (result === 'cancelled') {
      setOutcome(null);
      return;
    }
    setOutcome(result);
    if (result === 'failed') {
      setFallbackText(text);
    } else {
      setFallbackText(null);
      clearTimerRef.current = setTimeout(() => {
        clearTimerRef.current = null;
        setOutcome(null);
      }, 3600);
    }
  };

  return (
    <div className="share-summary-block">
      <PrimaryButton variant="secondary" onClick={() => { void handleShare(); }}>
        <Icon name="share" size={20} />
        {label}
      </PrimaryButton>
      {(outcome === 'copied' || outcome === 'shared') && (
        <p className="share-summary-feedback" data-testid="share-summary-feedback" aria-live="polite">
          <Icon name="check" size={18} />
          <span>{outcome === 'shared' ? reviewCopy.summaryShared : reviewCopy.summaryCopied}</span>
        </p>
      )}
      {outcome === 'failed' && fallbackText && (
        <div className="share-summary-fallback" data-testid="share-summary-fallback" aria-live="polite">
          <p className="small muted">{reviewCopy.summaryShareFallback}</p>
          <pre className="share-summary-pre">{fallbackText}</pre>
        </div>
      )}
    </div>
  );
}
