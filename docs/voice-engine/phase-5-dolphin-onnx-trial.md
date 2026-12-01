# Phase 5: Ultra-Light C++ ONNX Trial — `DataoceanAI Dolphin Tamil (Sherpa-ONNX INT8)`

* **Date:** `2026-11-30`
* **Commit:** `2c65f32`
* **Navigation:** [← Previous: Phase 4](phase-4-indicwav2vec-int8.md) | [Index](../../Voice_Engine_Model_Evolution.md) | [Next: Phase 6 →](phase-6-dynamic-resource-sandbox.md)

---

## 1. Objective

Test **`sherpa-onnx` + DataoceanAI Dolphin Tamil (INT8)** as an ultra-lightweight native C++ ONNX runtime candidate requiring zero PyTorch overhead, sub-200ms–300ms CPU decoding, and ~140 MB model weight (~245 MB standalone RSS) suited for constrained CPUs (e.g., 1 CPU core / Raspberry Pi).

---

## 2. Detailed Key Implementations

### A. Sherpa-ONNX Runtime & Bundle Setup
* Installed `sherpa-onnx==2.0.3` and `soundfile==0.14.0` inside `voice-engine/.venv/`.
* Downloaded and extracted the quantized Dolphin Tamil ASR bundle into `voice-engine/models/dolphin-tamil-int8/` (**99.6 MB** total on disk, containing `model.int8.onnx` and `tokens.txt`).

### B. Engine Integration ([`voice-engine/engine.py`](../../voice-engine/engine.py))
* **API Adaptation Fix:** `OfflineRecognizer` in `sherpa-onnx 2.0.3` did not expose `.from_config()`, raising an `AttributeError`. Switched to the factory constructor:
  ```python
  recognizer = sherpa_onnx.OfflineRecognizer.from_dolphin_ctc(
      model=DOLPHIN_MODEL_PATH,
      tokens=DOLPHIN_TOKENS_PATH,
      num_threads=4,
      provider="cpu",
      debug=False,
  )
  ```
* Added direct WAV waveform ingestion via `soundfile.read(..., dtype="float32")` with `decode_audio(..., sampling_rate=16000)` fallback, passing samples into `recognizer.create_stream()` and `recognizer.decode_stream(stream)`.
* Registered `dataoceanai/dolphin-tamil-int8` across `engine.py`, `src/services/voiceEngine.service.js`, `client/src/components/VoiceLab.jsx`, and `test/test_voice_lab_e2e.js`.

---

## 3. Observed Benchmark Metrics & Qualitative Evaluation

### Direct Standalone Python & VoiceEngine Measurements
* **Model Load Time:** `0.63s` standalone (`1.04s` under Node trigger)
* **Disk Footprint:** `99.6 MB` (`104 MB` ONNX reported weight, `~140 MB` estimated model RAM)
* **Standalone Process RSS:** `~245 MB`
* **Latency:**
  * Standalone Python (4 Cores, `8.45s` audio): **`190 ms`** (RTF: **`0.022x`**)
  * Controlled Engine Comparison (`gokul.wav`, `7.85s`, 4 Cores): **`304.9 ms`** (RTF: **`0.039x`**)
  * Single CPU Core Constrained Test (`gokul.wav`, 1 Core): **`436 ms – 566.3 ms`**

### Actual Transcript Comparison (`sarvam_sample_gokul.wav`)
* **Expected Reference:**  
  *"வணக்கம்! உங்கள் சங்க மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது. எங்கள் குழு விரைவில் உங்களை தொடர்பு கொள்ளும்."*
* **`vasista22/whisper-tamil-small`:**  
  `"வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும்"`
* **`ai4bharat/indicwav2vec-tamil-int8`:**  
  `"வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை் பெறப்பட்டது எங்கள் குழுவிரைவில் உங்களைத் தொடர்பு கொள்ளும்"`
* **`dataoceanai/dolphin-tamil-int8`:**  
  `"வணக்கம் உங்கங்கள் சங்கமெபர்ஷப் உதுப்பித்தல் கோரிக்கை பெறப்பட்டது குழுரைவில்ளை தொடர்பு கொும்."`

---

## 4. Critical Finding & Why Dolphin Was Not Selected for Tickets

While Dolphin delivered **unmatched raw speed** (~190–305 ms on 4 cores, ~436 ms on 1 core) and lowest standalone footprint (~245 MB RSS), its Tamil character decoding showed severe syllable drops and word corruption:
* `உங்கள்` → `உங்கங்கள்`
* `சங்க மெம்பர்ஷிப்` → `சங்கமெபர்ஷப்`
* `புதுப்பித்தல்` → `உதுப்பித்தல்`
* `குழு விரைவில் உங்களைத்` → `குழுரைவில்ளை`
* `கொள்ளும்` → `கொும்.`

Without an LLM spell-correction layer, raw Dolphin transcripts would produce unreadable support tickets for Sangam staff. This benchmark proved the project could not sacrifice Tamil phonetic integrity solely for sub-300ms ONNX speed.
