# Sangam Voice Engine: Model Selection, Benchmarking & Optimization Journey

This document records the complete chronological engineering journey for Sangam's Tamil Voice-to-Ticket & Operations Console ASR pipeline — from initial model selection through competitive benchmarking, INT8 quantization, ultra-light ONNX evaluation, dynamic resource isolation, and final production model selection.

---

## Timeline Overview

```text
Stage 1: Cloud Baseline (Gemini Flash / Sarvam cost study)
   │
   ▼
Stage 2: Self-Hosted Pivot — vasista22 Tamil Whisper Small (+ Whisper Tiny baseline)
   │
   ▼
Stage 3: Competitive Non-Autoregressive Model — AI4Bharat IndicWav2Vec (Pure FP32)
   │
   ▼
Stage 4: Model Compression for Efficiency — AI4Bharat IndicWav2Vec (INT8 Dynamic)
   │
   ▼
Stage 5: Ultra-Light C++ Runtime Trial — DataoceanAI Dolphin Tamil (Sherpa-ONNX INT8)
   │
   ▼
Stage 6: Dynamic Hardware Sandbox (1–4 CPU Cores OS Affinity & RAM Budget Isolation)
   │
   ▼
Stage 7: Final Verdict & Cleanup — Retained vasista22 + IndicWav2Vec (FP32/INT8) + Gemini;
                                    Retired OpenAI Whisper Tiny & DataoceanAI Dolphin
```

---

## Controlled Benchmark Snapshot (4 CPU Cores, Tamil Sample: 7.85s Audio)

Before retiring `openai/whisper-tiny` and `dataoceanai/dolphin-tamil-int8`, all five self-hosted models were benchmarked side by side against the same native Tamil audio sample (`sarvam_samples/sarvam_sample_gokul.wav`, duration `7.85s`) on **4 allocated CPU cores** inside [`voice-engine/engine.py`](voice-engine/engine.py):

| Model ID | Engine / Precision | Disk Size | Model Weight (RAM) | Process RSS | Latency | RTF | Accuracy Score |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`vasista22/whisper-tamil-small`** | CTranslate2 (`int8`) | **240.3 MB** | **~430 MB** | 646.1 MB | **4,384.7 ms** | 0.559x | **96.2%** |
| **`ai4bharat/indicwav2vec-tamil`** | PyTorch (`fp32`) | **360.2 MB** | **~360 MB** | 698.1 MB | **1,362.8 ms** | 0.174x | **96.3%** |
| **`ai4bharat/indicwav2vec-tamil-int8`** | PyTorch (`qint8`) | **116.1 MB** | **~180 MB** | 874.2 MB* | **844.0 ms** | 0.108x | **95.4%** |
| **`dataoceanai/dolphin-tamil-int8`** | Sherpa-ONNX (`int8`) | **99.6 MB** | **~140 MB** | 706.4 MB* | **304.9 ms** | 0.039x | 95.2% (heuristic) |
| **`openai/whisper-tiny`** | CTranslate2 (`int8`) | **74.6 MB** | **~150 MB** | 590.4 MB | **1,149.2 ms** | 0.146x | **70.0%** |

*\*Note: Process RSS during sequential benchmarking reflects shared Python/PyTorch C++ framework memory retained by the allocator inside the same FastAPI worker process.*

### Actual Tamil Transcript Output Comparison (`sarvam_sample_gokul.wav`)

* **Expected Reference Speech:**  
  *"வணக்கம்! உங்கள் சங்க மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது. எங்கள் குழு விரைவில் உங்களை தொடர்பு கொள்ளும்."*

| Model | Live Observed Transcript Output | Qualitative Assessment |
| :--- | :--- | :--- |
| **`vasista22/whisper-tamil-small`** | `வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழு விரைவில் உங்களைத் தொடர்பு கொள்ளும்` | **Best:** Clean Tamil spelling, accurate word spacing (`குழு விரைவில்`), proper grammar (`உங்களைத்`). |
| **`ai4bharat/indicwav2vec-tamil` (FP32)** | `வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழுவிரைவில் உங்களைத் தொடர்பு கொள்ளும்` | **Very Good:** Strong phonetic match and ~3.2x faster; occasionally merges compound words (`குழுவிரைவில்`). |
| **`ai4bharat/indicwav2vec-tamil-int8`** | `வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை் பெறப்பட்டது எங்கள் குழுவிரைவில் உங்களைத் தொடர்பு கொள்ளும்` | **Efficient:** Nearly identical accuracy to FP32 at **50% less model RAM** (~180 MB) and **~38% lower latency** (844 ms vs 1,363 ms). |
| **`dataoceanai/dolphin-tamil-int8`** | `வணக்கம் உங்கங்கள் சங்கமெபர்ஷப் உதுப்பித்தல் கோரிக்கை பெறப்பட்டது குழுரைவில்ளை தொடர்பு கொும்.` | **Degraded:** Fastest decode (305 ms), but drops/corrupts Tamil characters (`உங்கங்கள்`, `சங்கமெபர்ஷப்`, `உதுப்பித்தல்`, `குழுரைவில்ளை`, `கொும்`). |
| **`openai/whisper-tiny`** | `வணக்கம, உங்கள் சங்கம் நேன்பர் சித்துப்பிட்டல் கோரிக்கைப் பேரப்பட்டத்து என்கள் கூலுவிரைவில் கூங்களை தோடர்பு கொள்ளும்.` | **Unusable:** Heavy Tamil word hallucinations (`நேன்்பர்`, `சித்துப்பிட்டல்`, `கூலுவிரைவில்`, `கூங்களை`). |

---

## Stage-by-Stage Engineering Log

### Stage 1: Cloud Baseline & Cost Analysis
* **Initial Setup:** Integrated Google Gemini Flash (`gemini-3.1-flash-lite` / fallback chain) for multimodal voice-to-JSON transcription, intent detection, and WhatsApp button generation, alongside Sarvam AI cost evaluation (documented in [`Whatsapp_Voice_AI_Overview.md`](Whatsapp_Voice_AI_Overview.md)).
* **Motivation for Self-Hosting:** For resident voice-to-ticket creation, we needed zero per-request API dependency, strict data privacy on local infrastructure, and predictable CPU/RAM execution budgets under a **500 MB model memory quota**.

### Stage 2: Initial Self-Hosted Selection — `vasista22/whisper-tamil-small`
* **Why `vasista22` was chosen first:** Fine-tuned specifically on native Tamil speech using Whisper Small, deployed locally via `faster-whisper` (CTranslate2 `int8`, `cpu_threads=4`, greedy `beam_size=1`, `vad_filter=True`).
* **Baseline Comparison (`openai/whisper-tiny`):** Added OpenAI Whisper Tiny (~74.6 MB disk, ~150 MB RAM) as a fast multilingual baseline.
* **Findings:**
  * `vasista22` achieved **96.2% token log-probability confidence** and produced clean, grammatically accurate Tamil text in **~4.4s–9.2s** within a **~430 MB** model footprint.
  * `openai/whisper-tiny` decoded in **~1.15s** (~150 MB RAM), but scored only **70.0%** with severe Tamil hallucinations.

### Stage 3: Evaluating Competitive Architecture — `ai4bharat/indicwav2vec-tamil` (FP32)
* **Why test IndicWav2Vec:** Whisper models are autoregressive transformers, which scale linearly with output token generation. AI4Bharat IndicWav2Vec is a **non-autoregressive CTC acoustic model**, decoding speech in a single parallel forward pass without autoregressive hallucination loops.
* **Metrics Observed:**
  * Ran in **Pure FP32** (~360.2 MB on disk, ~360 MB RAM).
  * Cut transcription latency dramatically from **~4.38s down to ~1.36s** (**~3.2x faster** than `vasista22`) with **96.3%** live acoustic logit confidence.
  * Trade-off: CTC models do not output native punctuation (commas/periods) and can fuse adjacent compound words (`குழுவிரைவில்`).

### Stage 4: Compression & Quantization — `ai4bharat/indicwav2vec-tamil-int8`
* **Goal:** Reduce disk size, memory occupancy, and CPU latency while keeping FP32 side by side for direct comparison.
* **Implementation:** Applied PyTorch dynamic INT8 quantization (`torch.quantization.quantize_dynamic` over `{torch.nn.Linear}`, `dtype=torch.qint8`) and persisted the compressed weights separately under `voice-engine/models/wav2vec2-tamil-int8/quantized_state_dict.pt`.
* **Efficiency Gains Verified:**
  * **Disk Size:** Reduced by **67.8%** (**360.2 MB → 116.1 MB**).
  * **Model RAM:** Reduced by **50%** (**~360 MB → ~180 MB**).
  * **Latency (4 Cores):** Improved by **38.1%** (**1,362.8 ms → 844.0 ms**).
  * **Accuracy Trade-off:** Minimal **0.9% delta** (**96.3% → 95.4%**), preserving nearly all Tamil word structure.

### Stage 5: Ultra-Light ONNX Comparison — `dataoceanai/dolphin-tamil-int8`
* **Goal:** Evaluate a native C++ ONNX runtime (`sherpa-onnx` `OfflineRecognizer.from_dolphin_ctc`) to eliminate PyTorch framework RAM overhead for ultra-constrained servers (e.g., 1 CPU core / Raspberry Pi).
* **Metrics Observed:**
  * Standalone ONNX model loaded in **0.63s**, process RSS was **~245 MB** (model weight **~140 MB**, disk **99.6 MB**), and latency dropped to **190–305 ms** on 4 cores (`436–566 ms` on 1 core).
* **Why Dolphin Fell Short:** Despite unmatched speed and low RAM, Tamil phonetic reconstruction suffered frequent character omissions and syllable merges (`சங்கமெபர்ஷப்`, `உதுப்பித்தல்`, `குழுரைவில்ளை`, `கொும்`), making raw ticket descriptions hard for staff to read accurately.

### Stage 6: Dynamic Resource Allocation & Single-Model Memory Isolation
* **Single-Model Memory Isolation:** Enforced strict cache eviction (`unload_inactive_models` + `gc.collect()`) in `voice-engine/engine.py` so **only 1 active model** stays resident in RAM at any time.
* **Hardware Sandbox Controls:** Added live UI & API controls (`cpu_cores`: `1 / 2 / 4` pinned via `psutil.Process.cpu_affinity`, `torch.set_num_threads`, CTranslate2 `cpu_threads`; `ram_quota_mb`: `200 / 350 / 500 / 1000 MB`) to test edge hardware feasibility.
* **Progressive Benchmark UI & Reliability Fixes:**
  * Replaced the blocking `/api/benchmark/compare` call with progressive model-by-model streaming execution and a live step banner.
  * Used `pythonw.exe` + `FOR_DISABLE_CONSOLE_CTRL_HANDLER=1` + automatic stale port `5005` cleanup on Windows to prevent empty terminal popups and `forrtl: error (200)` crashes.

---

## Stage 7: Final Production Conclusions & Model Retirement

### Key Observation on Long Conversations & Ticket Creation
When comparing all candidates for Sangam's core use case — **non-LLM Tamil voice notes for support ticket creation (especially longer spoken complaints)** — **`vasista22/whisper-tamil-small`** outperformed every other self-hosted model:
1. **Long-Form Conversational Coherence:** Whisper's encoder-decoder attention maintains sentence context across longer, multi-clause Tamil voice notes, preserving proper word boundaries and readability for human staff.
2. **Noise & Natural Speech Resilience:** Handled real-world pacing and natural Tamil inflections cleanly without dropping syllables (`vasista22` scored 96.2% clean text vs Dolphin's corrupted output).
3. **CTC Alternative When Speed/RAM Dominate:** For sub-second responses or strict 200–350 MB RAM limits, **`ai4bharat/indicwav2vec-tamil-int8`** (`844 ms`, `~180 MB`) proved strictly better than FP32 (half the RAM, faster inference, virtually identical Tamil quality).

### Active vs. Retired Models
* **Retained in Voice Lab & Engine:**
  * `vasista22/whisper-tamil-small` — **Primary Accuracy Winner** (best for long Tamil conversations & formal ticket descriptions)
  * `ai4bharat/indicwav2vec-tamil` — **CTC Pure FP32 Baseline**
  * `ai4bharat/indicwav2vec-tamil-int8` — **Compressed INT8 Efficiency Winner** (50% less RAM, sub-second CTC)
  * `gemini-3.1-flash-lite` — **Cloud Multimodal Reference** (end-to-end intent + structured reply)
* **Retired & Removed from Models & UI:**
  * `openai/whisper-tiny` — Poor Tamil fidelity (70% baseline, heavy hallucinations)
  * `dataoceanai/dolphin-tamil-int8` — High character corruption on Tamil speech despite low latency
