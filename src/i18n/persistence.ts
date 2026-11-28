import type { PersistenceErrorCode } from '../services/persistence/contracts';
import { intlLocale, registerCopy } from './locale';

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
  reopenPage: 'पेज फिर खोलें',
  recoveryReasons: {
    storageChanged: 'डेमो की जानकारी बदल गई है। पेज फिर खोलकर ताज़ा जानकारी देखें।',
    unsupportedVersion: 'सेव की गई जानकारी का संस्करण इस ऐप में नहीं खुल सकता।',
    corrupt: 'सेव की गई जानकारी पढ़ने लायक नहीं है।',
    unavailable: 'ब्राउज़र में डेमो स्टोरेज उपलब्ध नहीं है।',
  },
} as const;

registerCopy(persistenceCopy, {
  save: 'Confirm and save',
  saving: 'Saving visit…',
  saved: 'Visit saved.',
  saveFailed: 'Could not save. Try again.',
  draftWriteFailed: 'Changes to the draft could not be kept on the phone. Try again.',
  consentWriteFailed: 'Voice consent change could not be saved. Try again.',
  offlineWriteFailed: 'Could not save the offline demo setting. Try again.',
  discardFailed: 'Draft could not be deleted. Try again.',
  resetFailed: 'Demo could not be reset. Try again.',
  recoveryHeading: 'Demo information could not be opened',
  recoveryHelp: 'Old information is kept on the phone. Reset the demo to start fresh.',
  retry: 'Try again',
  savedAt: 'Saved at',
  visitDate: 'Visit date',
  savedLocally: 'Saved on phone',
  queued: 'Demo sync pending',
  syncing: 'Demo syncing',
  synced: 'Demo synced',
  syncFailed: 'Demo sync failed',
  retrySync: 'Sync again',
  pendingSyncCount: 'Demo sync pending',
  reviewPending: 'ANM review pending',
  reviewNotSubmitted: 'Not sent to ANM',
  reviewVerified: 'Reviewed by ANM',
  details: 'Visit details',
  openDetails: 'View details',
  backToVisits: 'Go to visits list',
  dueComplete: 'Demo visit complete',
  newVisit: 'New visit',
  reopenPage: 'Reopen page',
  recoveryReasons: {
    storageChanged: 'Demo information has changed. Reopen the page to see fresh information.',
    unsupportedVersion: 'The saved information version cannot be opened in this app.',
    corrupt: 'The saved information cannot be read.',
    unavailable: 'Demo storage is not available in this browser.',
  },
});

export function recoveryReason(error: PersistenceErrorCode | null): string {
  const reasons = persistenceCopy.recoveryReasons;
  switch (error) {
    case 'STORAGE_CHANGED': return reasons.storageChanged;
    case 'UNSUPPORTED_SCHEMA_VERSION': return reasons.unsupportedVersion;
    case 'CORRUPT_SNAPSHOT':
    case 'INVALID_SNAPSHOT': return reasons.corrupt;
    default: return reasons.unavailable;
  }
}

export function formatSavedTime(instant: string): string {
  return new Intl.DateTimeFormat(intlLocale(), {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
  }).format(new Date(instant));
}
