"""Focused RAM-only audio ingress and bounded-decode tests; no ASR quality claims."""
import io
from array import array
import math
import os
from pathlib import Path
import tempfile
import sys
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, patch
import wave

import av
import numpy as np
from fastapi.testclient import TestClient

# Preserve the module name expected by app.py's container-oriented import while loading
# it through the repository namespace package. No lifespan is started in these tests.
from server.speech import model_config  # noqa: E402

sys.modules.setdefault("model_config", model_config)
from server.speech import app as speech_app  # noqa: E402


def silent_wav(seconds: int) -> bytes:
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(16_000)
        wav.writeframes(b"\x00\x00" * 16_000 * seconds)
    return output.getvalue()


def tone_wav(seconds: int, sample_rate: int = 16_000) -> tuple[bytes, int]:
    frame_count = seconds * sample_rate
    samples = array("h", (int(1_000 * math.sin(2 * math.pi * 440 * index / sample_rate)) for index in range(frame_count)))
    if sys.byteorder != "little":
        samples.byteswap()
    output = io.BytesIO()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(sample_rate)
        wav.writeframes(samples.tobytes())
    return output.getvalue(), frame_count


class BoundedDecodeTests(unittest.TestCase):
    def test_decodes_generated_nine_second_pcm_tone(self):
        payload, expected_samples = tone_wav(9)
        decoded = speech_app.decode_bounded(payload)

        self.assertEqual(len(decoded), expected_samples)
        self.assertEqual(decoded.dtype, np.float32)
        self.assertTrue(np.isfinite(decoded).all())
        # Decoder plumbing only; this synthetic tone is not an ASR quality benchmark.

    def test_rejects_in_memory_silence_longer_than_audio_limit(self):
        payload = silent_wav(speech_app.MAX_SECONDS + 1)
        self.assertLess(len(payload), speech_app.MAX_BYTES)

        with self.assertRaisesRegex(ValueError, "audio-too-long"):
            speech_app.decode_bounded(payload)

    def test_malformed_audio_is_rejected(self):
        with self.assertRaises((ValueError, av.error.InvalidDataError)):
            speech_app.decode_bounded(b"this is not an audio container")


class SpeechEndpointTests(unittest.TestCase):
    def setUp(self):
        self.state_patch = patch.object(speech_app, "state", "ready")
        self.state_patch.start()
        self.addCleanup(self.state_patch.stop)
        # Calling TestClient directly (not as a context manager) avoids running startup
        # lifespan/model loading in these protocol tests.
        self.client = TestClient(speech_app.app)

    def post_audio(self, data=b"synthetic test bytes", **headers):
        return self.client.post(
            "/api/speech/transcribe", content=data,
            headers={"content-type": "audio/wav", **headers},
        )

    def test_returns_service_unavailable_before_model_is_ready(self):
        with patch.object(speech_app, "state", "loading"):
            response = self.post_audio()
        self.assertEqual(response.status_code, 503)

    def test_rejects_non_audio_content_type(self):
        response = self.client.post("/api/speech/transcribe", content=b"text", headers={"content-type": "text/plain"})
        self.assertEqual(response.status_code, 415)

    def test_rejects_cross_origin_upload(self):
        response = self.post_audio(origin="http://attacker.example")
        self.assertEqual(response.status_code, 403)

    def test_rejects_request_over_byte_limit(self):
        response = self.post_audio(b"x" * (speech_app.MAX_BYTES + 1))
        self.assertEqual(response.status_code, 413)

    def test_rejects_empty_audio_body(self):
        response = self.post_audio(b"")
        self.assertEqual(response.status_code, 400)

    def test_rejects_when_another_inference_holds_the_worker(self):
        acquired = speech_app.inference_lock.acquire(blocking=False)
        self.assertTrue(acquired)
        try:
            response = self.post_audio()
        finally:
            speech_app.inference_lock.release()
        self.assertEqual(response.status_code, 429)

    def test_valid_audio_body_is_passed_to_stub_and_returns_only_fixed_test_text(self):
        payload, _sample_count = tone_wav(9)
        with patch.object(speech_app, "transcribe", return_value="fixed test transcript") as transcribe:
            response = self.post_audio(payload, origin="http://testserver")

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["text"], "fixed test transcript")
        self.assertEqual(response.json()["provider"], "faster-whisper")
        self.assertEqual(transcribe.call_count, 1)
        self.assertEqual(transcribe.call_args.args[0], payload)
        # A deterministic plumbing stub proves request/response wiring only, not ASR accuracy.

    def test_malformed_audio_container_returns_400_invalid_audio(self):
        with patch.object(speech_app, "model", MagicMock()):
            response = self.post_audio(b"not a valid audio container")
        self.assertEqual(response.status_code, 400)
        self.assertEqual(response.json()["detail"], "invalid-audio")

    def test_case_insensitive_origin_header_matching(self):
        payload, _ = tone_wav(1)
        with patch.object(speech_app, "transcribe", return_value="ok"):
            ok_response = self.post_audio(payload, origin="http://TestServer", host="testserver")
            bad_response = self.post_audio(payload, origin="http://OtherHost", host="testserver")
        self.assertEqual(ok_response.status_code, 200)
        self.assertEqual(bad_response.status_code, 403)

    def test_speech_context_header_allowlist(self):
        payload, _ = tone_wav(1)
        with patch.object(speech_app, "transcribe", return_value="ok") as transcribe:
            valid_resp = self.post_audio(payload, **{"x-speech-context": "bp"})
            invalid_resp = self.post_audio(payload, **{"x-speech-context": "patient-value-123/80"})

        self.assertEqual(valid_resp.status_code, 200)
        self.assertEqual(invalid_resp.status_code, 200)
        self.assertEqual(transcribe.call_count, 2)
        self.assertEqual(transcribe.call_args_list[0].args, (payload, "bp"))
        self.assertEqual(transcribe.call_args_list[1].args, (payload,))

    def test_segment_joining_inserts_spaces_between_segments_without_leading_whitespace(self):
        payload, _ = tone_wav(1)
        fake_model = MagicMock()
        fake_model.transcribe.return_value = (
            [SimpleNamespace(text="मरीज"), SimpleNamespace(text=""), SimpleNamespace(text=" को "), SimpleNamespace(text="बुखार है")],
            None,
        )
        with patch.object(speech_app, "model", fake_model):
            text = speech_app.transcribe(payload, context="symptoms")

        self.assertEqual(text, "मरीज को बुखार है")
        kwargs = fake_model.transcribe.call_args.kwargs
        self.assertEqual(kwargs["initial_prompt"], model_config.PROMPTS_BY_CONTEXT["symptoms"])
        self.assertEqual(kwargs["max_new_tokens"], model_config.MAX_TOKENS_BY_CONTEXT["symptoms"])
        self.assertEqual(kwargs["vad_parameters"]["min_silence_duration_ms"], 500)

    def test_follow_up_request_waits_for_draining_cancelled_decode_instead_of_429(self):
        payload, _ = tone_wav(1)
        acquired = speech_app.inference_lock.acquire(blocking=False)
        self.assertTrue(acquired)
        speech_app._in_flight_active.set()
        speech_app._draining_cancelled.set()

        def release_soon():
            import time as _time
            _time.sleep(0.08)
            speech_app._draining_cancelled.clear()
            speech_app._in_flight_active.clear()
            speech_app.inference_lock.release()

        import threading as _threading
        releaser = _threading.Thread(target=release_soon, daemon=True)
        releaser.start()
        try:
            with patch.object(speech_app, "transcribe", return_value="जी हाँ"):
                response = self.post_audio(payload, **{"x-speech-context": "confirmation"})
        finally:
            releaser.join(timeout=2)
            speech_app._draining_cancelled.clear()
            speech_app._in_flight_active.clear()
            if speech_app.inference_lock.locked():
                speech_app.inference_lock.release()

        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["text"], "जी हाँ")

    def test_default_model_source_uses_pinned_hindi_ct2_for_fresh_clone(self):
        self.assertEqual(model_config.MODEL_ID, "ukta-app/whisper-hindi-ct2")
        self.assertEqual(model_config.MODEL_NAME, "hindi-small")
        self.assertEqual(len(model_config.MODEL_REVISION), 40)

    def test_empty_and_oversized_uploads_bypass_inference_lock(self):
        acquired = speech_app.inference_lock.acquire(blocking=False)
        self.assertTrue(acquired)
        try:
            empty_resp = self.post_audio(b"")
            oversized_resp = self.post_audio(b"x" * (speech_app.MAX_BYTES + 1))
            busy_resp = self.post_audio(b"valid-non-empty-bytes")
        finally:
            speech_app.inference_lock.release()

        self.assertEqual(empty_resp.status_code, 400)
        self.assertEqual(oversized_resp.status_code, 413)
        self.assertEqual(busy_resp.status_code, 429)


class ModelConfigAndRecoveryTests(unittest.TestCase):
    def test_resolve_model_source_priority(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            cache_dir = os.path.join(tmpdir, "cache")
            os.makedirs(cache_dir)
            fake_module_file = os.path.join(tmpdir, "repo", "server", "speech", "model_config.py")
            repo_hindi_dir = os.path.join(tmpdir, "repo", "server", "speech", "models", "hindi-small-ct2")
            baked_dir = os.path.join(tmpdir, "baked-hindi-ct2")

            with (
                patch.object(model_config, "__file__", fake_module_file),
                patch.dict(os.environ, {"SPEECH_MODEL_DIR": "", "SPEECH_BAKED_MODEL_DIR": baked_dir}, clear=False),
            ):
                # Fallback to pinned HF model when nothing exists locally
                self.assertEqual(
                    model_config.resolve_model_source(cache_dir),
                    (model_config.MODEL_ID, model_config.MODEL_REVISION, model_config.MODEL_NAME),
                )

                # Repo fallback comes after baked/cache dirs and before HF fallback
                os.makedirs(repo_hindi_dir)
                with open(os.path.join(repo_hindi_dir, "model.bin"), "wb") as f:
                    f.write(b"ct2")
                self.assertEqual(
                    model_config.resolve_model_source(cache_dir),
                    (str(Path(repo_hindi_dir).resolve()), None, "hindi-small"),
                )

                # Docker-baked Hindi model overrides repo fallback when present
                os.makedirs(baked_dir)
                with open(os.path.join(baked_dir, "model.bin"), "wb") as f:
                    f.write(b"ct2")
                self.assertEqual(
                    model_config.resolve_model_source(cache_dir),
                    (baked_dir, None, "hindi-small"),
                )

                # Auto-use hindi-small-ct2 in cache_dir over baked and repo fallback
                hindi_dir = os.path.join(cache_dir, "hindi-small-ct2")
                os.makedirs(hindi_dir)
                with open(os.path.join(hindi_dir, "model.bin"), "wb") as f:
                    f.write(b"ct2")
                self.assertEqual(
                    model_config.resolve_model_source(cache_dir),
                    (hindi_dir, None, "hindi-small"),
                )

            # Custom SPEECH_MODEL_DIR overrides cache_dir, baked_dir, and repo fallback
            custom_dir = os.path.join(tmpdir, "custom-ct2")
            os.makedirs(custom_dir)
            with open(os.path.join(custom_dir, "model.bin"), "wb") as f:
                f.write(b"ct2")
            with (
                patch.object(model_config, "__file__", fake_module_file),
                patch.dict(
                    os.environ,
                    {"SPEECH_MODEL_DIR": custom_dir, "SPEECH_BAKED_MODEL_DIR": baked_dir},
                    clear=False,
                ),
            ):
                self.assertEqual(
                    model_config.resolve_model_source(cache_dir),
                    (custom_dir, None, "custom-ct2"),
                )

    def test_resolve_model_source_uses_repo_hindi_small_when_cache_empty(self):
        repo_hindi_dir = Path(model_config.__file__).resolve().parents[2] / "server" / "speech" / "models" / "hindi-small-ct2"
        with tempfile.TemporaryDirectory() as tmpdir:
            env = {k: v for k, v in os.environ.items() if k != "SPEECH_MODEL_DIR"}
            with patch.dict(os.environ, env, clear=True):
                fake_module_file = os.path.join(tmpdir, "repo", "server", "speech", "model_config.py")
                synth_hindi_dir = Path(tmpdir) / "repo" / "server" / "speech" / "models" / "hindi-small-ct2"
                synth_hindi_dir.mkdir(parents=True)
                (synth_hindi_dir / "model.bin").write_bytes(b"ct2")
                with patch.object(model_config, "__file__", fake_module_file):
                    self.assertEqual(
                        model_config.resolve_model_source(os.path.join(tmpdir, "empty-cache")),
                        (str(synth_hindi_dir.resolve()), None, "hindi-small"),
                    )

                if (repo_hindi_dir / "model.bin").is_file():
                    self.assertEqual(
                        model_config.resolve_model_source(os.path.join(tmpdir, "empty-cache")),
                        (str(repo_hindi_dir), None, "hindi-small"),
                    )

    def test_resolve_model_source_handles_shallow_container_path(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            env = {k: v for k, v in os.environ.items() if k != "SPEECH_MODEL_DIR"}
            with (
                patch.dict(os.environ, env, clear=True),
                patch.object(model_config, "__file__", "/app/model_config.py"),
            ):
                self.assertEqual(
                    model_config.resolve_model_source(tmpdir),
                    (model_config.MODEL_ID, model_config.MODEL_REVISION, model_config.MODEL_NAME),
                )

    def test_beam_size_defaults_override_and_bounds(self):
        env = {k: v for k, v in os.environ.items() if k != "SPEECH_BEAM_SIZE"}
        with patch.dict(os.environ, env, clear=True):
            self.assertEqual(model_config.get_beam_size("hindi-small"), 1)
            self.assertEqual(model_config.get_beam_size("hindi-small-ct2"), 1)
            self.assertEqual(model_config.get_beam_size("small"), 2)
            self.assertEqual(model_config.get_beam_size(), 2)

        with patch.dict(os.environ, {"SPEECH_BEAM_SIZE": "3"}, clear=False):
            self.assertEqual(model_config.get_beam_size("hindi-small"), 3)
        with patch.dict(os.environ, {"SPEECH_BEAM_SIZE": "0"}, clear=False):
            self.assertEqual(model_config.get_beam_size(), 1)
        with patch.dict(os.environ, {"SPEECH_BEAM_SIZE": "99"}, clear=False):
            self.assertEqual(model_config.get_beam_size(), 5)
        with patch.dict(os.environ, {"SPEECH_BEAM_SIZE": "invalid"}, clear=False):
            self.assertEqual(model_config.get_beam_size(), 2)
            self.assertEqual(model_config.get_beam_size("hindi-small"), 1)

    def test_cpu_threads_default_and_override(self):
        env = {k: v for k, v in os.environ.items() if k != "SPEECH_CPU_THREADS"}
        with patch.dict(os.environ, env, clear=True):
            for count, expected in ((1, 2), (4, 4), (12, 4), (None, 4)):
                with patch.object(model_config.os, "cpu_count", return_value=count):
                    self.assertEqual(model_config.get_cpu_threads(), expected)

        with patch.dict(os.environ, {"SPEECH_CPU_THREADS": "0"}, clear=False):
            self.assertEqual(model_config.get_cpu_threads(), 1)
        with patch.dict(os.environ, {"SPEECH_CPU_THREADS": "8"}, clear=False):
            self.assertEqual(model_config.get_cpu_threads(), 8)
        with patch.dict(os.environ, {"SPEECH_CPU_THREADS": "32"}, clear=False):
            self.assertEqual(model_config.get_cpu_threads(), 16)
        with (
            patch.dict(os.environ, {"SPEECH_CPU_THREADS": "invalid"}, clear=False),
            patch.object(model_config.os, "cpu_count", return_value=4),
        ):
            self.assertEqual(model_config.get_cpu_threads(), 4)

    def test_load_model_sets_beam_size_and_cpu_threads_for_hindi_model(self):
        fake_model = MagicMock()
        fake_model.transcribe.return_value = ([SimpleNamespace(text="ठीक है")], None)
        payload, _ = tone_wav(1)
        env = {k: v for k, v in os.environ.items() if k != "SPEECH_BEAM_SIZE"}
        env["SPEECH_CPU_THREADS"] = "5"
        with (
            patch.dict(os.environ, env, clear=True),
            patch.object(speech_app, "resolve_model_source", return_value=("/models/hindi-small-ct2", None, "hindi-small")),
            patch.object(speech_app, "WhisperModel", return_value=fake_model) as whisper_cls,
            patch.object(speech_app, "state", "loading"),
            patch.object(speech_app, "model", None),
            patch.object(speech_app, "active_model_name", model_config.MODEL_NAME),
            patch.object(speech_app, "active_beam_size", model_config.BEAM_SIZE),
        ):
            ok = speech_app.load_model()
            self.assertTrue(ok)
            self.assertEqual(speech_app.active_model_name, "hindi-small")
            self.assertEqual(speech_app.active_beam_size, 1)
            self.assertEqual(whisper_cls.call_args.kwargs["cpu_threads"], 5)

            speech_app.transcribe(payload)
            transcribe_kwargs = fake_model.transcribe.call_args.kwargs
            self.assertEqual(transcribe_kwargs["beam_size"], 1)
            self.assertNotIn("repetition_penalty", transcribe_kwargs)
            self.assertNotIn("no_repeat_ngram_size", transcribe_kwargs)

    def test_load_model_retries_transient_failures_without_sleeping(self):
        fake_model = object()
        with (
            patch.dict(os.environ, {"SPEECH_DEVICE": "cpu"}, clear=False),
            patch.object(speech_app, "LOAD_RETRY_DELAYS", (5, 15)),
            patch.object(speech_app.time, "sleep") as sleep_mock,
            patch.object(speech_app, "WhisperModel", side_effect=[RuntimeError("net"), fake_model]),
            patch.object(speech_app, "state", "loading"),
            patch.object(speech_app, "model", None),
            patch.object(speech_app, "active_model_name", model_config.MODEL_NAME),
            patch.object(speech_app, "active_beam_size", model_config.BEAM_SIZE),
        ):
            ok = speech_app.load_model()
            self.assertTrue(ok)
            self.assertEqual(speech_app.state, "ready")
            self.assertIs(speech_app.model, fake_model)
            sleep_mock.assert_called_once_with(5)

    def test_load_model_falls_back_from_mps_to_cpu_immediately(self):
        fake_model = object()
        with (
            patch.dict(os.environ, {"SPEECH_DEVICE": "mps"}, clear=False),
            patch.object(speech_app, "WhisperModel", side_effect=[RuntimeError("mps-init"), fake_model]) as whisper_cls,
            patch.object(speech_app, "state", "loading"),
            patch.object(speech_app, "model", None),
            patch.object(speech_app, "active_model_name", model_config.MODEL_NAME),
            patch.object(speech_app, "active_beam_size", model_config.BEAM_SIZE),
        ):
            ok = speech_app.load_model()
            self.assertTrue(ok)
            self.assertEqual(whisper_cls.call_count, 2)
            self.assertEqual(whisper_cls.call_args_list[0].kwargs["device"], "mps")
            self.assertEqual(whisper_cls.call_args_list[1].kwargs["device"], "cpu")
            self.assertEqual(whisper_cls.call_args_list[1].kwargs["compute_type"], "int8")

    def test_preprocess_audio_boosts_quiet_speech_without_amplifying_noise_floor(self):
        # Quiet speech-like impulsive burst (peak ~0.10, crest >= 3.0) gets gently normalized.
        speech = np.zeros(16_000, dtype=np.float32)
        speech[4_000:4_800] = 0.10 * np.sin(np.linspace(0, 40 * np.pi, 800))
        speech += 0.02  # DC offset
        processed = speech_app.preprocess_audio(speech)
        self.assertAlmostEqual(float(np.mean(processed)), 0.0, places=3)
        self.assertGreater(float(np.max(np.abs(processed))), 0.45)

        # Steady low-level ambient hum (low crest factor ~1.41) is NOT amplified.
        hum = (0.04 * np.sin(np.linspace(0, 120 * np.pi, 16_000))).astype(np.float32)
        hum_out = speech_app.preprocess_audio(hum)
        self.assertLess(float(np.max(np.abs(hum_out))), 0.06)

    def test_transcribe_uses_18s_hindi_chunks_and_strips_replacement_chars(self):
        payload, _ = tone_wav(1)
        fake_model = MagicMock()
        fake_model.transcribe.return_value = (
            [SimpleNamespace(text="ब्लड प्रेशर 124/82\ufffd"), SimpleNamespace(text="दो हफ्ते बाद")],
            None,
        )
        with patch.object(speech_app, "model", fake_model):
            text = speech_app.transcribe(payload, context="visit_summary")

        self.assertEqual(text, "ब्लड प्रेशर 124/82 दो हफ्ते बाद")
        kwargs = fake_model.transcribe.call_args.kwargs
        self.assertEqual(kwargs["chunk_length"], 18)
        self.assertEqual(kwargs["vad_parameters"]["max_speech_duration_s"], 18.0)

    def test_device_selection_honors_override_and_linux_cpu_default(self):
        with patch.dict(os.environ, {"SPEECH_DEVICE": "cpu"}, clear=False):
            self.assertEqual(model_config.get_device_and_compute_type(), ("cpu", "int8"))
        with patch.dict(os.environ, {"SPEECH_DEVICE": "mps"}, clear=False):
            self.assertEqual(model_config.get_device_and_compute_type(), ("mps", "float16"))
        with (
            patch.dict(os.environ, {"SPEECH_DEVICE": "auto"}, clear=False),
            patch.object(model_config.platform, "system", return_value="Linux"),
        ):
            self.assertEqual(model_config.get_device_and_compute_type(), ("cpu", "int8"))

    def test_load_model_sets_unavailable_only_after_all_retries_fail(self):
        with (
            patch.object(speech_app, "LOAD_RETRY_DELAYS", (5, 15)),
            patch.object(speech_app.time, "sleep") as sleep_mock,
            patch.object(speech_app, "WhisperModel", side_effect=RuntimeError("offline")),
            patch.object(speech_app, "state", "loading"),
            patch.object(speech_app, "active_model_name", model_config.MODEL_NAME),
            patch.object(speech_app, "active_beam_size", model_config.BEAM_SIZE),
            patch.object(speech_app, "_last_failed_at", 0.0),
        ):
            ok = speech_app.load_model()
            self.assertFalse(ok)
            self.assertEqual(speech_app.state, "unavailable")
            self.assertGreater(speech_app._last_failed_at, 0.0)
            self.assertEqual([c.args[0] for c in sleep_mock.call_args_list], [5, 15])

    def test_targeted_bp_context_uses_beam_size_two_and_edge_padding(self):
        payload, raw_samples = tone_wav(1)
        fake_model = MagicMock()
        fake_model.transcribe.return_value = ([SimpleNamespace(text="एक सौ तीस बता नब्बे")], None)
        with (
            patch.object(speech_app, "model", fake_model),
            patch.object(speech_app, "active_beam_size", 1),
        ):
            text = speech_app.transcribe(payload, context="bp")
        self.assertEqual(text, "एक सौ तीस बता नब्बे")
        audio_arg = fake_model.transcribe.call_args.args[0]
        expected_pad = int(speech_app.EDGE_PAD_SECONDS * speech_app.SAMPLE_RATE) * 2
        self.assertEqual(len(audio_arg), raw_samples + expected_pad)
        self.assertEqual(fake_model.transcribe.call_args.kwargs["beam_size"], 2)

    def test_allowed_origins_env_permits_configured_proxy_origin_only(self):
        payload, _ = tone_wav(1)
        client = TestClient(speech_app.app)
        with (
            patch.object(speech_app, "state", "ready"),
            patch.object(speech_app, "transcribe", return_value="बीपी 120/80"),
            patch.dict(os.environ, {"SPEECH_ALLOWED_ORIGINS": "asha-sathi.vercel.app"}, clear=False),
        ):
            ok_resp = client.post(
                "/api/speech/transcribe",
                content=payload,
                headers={"content-type": "audio/wav", "origin": "https://asha-sathi.vercel.app"},
            )
            bad_resp = client.post(
                "/api/speech/transcribe",
                content=payload,
                headers={"content-type": "audio/wav", "origin": "https://evil.example"},
            )
        self.assertEqual(ok_resp.status_code, 200)
        self.assertEqual(bad_resp.status_code, 403)


if __name__ == "__main__":
    unittest.main()
