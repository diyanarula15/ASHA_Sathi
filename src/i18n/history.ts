import { registerCopy } from './locale';

export const historyCopy = {
  statusLabel: 'मुलाक़ात की स्थिति',
  monthLabel: 'मुलाक़ात का महीना',
  statusOptions: [
    { value: 'all', label: 'सभी स्थितियाँ' },
    { value: 'flagged', label: 'चिह्नित' },
    { value: 'pendingsync', label: 'सिंक बाकी' },
    { value: 'failed', label: 'सिंक विफल' },
    { value: 'awaitingANM', label: 'ANM समीक्षा बाकी' },
    { value: 'verified', label: 'सत्यापित' },
  ],
  noMatches: 'इस छँटाई में कोई मुलाक़ात नहीं मिली',
  noMatchesHelp: 'स्थिति या महीने की छँटाई बदलकर फिर देखें।',
  verifiedAt: 'सत्यापन का समय:',
} as const;

registerCopy(historyCopy, {
  statusLabel: 'Visit status',
  monthLabel: 'Visit month',
  statusOptions: [
    { value: 'all', label: 'All statuses' },
    { value: 'flagged', label: 'Flagged' },
    { value: 'pendingsync', label: 'Sync pending' },
    { value: 'failed', label: 'Sync failed' },
    { value: 'awaitingANM', label: 'ANM review pending' },
    { value: 'verified', label: 'Verified' },
  ],
  noMatches: 'No visits found with this filter',
  noMatchesHelp: 'Change the status or month filter and check again.',
  verifiedAt: 'Verified at:',
});
