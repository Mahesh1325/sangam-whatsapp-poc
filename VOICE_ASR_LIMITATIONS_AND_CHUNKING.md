# Tamil Voice ASR Model Limitations & Audio Chunking Architecture

This document explains the technical limits of the deployed Tamil speech-to-text model (`vasista22/whisper-tamil-small` via `VOICE_ENGINE_URL`) and the pause-aligned chunking flow used in `sangam-poc` to process long voice notes reliably.

---

## 1. Model Limitations (`vasista22/whisper-tamil-small`)

| Limitation | Details & Verified Measurements | Impact Without Chunking |
| :--- | :--- | :--- |
| **Hard Decoder Context Ceiling** | Whisper models have a fixed **448-token** decoder limit (`max_length = 448`) tied to a **30-second** audio window (`chunk_length = 30`). This limit is baked into the model weights during training and cannot be increased via config. | Any audio pass that overflows the decoder limit truncates or breaks down. |
| **~224-Token Single-Pass Output Cap** | Whisper reserves half of the 448 context (`448 / 2 = 224` tokens) for prompt/previous-window context (`old text`) and control/timestamp tags, capping new output per pass at **~224 tokens**. | Even on clips under 30s (with no prior text), decoding stops or degrades once output hits ~224 tokens. |
| **High Tamil Token Consumption (5–6× English)** | Whisper uses a byte-level BPE tokenizer trained primarily on English. Measuring directly with `tokenizer.json` on the 8.45s sample (*13 Tamil words*): **96 text tokens** (**99** with special tokens, ~11–12 tokens/sec). The equivalent 15-word English sentence takes **16 text tokens** (**19** total). Just `"வணக்கம்"` consumes **7 text tokens**. | **18–20+ seconds** of Tamil speech already fills the ~224-token budget, causing mid-word cutoffs (e.g., `"மெம்பர்ஷிப"`), stray prefixes (`"2 "`), or repetition loops. |
| **Non-Linear CPU Latency & 60s Timeout** | Tested directly on `http://stt.kaditinnovations.com/inference`: an **8.45s** WAV took **11.2s**, whereas a **24.9s** WAV took **108.6s** (~10× slower for 3× audio). | Clips >20–25s hit the `AbortSignal.timeout(60000)` limit in `voiceEngine.service.js` and fail. |
| **Tamil Speech-to-Text Only (No Translation)** | `vasista22/whisper-tamil-small` is fine-tuned strictly for **Tamil speech → Tamil text**. It does not translate Tamil audio into English. | Returned transcripts are always Tamil text unless passed to a separate translation model/LLM. |

---

## 2. Current Chunking Flow Diagram

To keep every ASR call well below the ~224-token cap (~100–140 tokens) and avoid cutting words mid-syllable, `src/utils/audioChunker.js` decodes incoming audio to 16 kHz mono PCM via `ffmpeg-static` and slices recordings longer than `VOICE_CHUNK_MAX_SECONDS` (`12s`) at the **quietest 50 ms pause** inside each `9s–12s` window.

```mermaid
flowchart TD
    A["Incoming Audio<br/>(WhatsApp .ogg/Opus or Voice Tester upload)"] --> B["Decode to 16kHz Mono 16-bit PCM<br/>(src/utils/audioChunker.js via ffmpeg-static)"]
    B --> C{"VOICE_MAX_DURATION_SECONDS > 0<br/>AND duration > max?"}
    C -- Yes --> D["Reject politely with duration warning<br/>(WhatsApp reply buttons)"]
    C -- No --> E{"Duration <= 12s?<br/>(VOICE_CHUNK_MAX_SECONDS)"}
    E -- Yes --> F["Wrap as 16kHz WAV<br/>Send single POST /inference"]
    E -- No --> G["Scan 50ms RMS energy windows<br/>between 9s and 12s from current offset"]
    G --> H["Cut at quietest pause (zero overlap)<br/>Wrap each slice with 44-byte WAV header"]
    H --> I["Send chunks sequentially<br/>POST /inference (60s timeout per chunk)"]
    I --> J["Join non-empty chunk transcripts<br/>in exact order with spaces"]
    F --> K["Clean Tamil Transcript"]
    J --> K
    K --> L["Create Support Ticket + Reply / Show in Voice Tester"]
```

---

## 3. Multi-User Chunk Isolation

When multiple WhatsApp users send voice notes at the same time, chunks **never mix** between users because no shared queue or global buffer is used:

```mermaid
sequenceDiagram
    participant UA as User A (+91...111)
    participant UB as User B (+91...222)
    participant Node as Node Server (Private per-request scope)
    participant ASR as Remote ASR (/inference)

    par User A Request
        UA->>Node: Voice note A (25s)
        Note over Node: Local vars: chunks=[A1,A2,A3], parts=[]
        Node->>ASR: POST A1 (9.5s WAV)
        ASR-->>Node: HTTP response for A1
        Node->>ASR: POST A2 (9.9s WAV)
        ASR-->>Node: HTTP response for A2
        Node->>ASR: POST A3 (5.5s WAV)
        ASR-->>Node: HTTP response for A3
        Node-->>UA: Join A parts -> Ticket for User A
    and User B Request
        UB->>Node: Voice note B (22s)
        Note over Node: Separate local vars: chunks=[B1,B2], parts=[]
        Node->>ASR: POST B1 (10.2s WAV)
        ASR-->>Node: HTTP response for B1
        Node->>ASR: POST B2 (11.8s WAV)
        ASR-->>Node: HTTP response for B2
        Node-->>UB: Join B parts -> Ticket for User B
    end
```

* Each webhook invocation runs in its own async closure with its own local `chunks` and `parts` arrays.
* Each `fetch()` call receives its response directly over its own HTTP connection, so User A's and User B's transcripts remain strictly isolated.

---

## 4. Configuration Reference (`.env`)

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `VOICE_CHUNK_MIN_SECONDS` | `9` | Earliest offset (in seconds) within each chunk window where a pause cut is searched. |
| `VOICE_CHUNK_MAX_SECONDS` | `12` | Maximum chunk duration (in seconds). Audio longer than this is split at quiet pauses. |
| `VOICE_MAX_DURATION_SECONDS` | `0` | Optional max voice-note duration for WhatsApp (`0` = unlimited; set to `30` or `60` to reject longer clips). |
| `MIN_AUDIO_BUFFER_BYTES` | `4000` | Rejects accidental tiny taps under ~4 KB before decoding/ASR. |
| `VOICE_RATE_LIMIT_ENABLED` | `false` | Enables per-phone rate limiting (`VOICE_RATE_LIMIT_MAX` per `VOICE_RATE_LIMIT_WINDOW_MINUTES`). |
