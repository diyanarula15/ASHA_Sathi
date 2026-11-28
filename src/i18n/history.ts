export const historyCopy = {
  statusLabel: 'मुलाक़ात की स्थिति',
  monthLabel: 'मुलाक़ात का महीना',
  statusOptions: [
    { value: 'all', label: 'सभी स्थितियाँ' },
    { value: 'pendingsync', label: 'सिंक बाकी' },
    { value: 'failed', label: 'सिंक विफल' },
    { value: 'awaitingANM', label: 'ANM समीक्षा बाकी' },
    { value: 'verified', label: 'सत्यापित' },
  ],
  noMatches: 'इस छँटाई में कोई मुलाक़ात नहीं मिली',
  noMatchesHelp: 'स्थिति या महीने की छँटाई बदलकर फिर देखें।',
  verifiedAt: 'सत्यापन का समय:',
} as const;
