import type { VoiceAvailability } from '../features/voice/contracts';
import type { RecognitionErrorCode } from '../services/speech/contracts';

/** Hindi copy for the live voice control. Shown only from real recognition state. */
export const voiceCopy = {
  labels: {
    start: 'बोलना शुरू करें',
    confirmation: 'बोलकर जवाब दें',
    correction: 'बोलकर बताइए',
  },
  connecting: 'तैयार हो रहा है…',
  recording: 'रिकॉर्डिंग चल रही है',
  listening: 'सुन रहे हैं…',
  processing: 'जानकारी तैयार हो रही है…',
  stop: 'रोकें',
  cancel: 'रद्द करें',
  soundOn: '● आवाज़ आ रही है',
  soundOff: '○ आवाज़ नहीं आ रही',
  recovered: 'पूरा नहीं सुना गया — जाँचकर लिखें',
  recoveredUse: 'इसे लिखे हुए पाठ में डालें',
  manualEmphasis: 'लिखकर या अंकों से भरें',
  unavailable: {
    unsupported: 'इस फ़ोन पर आवाज़ पहचान उपलब्ध नहीं है। लिखकर भरें या नमूना चलाएँ।',
    offline: 'इंटरनेट नहीं है। आवाज़ पहचान बंद है; लिखकर भरें।',
    'no-consent': 'आवाज़ के लिए अनुमति नहीं दी गई। लिखकर भर सकती हैं।',
    'permission-denied': 'माइक की अनुमति नहीं मिली। लिखकर भरें।',
    'microphone-unavailable': 'माइक उपलब्ध नहीं है। लिखकर भरें।',
  } satisfies Record<Exclude<VoiceAvailability, 'available'>, string>,
  failure: {
    noSpeech: 'आवाज़ साफ़ नहीं आई। फिर बोलिए।',
    network: 'नेटवर्क टूट गया। जो सुना गया वह नीचे है; लिखकर पूरा करें।',
    notAllowed: 'माइक की अनुमति नहीं मिली। लिखकर भरें।',
    audioCapture: 'माइक उपलब्ध नहीं है। लिखकर भरें।',
    fallback: 'रिकॉर्डिंग रुक गई। फिर कोशिश करें या लिखकर भरें।',
  },
} as const;

export function failureMessage(code: RecognitionErrorCode | undefined): string {
  if (code === 'no-speech') return voiceCopy.failure.noSpeech;
  if (code === 'network' || code === 'offline') return voiceCopy.failure.network;
  if (code === 'not-allowed') return voiceCopy.failure.notAllowed;
  if (code === 'audio-capture') return voiceCopy.failure.audioCapture;
  return voiceCopy.failure.fallback;
}
