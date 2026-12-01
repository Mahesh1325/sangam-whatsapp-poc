# Phase 6: Dynamic CPU/RAM Allocation Sandbox, Progressive UI & Windows Stability

* **Date:** `2026-11-30`
* **Commits:** `0993146`, `a324b1b`, `85beebb`, `8b54dd4`, `a13d7c0`, `d1d1cc9`
* **Navigation:** [← Previous: Phase 5](phase-5-dolphin-onnx-trial.md) | [Index](../../Voice_Engine_Model_Evolution.md) | [Next: Phase 7 →](phase-7-final-verdict-and-cleanup.md)

---

## 1. Objective

Solve three usability and operational problems exposed during live benchmarking:
1. Eliminate the "empty / frozen" multi-model comparison experience (`15–20s` silent blocking request).
2. Enable real-time dynamic CPU core pinning (`1 / 2 / 4` cores) and RAM quota checking (`200–1000 MB`).
3. Fix Windows spawn issues (empty black CMD window popups and `forrtl: error (200)` crashes) and enforce strict `1 Active Model` cache isolation.

---

## 2. Detailed Key Implementations

### A. Progressive Streaming Comparison UI ([`client/src/components/VoiceLab.jsx`](../../client/src/components/VoiceLab.jsx))
* Replaced the monolithic blocking `POST /api/benchmark/compare` call with sequential per-model execution (`POST /api/benchmark/transcribe?model_id=...`).
* Made all model cards permanently visible in Tab 2 across explicit UI states: **Standby**, **Active (`Running Live Inference...` spinner + border highlight)**, **Queued**, **Completed**, and **Error**.
* Added a **Live Benchmark Progress Banner** showing animated gradient fill, active model step counter (`Step X of N`), completed/queued counts, and estimated wait time.
* Removed redundant duplicate RAM text labels and budget tags per user UI feedback (`~430 MB` clean display + `Process Total: ... RSS`).

### B. Dynamic Hardware Sandbox: CPU Core Affinity & RAM Quota
* **UI Controls ([`VoiceLab.jsx`](../../client/src/components/VoiceLab.jsx)):** Added selectable hardware toggles above both test runners:
  * **CPU Cores Allocation:** `1 Core (Eco / Edge / Pi)` | `2 Cores (Balanced)` | `4 Cores (Performance)`
  * **RAM Budget Quota:** `200 MB` | `350 MB` | `500 MB` | `1000 MB`
* **API Forwarding ([`src/routes/benchmark.routes.js`](../../src/routes/benchmark.routes.js) & [`src/services/voiceEngine.service.js`](../../src/services/voiceEngine.service.js)):** Forwarded `cpu_cores` and `ram_quota_mb` end-to-end from UI query strings to FastAPI `/transcribe`.
* **OS Core Affinity & Thread Locking ([`voice-engine/engine.py`](../../voice-engine/engine.py)):**
  * Pinned the Python process strictly to the requested OS logical cores using `proc.cpu_affinity(list(range(allocated_cores)))`.
  * Applied matching compute thread caps to CTranslate2 (`WhisperModel(..., cpu_threads=allocated_cores)`) and PyTorch (`torch.set_num_threads(allocated_cores)`).
* **Strict 1-Model Cache Exclusivity:**
  * Replaced multi-key family checks with a single `active_cache_key` check (`loaded_models.clear()` + `gc.collect()`) because changing CPU core counts (`_1t`, `_4t`) previously accumulated multiple thread variants in `loaded_models` (`4 Active` bug). Guaranteed **strictly 1 Active Model in RAM**.

### C. Windows Runtime Hardening ([`src/services/voiceEngine.service.js`](../../src/services/voiceEngine.service.js))
* **Silent Background Spawn:** Switched from `python.exe` to `pythonw.exe` inside `.venv\Scripts\` so Windows allocates no empty console window during tests while still writing `stdout`/`stderr` to `voice-engine/engine.log`.
* **Intel Fortran Close-Event Protection:** Set `FOR_DISABLE_CONSOLE_CTRL_HANDLER: '1'` and `KMP_DUPLICATE_LIB_OK: 'TRUE'` in child environment variables to eliminate fatal `forrtl: error (200): program aborting due to window-CLOSE event` aborts.
* **Auto Port-Conflict Clearance:** Added a pre-spawn `netstat -ano` scan in `startEngine()` to `taskkill` stale lingering listeners holding port `5005`.

---

## 3. Observed Hardware Constraint Verification

Testing `vasista22/whisper-tamil-small` vs `dolphin-tamil-int8` under 1 CPU Core & tight RAM quotas:
* **Dolphin (1 Core, 500 MB Quota):** `436–566.3 ms`, `140 MB` model weight (`PASSED 500 MB quota`).
* **Vasista22 Whisper Small (1 Core, 200 MB Quota):** `8,799.8 ms` (`74.9%` of 1 core), `430 MB` model weight (properly surfaced against 200 MB quota constraint).
* **Model Isolation Verified:** Switching `dolphin` → `vasista22` strictly reported `modelsInMemoryCount: 1` (`activeModels: ['vasista22/whisper-tamil-small']`).
