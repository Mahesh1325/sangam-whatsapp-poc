# Phase 1: Cloud Multimodal Baseline & Economics Study

* **Date:** `2026-11-25`
* **Commits:** `b31c2b8`, `883d61b`, `2aef641`, `aa4b53e`, `5c3686f`
* **Navigation:** [Index](../../Voice_Engine_Model_Evolution.md) | [Next: Phase 2 →](phase-2-vasista22-whisper-baseline.md)

---

## 1. Objective

Build an end-to-end WhatsApp voice-note processing baseline (Pipeline 1) capable of transcribing spoken Tamil/Tanglish/English audio into structured support actions, while analyzing external paid Speech-to-Text API costs against Sangam's budget.

---

## 2. Detailed Key Implementations

### A. Gemini Multimodal Voice Service ([`src/services/gemini.service.js`](../../src/services/gemini.service.js))
* Implemented `processVoiceNote(audioBuffer, mimeType, preferredModel)` using `@google/genai` (`GoogleGenAI`).
* Configured an ordered model fallback list (`MODEL_CANDIDATES`):
  1. `gemini-3.1-flash-lite`
  2. `gemini-3.5-flash-lite`
  3. `gemini-3.5-flash`
* Sanitized MIME types (`mimeType.split(';')[0].trim()`, e.g., converting `audio/ogg; codecs=opus` → `audio/ogg`) and encoded audio directly into base64 inline payloads for single-pass audio-to-JSON output:
  * `transcript`
  * `language_detected` (`Tamil`, `Tanglish`, or `English`)
  * `accuracy_confidence_percent`
  * `intent` (`INFO_MEMBERSHIP`, `INFO_EVENTS`, `INFO_OFFICE`, `UPDATE_DETAILS`, `RAISE_TICKET`, `CHECK_TICKETS`, `GENERAL_GREETING`, `IRRELEVANT`)
  * `summary`, `reply_text`, and `buttons`

### B. Quota-Saving Guards & Chatbot Controls ([`src/services/chatbot.service.js`](../../src/services/chatbot.service.js))
* **Short Audio Filter:** `MIN_AUDIO_BUFFER_BYTES = 4000` (~1.5s Opus audio threshold) intercepts accidental mic taps locally before making any Gemini API request.
* **Per-User Anti-Spam Rate Limiter:** `checkVoiceRateLimit(phone)` restricts residents to `MAX_VOICE_NOTES_PER_WINDOW = 5` requests inside `RATE_LIMIT_WINDOW_MS = 10 * 60 * 1000` (10 minutes) using `voiceRateLimits` Map tracking.
* **Irrelevant Query Deflection & Button Compliance:** Switched bot replies to polite, concise English and enforced Meta Cloud API interactive limits (maximum 3 reply buttons, maximum 20 characters per button title).

### C. WhatsApp Media Fetcher & Sample Generation
* Updated `src/services/whatsapp.service.js` to download incoming voice `.ogg` binaries using Meta Graph API media IDs.
* Created native Tamil speech test corpus in `sarvam_samples/` (`sarvam_sample_vijay.wav`, `sarvam_sample_gokul.wav`, `sarvam_sample_mani.wav`, `sarvam_sample_shruti.wav`, `sarvam_sample_suhani.wav`) via [`test/test-voices.js`](../../test/test-voices.js).

---

## 3. Cloud Cost Comparison Findings ([`Whatsapp_Voice_AI_Overview.md`](../../Whatsapp_Voice_AI_Overview.md))

| Platform / Architecture | Free Allocation | Paid Rate / Notes | Cost @ 45,000 Notes / Month |
| :--- | :--- | :--- | :--- |
| **Google Gemini Flash (Single Pass)** | 1,500 req/day (~45,000/mo free tier, 15 RPM) | ~₹0.01/note post-free-tier | **₹0.00** (Free tier) |
| **Sarvam AI (Saaras v2 STT + Sarvam-2B + Bulbul v3 TTS)** | 100 one-time credits (₹100 total; ~120–140 notes lifetime) | ~₹0.60–₹0.85/interaction | **₹31,500 – ₹38,250 INR** |

---

## 4. Why We Pivoted to Phase 2 (Self-Hosted CPU ASR)

Although Gemini handled WhatsApp conversations well on the free tier, three engineering requirements for **standalone voice-to-ticket creation** drove a pivot to self-hosted CPU models:
1. **Zero External API Dependency:** Ticket transcription needed to work reliably offline/on-premise without network latency or rate-limit ceilings (`15 RPM`).
2. **Data Privacy:** Community complaint recordings stay entirely inside Sangam's host server.
3. **No-LLM Direct Ticket Pipeline:** When raising tickets without running an LLM, raw ASR transcript readability and Tamil word accuracy become the top priority within a strict **500 MB model memory budget**.
