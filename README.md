# Sangam Tamil ASR Service (`vasista22/whisper-tamil-small`)

Standalone, production-ready **Tamil Speech-to-Text (ASR) microservice** packaged for multi-application internal deployment via Docker.

This branch (`deploy/vasista22-asr`) strips away POC frontend dashboards, Node/WhatsApp chatbot code, Windows scripts, and unused models—leaving only a clean, hardened **FastAPI + `faster-whisper` (INT8 CPU)** service exposing `/health`, `/ready`, and `/transcribe`.

---

## Features & Engineering Improvements

### Audio & Accuracy Pipeline (`app/audio.py`, `app/model.py`)
1. **Universal Audio Decoding (`FFmpeg` / PyAV → `16 kHz` Mono `float32`):** Supports `.ogg` / Opus (WhatsApp voice notes), `.mp3`, `.m4a`, `.aac`, `.amr`, `.webm`, `.flac`, and `.wav`.
2. **Custom NumPy STFT Noise Filter (`denoise_audio_array`):**
   - Sub-60–100 Hz high-pass filter attenuates AC/fan hum and mic handling rumble.
   - Vectorized STFT spectral gating (`n_fft=512`, `hop=128`, 25th-percentile adaptive noise floor × `1.45`, 3-frame temporal smoothing) strips stationary background noise while preserving speech clarity.
3. **Safe RMS Loudness Normalization (`normalize_audio_rms`):** Gently boosts quiet voice recordings toward `0.08` RMS (capped at `6×` gain and `0.92` peak ceiling) without clipping loud audio or amplifying dead silence.
4. **Silero VAD Chunking (`chunk_speech_vad`):** Splits recordings on natural pauses (`threshold=0.25`, `speech_pad_ms=400`, `max_speech_duration_s=12.0`) so long Tamil utterances never truncate past Whisper's single-window token limit and trailing syllables aren't clipped.
5. **Beam Search Width `3` (`BEAM_SIZE=3`):** Evaluates top 3 hypotheses instead of greedy decoding (`beam_size=1`), recovering missing Tamil word endings (e.g., `உங்களைத்`) without regressing clean accuracy.

### Production Security & Reliability (`app/main.py`)
- **Zero Heavy Unused Frameworks:** Removed `torch`, `transformers`, and 5 unused local models (~650 MB weights + ~2 GB runtime libraries saved).
- **`X-API-Key` Header Guard (`ENGINE_API_KEY`):** Constant-time verification (`hmac.compare_digest`) protecting `/transcribe` for internal application-to-service calls.
- **No Dangerous Remote Shutdown:** Removed the POC `/shutdown` (`os._exit(0)`) endpoint; container lifecycle (`SIGTERM`, restarts) is owned by Docker/Kubernetes.
- **Non-Blocking Health Probes:** `/transcribe` runs synchronously in FastAPI's threadpool while `/health` and `/ready` remain immediately responsive.
- **Bounded Concurrency & Upload Limits:** `threading.Semaphore(MAX_CONCURRENT_TRANSCRIPTIONS)` prevents RAM spikes under burst traffic, and oversized uploads fail fast with HTTP `413` (`MAX_UPLOAD_MB`).

---

## Project Structure

```text
├── app/
│   ├── __init__.py
│   ├── config.py          # Environment-driven service settings
│   ├── audio.py           # FFmpeg decode, STFT denoise, RMS norm, Silero VAD chunking
│   ├── model.py           # Warm vasista22 singleton loader & bounded inference runner
│   └── main.py            # FastAPI server (/health, /ready, /transcribe)
├── scripts/
│   └── fetch_model.sh     # Converts vasista22/whisper-tamil-small -> INT8 CTranslate2 (~240 MB)
├── tests/
│   ├── sample_ta.wav      # 3.7s Tamil verification sample
│   └── test_engine.py     # Unit & live FastAPI endpoint tests
├── models/
│   └── .gitkeep           # Place whisper-ta-small/ here (baked or volume-mounted)
├── Dockerfile
├── .dockerignore
├── docker-compose.yml
├── .env.example
└── requirements.txt
```

---

## DevOps Server Sizing & Deployment Guide

### Hardware Requirements (No GPU Required)
| Resource | Minimum | Recommended | Notes |
| :--- | :--- | :--- | :--- |
| **Architecture** | Linux `x86_64` (`amd64`) | Linux `x86_64` Docker | AVX2 CPU acceleration for CTranslate2 INT8 |
| **vCPU** | 2 vCPU | **4 vCPU** | Matches default `CPU_THREADS=4` |
| **RAM** | 1 GB | **1.5 – 2 GB** | Warm `vasista22` RSS is ~430–700 MB |
| **Disk** | 2 GB | **4 GB** | Slim Docker image + ~240 MB model weights |

### 1. Prepare Model Weights (`~240 MB`)
`models/whisper-ta-small/` is excluded from plain Git (`model.bin` is >100 MB). Choose **either**:
- **Copy pre-converted model directory** into `./models/whisper-ta-small/`, **OR**
- **Fetch & convert in CI/server** with:
  ```bash
  bash scripts/fetch_model.sh ./models/whisper-ta-small
  ```

### 2. Configure Environment (`.env` or Secret Manager)
Copy `.env.example` → `.env` and set a strong secret for `ENGINE_API_KEY`:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | Listen address inside container |
| `PORT` | `5005` | Internal HTTP port |
| `ENGINE_API_KEY` | `""` *(set in prod)* | Secret checked on `X-API-Key` header for `/transcribe` |
| `MODEL_DIR` | auto (`./models/whisper-ta-small`) | Explicit override path to model directory |
| `CPU_THREADS` | `4` | CTranslate2 CPU thread count |
| `BEAM_SIZE` | `3` | Whisper beam search width (`1`–`10`) |
| `DENOISE_ENABLED` | `true` | Apply STFT noise removal + RMS normalization |
| `DEFAULT_LANGUAGE` | `ta` | Default transcription language (`ta` or `auto`) |
| `MAX_CONCURRENT_TRANSCRIPTIONS` | `2` | Max simultaneous inferences in RAM |
| `MAX_UPLOAD_MB` | `25` | Max accepted audio upload size |
| `ALLOW_ORIGINS` | `""` | Comma-separated CORS origins (leave empty for backend-only use) |

### 3. Build & Run with Docker Compose
```bash
cp .env.example .env
# Edit .env and set ENGINE_API_KEY

docker compose up --build -d
```

Or build/run standalone Docker directly:
```bash
docker build -t sangam-tamil-asr:3.0.0 .
docker run -d --name sangam-tamil-asr \
  --memory=2g --cpus=4 \
  -p 127.0.0.1:5005:5005 \
  --env-file .env \
  sangam-tamil-asr:3.0.0
```

> **Networking note:** Keep port **`5005` internal to your VPC / Docker network** (do not expose port `5005` directly to the public internet). Allow **25 seconds** startup grace period for `GET /ready` while the model loads into memory.

---

## API Contract (For Integrating Applications)

### `GET /health` & `GET /ready`
- `/health`: Always returns HTTP `200` with RSS memory, thread config, and model load status.
- `/ready`: Returns HTTP `200` once `vasista22` is loaded in RAM, or `503` while loading.

### `POST /transcribe`
- **Headers:** `X-API-Key: <ENGINE_API_KEY>` *(when configured)*
- **Body (`multipart/form-data`):** `file=@voice.ogg`
- **Optional Query Params:** `language=ta`, `beam_size=3`, `denoise=true`

**`curl` Test Example:**
```bash
curl -f -H "X-API-Key: <ENGINE_API_KEY>" \
  -F "file=@tests/sample_ta.wav" \
  "http://localhost:5005/transcribe?language=ta"
```

**Node.js Example:**
```js
const form = new FormData();
form.append('file', new Blob([audioBuffer], { type: 'audio/ogg' }), 'voice.ogg');

const res = await fetch(`${process.env.VOICE_ENGINE_URL}/transcribe?language=ta`, {
  method: 'POST',
  headers: { 'X-API-Key': process.env.VOICE_ENGINE_API_KEY },
  body: form,
});
const { transcript } = await res.json();
```

**Python Example:**
```python
import requests

with open("voice.ogg", "rb") as f:
    res = requests.post(
        "http://tamil-asr:5005/transcribe",
        headers={"X-API-Key": "<ENGINE_API_KEY>"},
        files={"file": ("voice.ogg", f, "audio/ogg")},
        params={"language": "ta"},
        timeout=30,
    )
print(res.json()["transcript"])
```

**Example Response (`200 OK`):**
```json
{
  "transcript": "வணக்கம் உங்கள் சங்க மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும்",
  "language": "ta",
  "language_confidence": 99.0,
  "accuracy_percent": 96.4,
  "audio_duration_seconds": 3.72,
  "latency_ms": 2740.5,
  "rtf": 0.737,
  "denoise_applied": true,
  "denoise_ms": 14.2,
  "beam_size": 3,
  "model_id": "vasista22/whisper-tamil-small"
}
```

---

## Local Verification
Run the automated unit + live FastAPI test suite using your virtual environment:
```powershell
python -m unittest discover -s tests -p "test_*.py" -v
```
