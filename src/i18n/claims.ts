export const claimsText = {
  title: 'मासिक दावा — ड्राफ्ट',
  month: 'महीना चुनें',
  invalidMonth: 'कृपया दावा देखने के लिए एक मान्य महीना चुनें।',
  recorded: 'दर्ज',
  localQueued: 'स्थानीय कतार में',
  syncedPending: 'ANM समीक्षा बाकी',
  verified: 'सत्यापित',
  claimReady: 'दावा-योग्य',
  amount: 'राशि',
  excluded: 'कुछ रिकॉर्ड स्पष्टता के लिए शामिल नहीं किए गए',
  stage: (n: number) => `ANC-${n}`,
  limitation: 'यह केवल दावा गणना का ड्राफ्ट है। सरकारी जमा और भुगतान उपलब्ध नहीं हैं।',
} as const;
