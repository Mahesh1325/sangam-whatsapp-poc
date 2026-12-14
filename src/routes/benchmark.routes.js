const express = require('express');
const fs = require('fs');
const voiceEngine = require('../services/voiceEngine.service');

const router = express.Router();

// Middleware for raw audio uploads (e.g., from browser microphone MediaRecorder or file upload)
const rawAudioParser = express.raw({
  type: ['audio/*', 'application/ogg', 'application/octet-stream', 'video/ogg', 'video/webm', 'video/mp4', 'video/3gpp'],
  limit: '25mb',
});

/**
 * GET /api/benchmark/status
 * Check connectivity to the deployed remote ASR server
 */
router.get('/status', async (req, res) => {
  try {
    const status = await voiceEngine.getStatus();
    res.json(status);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/benchmark/samples
 * List available audio test samples
 */
router.get('/samples', (req, res) => {
  try {
    const samples = voiceEngine.listSamples();
    res.json(samples);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

/**
 * GET /api/benchmark/samples/:filename
 * Stream sample audio file to browser for audio player
 */
router.get('/samples/:filename', (req, res) => {
  const samplePath = voiceEngine.getSamplePath(req.params.filename);
  if (!samplePath) {
    return res.status(404).json({ error: 'Audio sample not found' });
  }

  res.setHeader('Content-Type', 'audio/wav');
  fs.createReadStream(samplePath).pipe(res);
});

/**
 * Extract audio buffer and metadata from raw upload or sample filename JSON
 */
function extractAudioInput(req) {
  let audioBuffer = null;
  let filename = 'live_audio.wav';
  let mimeType = req.headers['content-type'] || 'audio/wav';

  if (Buffer.isBuffer(req.body) && req.body.length > 0) {
    audioBuffer = req.body;
    const rawHeaderName = req.headers['x-filename'] || 'live_voice.webm';
    try {
      filename = decodeURIComponent(rawHeaderName);
    } catch {
      filename = rawHeaderName;
    }
  } else if (req.body && req.body.sampleFilename) {
    const samplePath = voiceEngine.getSamplePath(req.body.sampleFilename);
    if (samplePath) {
      audioBuffer = fs.readFileSync(samplePath);
      filename = req.body.sampleFilename;
      mimeType = 'audio/wav';
    }
  }

  return { audioBuffer, filename, mimeType };
}

/**
 * POST /api/benchmark/transcribe
 * Transcribe uploaded or sample audio against the deployed remote ASR server
 */
router.post('/transcribe', rawAudioParser, async (req, res) => {
  try {
    const { audioBuffer, filename, mimeType } = extractAudioInput(req);

    if (!audioBuffer || audioBuffer.length === 0) {
      return res.status(400).json({ error: 'No audio provided. Select a sample, record mic, or upload a file.' });
    }

    const result = await voiceEngine.transcribeSingle(audioBuffer, filename, mimeType);
    res.json(result);
  } catch (err) {
    console.error('❌ [VoiceTester API] Transcribe error:', err.message);
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
