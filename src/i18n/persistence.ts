import type { PersistenceErrorCode } from '../services/persistence/contracts';

export const persistenceCopy = {
  save: 'पुष्टि करके सेव करें',
  saving: 'मुलाक़ात सेव हो रही है…',
  saved: 'मुलाक़ात सेव हो गई।',
  saveFailed: 'सेव नहीं हो पाया। फिर कोशिश करें।',
  draftWriteFailed: 'ड्राफ्ट में हुए बदलाव फ़ोन में नहीं रखे जा सके। फिर कोशिश करें।',
  consentWriteFailed: 'आवाज़ की सहमति में बदलाव सेव नहीं हो पाया। फिर कोशिश करें।',
  offlineWriteFailed: 'ऑफ़लाइन डेमो सेटिंग सेव नहीं हो पाई। फिर कोशिश करें।',
  discardFailed: 'ड्राफ्ट हट नहीं पाया। फिर कोशिश करें।',
  resetFailed: 'डेमो रीसेट नहीं हो पाया। फिर कोशिश करें।',
  recoveryHeading: 'डेमो की जानकारी नहीं खुल सकी',
  recoveryHelp: 'पुरानी जानकारी फ़ोन में रखी गई है। नई शुरुआत के लिए डेमो रीसेट करें।',
  retry: 'फिर कोशिश करें',
  savedAt: 'सेव का समय',
  visitDate: 'मुलाक़ात की तारीख़',
  savedLocally: 'फ़ोन में सेव',
  queued: 'डेमो सिंक बाकी है',
  syncing: 'डेमो सिंक हो रहा है',
  synced: 'डेमो सिंक हुआ',
  syncFailed: 'डेमो सिंक नहीं हो पाया',
  retrySync: 'फिर सिंक करें',
  pendingSyncCount: 'डेमो सिंक बाकी',
  reviewPending: 'ANM समीक्षा बाकी',
  reviewNotSubmitted: 'ANM को नहीं भेजा गया',
  reviewVerified: 'ANM ने समीक्षा की',
  details: 'मुलाक़ात का विवरण',
  openDetails: 'विवरण देखें',
  backToVisits: 'मुलाक़ातों की सूची पर जाएँ',
  dueComplete: 'डेमो मुलाक़ात पूरी',
  newVisit: 'नई मुलाक़ात',
} as const;

export function recoveryReason(error: PersistenceErrorCode | null): string {
  switch (error) {
    case 'STORAGE_CHANGED': return 'डेमो की जानकारी बदल गई है। पेज फिर खोलकर ताज़ा जानकारी देखें।';
    case 'UNSUPPORTED_SCHEMA_VERSION': return 'सेव की गई जानकारी का संस्करण इस ऐप में नहीं खुल सकता।';
    case 'CORRUPT_SNAPSHOT':
    case 'INVALID_SNAPSHOT': return 'सेव की गई जानकारी पढ़ने लायक नहीं है।';
    default: return 'ब्राउज़र में डेमो स्टोरेज उपलब्ध नहीं है।';
  }
}

export function formatSavedTime(instant: string): string {
  return new Intl.DateTimeFormat('hi-IN', {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
  }).format(new Date(instant));
}
