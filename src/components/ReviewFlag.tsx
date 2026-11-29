import type { ReviewFlag as ReviewFlagContract } from '../domain/types';
import { hi } from '../i18n';
import { useLang } from '../i18n/locale';
import { reviewFlagReasons } from '../i18n/review';
import { Icon } from './Icon';

/** Displays supplied reasons; it does not evaluate clinical rules. */
export function ReviewFlag({ flag }: { flag: ReviewFlagContract }) {
  useLang();
  const reason = reviewFlagReasons[flag.code] ?? flag.reason;
  return <aside className="review-flag"><p className="icon-row"><Icon name="alert"/><strong>{hi.reviewFlag}</strong></p><p>{reason}</p></aside>;
}
