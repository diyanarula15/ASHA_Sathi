import type { ReviewFlag as ReviewFlagContract } from '../domain/types';
import { hi } from '../i18n';
import { Icon } from './Icon';

/** Displays supplied reasons; it does not evaluate clinical rules. */
export function ReviewFlag({ flag }: { flag: ReviewFlagContract }) {
  return <aside className="review-flag"><p className="icon-row"><Icon name="alert"/><strong>{hi.reviewFlag}</strong></p><p>{flag.reason}</p></aside>;
}
