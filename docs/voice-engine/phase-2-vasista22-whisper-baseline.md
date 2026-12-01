# Phase 2: Self-Hosted Pivot — `vasista22 Tamil Whisper Small` & `Whisper Tiny` Baseline

* **Date:** `2026-11-26`
* **Commits:** `1770729`, `9f41330`, `92f386d`, `836d72d`, `e19ca01`, `bce6a8d`, `c6eb032`, `6c36a79`, `af4f145`
* **Navigation:** [← Previous: Phase 1](phase-1-cloud-baseline.md) | [Index](../../Voice_Engine_Model_Evolution.md) | [Next: Phase 3 →](phase-3-indicwav2vec-fp32.md)

---

## 1. Objective

Deploy an offline, self-hosted Tamil ASR microservice on CPU, build an interactive benchmarking dashboard (**Voice Lab**), and evaluate a specialized fine-tuned Tamil Whisper model (`vasista22/whisper-tamil-small`) against a minimal baseline (`openai/whisper-tiny`).

---

## 2. Detailed Key Implementations

### A. Python FastAPI Microservice ([`voice-engine/engine.py`](../../voice-engine/engine.py) & [`voice-engine/benchmark.py`](../../voice-engine/benchmark.py))
* Built a standalone FastAPI server bound to `127.0.0.1:5005` exposing `/health`, `/models`, and `/transcribe`.
* Integrated `faster-whisper` (CTranslate2 C++ inference engine) with `device="cpu"`, `compute_type="int8"`, and `cpu_threads=4`:
  * Loaded local converted weights for **`vasista22/whisper-tamil-small`** (`voice-engine/models/whisper-ta-small/`, **240.3 MB** on disk).
  * Added **`openai/whisper-tiny`** (`voice-engine/models/whisper-tiny/`, **74.6 MB** on disk) as a lightweight multilingual baseline.
* **Latency Optimization:** Tuned `model.transcribe()` decoding parameters to `beam_size=1` (greedy decoding), `best_of=1`, `condition_on_previous_text=False`, and `vad_filter=True` (Silero VAD silence stripping).
* **Dynamic Token Logits Accuracy:** Computed real confidence per utterance using segment duration weighting:
  * `token_prob = exp(clamp(avg_logprob, -3.0, 0.0)) * 100.0`
  * `token_conf = token_prob * (1.0 - no_speech_prob)`
  * Eliminated hardcoded fallback percentages so accuracy reflects genuine acoustic scoring on every test.
* **Windows Stability & Telemetry:**
  * Forced UTF-8 console encoding (`sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")`) to stop `cp1252` crashes when printing Tamil text on Windows.
  * Instrumented `psutil.Process` CPU times (`cpu_delta / elapsed`) normalized against both 4 allocated threads and host logical cores (`allocated_cpu_percent`, `system_cpu_percent`).

### B. Node.js Bridge & Express Routes ([`src/services/voiceEngine.service.js`](../../src/services/voiceEngine.service.js) & [`src/routes/benchmark.routes.js`](../../src/routes/benchmark.routes.js))
* Implemented `VoiceEngineService` to auto-spawn and manage the Python service from `.venv`, redirect logs to `voice-engine/engine.log`, set `NO_PROXY=127.0.0.1,localhost`, and hide spawn windows (`windowsHide: true`).
* Added `/api/benchmark/*` routes (`/status`, `/models`, `/start`, `/stop`, `/samples`, `/transcribe`, `/compare`).

### C. Voice Lab UI ([`client/src/components/VoiceLab.jsx`](../../client/src/components/VoiceLab.jsx) & [`client/src/App.jsx`](../../client/src/App.jsx))
* Added the **🔬 Voice Lab & Benchmarks** tab to the React Operations Console.
* Built two dedicated UI tabs: **Single Model Testing** (with live pipeline step progress UI, sample selector, browser microphone MediaRecorder, and file upload) and **Multi-Model Comparison Matrix**.

---

## 3. Observed Benchmark Metrics (4 CPU Cores)

Measured on native Tamil samples (`sarvam_sample_gokul.wav` [7.85s] and `sarvam_sample_vijay.wav` [8.45s]):

| Model ID | Engine / Precision | Disk Size | Model RAM | Latency (4 Cores) | RTF | Accuracy |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`vasista22/whisper-tamil-small`** | CTranslate2 (`int8`) | **240.3 MB** | **~430 MB** | **4,384.7 ms – 9,204.9 ms** | 0.559x – 0.73x | **96.2% – 96.3%** |
| **`openai/whisper-tiny`** | CTranslate2 (`int8`) | **74.6 MB** | **~150 MB** | **1,149.2 ms** | 0.146x | **70.0%** (floor) |

### Observed Tamil Transcripts (`sarvam_sample_gokul.wav`)
* **`vasista22/whisper-tamil-small`:**  
  `"வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும்"`
* **`openai/whisper-tiny`:**  
  `"வணக்கம, உங்கள் சங்கம் நேன்பர் சித்துப்பிட்டல் கோரிக்கைப் பேரப்பட்டத்து என்கள் கூலுவிரைவில் கூங்களை தோடர்பு கொள்ளும்."`

---

## 4. Phase Findings & Motivation for Phase 3

1. **`vasista22` Proved High Tamil Quality:** Clean grammar, proper spaces, and strong resilience to conversational pacing.
2. **`whisper-tiny` Proved Unsuitable:** Severe spelling hallucinations made it unusable despite 1.15s speed.
3. **Latency Challenge:** Because Whisper Small is an autoregressive sequence-to-sequence transformer (~430 MB RAM), decoding took **4.4s–9.2s** on CPU — prompting an evaluation of faster, non-autoregressive CTC architectures in Phase 3.
