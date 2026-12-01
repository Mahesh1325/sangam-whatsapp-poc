# Sangam Voice Engine: Model Evolution & Implementation Index

This documentation chronicles the full development, benchmarking, compression, resource-isolation engineering, and final model selection of Sangam's Tamil Voice-to-Ticket ASR architecture — organized chronologically with **one dedicated page per phase**.

---

## Navigation: 7 Phase Pages

| Phase | Date | Title & Dedicated Page | Key Commits | Outcome |
| :--- | :--- | :--- | :--- | :--- |
| **Phase 1** | 2026-11-25 | **[Cloud Multimodal Baseline & Economics Study](docs/voice-engine/phase-1-cloud-baseline.md)** | `b31c2b8`, `2aef641`, `aa4b53e`, `5c3686f` | Built Gemini Flash Pipeline 1 & cost guards; analyzed Sarvam pricing; defined `<500 MB` offline goal. |
| **Phase 2** | 2026-11-26 | **[Self-Hosted Pivot: vasista22 & Whisper Tiny](docs/voice-engine/phase-2-vasista22-whisper-baseline.md)** | `1770729`, `9f41330`, `92f386d`, `af4f145` | Launched FastAPI (`5005`) + Voice Lab UI; `vasista22` scored **96.2%–96.3%** vs `whisper-tiny` (**70.0%**). |
| **Phase 3** | 2026-11-27 | **[Competitive CTC Model: IndicWav2Vec FP32](docs/voice-engine/phase-3-indicwav2vec-fp32.md)** | `619d6d8`, `5d28dbe`, `91dea93`, `cb11fc8` | Added PyTorch CTC FP32 (`~360 MB` RAM); cut latency **~3.2x** (`4.38s → 1.36s`) + RSS Inspector. |
| **Phase 4** | 2026-11-30 | **[INT8 Quantization: IndicWav2Vec INT8](docs/voice-engine/phase-4-indicwav2vec-int8.md)** | `ca21ec2` | Compressed FP32 to INT8 (`torch.qint8`): **-67.8% disk**, **-50% model RAM** (`~180 MB`), **844 ms**. |
| **Phase 5** | 2026-11-30 | **[Ultra-Light ONNX Trial: DataoceanAI Dolphin](docs/voice-engine/phase-5-dolphin-onnx-trial.md)** | `2c65f32` | Tested C++ `sherpa-onnx` (`~140 MB` RAM, `190–305 ms`), exposing Tamil word corruption. |
| **Phase 6** | 2026-11-30 | **[Dynamic CPU/RAM Sandbox & Live Benchmark UX](docs/voice-engine/phase-6-dynamic-resource-sandbox.md)** | `0993146`, `a324b1b`, `85beebb`, `8b54dd4`, `a13d7c0` | Added `1/2/4` OS CPU pinning, RAM quota check, progressive cards, `pythonw`, and `forrtl` fix. |
| **Phase 7** | 2026-12-01 | **[Final Verdict, Model Cleanup & Lazy Loading](docs/voice-engine/phase-7-final-verdict-and-cleanup.md)** | `8ec40df`, `a6f41f5` | Confirmed `vasista22` best on long Tamil speech; removed Tiny/Dolphin; lazy-loaded PyTorch (**4.38s** start). |

---

## Quick Master Comparison (4 Cores, `sarvam_sample_gokul.wav` [7.85s])

| Model ID | Status | Disk Size | Model RAM | Latency | RTF | Accuracy |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **`vasista22/whisper-tamil-small`** | **Active (Primary)** | 240.3 MB | ~430 MB | 4,384.7 ms | 0.559x | **96.2%** |
| **`ai4bharat/indicwav2vec-tamil`** | **Active (FP32 Baseline)** | 360.2 MB | ~360 MB | 1,362.8 ms | 0.174x | **96.3%** |
| **`ai4bharat/indicwav2vec-tamil-int8`** | **Active (INT8 Efficiency)** | 116.1 MB | **~180 MB** | **844.0 ms** | 0.108x | **95.4%** |
| **`dataoceanai/dolphin-tamil-int8`** | *Retired in Phase 7* | 99.6 MB | ~140 MB | 304.9 ms | 0.039x | Corrupted Tamil |
| **`openai/whisper-tiny`** | *Retired in Phase 7* | 74.6 MB | ~150 MB | 1,149.2 ms | 0.146x | **70.0%** |
