"""Bounded, same-origin, RAM-only audio transcription. No clinical extraction or audio logs."""
import asyncio
from contextlib import asynccontextmanager
from io import BytesIO
import os
import threading
import time
from urllib.parse import urlsplit

import av
import numpy as np
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from faster_whisper import WhisperModel

from model_config import (
    BEAM_SIZE,
    CHUNK_LENGTH_SECONDS,
    MAX_TOKENS_BY_CONTEXT,
    MEDICAL_PROMPT,
    MODEL_NAME,
    PROMPTS_BY_CONTEXT,
    get_beam_size,
    get_cpu_threads,
    get_device_and_compute_type,
    resolve_model_source,
)

MAX_BYTES = 8 * 1024 * 1024
MAX_SECONDS = 61
SAMPLE_RATE = 16000
EDGE_PAD_SECONDS = 0.35
TARGETED_BEAM_CONTEXTS = frozenset({"bp", "monthsPregnant", "followUpDate", "confirmation"})
LOAD_RETRY_DELAYS = (5, 15, 30, 60)
RETRY_COOLDOWN_SECONDS = 60
CANCEL_DRAIN_WAIT_SECONDS = 25.0
DISCONNECT_POLL_SECONDS = 0.05

model = None
state = "loading"
active_model_name = MODEL_NAME
active_beam_size = BEAM_SIZE
inference_lock = threading.Lock()
_in_flight_active = threading.Event()
_draining_cancelled = threading.Event()
_drain_tasks: set[asyncio.Task] = set()
_load_lock = threading.Lock()
_loading_thread: threading.Thread | None = None
_last_failed_at = 0.0


def load_model() -> bool:
    global model, state, active_model_name, active_beam_size, _last_failed_at
    cache_dir = os.environ.get("MODEL_CACHE", "/models")
    model_source, revision, model_name = resolve_model_source(cache_dir)
    active_beam_size = get_beam_size(model_name)
    cpu_threads = get_cpu_threads()
    device, compute_type = get_device_and_compute_type()
    delays = LOAD_RETRY_DELAYS
    for attempt in range(len(delays) + 1):
        try:
            try:
                loaded = WhisperModel(
                    model_source,
                    revision=revision,
                    device=device,
                    compute_type=compute_type,
                    cpu_threads=cpu_threads,
                    num_workers=1,
                    download_root=cache_dir,
                )
            except Exception:
                if device == "cpu":
                    raise
                # Automatic graceful fallback to CPU int8 if MPS initialization fails on host GPU.
                device, compute_type = "cpu", "int8"
                loaded = WhisperModel(
                    model_source,
                    revision=revision,
                    device=device,
                    compute_type=compute_type,
                    cpu_threads=cpu_threads,
                    num_workers=1,
                    download_root=cache_dir,
                )
            model = loaded
            active_model_name = model_name
            state = "ready"
            return True
        except Exception:
            # Download/initialization errors are operational, never expose exception payloads.
            if attempt < len(delays):
                state = "loading"
                time.sleep(delays[attempt])
            else:
                _last_failed_at = time.monotonic()
                state = "unavailable"
    return False


def _start_model_loader() -> None:
    global _loading_thread
    with _load_lock:
        if _loading_thread is not None and _loading_thread.is_alive():
            return
        thread = threading.Thread(target=load_model, daemon=True)
        _loading_thread = thread
        thread.start()


@asynccontextmanager
async def lifespan(_app):
    _start_model_loader()
    yield


app = FastAPI(lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


@app.get("/")
def root_health():
    return {
        "service": "asha-sathi-speech",
        "available": state == "ready",
        "state": state,
        "provider": "faster-whisper",
        "model": active_model_name,
    }


@app.get("/api/speech/status")
def status():
    global state, _loading_thread
    if (
        state == "unavailable"
        and _last_failed_at > 0
        and (time.monotonic() - _last_failed_at) >= RETRY_COOLDOWN_SECONDS
    ):
        with _load_lock:
            if state == "unavailable" and (_loading_thread is None or not _loading_thread.is_alive()):
                state = "loading"
                thread = threading.Thread(target=load_model, daemon=True)
                _loading_thread = thread
                thread.start()
    return {
        "available": state == "ready",
        "state": state,
        "provider": "faster-whisper",
        "model": active_model_name,
    }


def decode_bounded(payload: bytes) -> np.ndarray:
    """Decode incrementally so a small compressed file cannot allocate hours of PCM."""
    pieces = []
    count = 0
    with av.open(BytesIO(payload), mode="r") as container:
        if not container.streams.audio:
            raise ValueError("invalid-audio")
        resampler = av.AudioResampler(format="fltp", layout="mono", rate=SAMPLE_RATE)
        for frame in container.decode(audio=0):
            for converted in resampler.resample(frame):
                count += converted.samples
                if count > MAX_SECONDS * SAMPLE_RATE:
                    raise ValueError("audio-too-long")
                pieces.append(converted.to_ndarray().reshape(-1))
        for converted in resampler.resample(None):
            count += converted.samples
            if count > MAX_SECONDS * SAMPLE_RATE:
                raise ValueError("audio-too-long")
            pieces.append(converted.to_ndarray().reshape(-1))
    return np.concatenate(pieces).astype(np.float32, copy=False) if pieces else np.empty(0, dtype=np.float32)


def preprocess_audio(audio: np.ndarray) -> np.ndarray:
    """Remove DC offset and gently normalize quiet speech mics without amplifying ambient noise."""
    if len(audio) < SAMPLE_RATE // 5:
        return audio
    centered = audio - float(np.mean(audio))
    peak = float(np.max(np.abs(centered), initial=0.0))
    if peak < 0.001:
        return centered.astype(np.float32, copy=False)
    rms = float(np.sqrt(np.mean(centered * centered)))
    crest = peak / max(rms, 1e-6)
    # Speech waveforms have impulsive crest factor >= 3.0; steady low-level hum/noise stays untouched.
    if 0.015 <= peak < 0.45 and crest >= 3.0:
        gain = min(5.0, 0.75 / peak)
        centered = np.clip(centered * gain, -1.0, 1.0)
    return centered.astype(np.float32, copy=False)


def transcribe(payload: bytes, context: str | None = None):
    audio = preprocess_audio(decode_bounded(payload))
    if len(audio) < SAMPLE_RATE // 5 or float(np.max(np.abs(audio), initial=0)) < 0.001:
        return ""
    # Pad leading/trailing silence so Silero VAD and Whisper spectrogram edges do not clip short BP utterances.
    pad = np.zeros(int(EDGE_PAD_SECONDS * SAMPLE_RATE), dtype=np.float32)
    padded_audio = np.concatenate((pad, audio, pad))
    prompt = PROMPTS_BY_CONTEXT.get(context, MEDICAL_PROMPT)
    max_new_tokens = MAX_TOKENS_BY_CONTEXT.get(context, MAX_TOKENS_BY_CONTEXT["visit_summary"])
    beam_size = max(2, active_beam_size) if context in TARGETED_BEAM_CONTEXTS else active_beam_size
    segments, _info = model.transcribe(
        padded_audio,
        language="hi",
        task="transcribe",
        beam_size=beam_size,
        temperature=0,
        initial_prompt=prompt,
        condition_on_previous_text=False,
        chunk_length=CHUNK_LENGTH_SECONDS,
        vad_filter=True,
        vad_parameters={
            "min_speech_duration_ms": 100,
            "min_silence_duration_ms": 500,
            "speech_pad_ms": 300,
            "max_speech_duration_s": float(CHUNK_LENGTH_SECONDS),
        },
        compression_ratio_threshold=2.0,
        log_prob_threshold=-1.0,
        max_new_tokens=max_new_tokens,
    )
    cleaned = [s.text.replace("\ufffd", "").strip() for s in segments if s.text]
    return " ".join(part for part in cleaned if part)


async def _watch_disconnect(request: Request) -> None:
    while not await request.is_disconnected():
        await asyncio.sleep(DISCONNECT_POLL_SECONDS)


async def _drain_abandoned_work(work: asyncio.Task) -> None:
    try:
        await work
    except BaseException:
        pass
    finally:
        _draining_cancelled.clear()
        _in_flight_active.clear()
        inference_lock.release()


async def _acquire_inference_slot(request: Request) -> bool:
    if inference_lock.acquire(blocking=False):
        return True
    # When an earlier request was cancelled mid-decode, wait briefly for its CPU thread
    # to drain instead of failing the immediate follow-up recording with HTTP 429.
    if not _in_flight_active.is_set() and not _draining_cancelled.is_set():
        return False
    grace_deadline = time.monotonic() + (DISCONNECT_POLL_SECONDS * 3)
    drain_deadline = time.monotonic() + CANCEL_DRAIN_WAIT_SECONDS
    while True:
        if await request.is_disconnected():
            return False
        if inference_lock.acquire(blocking=False):
            return True
        now = time.monotonic()
        if not _draining_cancelled.is_set() and now >= grace_deadline:
            return False
        if now >= drain_deadline:
            return False
        await asyncio.sleep(DISCONNECT_POLL_SECONDS)


@app.post("/api/speech/transcribe")
async def recognize(request: Request):
    origin = request.headers.get("origin")
    if origin:
        origin_host = urlsplit(origin).netloc.lower()
        req_host = (request.headers.get("host") or "").lower()
        allowed = {h.strip().lower() for h in os.environ.get("SPEECH_ALLOWED_ORIGINS", "").split(",") if h.strip()}
        allowed_suffixes = tuple(
            s.strip().lower() for s in os.environ.get("SPEECH_ALLOWED_ORIGIN_SUFFIXES", "").split(",") if s.strip()
        )
        suffix_ok = bool(allowed_suffixes) and any(origin_host.endswith(suffix) for suffix in allowed_suffixes)
        if origin_host != req_host and origin_host not in allowed and not suffix_ok:
            raise HTTPException(403, detail="origin-not-allowed")
    if state != "ready":
        raise HTTPException(503, detail="model-not-ready")
    if not request.headers.get("content-type", "").split(";", 1)[0].strip().lower().startswith("audio/"):
        raise HTTPException(415, detail="audio-required")

    raw_context = request.headers.get("x-speech-context")
    speech_context = raw_context if raw_context in PROMPTS_BY_CONTEXT else None

    chunks = bytearray()
    lock_acquired = False
    started = time.perf_counter()
    try:
        async for chunk in request.stream():
            if len(chunks) + len(chunk) > MAX_BYTES:
                raise HTTPException(413, detail="audio-too-large")
            chunks.extend(chunk)
        if not chunks:
            raise HTTPException(400, detail="empty-audio")
        if await request.is_disconnected():
            return JSONResponse(status_code=499, content={"detail": "cancelled"})

        if not await _acquire_inference_slot(request):
            if await request.is_disconnected():
                return JSONResponse(status_code=499, content={"detail": "cancelled"})
            raise HTTPException(429, detail="recognizer-busy")
        lock_acquired = True
        _in_flight_active.set()

        payload = bytes(chunks)
        chunks.clear()
        # No UploadFile/tempfile/spooling: bytes and PCM exist only for this bounded request.
        if speech_context is None:
            work = asyncio.create_task(asyncio.to_thread(transcribe, payload))
        else:
            work = asyncio.create_task(asyncio.to_thread(transcribe, payload, speech_context))
        disconnect_task = asyncio.create_task(_watch_disconnect(request))
        try:
            done, _pending = await asyncio.wait(
                {work, disconnect_task},
                return_when=asyncio.FIRST_COMPLETED,
            )
            if work not in done:
                _draining_cancelled.set()
                lock_acquired = False
                drain_task = asyncio.create_task(_drain_abandoned_work(work))
                _drain_tasks.add(drain_task)
                drain_task.add_done_callback(_drain_tasks.discard)
                return JSONResponse(status_code=499, content={"detail": "cancelled"})
            text = work.result()
        except asyncio.CancelledError:
            _draining_cancelled.set()
            lock_acquired = False
            drain_task = asyncio.create_task(_drain_abandoned_work(work))
            _drain_tasks.add(drain_task)
            drain_task.add_done_callback(_drain_tasks.discard)
            raise
        finally:
            if not disconnect_task.done():
                disconnect_task.cancel()
                try:
                    await disconnect_task
                except asyncio.CancelledError:
                    pass
        return {
            "text": text,
            "provider": "faster-whisper",
            "model": active_model_name,
            "elapsedMs": round((time.perf_counter() - started) * 1000),
        }
    except HTTPException:
        raise
    except av.error.FFmpegError:
        raise HTTPException(400, detail="invalid-audio") from None
    except ValueError as error:
        if str(error) == "audio-too-long":
            raise HTTPException(413, detail="audio-too-long") from None
        raise HTTPException(400, detail="invalid-audio") from None
    except Exception:
        raise HTTPException(422, detail="transcription-failed") from None
    finally:
        chunks.clear()
        if lock_acquired:
            _in_flight_active.clear()
            inference_lock.release()
