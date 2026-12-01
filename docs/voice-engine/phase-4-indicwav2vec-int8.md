# Phase 4: Model Compression for Efficiency — `AI4Bharat IndicWav2Vec (INT8 Dynamic)`

* **Date:** `2026-11-30`
* **Commit:** `ca21ec2`
* **Navigation:** [← Previous: Phase 3](phase-3-indicwav2vec-fp32.md) | [Index](../../Voice_Engine_Model_Evolution.md) | [Next: Phase 5 →](phase-5-dolphin-onnx-trial.md)

---

## 1. Objective

Compress `AI4Bharat IndicWav2Vec Tamil` from 32-bit floating point (`FP32`) to 8-bit integer (`INT8`) as a **separate stored model artifact**, enabling direct A/B benchmarking against FP32 for disk savings, RAM reduction, CPU speedups, and accuracy preservation.

---

## 2. Detailed Key Implementations

### A. Offline INT8 Quantization & Separate Persistence
* Applied PyTorch dynamic quantization over Transformer Linear projections (`torch.nn.Linear`, `dtype=torch.qint8`):
  ```python
  model = AutoModelForCTC.from_pretrained(WAV2VEC_DIR)
  model = torch.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8)
  ```
* **Resolved Serialization Error:** Direct `torch.save(model)` failed with `RuntimeError: Serialization of parametrized modules is only supported through state_dict()`. Resolved cleanly by saving quantized weights via `state_dict()` into a separate model folder:
  * **Artifact Path:** `voice-engine/models/wav2vec2-tamil-int8/quantized_state_dict.pt` (**116.1 MB** total directory size).

### B. Separate Dual-Precision Loader in Engine ([`voice-engine/engine.py`](../../voice-engine/engine.py))
* Kept both model IDs independent in `/models` and `/transcribe`:
  * `ai4bharat/indicwav2vec-tamil` → Pure FP32 (`~360 MB` RAM)
  * `ai4bharat/indicwav2vec-tamil-int8` → Reconstructs quantized Linear module structure and loads `quantized_state_dict.pt` (`~180 MB` RAM).
* Preserved family separation inside memory management so FP32 and INT8 never overwrite or mix caches.

### C. Node Service & Side-by-Side UI Cards ([`src/services/voiceEngine.service.js`](../../src/services/voiceEngine.service.js) & [`client/src/components/VoiceLab.jsx`](../../client/src/components/VoiceLab.jsx))
* Added `ai4bharat/indicwav2vec-tamil-int8` card (`⚡ 50% Less RAM`) alongside Pure FP32 in Single Model Testing, Multi-Model Comparison Matrix, and the Architectural Reference Table.

---

## 3. Direct FP32 vs INT8 Benchmark Comparison (4 CPU Cores)

| Benchmark Metric | AI4Bharat IndicWav2Vec (Pure FP32) | AI4Bharat IndicWav2Vec (INT8 Dynamic) | Net Gain |
| :--- | :--- | :--- | :--- |
| **Disk Footprint** | 360.2 MB | **116.1 MB** | **-67.8% storage** |
| **Model Weight (RAM)** | ~360 MB | **~180 MB** | **-50.0% RAM** |
| **Latency (`gokul.wav`, 7.85s)** | 1,362.8 ms (`0.174x` RTF) | **844.0 ms** (`0.108x` RTF) | **-38.1% latency (Sub-second!)** |
| **Latency (`vijay.wav`, 8.45s)** | 1,377.8 – 2,253.6 ms | **778.8 – 1,592.6 ms** | **Sub-second warm CTC** |
| **Accuracy Confidence (`gokul`)** | 96.3% | **95.4%** | **-0.9% minimal delta** |
| **Accuracy Confidence (`vijay`)** | 95.4% | **94.7%** | **-0.7% minimal delta** |

### Transcript Consistency Check (`gokul.wav`)
* **FP32:** `"வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை பெறப்பட்டது எங்கள் குழுவிரைவில் உங்களைத் தொடர்பு கொள்ளும்"`
* **INT8:** `"வணக்கம் உங்கள் சங்கம் மெம்பர்ஷிப் புதுப்பித்தல் கோரிக்கை் பெறப்பட்டது எங்கள் குழுவிரைவில் உங்களைத் தொடர்பு கொள்ளும்"`

---

## 4. Key Engineering Conclusion

INT8 quantization cut RAM usage in **half** (`~180 MB`) and achieved **sub-second CTC latency** (`~844 ms`), proving strictly superior to FP32 for deployment efficiency. However, even with `~180 MB` model weights, loading PyTorch itself consumed several hundred MB of base runtime RAM — motivating a test of a zero-PyTorch native C++ ONNX engine in Phase 5.
