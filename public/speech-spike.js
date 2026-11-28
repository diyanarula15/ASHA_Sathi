// Deliberately independent of the application: manual browser feasibility only.
const $ = (id) => document.getElementById(id)
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
const logs = []
let active = null
let generation = 0
let runNumber = 0
let startedAt = 0
let audioReadyAt = 0
let micCheckPending = false
let micCheckId = 0
let micCheckDeadline
let connectionDeadline
let noSpeechDeadline
let maxDeadline
let stopDeadline
let endDeadline

function log(event, details = {}) {
  const entry = {
    timestamp: new Date().toISOString(),
    elapsedMs: startedAt ? Math.max(0, Math.round(performance.now() - startedAt)) : 0,
    event,
    ...(details.run === undefined ? {} : { run: details.run }),
    ...(details.code === undefined ? {} : { code: details.code }),
    ...(details.status === undefined ? {} : { status: details.status }),
    ...(details.exceptionName === undefined ? {} : { exceptionName: details.exceptionName }),
    ...(details.resultIndex === undefined ? {} : { resultIndex: details.resultIndex }),
    ...(details.resultCount === undefined ? {} : { resultCount: details.resultCount }),
    ...(details.finalCount === undefined ? {} : { finalCount: details.finalCount }),
    ...(details.interimCount === undefined ? {} : { interimCount: details.interimCount }),
  }
  logs.push(entry)
  if (logs.length > 100) logs.shift()
  $('events').textContent = logs.map((item) => JSON.stringify(item)).join('\n')
}

function permissionState() {
  if (!navigator.permissions?.query) return Promise.resolve('unsupported')
  return navigator.permissions.query({ name: 'microphone' })
    .then((permission) => permission.state)
    .catch(() => 'unsupported')
}

async function snapshot() {
  const voices = window.speechSynthesis?.getVoices() ?? []
  const micPermission = await permissionState()
  const result = {
    userAgent: navigator.userAgent,
    secureContext: window.isSecureContext,
    actualNetworkOnline: navigator.onLine,
    pageLanguage: navigator.language,
    microphonePermission: micPermission,
    getUserMediaAvailable: !!navigator.mediaDevices?.getUserMedia,
    recognitionApi: typeof window.SpeechRecognition === 'function' ? 'standard'
      : typeof window.webkitSpeechRecognition === 'function' ? 'webkit' : 'unsupported',
    hindiRecognition: 'NOT TESTED: API presence does not prove language or vendor availability',
    synthesisSupported: 'speechSynthesis' in window,
    voiceCount: voices.length,
    hindiVoices: voices.filter((voice) => /^hi(?:[-_]|$)/i.test(voice.lang)).map((voice) => ({
      name: voice.name, lang: voice.lang, localService: voice.localService,
    })),
  }
  $('capabilities').textContent = JSON.stringify(result, null, 2)
  $('start').disabled = !($('consent').checked && typeof Recognition === 'function' && navigator.onLine && window.isSecureContext) || !!active || micCheckPending
  $('mic-check').disabled = !$('consent').checked || !navigator.mediaDevices?.getUserMedia || !!active || micCheckPending
  $('speak').disabled = result.hindiVoices.length === 0 || !!active
  return result
}

function clearTimers() {
  clearTimeout(connectionDeadline)
  clearTimeout(noSpeechDeadline)
  clearTimeout(maxDeadline)
  clearTimeout(stopDeadline)
  clearTimeout(endDeadline)
}

function resetAudioTimeout() {
  clearTimeout(noSpeechDeadline)
  noSpeechDeadline = setTimeout(() => {
    if (!active) return
    log('no-speech-timeout', { run: runNumber })
    stopActive()
  }, 8_000)
}

function finish(status = 'ended') {
  generation += 1
  clearTimers()
  if (status === 'cancelled' && micCheckPending) {
    micCheckId += 1
    micCheckPending = false
    clearTimeout(micCheckDeadline)
    $('mic-status').textContent = 'माइक जाँच रद्द हुई। · Microphone check cancelled.'
    log('microphone-check', { status: 'cancelled' })
  }
  const previous = active
  active = null
  if (previous) {
    for (const name of ['start', 'audiostart', 'audioend', 'soundstart', 'soundend', 'speechstart', 'speechend', 'result', 'error', 'end']) {
      previous[`on${name}`] = null
    }
    try { previous.abort() } catch { /* Already ended. */ }
  }
  $('stop').disabled = true
  $('cancel').disabled = true
  $('status').textContent = status === 'cancelled' ? 'जाँच रद्द हुई। · Check cancelled.' : 'माइक बंद है। · Microphone inactive.'
  snapshot()
}

function stopActive() {
  if (!active) return
  const recognizer = active
  const session = generation
  log('stop-called', { run: runNumber })
  $('stop').disabled = true
  try {
    recognizer.stop()
    log('stop-returned', { run: runNumber })
    stopDeadline = setTimeout(() => {
      if (generation !== session) return
      log('stop-timeout', { run: runNumber })
      finish()
    }, 1_500)
  } catch (error) {
    log('stop-threw', { run: runNumber, exceptionName: error?.name || 'Error' })
    finish('error')
  }
}

$('consent').addEventListener('change', () => {
  if (!$('consent').checked) {
    micCheckId += 1
    micCheckPending = false
    clearTimeout(micCheckDeadline)
    finish('cancelled')
  }
  snapshot()
})

$('mic-check').addEventListener('click', async () => {
  if (!$('consent').checked || !navigator.mediaDevices?.getUserMedia) return
  const checkId = ++micCheckId
  micCheckPending = true
  $('start').disabled = true
  $('mic-check').disabled = true
  $('mic-status').textContent = 'माइक की अनुमति माँगी जा रही है… · Requesting microphone permission…'
  micCheckDeadline = setTimeout(() => {
    if (micCheckId !== checkId) return
    micCheckId += 1
    micCheckPending = false
    $('mic-status').textContent = 'माइक अनुमति अनुरोध का समय समाप्त हुआ। · Microphone permission request timed out.'
    log('microphone-check', { code: 'permission-request-timeout' })
    snapshot()
  }, 15_000)
  try {
    // This explicit user action may trigger the browser's microphone permission prompt.
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true })
    if (micCheckId !== checkId) {
      for (const track of stream.getTracks()) track.stop()
      return
    }
    clearTimeout(micCheckDeadline)
    const tracks = stream.getAudioTracks()
    const labels = tracks.map((track) => track.label).filter(Boolean)
    for (const track of tracks) track.stop()
    $('mic-status').textContent = labels.length
      ? `माइक उपलब्ध है · Microphone available: ${labels.join(', ')}`
      : 'माइक स्ट्रीम मिली; डिवाइस का नाम उपलब्ध नहीं। · Microphone stream received; device name unavailable.'
    log('microphone-check', { status: 'granted' })
  } catch (error) {
    if (micCheckId !== checkId) return
    clearTimeout(micCheckDeadline)
    const code = error?.name || 'Error'
    $('mic-status').textContent = `माइक जाँच विफल · Microphone check failed: ${code}`
    log('microphone-check', { code })
  } finally {
    if (micCheckId === checkId) {
      micCheckPending = false
      snapshot()
    }
  }
})

$('start').addEventListener('click', () => {
  snapshot()
  if ($('start').disabled || micCheckPending) return
  window.speechSynthesis?.cancel()
  const session = ++generation
  const thisRun = ++runNumber
  startedAt = performance.now()
  audioReadyAt = 0
  log('start-called', { run: thisRun })
  try {
    const recognizer = new Recognition()
    active = recognizer
    recognizer.lang = 'hi-IN'
    recognizer.continuous = false
    recognizer.interimResults = true
    recognizer.maxAlternatives = 1
    const own = (fn) => (...args) => { if (generation === session && active === recognizer) fn(...args) }
    recognizer.onstart = own(() => {
      log('onstart', { run: thisRun })
      $('status').textContent = 'आवाज़ सेवा से जुड़ रहा है… · Connecting to speech service…'
    })
    recognizer.onaudiostart = own(() => {
      audioReadyAt = performance.now()
      clearTimeout(connectionDeadline)
      log('onaudiostart', { run: thisRun })
      $('status').textContent = 'माइक चल रहा है · Audio capture started'
      resetAudioTimeout()
    })
    for (const name of ['audioend', 'soundstart', 'soundend', 'speechstart', 'speechend']) {
      recognizer[`on${name}`] = own(() => {
        log(`on${name}`, { run: thisRun })
        if (name === 'soundstart' || name === 'speechstart') resetAudioTimeout()
      })
    }
    recognizer.onresult = own((event) => {
      let finalCount = 0
      let interimCount = 0
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        if (event.results[i].isFinal) finalCount += 1
        else interimCount += 1
      }
      log('onresult', {
        run: thisRun,
        resultIndex: event.resultIndex,
        resultCount: event.results.length,
        finalCount,
        interimCount,
      })
      if (audioReadyAt) resetAudioTimeout()
    })
    recognizer.onerror = own((event) => {
      log('onerror', { run: thisRun, code: event.error || 'unknown' })
      clearTimeout(connectionDeadline)
      clearTimeout(noSpeechDeadline)
      clearTimeout(maxDeadline)
      endDeadline = setTimeout(() => finish('error'), 1_500)
    })
    recognizer.onend = own(() => {
      log('onend', { run: thisRun })
      finish()
    })
    recognizer.start()
    log('start-returned', { run: thisRun })
    $('status').textContent = 'आवाज़ सेवा से जुड़ रहा है… · Connecting to speech service…'
    $('stop').disabled = false
    $('cancel').disabled = false
    connectionDeadline = setTimeout(() => {
      if (generation !== session || audioReadyAt) return
      log('connection-timeout', { run: thisRun })
      finish('error')
    }, 15_000)
    maxDeadline = setTimeout(() => {
      if (generation !== session) return
      log('max-duration', { run: thisRun })
      stopActive()
    }, 60_000)
    snapshot()
  } catch (error) {
    log('start-threw', { run: thisRun, exceptionName: error?.name || 'Error' })
    finish('error')
  }
})

$('stop').addEventListener('click', stopActive)
$('cancel').addEventListener('click', () => {
  log('cancel-called', { run: runNumber })
  finish('cancelled')
})
$('speak').addEventListener('click', () => {
  finish('cancelled')
  window.speechSynthesis.cancel()
  const voice = window.speechSynthesis?.getVoices().find((item) => /^hi(?:[-_]|$)/i.test(item.lang))
  if (!voice) { log('tts-error', { code: 'voice-unavailable' }); return }
  const utterance = new SpeechSynthesisUtterance('यह एक नमूना जाँच है।')
  utterance.lang = 'hi-IN'
  utterance.voice = voice
  utterance.onstart = () => log('tts-start')
  utterance.onend = () => log('tts-end')
  utterance.onerror = (event) => log('tts-error', { code: event.error || 'unknown' })
  window.speechSynthesis.speak(utterance)
})

window.speechSynthesis?.addEventListener('voiceschanged', snapshot)
window.addEventListener('online', snapshot)
window.addEventListener('offline', () => { finish('cancelled'); snapshot() })
window.addEventListener('pagehide', () => { finish('cancelled'); window.speechSynthesis?.cancel() })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { finish('cancelled'); window.speechSynthesis?.cancel() }
})
snapshot()
