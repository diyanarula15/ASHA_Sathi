// Deliberately independent of the application: manual browser feasibility only.
const $ = (id) => document.getElementById(id)
const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition
const logs = []
let active = null
let generation = 0
let deadline
let stopDeadline

function log(type, detail = '') {
  logs.push(`${type}${detail ? `: ${detail}` : ''}`)
  if (logs.length > 100) logs.shift()
  $('events').textContent = logs.join('\n')
}

function snapshot() {
  const voices = window.speechSynthesis?.getVoices() ?? []
  const result = {
    userAgent: navigator.userAgent,
    secureContext: window.isSecureContext,
    actualNetworkOnline: navigator.onLine,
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
  $('start').disabled = !($('consent').checked && typeof Recognition === 'function' && navigator.onLine && isSecureContext) || !!active
  $('speak').disabled = result.hindiVoices.length === 0 || !!active
  return result
}

function dispose() {
  generation += 1
  clearTimeout(deadline)
  clearTimeout(stopDeadline)
  const previous = active
  active = null
  if (previous) {
    for (const name of ['start', 'end', 'result', 'error', 'soundstart', 'soundend', 'speechstart', 'speechend']) {
      previous[`on${name}`] = null
    }
    try { previous.abort() } catch { /* Already ended. */ }
  }
  $('stop').disabled = true
  $('cancel').disabled = true
  $('status').textContent = 'माइक बंद है। · Microphone inactive.'
  snapshot()
}

$('consent').addEventListener('change', () => {
  if (!$('consent').checked) dispose()
  snapshot()
})
$('start').addEventListener('click', () => {
  snapshot()
  if ($('start').disabled) return
  window.speechSynthesis?.cancel()
  const session = ++generation
  try {
    const recognizer = new Recognition()
    active = recognizer
    recognizer.lang = 'hi-IN'
    recognizer.continuous = false
    recognizer.interimResults = true
    recognizer.maxAlternatives = 1
    for (const name of ['start', 'soundstart', 'soundend', 'speechstart', 'speechend']) {
      recognizer[`on${name}`] = () => {
        if (generation !== session) return
        log(name)
        $('status').textContent = ['soundstart', 'speechstart'].includes(name)
          ? 'आवाज़ आ रही है · Sound detected'
          : name === 'start' ? 'रिकॉर्डिंग चल रही है · Recording' : 'आवाज़ नहीं आ रही · No sound detected'
      }
    }
    recognizer.onresult = (event) => {
      if (generation !== session) return
      for (let i = event.resultIndex; i < event.results.length; i += 1) {
        log(event.results[i].isFinal ? 'final' : 'interim', event.results[i][0].transcript)
      }
    }
    recognizer.onerror = (event) => {
      if (generation !== session) return
      log('error', event.error)
      dispose()
    }
    recognizer.onend = () => {
      if (generation !== session) return
      log('end', 'No restart: isolated single-run spike')
      dispose()
    }
    recognizer.start()
    log('start requested', 'hi-IN / interimResults=true / continuous=false / maxAlternatives=1')
    $('stop').disabled = false
    $('cancel').disabled = false
    deadline = setTimeout(() => { log('60-second safety limit'); dispose() }, 60_000)
    snapshot()
  } catch (error) {
    log('start failed', error instanceof Error ? error.message : String(error))
    dispose()
  }
})
$('stop').addEventListener('click', () => {
  if (!active) return
  log('stop requested')
  $('stop').disabled = true
  try {
    active.stop()
    stopDeadline = setTimeout(() => { log('bounded stop timeout'); dispose() }, 1_000)
  } catch { dispose() }
})
$('cancel').addEventListener('click', () => { log('cancel requested'); dispose() })
$('speak').addEventListener('click', () => {
  const voice = window.speechSynthesis?.getVoices().find((item) => /^hi(?:[-_]|$)/i.test(item.lang))
  if (!voice) { log('Hindi TTS', 'No Hindi voice available'); return }
  dispose()
  window.speechSynthesis.cancel()
  const utterance = new SpeechSynthesisUtterance('यह एक नमूना जाँच है।')
  utterance.lang = 'hi-IN'
  utterance.voice = voice
  utterance.onstart = () => log('synthesis start')
  utterance.onend = () => log('synthesis end')
  utterance.onerror = (event) => log('synthesis error', event.error)
  window.speechSynthesis.speak(utterance)
})
window.speechSynthesis?.addEventListener('voiceschanged', snapshot)
window.addEventListener('online', snapshot)
window.addEventListener('offline', () => { dispose(); snapshot() })
window.addEventListener('pagehide', () => { dispose(); window.speechSynthesis?.cancel() })
document.addEventListener('visibilitychange', () => {
  if (document.hidden) { dispose(); window.speechSynthesis?.cancel() }
})
snapshot()
