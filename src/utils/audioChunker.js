const { spawn } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SAMPLE_RATE = 16000;
const BYTES_PER_SAMPLE = 2; // 16-bit signed PCM mono
const BYTES_PER_SECOND = SAMPLE_RATE * BYTES_PER_SAMPLE;
const RMS_WINDOW_SAMPLES = Math.floor(SAMPLE_RATE * 0.05); // 50ms window
const RMS_WINDOW_BYTES = RMS_WINDOW_SAMPLES * BYTES_PER_SAMPLE;

/**
 * Resolve ffmpeg executable path from ffmpeg-static if installed, else system PATH.
 */
function resolveFfmpegPath() {
  try {
    const staticPath = require('ffmpeg-static');
    if (staticPath && fs.existsSync(staticPath)) {
      return staticPath;
    }
  } catch {
    // ffmpeg-static not installed; fall back to system ffmpeg
  }
  return 'ffmpeg';
}

/**
 * Compute audio duration in seconds from 16kHz 16-bit mono PCM byte length.
 */
function getPcmDurationSeconds(pcmBuffer) {
  if (!Buffer.isBuffer(pcmBuffer) || pcmBuffer.length === 0) return 0;
  return Number((pcmBuffer.length / BYTES_PER_SECOND).toFixed(2));
}

/**
 * Wrap a 16kHz 16-bit mono PCM buffer with a standard 44-byte RIFF/WAVE header.
 */
function buildWavBuffer(pcmBuffer, sampleRate = SAMPLE_RATE, channels = 1, bitsPerSample = 16) {
  const byteRate = sampleRate * channels * (bitsPerSample / 8);
  const blockAlign = channels * (bitsPerSample / 8);
  const header = Buffer.alloc(44);

  header.write('RIFF', 0);
  header.writeUInt32LE(36 + pcmBuffer.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16); // PCM subchunk size
  header.writeUInt16LE(1, 20);  // PCM format
  header.writeUInt16LE(channels, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(byteRate, 28);
  header.writeUInt16LE(blockAlign, 32);
  header.writeUInt16LE(bitsPerSample, 34);
  header.write('data', 36);
  header.writeUInt32LE(pcmBuffer.length, 40);

  return Buffer.concat([header, pcmBuffer]);
}

/**
 * Decode any audio container (.ogg, .opus, .mp3, .m4a, .webm, .wav, etc.)
 * into raw 16kHz mono 16-bit signed little-endian PCM using a temp input file
 * so seek-dependent containers like M4A/MP4 decode reliably.
 */
async function decodeAudioToPcm16k(audioBuffer, filename = 'audio.wav') {
  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length === 0) {
    throw new Error('Empty audio buffer provided for decoding.');
  }

  const ffmpegBin = resolveFfmpegPath();
  const rawExt = path.extname(filename || '').replace(/[^a-zA-Z0-9.]/g, '').toLowerCase();
  const ext = rawExt && rawExt.length <= 8 ? rawExt : '.bin';
  const tempInputPath = path.join(
    os.tmpdir(),
    `sangam_asr_${Date.now()}_${crypto.randomUUID()}${ext}`
  );

  fs.writeFileSync(tempInputPath, audioBuffer);

  try {
    return await new Promise((resolve, reject) => {
      const proc = spawn(
        ffmpegBin,
        [
          '-hide_banner',
          '-loglevel', 'error',
          '-i', tempInputPath,
          '-vn',
          '-ac', '1',
          '-ar', String(SAMPLE_RATE),
          '-f', 's16le',
          'pipe:1',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] }
      );

      const stdoutChunks = [];
      const stderrChunks = [];

      proc.stdout.on('data', (chunk) => stdoutChunks.push(chunk));
      proc.stderr.on('data', (chunk) => stderrChunks.push(chunk));

      proc.on('error', (err) => {
        reject(new Error(`Failed to start ffmpeg (${ffmpegBin}): ${err.message}`));
      });

      proc.on('close', (code) => {
        const stderrText = Buffer.concat(stderrChunks).toString('utf8').trim();
        if (code !== 0) {
          reject(new Error(`ffmpeg exited with code ${code}: ${stderrText || 'unknown error'}`));
          return;
        }
        const pcmBuffer = Buffer.concat(stdoutChunks);
        if (pcmBuffer.length < BYTES_PER_SAMPLE) {
          reject(new Error('Decoded audio stream contains no samples.'));
          return;
        }
        resolve(pcmBuffer);
      });
    });
  } finally {
    try {
      if (fs.existsSync(tempInputPath)) {
        fs.unlinkSync(tempInputPath);
      }
    } catch {
      // Ignore temp cleanup failures
    }
  }
}

/**
 * Align any byte offset down to an even 16-bit sample boundary.
 */
function alignSampleByte(byteOffset) {
  return byteOffset - (byteOffset % BYTES_PER_SAMPLE);
}

/**
 * Find the center byte offset of the quietest 50ms RMS energy window
 * within [searchStartByte, searchEndByte] so chunks split at natural pauses.
 */
function findQuietestCutByte(pcmBuffer, searchStartByte, searchEndByte) {
  const start = alignSampleByte(Math.max(0, searchStartByte));
  const end = alignSampleByte(Math.min(pcmBuffer.length, searchEndByte));

  if (end - start < RMS_WINDOW_BYTES) {
    return end;
  }

  let bestOffset = end;
  let lowestMeanSquare = Infinity;

  for (let offset = start; offset + RMS_WINDOW_BYTES <= end; offset += RMS_WINDOW_BYTES) {
    let sumSq = 0;
    for (let i = 0; i < RMS_WINDOW_BYTES; i += BYTES_PER_SAMPLE) {
      const sample = pcmBuffer.readInt16LE(offset + i);
      sumSq += sample * sample;
    }
    const meanSq = sumSq / RMS_WINDOW_SAMPLES;
    if (meanSq < lowestMeanSquare) {
      lowestMeanSquare = meanSq;
      bestOffset = offset + Math.floor(RMS_WINDOW_BYTES / 2);
    }
  }

  return alignSampleByte(bestOffset);
}

/**
 * Split 16kHz mono PCM audio at quiet RMS pauses into WAV chunks of [minSec, maxSec] seconds.
 */
function splitPcmAtQuietPauses(pcmBuffer, options = {}) {
  const minSec = Math.max(4, Number(options.minSec) || 9);
  const maxSec = Math.max(minSec + 1, Number(options.maxSec) || 12);

  const minBytes = alignSampleByte(Math.floor(minSec * BYTES_PER_SECOND));
  const maxBytes = alignSampleByte(Math.floor(maxSec * BYTES_PER_SECOND));
  const minTrailingBytes = alignSampleByte(Math.floor(0.25 * BYTES_PER_SECOND));
  const totalBytes = alignSampleByte(pcmBuffer.length);
  const durationSeconds = getPcmDurationSeconds(pcmBuffer);

  const chunks = [];
  let pos = 0;
  let index = 0;

  while (pos < totalBytes) {
    let cut;
    if (totalBytes - pos <= maxBytes) {
      cut = totalBytes;
    } else {
      const searchStart = pos + minBytes;
      const searchEnd = Math.min(pos + maxBytes, totalBytes);
      cut = findQuietestCutByte(pcmBuffer, searchStart, searchEnd);
      if (cut <= pos) {
        cut = searchEnd;
      }
    }

    const slice = pcmBuffer.subarray(pos, cut);
    if (slice.length >= minTrailingBytes || chunks.length === 0) {
      chunks.push({
        index,
        startSec: Number((pos / BYTES_PER_SECOND).toFixed(2)),
        endSec: Number((cut / BYTES_PER_SECOND).toFixed(2)),
        durationSec: getPcmDurationSeconds(slice),
        wavBuffer: buildWavBuffer(slice),
      });
      index += 1;
    }

    pos = cut;
  }

  return { durationSeconds, chunks };
}

module.exports = {
  SAMPLE_RATE,
  BYTES_PER_SECOND,
  resolveFfmpegPath,
  getPcmDurationSeconds,
  buildWavBuffer,
  decodeAudioToPcm16k,
  splitPcmAtQuietPauses,
};
