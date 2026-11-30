FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 HF_HUB_DISABLE_TELEMETRY=1 MODEL_CACHE=/models
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends libgomp1 && rm -rf /var/lib/apt/lists/*
COPY server/speech/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir -r requirements.txt
# Copy model_config first so Docker caches the baked Hindi Whisper layer across app.py edits.
COPY server/speech/model_config.py ./model_config.py
# Pre-download and verify the exact pinned Hindi-specialized CT2 model (Apache-2.0, no API keys)
# so fresh-clone Docker builds start ready offline without requiring external volume mounts.
RUN python -c "\
from huggingface_hub import snapshot_download; \
from faster_whisper import WhisperModel; \
from model_config import BAKED_MODEL_DIR, MODEL_ID, MODEL_REVISION; \
snapshot_download(repo_id=MODEL_ID, revision=MODEL_REVISION, local_dir=BAKED_MODEL_DIR, ignore_patterns=['.gitattributes']); \
WhisperModel(BAKED_MODEL_DIR, device='cpu', compute_type='int8', local_files_only=True)"
COPY server/speech/app.py ./app.py
EXPOSE 8000
CMD ["uvicorn", "app:app", "--host", "0.0.0.0", "--port", "8000", "--no-access-log"]
