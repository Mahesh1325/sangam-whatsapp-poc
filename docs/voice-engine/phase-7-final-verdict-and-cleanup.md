# Phase 7: Final Ticket-Creation Verdict, Model Cleanup & Startup Optimization

* **Date:** `2026-12-01`
* **Commits:** `8ec40df`, `a6f41f5`
* **Navigation:** [← Previous: Phase 6](phase-6-dynamic-resource-sandbox.md) | [Index](../../Voice_Engine_Model_Evolution.md)

---

## 1. Objective

Finalize the Voice Engine model lineup specifically for Sangam's **non-LLM voice-to-ticket creation workflow**, incorporate observations from long Tamil conversations, retire underperforming models (`openai/whisper-tiny` and `dataoceanai/dolphin-tamil-int8`) from the backend and UI, and eliminate Python cold-start timeouts.

---

## 2. Why `vasista22` Won for Ticket Creation & Long Conversations

Unlike conversational chatbots where sub-2s response speed outweighs formatting, **raising support tickets without an LLM** puts raw ASR transcripts directly in front of staff and technicians:

1. **Superior Fidelity on Longer Multi-Clause Speech:** `vasista22/whisper-tamil-small`'s encoder-decoder architecture maintains full utterance context over longer resident complaints instead of making isolated frame-level guesses.
2. **Consistent Word Boundaries & Readability (`sarvam_sample_vijay.wav` & `gokul.wav`):**
   * `vasista22` transcribed `"வணக்கம் உங்கள் சங்க மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும்"` cleanly (`96.3%`).
   * Meanwhile `IndicWav2Vec` (`FP32` and `INT8`) misheard `"வணக்கம்"` as `"வழக்கம்"` and split `"மெம்பர் ஷிப்"` on `vijay.wav` (and merged `குழுவிரைவில்` on `gokul.wav`).
   * `Dolphin INT8` dropped syllables across Tamil nouns/verbs, and `Whisper Tiny` hallucinated unrelated Tamil words (`70%`).
3. **Practical Ticket Latency:** `~4.4s–6.2s` on 4 cores is completely acceptable when registering a complaint ticket asynchronously.
4. **Best Secondary Option (`IndicWav2Vec INT8`):** Retained for resource-constrained nodes needing `< 1s` latency (`778.8–844.0 ms`) and `~180 MB` model RAM.

---

## 3. Detailed Key Implementations

### A. Retirement of Underperforming Models
Removed **`openai/whisper-tiny`** and **`dataoceanai/dolphin-tamil-int8`** across all application layers:
* [`voice-engine/engine.py`](../../voice-engine/engine.py): Removed `TINY_DIR`, `DOLPHIN_DIR`, `get_or_load_dolphin_model()`, Tiny Whisper loader branches, `/models` entries, and `/transcribe` dispatch conditions.
* [`src/services/voiceEngine.service.js`](../../src/services/voiceEngine.service.js): Removed both models from `getAvailableModels()`, `transcribeWhisper()` display metadata, and `runComparison()`.
* [`client/src/components/VoiceLab.jsx`](../../client/src/components/VoiceLab.jsx): Removed both selection cards in Tab 1, removed `dolphin` and `tiny` from `BENCHMARK_MODELS` and the reference matrix table in Tab 2, and rebuilt the production bundle (`npm run build:client` → `public/assets/index-CjWDBB2i.js`).
* [`test/test_voice_lab_e2e.js`](../../test/test_voice_lab_e2e.js): Cleaned E2E assertions to test the finalized 4-model lineup.

### B. Lazy-Loading Optimization & Cold-Start Fix ([`voice-engine/engine.py`](../../voice-engine/engine.py) & [`src/services/voiceEngine.service.js`](../../src/services/voiceEngine.service.js))
* **Diagnosed Bottleneck:** Profiling imports revealed `transformers` (`16.78s`) and `torch` (`3.07s`) added **~19.85s** of synchronous startup delay before Uvicorn could even bind port `5005`, causing the 15s Node startup poll to time out on cold starts.
* **Implemented Fix:** Moved `import torch` and `from transformers import AutoProcessor, AutoModelForCTC` inside the Wav2Vec2 inference/loader functions (`get_or_load_wav2vec_model()` & `is_wav2vec` branch) and raised Node's `startEngine()` polling limit from `15s` to `30s`.
* **Measured Impact:**
  * Cold engine startup dropped from **`>25s` (timeout)** to **`4,378 ms` (`~4.4s`)**.
  * Initial idle engine RSS with `vasista22` loaded dropped to **`~391.6 MB`** (`440.4 MB` peak during transcription).

---

## 4. Final Active Lineup & E2E Verification (`node test/test_voice_lab_e2e.js`)

All 4 active endpoints verified in `GET /models` and `VoiceEngineService.getAvailableModels()`:

| Model ID | Role in Architecture | Observed E2E Latency (`vijay.wav`, 8.45s) | Accuracy Score | Peak Process RSS |
| :--- | :--- | :--- | :--- | :--- |
| **`vasista22/whisper-tamil-small`** | **Primary Ticket ASR (Default)** | `6,171.9 ms` (`0.73x` RTF) | **96.3%** | **440.4 MB** |
| **`ai4bharat/indicwav2vec-tamil`** | CTC Pure FP32 Reference | `1,377.8 ms` (`0.163x` RTF) | 95.4% | 813.8 MB |
| **`ai4bharat/indicwav2vec-tamil-int8`** | Compressed INT8 Efficiency Alternative | **`778.8 ms`** (`0.092x` RTF) | 94.7% | 1,017.4 MB |
| **`gemini-3.1-flash-lite`** | Cloud Multimodal + Intent Reference | Cloud API | Dynamic | 0 MB Local |

*Full E2E comparison matrix completed in **9,875 ms** locally (`exit code 0`, Gemini skipped in offline sandbox via fallback handler).*
