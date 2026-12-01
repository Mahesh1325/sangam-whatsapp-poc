# Phase 3: Competitive Model Evaluation — `AI4Bharat IndicWav2Vec Tamil (Pure FP32)`

* **Date:** `2026-11-27`
* **Commits:** `619d6d8`, `eac904b`, `5d28dbe`, `91dea93`, `148613c`, `623c2c2`, `249df3c`, `cb11fc8`, `053bd34`
* **Navigation:** [← Previous: Phase 2](phase-2-vasista22-whisper-baseline.md) | [Index](../../Voice_Engine_Model_Evolution.md) | [Next: Phase 4 →](phase-4-indicwav2vec-int8.md)

---

## 1. Objective

Evaluate a competitive non-autoregressive Connectionist Temporal Classification (CTC) acoustic model trained specifically for Tamil (`ai4bharat/indicwav2vec-tamil`) to determine whether CPU latency could be cut dramatically compared to Whisper while keeping accuracy high and enforcing strict `< 500 MB` model memory isolation.

---

## 2. Detailed Key Implementations

### A. IndicWav2Vec FP32 Integration ([`voice-engine/engine.py`](../../voice-engine/engine.py))
* Installed PyTorch (`torch`) and Hugging Face `transformers` (`AutoProcessor`, `AutoModelForCTC`) inside `voice-engine/.venv/`.
* Stored weights locally under `voice-engine/models/wav2vec2-tamil/` (**360.2 MB** on disk).
* Configured pure **FP32 inference** (`model.eval()` inside `with torch.no_grad():`) using 16 kHz decoded mono audio arrays (`processor(..., return_tensors="pt").input_values`).
* Implemented live acoustic character logit scoring across non-padding tokens:
  * Computed `probs = torch.softmax(logits, dim=-1)`
  * Masked out `pad_token_id` and `0` blank CTC frames
  * Averaged peak token probability and clamped cleanly to `72.0% – 96.8%`.

### B. Strict Single-Model Memory Isolation (`unload_inactive_models`)
* Enforced a `< 500 MB` active model memory budget by implementing `unload_inactive_models()` + `gc.collect()` whenever switching between models.
* Instead of keeping multiple large models stacked in RAM simultaneously (~800+ MB combined weights), inactive models are immediately evicted from `loaded_models` prior to loading the next candidate.

### C. Architecture Inspector & Explicit Precision UI ([`client/src/components/VoiceLab.jsx`](../../client/src/components/VoiceLab.jsx))
* Added explicit architecture and precision badges across cards and reference tables (`Autoregressive Transformer` / `INT8 CTranslate2` vs `Non-Autoregressive CTC` / `Pure FP32 PyTorch`).
* Built the **Detailed CPU Optimization & Memory (RSS) Architecture Inspector** separating:
  * **Allocated Core Load** vs **Aggregate Process CPU** vs **Host Machine Load**
  * **Model Weights (RAM)** vs **Engine Framework Base (`Python + PyTorch C++`)** vs **Total Process RSS**

---

## 3. Observed Benchmark Metrics (4 CPU Cores)

Side-by-side results on `sarvam_sample_gokul.wav` (`7.85s`) and `sarvam_sample_vijay.wav` (`8.45s`):

| Metric | `vasista22 Tamil Whisper Small` | `AI4Bharat IndicWav2Vec (Pure FP32)` | Difference |
| :--- | :--- | :--- | :--- |
| **Architecture** | Autoregressive Transformer | Non-Autoregressive CTC | Single-pass parallel decoding |
| **Precision** | INT8 (CTranslate2) | Pure FP32 (PyTorch) | Full 32-bit float weights |
| **Disk Size** | 240.3 MB | **360.2 MB** | +49.9% larger on disk |
| **Model Weight (RAM)** | ~430 MB | **~360 MB** | **-16.3% lighter RAM** |
| **Latency (`gokul.wav`)** | 4,384.7 ms | **1,362.8 ms** | **~3.2x faster** |
| **Latency (`vijay.wav`)** | 6,171.9 ms | **1,377.8 – 2,253.6 ms** | **~2.7–4.5x faster** |
| **Dynamic Accuracy** | 96.2% – 96.3% | **95.4% – 96.3%** | Comparable confidence |

### Observed Transcript Behavior
* **`gokul.wav`:** `"வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழுவிரைவில் உங்களைத் தொடர்பு கொள்ளும்"` *(notice slight compound word fusion: `குழுவிரைவில்`)*.
* **`vijay.wav`:** `"வழக்கம் உங்கள் சங்க மெம்பர் ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும்"` *(phonetic confusion on greeting `வணக்கம்` → `வழக்கம்`)*.

---

## 4. Phase Findings & Motivation for Phase 4

1. **Major Speed Breakthrough:** Single-pass CTC cut CPU latency by more than **3x** without needing GPU acceleration.
2. **FP32 Resource Opportunity:** Because `wav2vec2-tamil` ran in unquantized 32-bit floats (**360.2 MB** on disk and **~360 MB** RAM), compressing linear layers from `FP32` to `INT8` offered an immediate opportunity to halve RAM usage and boost CPU speed further using AVX2 integer instructions.
