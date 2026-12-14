const path = require('path');
const fs = require('fs');
const env = require('../config/env');
const audioChunker = require('../utils/audioChunker');

const SAMPLES_DIR = path.resolve(__dirname, '../../sarvam_samples');

class VoiceEngineService {
  /**
   * Resolve configured remote inference endpoint (strictly remote, never falls back to localhost).
   */
  getInferenceUrl() {
    const raw = (env.VOICE_ENGINE_URL || '').trim().replace(/\/+$/, '');
    if (!raw) {
      throw new Error('VOICE_ENGINE_URL is not configured in .env');
    }
    if (raw.endsWith('/inference') || raw.endsWith('/transcribe')) {
      return raw;
    }
    return `${raw}/inference`;
  }

  /**
   * Build authentication headers from env (HTTP Basic Auth when VOICE_ENGINE_USER is set, else X-API-Key).
   */
  getAuthHeaders() {
    if (env.VOICE_ENGINE_USER && env.VOICE_ENGINE_API_KEY) {
      const encoded = Buffer.from(`${env.VOICE_ENGINE_USER}:${env.VOICE_ENGINE_API_KEY}`).toString('base64');
      return { Authorization: `Basic ${encoded}` };
    }
    if (env.VOICE_ENGINE_API_KEY) {
      return { 'X-API-Key': env.VOICE_ENGINE_API_KEY };
    }
    return {};
  }

  /**
   * Check connectivity to the configured remote ASR server
   */
  async getStatus() {
    if (!env.VOICE_ENGINE_URL) {
      return {
        isRunning: false,
        isRemote: true,
        status: 'unconfigured',
        loaded_models: [],
        memory_mb: 0,
      };
    }

    const inferenceUrl = this.getInferenceUrl();
    const healthUrl = inferenceUrl.replace(/\/(inference|transcribe)$/, '/health');

    try {
      const res = await fetch(healthUrl, {
        headers: this.getAuthHeaders(),
        signal: AbortSignal.timeout(4000),
      });

      if (res.ok) {
        const data = await res.json().catch(() => ({}));
        const loadedModels = Array.isArray(data.loaded_models)
          ? data.loaded_models
          : [data.model_id || 'vasista22/whisper-tamil-small'];
        return {
          isRunning: true,
          isRemote: true,
          endpoint: inferenceUrl,
          loaded_models: loadedModels,
          ...data,
        };
      }

      // Some /inference servers (e.g. whisper.cpp) have no /health route (404) or return 405 on GET
      if (res.status === 404 || res.status === 405) {
        return {
          isRunning: true,
          isRemote: true,
          status: 'ready',
          endpoint: inferenceUrl,
          loaded_models: ['vasista22/whisper-tamil-small'],
        };
      }
    } catch {
      // Unreachable or timed out
    }

    return {
      isRunning: false,
      isRemote: true,
      status: 'offline',
      endpoint: inferenceUrl,
      loaded_models: [],
    };
  }

  /**
   * Verify remote ASR server availability (no local process spawning)
   */
  async startEngine() {
    const status = await this.getStatus();
    if (!status.isRunning) {
      throw new Error(`Remote voice engine unreachable (${env.VOICE_ENGINE_URL || 'VOICE_ENGINE_URL missing'})`);
    }
    return { success: true, message: `Connected to remote ASR server: ${this.getInferenceUrl()}`, status };
  }

  async stopEngine() {
    return { success: true, message: 'Remote ASR lifecycle is managed externally on server' };
  }

  getAvailableModels() {
    return [
      {
        id: 'vasista22/whisper-tamil-small',
        name: 'vasista22 Tamil Whisper Small',
        displayName: 'Tamil Whisper Small (Remote Server)',
        provider: 'Remote Server',
        type: 'whisper',
        badge: 'Production ASR',
        description: 'Hosted vasista22 Tamil Whisper Small inference endpoint.',
      },
    ];
  }

  listSamples() {
    if (!fs.existsSync(SAMPLES_DIR)) return [];
    const files = fs.readdirSync(SAMPLES_DIR).filter((f) => f.endsWith('.wav'));
    return files.map((filename) => {
      const stats = fs.statSync(path.join(SAMPLES_DIR, filename));
      return {
        filename,
        sizeKb: Math.round(stats.size / 1024),
        url: `/api/benchmark/samples/${filename}`,
      };
    });
  }

  getSamplePath(filename) {
    const safeName = path.basename(filename);
    const fullPath = path.join(SAMPLES_DIR, safeName);
    return fs.existsSync(fullPath) ? fullPath : null;
  }

  /**
   * Send a single audio buffer to the remote ASR /inference endpoint.
   */
  async sendInferenceRequest(audioBuffer, filename = 'audio.wav', mimeType = 'audio/wav') {
    const inferenceUrl = this.getInferenceUrl();
    const formData = new FormData();
    const cleanMime = (mimeType || 'audio/wav').split(';')[0].trim() || 'audio/wav';
    const blob = new Blob([audioBuffer], { type: cleanMime });

    formData.append('file', blob, filename);
    formData.append('response_format', 'json');

    const res = await fetch(inferenceUrl, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: formData,
      signal: AbortSignal.timeout(60000),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Remote ASR error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const transcript = String(data.text ?? data.transcript ?? '').trim();
    return { transcript, rawData: data };
  }

  /**
   * Transcribe audio via remote ASR /inference endpoint, automatically splitting
   * recordings longer than VOICE_CHUNK_MAX_SECONDS at quiet pauses into 9-12s WAV chunks.
   */
  async transcribeWhisper(audioBuffer, filename = 'audio.wav', modelId = 'vasista22/whisper-tamil-small', options = {}) {
    const cleanMime = (options.mimeType || 'audio/wav').split(';')[0].trim() || 'audio/wav';
    const minSec = env.VOICE_CHUNK_MIN_SECONDS;
    const maxSec = env.VOICE_CHUNK_MAX_SECONDS;
    const maxDurationSeconds = Number(options.maxDurationSeconds ?? 0) || 0;

    const tStart = Date.now();
    let audioDurationSeconds = null;
    let chunksProcessed = 1;
    let transcript = '';
    let lastRawData = {};

    let pcmBuffer = null;
    try {
      pcmBuffer = await audioChunker.decodeAudioToPcm16k(audioBuffer, filename);
      audioDurationSeconds = audioChunker.getPcmDurationSeconds(pcmBuffer);
    } catch (decodeErr) {
      console.warn(`⚠️ [VoiceEngine] Audio decode skipped for '${filename}' (${decodeErr.message}); sending raw buffer.`);
    }

    if (pcmBuffer && maxDurationSeconds > 0 && audioDurationSeconds > maxDurationSeconds) {
      const err = new Error(
        `Voice note duration (${audioDurationSeconds}s) exceeds maximum allowed (${maxDurationSeconds}s).`
      );
      err.code = 'VOICE_DURATION_EXCEEDED';
      err.durationSeconds = audioDurationSeconds;
      err.maxDurationSeconds = maxDurationSeconds;
      throw err;
    }

    if (pcmBuffer && audioDurationSeconds > maxSec) {
      const { chunks } = audioChunker.splitPcmAtQuietPauses(pcmBuffer, { minSec, maxSec });
      chunksProcessed = chunks.length;
      console.log(
        `✂️ [VoiceEngine] Splitting ${audioDurationSeconds}s audio ('${filename}') into ${chunks.length} pause-aligned chunks...`
      );

      const parts = [];
      for (const chunk of chunks) {
        const chunkRes = await this.sendInferenceRequest(
          chunk.wavBuffer,
          `chunk_${chunk.index}.wav`,
          'audio/wav'
        );
        lastRawData = chunkRes.rawData;
        if (chunkRes.transcript) {
          parts.push(chunkRes.transcript);
        }
      }
      transcript = parts.join(' ').replace(/\s+/g, ' ').trim();
    } else {
      // Normalize short non-WAV audio to 16kHz WAV when decoded so remote ASR handles any container cleanly
      const uploadBuffer = pcmBuffer ? audioChunker.buildWavBuffer(pcmBuffer) : audioBuffer;
      const uploadName = pcmBuffer ? 'audio_16k.wav' : filename;
      const uploadMime = pcmBuffer ? 'audio/wav' : cleanMime;
      const singleRes = await this.sendInferenceRequest(uploadBuffer, uploadName, uploadMime);
      transcript = singleRes.transcript;
      lastRawData = singleRes.rawData;
    }

    const totalLatency = Date.now() - tStart;

    return {
      model_id: lastRawData.model_id || modelId,
      modelDisplayName: 'vasista22 Tamil Whisper Small',
      provider: 'Remote Server',
      type: 'whisper',
      transcript,
      fileName: filename,
      audioSizeBytes: audioBuffer.length,
      language: lastRawData.language || 'ta',
      languageConfidence: lastRawData.language_confidence ?? null,
      accuracyPercent: lastRawData.accuracy_percent ?? null,
      audioDurationSeconds: lastRawData.audio_duration_seconds ?? audioDurationSeconds,
      chunksProcessed,
      modelLatencyMs: lastRawData.latency_ms ?? null,
      totalLatencyMs: totalLatency,
      denoiseApplied: Boolean(lastRawData.denoise_applied),
    };
  }

  async transcribeSingle(audioBuffer, filename = 'sample.wav', mimeType = 'audio/wav', modelId = 'vasista22/whisper-tamil-small', options = {}) {
    return this.transcribeWhisper(audioBuffer, filename, modelId, { ...options, mimeType });
  }

  /**
   * Transcribe incoming WhatsApp voice note using remote /inference endpoint
   */
  async transcribeWhatsAppVoice(audioBuffer, mimeType = 'audio/ogg', options = {}) {
    const cleanMime = (mimeType || 'audio/ogg').split(';')[0].trim().toLowerCase();
    const extMap = {
      'audio/ogg': 'ogg',
      'audio/opus': 'ogg',
      'video/ogg': 'ogg',
      'audio/mpeg': 'mp3',
      'audio/mp3': 'mp3',
      'audio/mp4': 'm4a',
      'audio/m4a': 'm4a',
      'audio/aac': 'aac',
      'audio/amr': 'amr',
      'audio/webm': 'webm',
      'audio/flac': 'flac',
      'audio/wav': 'wav',
      'audio/x-wav': 'wav',
    };
    const ext = extMap[cleanMime] || 'ogg';
    const filename = `whatsapp_voice.${ext}`;

    try {
      return await this.transcribeWhisper(audioBuffer, filename, 'vasista22/whisper-tamil-small', {
        ...options,
        mimeType: cleanMime,
      });
    } catch (err) {
      return {
        error: err.message,
        errorCode: err.code || null,
        durationSeconds: err.durationSeconds || null,
        maxDurationSeconds: err.maxDurationSeconds || null,
      };
    }
  }

  async runComparison(audioBuffer, filename = 'sample.wav', mimeType = 'audio/wav', options = {}) {
    try {
      const vasista = await this.transcribeWhisper(audioBuffer, filename, 'vasista22/whisper-tamil-small', {
        ...options,
        mimeType,
      });
      return { vasista };
    } catch (err) {
      return { vasista: { error: err.message } };
    }
  }
}

module.exports = new VoiceEngineService();
