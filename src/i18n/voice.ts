import type { VoiceAvailability } from '../features/voice/contracts';
import type { RecognitionErrorCode } from '../services/speech/contracts';
import { registerCopy } from './locale';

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
  tapHint: 'टैप करें, या दबाकर रखें',
  holdHint: 'ऊपर खिसकाएँ तो लॉक · छोड़ें तो रुकेगा',
  locked: 'लॉक है — हाथ हटा सकती हैं',
  lock: 'लॉक करें',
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

registerCopy(voiceCopy, {
  labels: {
    start: 'Start speaking',
    confirmation: 'Answer by voice',
    correction: 'Say it out loud',
  },
  connecting: 'Getting ready…',
  recording: 'Recording',
  listening: 'Listening…',
  processing: 'Preparing details…',
  stop: 'Stop',
  cancel: 'Cancel',
  tapHint: 'Tap, or press and hold',
  holdHint: 'Slide up to lock · release to stop',
  locked: 'Locked — you can let go',
  lock: 'Lock',
  soundOn: '● Sound detected',
  soundOff: '○ No sound',
  recovered: 'Not fully heard — check and type it',
  recoveredUse: 'Put this into the written text',
  manualEmphasis: 'Type it or use the number pad',
  unavailable: {
    unsupported: 'Voice recognition is not available on this phone. Type it in or try a sample.',
    offline: 'No internet. Voice recognition is off; type it in.',
    'no-consent': 'Voice permission was not given. You can type it in.',
    'permission-denied': 'Mic permission was not given. Type it in.',
    'microphone-unavailable': 'Mic is not available. Type it in.',
  },
  failure: {
    noSpeech: 'Voice was not clear. Speak again.',
    network: 'Network dropped. What was heard is below; finish by typing.',
    notAllowed: 'Mic permission was not given. Type it in.',
    audioCapture: 'Mic is not available. Type it in.',
    fallback: 'Recording stopped. Try again or type it in.',
  },
});

export function failureMessage(code: RecognitionErrorCode | undefined): string {
  if (code === 'no-speech') return voiceCopy.failure.noSpeech;
  if (code === 'network' || code === 'offline') return voiceCopy.failure.network;
  if (code === 'not-allowed') return voiceCopy.failure.notAllowed;
  if (code === 'audio-capture') return voiceCopy.failure.audioCapture;
  return voiceCopy.failure.fallback;
}
