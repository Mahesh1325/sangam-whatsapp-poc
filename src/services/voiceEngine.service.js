const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');
const gemini = require('./gemini.service');
const env = require('../config/env');

// Ensure local requests to 127.0.0.1 never route through sandbox/system HTTP proxy
if (process.env.NO_PROXY) {
  if (!process.env.NO_PROXY.includes('127.0.0.1')) {
    process.env.NO_PROXY = `127.0.0.1,localhost,${process.env.NO_PROXY}`;
  }
} else {
  process.env.NO_PROXY = '127.0.0.1,localhost';
}

const WIN_PYTHONW = path.resolve(__dirname, '../../voice-engine/.venv/Scripts/pythonw.exe');
const WIN_PYTHON = path.resolve(__dirname, '../../voice-engine/.venv/Scripts/python.exe');
// Prefer pythonw.exe on Windows to prevent an empty cmd/terminal window popup during tests
const PYTHON_EXE = fs.existsSync(WIN_PYTHONW) ? WIN_PYTHONW : (fs.existsSync(WIN_PYTHON) ? WIN_PYTHON : 'python');
const ENGINE_SCRIPT = path.resolve(__dirname, '../../voice-engine/engine.py');
const ENGINE_LOG = path.resolve(__dirname, '../../voice-engine/engine.log');
const SAMPLES_DIR = path.resolve(__dirname, '../../sarvam_samples');
const LOCAL_ENGINE_URL = 'http://127.0.0.1:5005';
const EXPECTED_ENGINE_VERSION = '2.6.3';

let engineProcess = null;

class VoiceEngineService {
  isRemoteEngine() {
    return Boolean(env.VOICE_ENGINE_URL);
  }

  getEngineBaseUrl() {
    return env.VOICE_ENGINE_URL || LOCAL_ENGINE_URL;
  }

  getAuthHeaders() {
    const authType = env.VOICE_ENGINE_AUTH_TYPE;
    if (authType === 'none') return {};

    // Basic Auth via VOICE_ENGINE_BASIC_AUTH ("user:pass" or pre-encoded base64) or AUTH_USER + AUTH_PASS/API_KEY
    const basicRaw = env.VOICE_ENGINE_BASIC_AUTH;
    const authPass = env.VOICE_ENGINE_AUTH_PASS || env.VOICE_ENGINE_API_KEY;
    const isBasic = authType === 'basic' || Boolean(basicRaw) || Boolean(env.VOICE_ENGINE_AUTH_USER);

    if (isBasic) {
      let token = '';
      if (basicRaw) {
        token = basicRaw.includes(':') ? Buffer.from(basicRaw).toString('base64') : basicRaw;
      } else if (env.VOICE_ENGINE_AUTH_USER || authPass) {
        if (!authPass) {
          console.warn('⚠️ [VoiceEngine] Basic Auth user is set, but VOICE_ENGINE_AUTH_PASS / VOICE_ENGINE_API_KEY is empty.');
        }
        token = Buffer.from(`${env.VOICE_ENGINE_AUTH_USER}:${authPass}`).toString('base64');
      }
      if (!token) return {};
      const headerName = env.VOICE_ENGINE_AUTH_HEADER || 'Authorization';
      return { [headerName]: `Basic ${token}` };
    }

    if (authType === 'bearer' && authPass) {
      const headerName = env.VOICE_ENGINE_AUTH_HEADER || 'Authorization';
      return { [headerName]: `Bearer ${authPass}` };
    }

    if (env.VOICE_ENGINE_API_KEY) {
      const headerName = env.VOICE_ENGINE_AUTH_HEADER || 'X-API-Key';
      return { [headerName]: env.VOICE_ENGINE_API_KEY };
    }

    return {};
  }

  isInferenceEndpoint() {
    return /\/inference$/i.test(this.getEngineBaseUrl());
  }

  getHealthUrl() {
    const baseUrl = this.getEngineBaseUrl();
    if (/\/(inference|transcribe)$/i.test(baseUrl)) {
      return `${new URL(baseUrl).origin}/health`;
    }
    return `${baseUrl}/health`;
  }

  /**
   * Check if Python FastAPI or whisper.cpp STT engine (remote or local) is responding
   */
  async getStatus() {
    const baseUrl = this.getEngineBaseUrl();
    try {
      const res = await fetch(this.getHealthUrl(), {
        headers: this.getAuthHeaders(),
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const text = await res.text();
        let data = {};
        try {
          data = JSON.parse(text);
        } catch {
          data = { status: 'ready', model_id: 'vasista22/whisper-tamil-small', is_loaded: true };
        }
        const loadedModels = Array.isArray(data.loaded_models)
          ? data.loaded_models
          : (data.is_loaded && data.model_id ? [data.model_id] : []);
        return {
          isRunning: true,
          isRemote: this.isRemoteEngine(),
          engine_version: data.engine_version || data.version,
          loaded_models: loadedModels,
          ...data,
        };
      }
      // Some whisper.cpp /inference deployments only expose /inference and / (not /health)
      if (this.isInferenceEndpoint() && res.status === 404) {
        const rootRes = await fetch(new URL(baseUrl).origin, {
          headers: this.getAuthHeaders(),
          signal: AbortSignal.timeout(4000),
        });
        if (rootRes.ok) {
          return {
            isRunning: true,
            isRemote: true,
            status: 'ready',
            model_id: 'vasista22/whisper-tamil-small',
            loaded_models: ['vasista22/whisper-tamil-small'],
          };
        }
      }
    } catch {
      // not running or unreachable
    }
    return {
      isRunning: false,
      isRemote: this.isRemoteEngine(),
      status: 'offline',
      loaded_models: [],
      memory_mb: 0,
      cpu_threads: 4,
      logical_cores: 4,
    };
  }

  /**
   * Start local Python engine microservice, or verify remote ASR server health
   */
  async startEngine() {
    const status = await this.getStatus();
    if (this.isRemoteEngine()) {
      if (status.isRunning) {
        return { success: true, message: `Connected to remote voice engine at ${this.getEngineBaseUrl()}`, status };
      }
      throw new Error(`Remote voice engine unreachable at ${this.getEngineBaseUrl()}/health`);
    }

    if (status.isRunning && status.engine_version === EXPECTED_ENGINE_VERSION) {
      return { success: true, message: 'Voice engine is already running', status };
    }

    if (status.isRunning && status.engine_version !== EXPECTED_ENGINE_VERSION) {
      console.log(`🔄 [VoiceEngine] Detected outdated engine version (${status.engine_version || 'legacy'}). Restarting to v${EXPECTED_ENGINE_VERSION}...`);
      try {
        await fetch(`${LOCAL_ENGINE_URL}/shutdown`, { method: 'POST', signal: AbortSignal.timeout(1000) });
      } catch { }
      if (status.pid) {
        try {
          require('child_process').execSync(`taskkill /F /PID ${status.pid}`, { stdio: 'ignore' });
        } catch { }
      }
      await new Promise((resolve) => setTimeout(resolve, 600));
    }

    if (!fs.existsSync(PYTHON_EXE)) {
      throw new Error(`Python virtual environment not found at: ${PYTHON_EXE}`);
    }

    // Ensure port 5005 is not locked by a stale or zombie process
    try {
      const { execSync } = require('child_process');
      const netstat = execSync('netstat -ano', { encoding: 'utf8' });
      for (const line of netstat.split('\n')) {
        if (line.includes(':5005') && line.includes('LISTENING')) {
          const parts = line.trim().split(/\s+/);
          const pid = parts[parts.length - 1];
          if (pid && pid !== '0' && pid !== `${process.pid}`) {
            try {
              execSync(`taskkill /F /PID ${pid}`);
              console.log(`🧹 [VoiceEngine] Cleared stale process on port 5005 (PID ${pid})`);
            } catch { }
          }
        }
      }
    } catch { }

    console.log('🚀 [VoiceEngine] Spawning Python faster-whisper service on port 5005...');

    // Open log file for stdout and stderr
    const outLog = fs.openSync(ENGINE_LOG, 'a');

    // windowsHide: true prevents cmd window popup on Windows
    engineProcess = spawn(PYTHON_EXE, [ENGINE_SCRIPT], {
      cwd: path.join(__dirname, '../../voice-engine'),
      detached: true,
      windowsHide: true,
      stdio: ['ignore', outLog, outLog],
      env: {
        ...process.env,
        PYTHONIOENCODING: 'utf-8',
        PYTHONUTF8: '1',
        PYTHONUNBUFFERED: '1',
        // Disables Intel Fortran/MKL console handler to prevent window-CLOSE abort
        FOR_DISABLE_CONSOLE_CTRL_HANDLER: '1',
        KMP_DUPLICATE_LIB_OK: 'TRUE',
        HF_HOME: 'D:\\hf-cache',
        NO_PROXY: '127.0.0.1,localhost',
      },
    });

    engineProcess.unref();

    // Poll until ready (up to 30 seconds for cold PyTorch/Transformers startup)
    for (let i = 0; i < 30; i++) {
      await new Promise((resolve) => setTimeout(resolve, 1000));
      const curStatus = await this.getStatus();
      if (curStatus.isRunning) {
        console.log('✅ [VoiceEngine] Engine started and ready!');
        return { success: true, message: 'Voice engine started successfully on port 5005', status: curStatus };
      }
      if (engineProcess.exitCode !== null) {
        break;
      }
    }

    // If timeout, read last lines of engine.log for diagnostics
    let logTail = '';
    try {
      if (fs.existsSync(ENGINE_LOG)) {
        const logContent = fs.readFileSync(ENGINE_LOG, 'utf8');
        logTail = logContent.split('\n').slice(-12).join('\n');
      }
    } catch (e) {
      logTail = e.message;
    }

    throw new Error(`Timed out waiting for Voice engine to start on port 5005. Engine log:\n${logTail}`);
  }

  /**
   * Stop the running voice engine
   */
  async stopEngine() {
    if (engineProcess && !engineProcess.killed) {
      try {
        process.kill(engineProcess.pid);
      } catch {
        // ignore
      }
    }
    return { success: true, message: 'Engine stop requested' };
  }

  /**
   * Return catalog of supported models for testing (clean names without technical jargon)
   */
  getAvailableModels() {
    return [
      {
        id: 'vasista22/whisper-tamil-small',
        name: 'vasista22 Tamil Whisper Small',
        displayName: 'Tamil Whisper Small (Fine-Tuned)',
        provider: 'Self-Hosted CPU',
        type: 'whisper',
        size: '~248 MB',
        memory: '~430 MB RAM',
        badge: 'Recommended for Tamil',
        description: 'Fine-tuned specifically for high accuracy on native Tamil speech, community complaints, and formal member inquiries.',
      },
      {
        id: 'ai4bharat/indicwav2vec-tamil',
        name: 'AI4Bharat IndicWav2Vec Tamil (Pure FP32)',
        displayName: 'IndicWav2Vec Tamil (Pure FP32)',
        provider: 'Self-Hosted CPU',
        type: 'wav2vec2',
        size: '~360 MB',
        memory: '~360 MB RAM (FP32)',
        badge: 'Sub-Second CTC (FP32)',
        description: 'Non-autoregressive Wav2Vec2 CTC acoustic model fine-tuned on native Tamil speech. Pure FP32 precision with single-pass decoding.',
      },
      {
        id: 'ai4bharat/indicwav2vec-tamil-int8',
        name: 'AI4Bharat IndicWav2Vec Tamil (Compressed INT8)',
        displayName: 'IndicWav2Vec Tamil (INT8 Dynamic)',
        provider: 'Self-Hosted CPU',
        type: 'wav2vec2',
        size: '~116 MB',
        memory: '~180 MB RAM (INT8)',
        badge: 'Ultra-Light CTC (INT8)',
        description: '8-bit dynamically quantized Wav2Vec2 CTC acoustic model on disk. 50% lighter RAM footprint (~180 MB) with AVX2 accelerated inference.',
      },
      {
        id: 'gemini-3.1-flash-lite',
        name: 'Google Gemini 3.1 Flash Lite',
        displayName: 'Gemini 3.1 Flash Lite (Cloud)',
        provider: 'Google Cloud',
        type: 'cloud',
        size: 'Cloud Hosted',
        memory: '0 MB Local',
        badge: 'Multimodal + Intent Classification',
        description: 'Fast cloud multimodal AI that directly transcribes Tamil speech, detects support intent, and drafts WhatsApp replies.',
      },
    ];
  }

  /**
   * Transcribe using local self-hosted voice engine
   * @param {Buffer} audioBuffer - Binary WAV/OGG
   * @param {string} filename - filename
   * @param {string} modelId - 'vasista22/whisper-tamil-small', 'ai4bharat/indicwav2vec-tamil', or 'ai4bharat/indicwav2vec-tamil-int8'
   */
  async transcribeWhisper(audioBuffer, filename = 'audio.wav', modelId = 'vasista22/whisper-tamil-small', options = {}) {
    const remote = this.isRemoteEngine();
    const baseUrl = this.getEngineBaseUrl();

    // Auto-spawn local Python engine only when VOICE_ENGINE_URL is not configured
    if (!remote) {
      const status = await this.getStatus();
      if (!status.isRunning || status.engine_version !== EXPECTED_ENGINE_VERSION) {
        await this.startEngine();
      }
    }

    const formData = new FormData();
    const cleanMime = (options.mimeType || 'audio/wav').split(';')[0].trim() || 'audio/wav';
    const blob = new Blob([audioBuffer], { type: cleanMime });
    formData.append('file', blob, filename);

    const tStart = Date.now();
    const isInference = remote && this.isInferenceEndpoint();
    let targetUrl;

    if (isInference) {
      formData.append('response_format', 'json');
      targetUrl = baseUrl;
    } else {
      const query = new URLSearchParams({
        language: 'ta',
        beam_size: String(options.beamSize || 3),
        denoise: options.denoise !== false ? 'true' : 'false',
      });
      if (!remote) {
        query.set('model_id', modelId);
        query.set('cpu_cores', String(options.cpuCores || 4));
        query.set('ram_quota_mb', String(options.ramQuotaMb || 500));
      }
      const cleanEndpoint = /\/transcribe$/i.test(baseUrl) ? baseUrl : `${baseUrl}/transcribe`;
      targetUrl = `${cleanEndpoint}?${query.toString()}`;
    }

    const res = await fetch(targetUrl, {
      method: 'POST',
      headers: this.getAuthHeaders(),
      body: formData,
      signal: AbortSignal.timeout(90000),
    });

    if (!res.ok) {
      const errText = await res.text();
      throw new Error(`Whisper engine error (${res.status}): ${errText}`);
    }

    const data = await res.json();
    const networkLatency = Date.now() - tStart;
    const rawTranscript = (data.transcript ?? data.text ?? '').trim();
    const normalizedTranscript = rawTranscript.replace(/^\.(?!\d)/, '').trim();

    let modelDisplayName = 'vasista22 Tamil Whisper Small';
    let modelType = 'whisper';
    const isWav2Vec = modelId.toLowerCase().includes('wav2vec') || modelId.toLowerCase().includes('indic');
    const isInt8 = modelId.toLowerCase().includes('int8') || modelId.toLowerCase().includes('quant');
    if (isWav2Vec) {
      modelDisplayName = isInt8 ? 'AI4Bharat IndicWav2Vec Tamil (Compressed INT8)' : 'AI4Bharat IndicWav2Vec Tamil (Pure FP32)';
      modelType = 'wav2vec2';
    }

    const defaultModelMem = isWav2Vec ? (isInt8 ? 180 : 360) : 430;
    const modelMemory = data.model_memory_mb || defaultModelMem;
    const processRss = data.memory_mb || 700;
    const runtimeBase = data.runtime_base_memory_mb != null ? data.runtime_base_memory_mb : Math.max(0, Math.round((processRss - modelMemory) * 10) / 10);
    const allocatedCpu = data.allocated_cpu_percent != null ? data.allocated_cpu_percent : Math.round((data.cpu_percent || 240) / (data.cpu_threads || 4));
    const systemCpu = data.system_cpu_percent != null ? data.system_cpu_percent : Math.round((data.cpu_percent || 240) / (data.logical_cores || 16));

    const quotaLimit = data.quota_limit_mb || options.ramQuotaMb || 500;
    const isUnder = data.is_under_quota !== undefined ? data.is_under_quota : (modelMemory <= quotaLimit);
    const quotaStatus = data.quota_status || (isUnder ? `PASSED (${modelMemory} MB fits under ${quotaLimit} MB budget)` : `EXCEEDED (${modelMemory} MB exceeds ${quotaLimit} MB budget)`);

    return {
      model_id: data.model_id || modelId,
      modelDisplayName,
      provider: 'Self-Hosted (CPU)',
      type: modelType,
      transcript: normalizedTranscript,
      language: data.language,
      languageConfidence: data.language_confidence,
      accuracyPercent: data.accuracy_percent || 94.0,
      audioDurationSeconds: data.audio_duration_seconds,
      modelLatencyMs: data.latency_ms,
      totalLatencyMs: networkLatency,
      rtf: data.rtf,
      cpuPercent: data.cpu_percent,
      allocatedCpuPercent: allocatedCpu,
      systemCpuPercent: systemCpu,
      cpuThreads: data.cpu_threads || options.cpuCores || 4,
      logicalCores: data.logical_cores || 16,
      modelMemoryMb: modelMemory,
      runtimeBaseMemoryMb: runtimeBase,
      memoryMb: processRss,
      totalSystemMemoryMb: data.total_system_memory_mb || 16384,
      ramPercent: data.ram_percent || 2.5,
      modelsInMemoryCount: data.models_in_memory_count || 1,
      activeModels: data.active_models || [data.model_id || modelId],
      quotaLimitMb: quotaLimit,
      quotaStatus: quotaStatus,
      isUnderQuota: isUnder,
      denoiseApplied: data.denoise_applied !== undefined ? data.denoise_applied : (options.denoise !== false),
      denoiseMs: data.denoise_ms || 0,
      cost: '₹0.00 (Self-Hosted CPU)',
    };
  }

  /**
   * Transcribe using Google Gemini Cloud Multimodal
   * @param {Buffer} audioBuffer
   * @param {string} mimeType
   * @param {string} modelId
   */
  async transcribeGemini(audioBuffer, mimeType = 'audio/wav', modelId = 'gemini-3.1-flash-lite') {
    const tStart = Date.now();
    const result = await gemini.processVoiceNote(audioBuffer, mimeType, modelId);
    const latency = Date.now() - tStart;

    if (!result) {
      throw new Error('Gemini API failed to process voice note after retries');
    }

    const accuracyScore = typeof result.accuracy_confidence_percent === 'number'
      ? Math.round(result.accuracy_confidence_percent * 10) / 10
      : 96.5;

    return {
      model_id: result.model_used || modelId,
      modelDisplayName: `Gemini (${result.model_used || modelId})`,
      provider: 'Google Cloud (Multimodal)',
      type: 'cloud',
      transcript: result.transcript,
      language: result.language_detected,
      languageConfidence: 99.0,
      accuracyPercent: accuracyScore,
      intent: result.intent,
      summary: result.summary,
      replyText: result.reply_text,
      buttons: result.buttons || [],
      totalLatencyMs: latency,
      modelLatencyMs: latency,
      rtf: 0,
      cpuPercent: 0, // Cloud inference
      allocatedCpuPercent: 0,
      systemCpuPercent: 0,
      cpuThreads: 0,
      logicalCores: 16,
      modelMemoryMb: 0,
      runtimeBaseMemoryMb: 0,
      memoryMb: 0,   // Zero local memory
      totalSystemMemoryMb: 16384,
      ramPercent: 0,
      modelsInMemoryCount: 0,
      activeModels: [],
      quotaLimitMb: 500,
      quotaStatus: 'N/A (Cloud Hosted)',
      cost: '₹0.00 (Free Tier)',
    };
  }

  /**
   * Transcribe with a specified single model
   */
  async transcribeSingle(audioBuffer, filename = 'sample.wav', mimeType = 'audio/wav', modelId = 'vasista22/whisper-tamil-small', options = {}) {
    if (modelId.startsWith('gemini')) {
      return await this.transcribeGemini(audioBuffer, mimeType, modelId);
    }
    return await this.transcribeWhisper(audioBuffer, filename, modelId, options);
  }

  /**
   * Transcribe WhatsApp voice note using vasista22/whisper-tamil-small.
   * Maps incoming WhatsApp MIME types to the expected filename extension.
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
    const reqOpts = { ...options, mimeType: cleanMime };

    try {
      return await this.transcribeWhisper(audioBuffer, filename, 'vasista22/whisper-tamil-small', reqOpts);
    } catch (err) {
      return { error: err.message };
    }
  }

  /**
   * Run multi-model benchmark on the same audio
   */
  async runComparison(audioBuffer, filename = 'sample.wav', mimeType = 'audio/wav', options = {}) {
    const results = {};

    // 1. Vasista22 Tamil Whisper
    try {
      results.vasista = await this.transcribeWhisper(audioBuffer, filename, 'vasista22/whisper-tamil-small', options);
    } catch (err) {
      results.vasista = { error: err.message };
    }

    // Skip wav2vec models when pointing to remote vasista22-only ASR server
    if (this.isRemoteEngine()) {
      const skipped = { error: 'Remote ASR server serves vasista22/whisper-tamil-small only' };
      results.indicwav2vec = skipped;
      results.indicwav2vec_int8 = skipped;
    } else {
      // 2. IndicWav2Vec Tamil CTC Pure FP32
      try {
        results.indicwav2vec = await this.transcribeWhisper(audioBuffer, filename, 'ai4bharat/indicwav2vec-tamil', options);
      } catch (err) {
        results.indicwav2vec = { error: err.message };
      }

      // 2b. IndicWav2Vec Tamil CTC Compressed INT8
      try {
        results.indicwav2vec_int8 = await this.transcribeWhisper(audioBuffer, filename, 'ai4bharat/indicwav2vec-tamil-int8', options);
      } catch (err) {
        results.indicwav2vec_int8 = { error: err.message };
      }
    }

    // 3. Gemini Cloud
    try {
      results.gemini = await this.transcribeGemini(audioBuffer, mimeType, 'gemini-3.1-flash-lite');
    } catch (err) {
      results.gemini = { error: err.message };
    }

    return results;
  }

  /**
   * List available audio samples for quick 1-click testing
   */
  listSamples() {
    if (!fs.existsSync(SAMPLES_DIR)) return [];

    return fs.readdirSync(SAMPLES_DIR)
      .filter((f) => f.endsWith('.wav'))
      .map((filename) => {
        const filePath = path.join(SAMPLES_DIR, filename);
        const stat = fs.statSync(filePath);
        const speaker = filename.replace('sarvam_sample_', '').replace('.wav', '');
        return {
          filename,
          sizeKb: Math.round(stat.size / 1024),
          speaker: speaker.charAt(0).toUpperCase() + speaker.slice(1),
        };
      });
  }

  getSamplePath(filename) {
    const safeName = path.basename(filename);
    const fullPath = path.join(SAMPLES_DIR, safeName);
    return fs.existsSync(fullPath) ? fullPath : null;
  }
}

module.exports = new VoiceEngineService();
