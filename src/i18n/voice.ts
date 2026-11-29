import type { VoiceAvailability } from '../features/voice/contracts';
import type { RecognitionErrorCode } from '../services/speech/contracts';
import { registerCopy } from './locale';

/** Hindi copy for the live voice control. Shown only from real recognition state. */
export const voiceCopy = {
  localEngine: 'स्थानीय हिंदी आवाज़ तैयार है',
  localEngineWithModel: (model: string) => `स्थानीय Whisper (${model}) · रिकॉर्डिंग रोकने के बाद पहचान होगी`,
  browserEngine: 'ब्राउज़र आवाज़ पहचान · फ़ॉलबैक',
  browserFallbackTip: 'छोटे वाक्यों में साफ़ बोलें और आगे बढ़ने से पहले पाठ जाँच लें।',
  readyToListen: 'सुनने के लिए तैयार',
  completedStatus: 'विवरण सुना गया',
  alternativesTitle: 'सुने गए अन्य विकल्प',
  modelLoading: 'स्थानीय मॉडल तैयार हो रहा है · अभी ब्राउज़र फ़ॉलबैक',
  modelLoadingNoFallback: 'स्थानीय मॉडल तैयार हो रहा है…',
  labels: {
    start: 'बोलना शुरू करें',
    confirmation: 'बोलकर जवाब दें',
    correction: 'बोलकर बताइए',
  },
  connecting: 'तैयार हो रहा है…',
  recording: 'रिकॉर्डिंग चल रही है',
  listening: 'सुन रहे हैं…',
  localProcessing: 'स्थानीय हिंदी मॉडल आवाज़ पढ़ रहा है…',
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
  confirmationRetryHint: 'जवाब स्पष्ट नहीं समझा जा सका — "हाँ" या "नहीं" फिर से बोलें या नीचे बटन दबाएँ।',
  unavailable: {
    unsupported: 'इस फ़ोन पर आवाज़ पहचान उपलब्ध नहीं है। लिखकर भरें या नमूना चलाएँ।',
    offline: 'इंटरनेट नहीं है। आवाज़ पहचान बंद है; लिखकर भरें।',
    'no-consent': 'आवाज़ के लिए अनुमति नहीं दी गई। लिखकर भर सकती हैं।',
    'permission-denied': 'माइक की अनुमति नहीं मिली। लिखकर भरें।',
    'microphone-unavailable': 'माइक उपलब्ध नहीं है। लिखकर भरें।',
  } satisfies Record<Exclude<VoiceAvailability, 'available'>, string>,
  failure: {
    noSpeech: 'माइक चालू हुआ, लेकिन कोई बोलना नहीं सुना गया। फिर बोलिए।',
    connection: 'माइक या आवाज़ सेवा शुरू नहीं हुई। ब्राउज़र की माइक अनुमति जाँचें और फिर कोशिश करें।',
    serviceNotReady: 'आवाज़ सेवा ऑडियो शुरू होने से पहले रुक गई। ब्राउज़र की आवाज़ सेवा और माइक अनुमति जाँचें।',
    localServiceNotReady: 'स्थानीय आवाज़ सेवा अभी व्यस्त या तैयार नहीं है। थोड़ी देर रुककर फिर कोशिश करें या लिखकर भरें।',
    serviceNotAllowed: 'यह ब्राउज़र आवाज़ सेवा की अनुमति नहीं दे रहा है। समर्थित ब्राउज़र और उसकी सेटिंग्स जाँचें।',
    insecureContext: 'माइक के लिए localhost या HTTPS पर ऐप खोलें।',
    startFailed: 'आवाज़ पहचान शुरू नहीं हो सकी। ब्राउज़र की माइक और आवाज़ सेवा सेटिंग्स जाँचें।',
    network: 'आवाज़ सेवा से नेटवर्क कनेक्शन नहीं बन पाया या टूट गया। इंटरनेट और ब्राउज़र की सेवा जाँचें।',
    localNetwork: 'स्थानीय आवाज़ सेवा से संपर्क नहीं हो पाया। फिर कोशिश करें या लिखकर भरें।',
    notAllowed: 'माइक की अनुमति नहीं मिली। लिखकर भरें।',
    audioCapture: 'माइक उपलब्ध नहीं है। लिखकर भरें।',
    audioTooLarge: 'रिकॉर्डिंग बहुत बड़ी है। छोटी रिकॉर्डिंग में फिर बोलिए।',
    invalidAudio: 'ऑडियो पढ़ा नहीं जा सका। फिर बोलकर कोशिश करें या लिखकर भरें।',
    fallback: 'रिकॉर्डिंग रुक गई। फिर कोशिश करें या लिखकर भरें।',
  },
} as const;

registerCopy(voiceCopy, {
  localEngine: 'Offline Hindi voice ready',
  localEngineWithModel: (model: string) => `Local Whisper (${model}) · transcribes after recording stops`,
  browserEngine: 'Browser speech recognition · fallback',
  browserFallbackTip: 'Speak clearly in short sentences and check the text before continuing.',
  readyToListen: 'Ready to listen',
  completedStatus: 'Captured',
  alternativesTitle: 'Other heard options',
  modelLoading: 'Local model loading · browser fallback for now',
  modelLoadingNoFallback: 'Local model loading…',
  labels: {
    start: 'Start speaking',
    confirmation: 'Answer by voice',
    correction: 'Say it out loud',
  },
  connecting: 'Getting ready…',
  recording: 'Recording',
  listening: 'Listening…',
  localProcessing: 'Local Hindi model is transcribing…',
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
  confirmationRetryHint: 'Answer was not clear — say "Yes" or "No" again, or tap a button below.',
  unavailable: {
    unsupported: 'Voice recognition is not available on this phone. Type it in or try a sample.',
    offline: 'No internet. Voice recognition is off; type it in.',
    'no-consent': 'Voice permission was not given. You can type it in.',
    'permission-denied': 'Mic permission was not given. Type it in.',
    'microphone-unavailable': 'Mic is not available. Type it in.',
  },
  failure: {
    noSpeech: 'The mic started, but no speech was detected. Speak again.',
    connection: 'The microphone or speech service did not start. Check browser microphone permission and retry.',
    serviceNotReady: 'The speech service ended before audio capture started. Check browser speech support and mic permission.',
    localServiceNotReady: 'Local speech recognition is busy or still starting. Wait a moment and try again, or type it in.',
    serviceNotAllowed: 'This browser did not allow its speech service. Check browser support and settings.',
    insecureContext: 'Open the app on localhost or HTTPS to use the microphone.',
    startFailed: 'Speech recognition could not start. Check browser microphone and speech-service settings.',
    network: 'The speech service could not connect or lost its network connection. Check internet and browser service availability.',
    localNetwork: 'Could not reach the local speech service. Try again or type it in.',
    notAllowed: 'Mic permission was not given. Type it in.',
    audioCapture: 'Mic is not available. Type it in.',
    audioTooLarge: 'The recording is too large. Try a shorter recording.',
    invalidAudio: 'The audio could not be read. Try speaking again or type it in.',
    fallback: 'Recording stopped. Try again or type it in.',
  },
});

export function failureMessage(code: RecognitionErrorCode | undefined, provider?: 'local' | 'browser'): string {
  if (code === 'connection-timeout') return voiceCopy.failure.connection;
  if (code === 'service-not-ready') {
    return provider === 'local' ? voiceCopy.failure.localServiceNotReady : voiceCopy.failure.serviceNotReady;
  }
  if (code === 'service-not-allowed') return voiceCopy.failure.serviceNotAllowed;
  if (code === 'insecure-context') return voiceCopy.failure.insecureContext;
  if (code === 'start-failed') return voiceCopy.failure.startFailed;
  if (code === 'no-speech') return voiceCopy.failure.noSpeech;
  if (code === 'network') return provider === 'local' ? voiceCopy.failure.localNetwork : voiceCopy.failure.network;
  if (code === 'offline') return voiceCopy.failure.network;
  if (code === 'not-allowed') return voiceCopy.failure.notAllowed;
  if (code === 'audio-capture') return voiceCopy.failure.audioCapture;
  if (code === 'audio-too-large') return voiceCopy.failure.audioTooLarge;
  if (code === 'invalid-audio') return voiceCopy.failure.invalidAudio;
  return voiceCopy.failure.fallback;
}
