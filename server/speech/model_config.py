"""Pinned public Hindi-specialized Whisper CT2 weights; never include patient values in prompts."""
import os
from pathlib import Path
import platform

MODEL_ID = "ukta-app/whisper-hindi-ct2"
MODEL_REVISION = "da34ed3b394c7466bd4277c1b3088b7f8a63aa2e"
MODEL_NAME = "hindi-small"
BAKED_MODEL_DIR = "/opt/whisper-hindi-ct2"
# Hindi Devanagari uses ~2-3 GPT-2 byte-level BPE tokens per character; 18s speech windows
# keep continuous Hindi dictation safely below Whisper's 448-token per-chunk decoder ceiling.
CHUNK_LENGTH_SECONDS = 18

PROMPTS_BY_CONTEXT: dict[str, str] = {
    "visit_summary": "बीपी, बाय, बटा, सूजन, बुखार, सिर दर्द, IFA, आई एफ ए, TT, टी टी, टिटनेस, फॉलो अप।",
    "confirmation": "हाँ, नहीं, जी हाँ, सही है, गलत है।",
    "assistant": "आज का सारांश, फॉलो अप, ओवरड्यू, क्लेम, भत्ता, सुधार, बकाया, विजिट, होम स्क्रीन।",
    "bp": "बीपी, ब्लड प्रेशर, बाय, बटा।",
    "monthsPregnant": "महीने, महीना, गर्भावस्था।",
    "followUpDate": "दिन बाद, हफ्ते बाद, महीने बाद, अगली मुलाक़ात, फॉलो अप।",
    "symptoms": "सूजन, बुखार, सिर दर्द, खून आना, धुंधला दिखना, कोई लक्षण नहीं।",
    "medicinesGiven": "IFA, आई एफ ए, TT, टी टी, टिटनेस, दे दिया, नहीं दिया, टीका लगा।",
}
MEDICAL_PROMPT = PROMPTS_BY_CONTEXT["visit_summary"]

MAX_TOKENS_BY_CONTEXT: dict[str, int] = {
    "confirmation": 48,
    "assistant": 48,
    "bp": 48,
    "monthsPregnant": 48,
    "followUpDate": 48,
    "symptoms": 96,
    "medicinesGiven": 96,
    # 92 prompt tokens + 336 new tokens = 428 < Whisper's 448-token decoder ceiling.
    "visit_summary": 336,
}


def get_device_and_compute_type() -> tuple[str, str]:
    """Select device and compute type; auto-enables Apple Metal (MPS float16) when supported, else CPU int8."""
    requested = str(os.environ.get("SPEECH_DEVICE") or "auto").strip().lower()
    if requested == "cpu":
        return "cpu", "int8"
    if requested == "mps":
        return "mps", "float16"
    if requested == "auto" and platform.system() == "Darwin" and platform.machine().lower() in ("arm64", "aarch64"):
        try:
            import ctranslate2

            supported = ctranslate2.get_supported_compute_types("mps")
            if "float16" in supported:
                return "mps", "float16"
        except Exception:
            pass
    return "cpu", "int8"


def get_beam_size(model_name: str | None = None) -> int:
    """Read SPEECH_BEAM_SIZE bounded to [1, 5], else 1 for Hindi models and 2 otherwise."""
    raw = str(os.environ.get("SPEECH_BEAM_SIZE") or "").strip()
    if raw:
        try:
            return max(1, min(5, int(raw)))
        except (TypeError, ValueError):
            pass
    if model_name and "hindi" in model_name.lower():
        return 1
    return 2


BEAM_SIZE = get_beam_size()


def get_cpu_threads() -> int:
    """Read SPEECH_CPU_THREADS bounded to [1, 16], else min(4, max(2, cpu_count or 4))."""
    raw = str(os.environ.get("SPEECH_CPU_THREADS") or "").strip()
    if raw:
        try:
            return max(1, min(16, int(raw)))
        except (TypeError, ValueError):
            pass
    return min(4, max(2, os.cpu_count() or 4))


def _repo_hindi_small_dir() -> Path | None:
    parents = Path(__file__).resolve().parents
    if len(parents) <= 2:
        return None
    return parents[2] / "server" / "speech" / "models" / "hindi-small-ct2"


def resolve_model_source(cache_dir: str) -> tuple[str, str | None, str]:
    """Select local/baked Hindi CT2 weights when present, else fall back to pinned HF weights."""
    custom_dir = os.environ.get("SPEECH_MODEL_DIR", "").strip()
    if custom_dir and os.path.isfile(os.path.join(custom_dir, "model.bin")):
        normalized = os.path.normpath(custom_dir)
        name = os.path.basename(normalized)
        return custom_dir, None, name if name and name not in (".", "..", os.sep) else "local-ct2"

    hindi_small_dir = os.path.join(cache_dir, "hindi-small-ct2")
    if os.path.isfile(os.path.join(hindi_small_dir, "model.bin")):
        return hindi_small_dir, None, MODEL_NAME

    baked_dir = os.environ.get("SPEECH_BAKED_MODEL_DIR", BAKED_MODEL_DIR).strip()
    if baked_dir and os.path.isfile(os.path.join(baked_dir, "model.bin")):
        return baked_dir, None, MODEL_NAME

    repo_hindi_small_dir = _repo_hindi_small_dir()
    if repo_hindi_small_dir is not None and (repo_hindi_small_dir / "model.bin").is_file():
        return str(repo_hindi_small_dir), None, MODEL_NAME

    return MODEL_ID, MODEL_REVISION, MODEL_NAME
