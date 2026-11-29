import { registerCopy } from './locale';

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
  summaryLabel: 'मासिक दावा सारांश',
  stagesLabel: 'ANC चरण के अनुसार दावा',
  viewMonthVisits: 'इस महीने के रिकॉर्ड देखें',
} as const;

registerCopy(claimsText, {
  title: 'Monthly claim — draft',
  month: 'Choose month',
  invalidMonth: 'Please choose a valid month to view claims.',
  recorded: 'Recorded',
  localQueued: 'In local queue',
  syncedPending: 'ANM review pending',
  verified: 'Verified',
  claimReady: 'Claim-ready',
  amount: 'Amount',
  excluded: 'Some records were left out for clarity',
  stage: (n: number) => `ANC-${n}`,
  limitation: 'This is only a draft claim calculation. Government submission and payment are not available.',
  summaryLabel: 'Monthly claim summary',
  stagesLabel: 'Claims by ANC stage',
  viewMonthVisits: "View this month's records",
});
