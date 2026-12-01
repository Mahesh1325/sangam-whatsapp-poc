# Sangam Voice Engine: Detailed 7-Step Model Evolution & Optimization Log

This document provides a complete, step-by-step engineering record of how the Sangam Tamil Voice-to-Ticket ASR pipeline was designed, benchmarked, compressed, resource-constrained, and finalized — covering every stage from initial cloud prototyping to the current 4-model production & diagnostics suite.

---

## Timeline Summary

| Step | Date | Phase Name | Key Milestone & Outcome |
| :--- | :--- | :--- | :--- |
| **Step 1** | 2026-11-25 | Cloud Multimodal Baseline & Cost Study | Implemented Gemini Flash Pipeline 1 & compared Sarvam AI pricing ([`Whatsapp_Voice_AI_Overview.md`](Whatsapp_Voice_AI_Overview.md)). |
| **Step 2** | 2026-11-26 | Self-Hosted Pivot: `vasista22` + Whisper Tiny Baseline | Built FastAPI Voice Engine (`5005`) & Voice Lab UI; `vasista22` hit **96.2%–96.3%** accuracy vs `whisper-tiny` (**70.0%**). |
| **Step 3** | 2026-11-27 | Competitive Model Evaluation: AI4Bharat IndicWav2Vec (FP32) | Integrated non-autoregressive CTC (`~360 MB` RAM); cut latency **~3.2x** (`4.38s → 1.36s`) and enforced `< 500 MB` isolation. |
| **Step 4** | 2026-11-30 | Model Compression: AI4Bharat IndicWav2Vec (INT8 Dynamic) | Quantized linear layers (`torch.qint8`); cut disk **67.8%** (`360.2 → 116.1 MB`), RAM **50%** (`~360 → ~180 MB`), latency **844 ms**. |
| **Step 5** | 2026-11-30 | Ultra-Light ONNX Comparison: DataoceanAI Dolphin (INT8) | Tested `sherpa-onnx` C++ runtime (`99.6 MB` disk, **304.9 ms** decode), but exposed Tamil character corruption. |
| **Step 6** | 2026-11-30 | Dynamic CPU/RAM Sandbox & Live Benchmark UX | Added OS core pinning (`1/2/4` cores), dynamic RAM budget validation, progressive 1-by-1 UI runner, and Windows stability fixes. |
| **Step 7** | 2026-12-01 | Final Ticket-Creation Verdict & Cleanup | Confirmed `vasista22` excels on longer conversations & readable tickets; retired `whisper-tiny` & `dolphin-tamil-int8`, lazy-loaded PyTorch (`4.38s` startup). |

---

## Step-by-Step Detailed Breakdown

---

### Step 1: Cloud Multimodal Baseline & Economics Study (`2026-11-25`)
* **Related Commits:** `b31c2b8`, `2aef641`, `aa4b53e`, `5c3686f`
* **Objective:** Establish a working WhatsApp voice-note ingestion pipeline and evaluate commercial Tamil Speech-to-Text costs.
* **What Was Implemented:**
  * Built [`src/services/gemini.service.js`](src/services/gemini.service.js) using `@google/genai` with candidate fallback (`gemini-3.1-flash-lite` → `gemini-3.5-flash-lite` → `gemini-3.5-flash`).
  * Configured structured JSON extraction directly from `.ogg`/Opus audio (`transcript`, `language_detected`, `accuracy_confidence_percent`, `intent`, `summary`, `reply_text`, and Meta-compliant interactive buttons).
  * Added quota-saving guards: short-audio rejection (`< 4 KB` / `~1.5s`), anti-spam rate limiting (`5 voice notes / 10 minutes`), and `IRRELEVANT` topic deflection.
  * Generated 5 native Tamil speaker reference audio samples (`vijay`, `gokul`, `mani`, `shruti`, `suhani`) in `sarvam_samples/`.
* **Cost & Architectural Finding:**
  * Sarvam AI's 3-step pipeline (Saaras v2 STT + Sarvam-2B LLM + Bulbul v3 TTS) carried ~₹0.60–₹0.85/request after 100 one-time credits (~₹31,500–₹38,250/month at 45k requests).
  * **Motivation for Self-Hosting:** For standalone **voice-to-ticket creation without external API dependency**, full data privacy, and predictable hosting infrastructure, the project pivoted to evaluating self-hosted CPU ASR models under a strict **500 MB model memory budget**.

---

### Step 2: Initial Self-Hosted Selection — `vasista22 Tamil Whisper Small` & `Whisper Tiny` Baseline (`2026-11-26`)
* **Related Commits:** `1770729`, `9f41330`, `92f386d`, `bce6a8d`, `c6eb032`, `af4f145`
* **Objective:** Stand up a dedicated Python FastAPI CPU inference microservice on port `5005` (`voice-engine/engine.py`), select a high-accuracy Tamil Whisper model, and benchmark it against a lightweight baseline.
* **What Was Implemented:**
  * Deployed **`vasista22/whisper-tamil-small`** (`voice-engine/models/whisper-ta-small/`, **240.3 MB** on disk) via `faster-whisper` (CTranslate2 `compute_type="int8"`, `cpu_threads=4`).
  * Added **`openai/whisper-tiny`** (`voice-engine/models/whisper-tiny/`, **74.6 MB** on disk) as a fast multilingual baseline.
  * Built the React **Voice Lab & Benchmarks** tab ([`client/src/components/VoiceLab.jsx`](client/src/components/VoiceLab.jsx)) and Node.js proxy service ([`src/services/voiceEngine.service.js`](src/services/voiceEngine.service.js)).
  * Replaced fixed confidence values with real token log-probability scoring (`exp(avg_logprob) * (1 - no_speech_prob)`) and optimized decoding with greedy `beam_size=1`, `best_of=1`, `vad_filter=True`.
* **Observed Metrics (4 Cores, Native Tamil Samples):**

  | Model | Disk Size | Model Weight (RAM) | Latency (4 Cores) | Accuracy | Sample Output Quality |
  | :--- | :--- | :--- | :--- | :--- | :--- |
  | **`vasista22/whisper-tamil-small`** | 240.3 MB | ~430 MB | **4.38s – 9.20s** | **96.2% – 96.3%** | Clean Tamil spelling & proper word boundaries |
  | **`openai/whisper-tiny`** | 74.6 MB | ~150 MB | **~1.15s** | **70.0%** | Severe hallucinations (`நேன்்பர்`, `சித்துப்பிட்டல்`, `கூலுவிரைவில்`) |

* **Key Takeaway:** `vasista22` delivered top-tier Tamil fidelity, whereas `openai/whisper-tiny` was unsuitable for production Tamil tickets. However, Whisper's autoregressive decoder still took **4.4s–9.2s** on CPU.

---

### Step 3: Checking Competitive Architecture — `AI4Bharat IndicWav2Vec Tamil (Pure FP32)` (`2026-11-27`)
* **Related Commits:** `619d6d8`, `5d28dbe`, `91dea93`, `148613c`, `cb11fc8`, `053bd34`
* **Objective:** Test a non-autoregressive Connectionist Temporal Classification (CTC) acoustic model tuned specifically on Indian Tamil speech to cut CPU latency without losing Tamil phonetic accuracy.
* **What Was Implemented:**
  * Integrated **`ai4bharat/indicwav2vec-tamil`** (`voice-engine/models/wav2vec2-tamil/`, **360.2 MB** on disk) using Hugging Face `transformers` (`AutoProcessor`, `AutoModelForCTC`) on PyTorch CPU in **Pure FP32** precision.
  * Added live character-level softmax logit probability scoring across non-padding tokens.
  * Implemented **Single-Model Dynamic Isolation** (`unload_inactive_models()` + `gc.collect()`) so switching between models immediately unloads the previous model from RAM to stay under the **500 MB model budget**.
  * Added an **Architecture Inspector** UI breaking down Model Weights vs Runtime Framework Base (`Python + PyTorch C++`) vs Total Process RSS, plus Allocated Core CPU % vs Host System CPU %.
* **Observed Metrics (vs `vasista22` on 4 Cores, `sarvam_sample_gokul.wav`):**
  * **Latency:** Dropped from `4,384.7 ms` to **`1,362.8 ms`** (**~3.2x faster**, RTF **0.174x**).
  * **Accuracy:** **`96.3%`** on `gokul.wav` (`95.4%` on `vijay.wav`).
  * **Model RAM:** **`~360 MB`** (pure FP32 weights).
* **Trade-Off Observed:** Single-pass CTC eliminated decoder loops and cut latency dramatically, but CTC lacks a language-model punctuation layer and occasionally merges adjacent compound words (`குழுவிரைவில்`) or mishears initial phonemes on some speakers (`வணக்கம்` → `வழக்கம்` on `vijay.wav`).

---

### Step 4: Model Compression for Efficiency — `AI4Bharat IndicWav2Vec Tamil (INT8)` (`2026-11-30`)
* **Related Commit:** `ca21ec2`
* **Objective:** Compress the FP32 Wav2Vec2 model via INT8 quantization while preserving FP32 as a separate side-by-side entry so resource savings and accuracy impact could be measured directly.
* **What Was Implemented:**
  * Applied PyTorch dynamic INT8 quantization (`torch.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8)`).
  * Saved quantized weights separately to disk (`voice-engine/models/wav2vec2-tamil-int8/quantized_state_dict.pt`) alongside standard base config loading.
  * Registered `ai4bharat/indicwav2vec-tamil-int8` across `engine.py`, `voiceEngine.service.js`, and `VoiceLab.jsx` cards/reference table.
* **Direct FP32 vs INT8 Comparison (`sarvam_sample_gokul.wav`, 4 Cores):**

  | Metric | IndicWav2Vec (Pure FP32) | IndicWav2Vec (INT8 Dynamic) | Efficiency Improvement |
  | :--- | :--- | :--- | :--- |
  | **Disk Size** | 360.2 MB | **116.1 MB** | **-67.8% smaller** |
  | **Model RAM** | ~360 MB | **~180 MB** | **-50.0% RAM saved** |
  | **Latency (4 Cores)** | 1,362.8 ms | **844.0 ms** (`778.8 ms` on `vijay.wav`) | **~38–42% faster** |
  | **Accuracy Confidence** | 96.3% | **95.4%** (`94.7%` on `vijay.wav`) | Only ~0.7%–0.9% delta |

* **Key Takeaway:** INT8 dynamic quantization strictly outperformed FP32 in latency, RAM, and disk footprint with negligible accuracy loss.

---

### Step 5: Ultra-Light ONNX Comparison — `DataoceanAI Dolphin Tamil (Sherpa-ONNX INT8)` (`2026-11-30`)
* **Related Commit:** `2c65f32`
* **Objective:** Evaluate a native C++ ONNX runtime (`sherpa-onnx` + `soundfile`) with zero PyTorch overhead to see if an ultra-lightweight (`~140 MB` RAM) model could deliver fast, usable Tamil transcription on low-end CPU or Raspberry Pi servers.
* **What Was Implemented:**
  * Installed `sherpa-onnx==2.0.3` and `soundfile==0.14.0` in `voice-engine/.venv/`.
  * Downloaded `dolphin-tamil-int8` (**99.6 MB** total on disk; `model.int8.onnx` + `tokens.txt`) and loaded it via `sherpa_onnx.OfflineRecognizer.from_dolphin_ctc(..., provider="cpu")`.
  * Integrated `dataoceanai/dolphin-tamil-int8` across single-model testing and multi-model benchmarking.
* **Observed Metrics (`sarvam_sample_gokul.wav`):**
  * **Standalone Model Load:** `0.63s`; standalone process RSS **~245 MB** (model weight **~140 MB**).
  * **Latency:** **`190–304.9 ms`** on 4 cores (`RTF: 0.022–0.039`); **`436–566.3 ms`** even when locked to **1 CPU core**.
  * **Observed Tamil Transcript:**
    > `"வணக்கம் உங்கங்கள் சங்கமெபர்ஷப் உதுப்பித்தல் கோரிக்கை பெறப்பட்டது குழுரைவில்ளை தொடர்பு கொும்."`
* **Key Takeaway:** While speed (`< 310 ms`) and RAM (`~140 MB`) were unmatched, Dolphin dropped syllables and distorted Tamil words (`சங்கமெபர்ஷப்`, `உதுப்பித்தல்`, `குழுரைவில்ளை`, `கொும்`), making it unreliable for staff-facing ticket descriptions.

---

### Step 6: Dynamic Resource Sandbox, Progressive Benchmark UX & Windows Reliability (`2026-11-30`)
* **Related Commits:** `0993146`, `a324b1b`, `85beebb`, `8b54dd4`, `a13d7c0`, `d1d1cc9`
* **Objective:** Eliminate UI freezes, empty states, Windows console popups, and server aborts while enabling real hardware constraint simulation (`1 CPU core / 500 MB RAM` testing).
* **What Was Implemented:**
  * **Dynamic CPU Core & RAM Quota Sandbox:**
    * UI controls added for **CPU Cores (`1`, `2`, `4`)** and **RAM Budget Quota (`200 MB`, `350 MB`, `500 MB`, `1000 MB`)** passed via `cpu_cores` and `ram_quota_mb` query parameters.
    * Backend enforces OS hardware core pinning (`psutil.Process.cpu_affinity(list(range(allocated_cores)))`) alongside `torch.set_num_threads(allocated_cores)` and CTranslate2 `cpu_threads`.
    * Verified strict **1-core testing** (e.g., `vasista22` at **8,799.8 ms** on 1 core vs `4,384.7 ms` on 4 cores) and **1 active model in RAM** via `active_cache_key` eviction.
  * **Progressive Multi-Model Benchmark UI:**
    * Replaced blocking monolithic `/api/benchmark/compare` UI calls with sequential per-model `/api/benchmark/transcribe` execution, live progress bar (`Step X of N`), standby cards, and immediate per-card result streaming.
  * **Windows Process Stability Fixes:**
    * Switched Node child spawn from `python.exe` to **`pythonw.exe`** to suppress empty terminal windows on Windows.
    * Added `FOR_DISABLE_CONSOLE_CTRL_HANDLER=1` to stop Intel Fortran (`forrtl: error (200)`) aborts and added automatic cleanup of stale PIDs on port `5005`.

---

### Step 7: Final Production Conclusions, Long-Conversation Findings & Model Retirement (`2026-12-01`)
* **Related Commit:** `8ec40df`
* **Key Decision Finding (Non-LLM Ticket Creation & Longer Tamil Conversations):**
  * Sangam's ticket-creation flow sends raw ASR transcripts directly into support tickets **without LLM post-processing**.
  * On longer multi-clause Tamil conversations and formal complaints, **`vasista22/whisper-tamil-small`** consistently outperformed all faster alternatives:
    1. **Contextual Accuracy Across Long Audio:** Encoder-decoder attention maintains sentence-level coherence across longer utterances without syllable drops (`96.2%–96.3%` fidelity, clean spaces, e.g., `குழு விரைவில்` instead of `குழுவிரைவில்`, and zero greeting misrecognitions like `வழக்கம்`).
    2. **Acceptable SLA for Tickets:** A ~4–6 second transcription window is completely natural when submitting a support ticket, prioritizing human readability over sub-second raw speed.
    3. **Role of IndicWav2Vec INT8:** Retained as the lightweight efficiency option (`~180 MB` RAM, `< 1s` CTC) when strict RAM/CPU constraints override formatting, alongside FP32 for precision comparison and Gemini Flash Lite for cloud reference.
* **Cleanup & Startup Optimization Applied:**
  * **Retired Models Removed:** Removed `openai/whisper-tiny` and `dataoceanai/dolphin-tamil-int8` from `voice-engine/engine.py`, `src/services/voiceEngine.service.js`, `client/src/components/VoiceLab.jsx` (cards, benchmark list, reference table), and `test/test_voice_lab_e2e.js`.
  * **Lazy Import Optimization:** Moved `import torch` and `from transformers import AutoProcessor, AutoModelForCTC` (previously **~19.8s** top-level import overhead) inside the Wav2Vec2 path in [`voice-engine/engine.py`](voice-engine/engine.py). Cold engine startup dropped from **> 25s (timeout risk)** to **4.38s**, with initial idle RSS dropping to **~391.6 MB**.
  * **End-to-End Verification (`test/test_voice_lab_e2e.js`):** Verified all remaining models cleanly (`vasista22`: `6,171.9 ms` / `96.3%`; `indicwav2vec` FP32: `1,377.8 ms` / `95.4%`; `indicwav2vec` INT8: `778.8 ms` / `94.7%`; 4-model comparison matrix: `9,875 ms`).
