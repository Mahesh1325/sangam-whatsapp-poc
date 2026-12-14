const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const fs = require('fs');
const assert = require('assert');
const { execFileSync } = require('child_process');
const audioChunker = require('../src/utils/audioChunker');
const voiceEngine = require('../src/services/voiceEngine.service');
const whatsapp = require('../src/services/whatsapp.service');
const chatbot = require('../src/services/chatbot.service');
const dataStore = require('../src/stores/dataStore');

function concatSampleWavs(sampleNames) {
  const wavPaths = sampleNames.map((name) => path.join(__dirname, '../sarvam_samples', name));
  const buffers = wavPaths.map((p) => fs.readFileSync(p));
  const pcmParts = buffers.map((b) => {
    // Locate 'data' chunk in WAV header cleanly
    const dataIdx = b.indexOf(Buffer.from('data'));
    const dataStart = dataIdx >= 0 ? dataIdx + 8 : 44;
    return b.subarray(dataStart);
  });
  const sampleRate = buffers[0].readUInt32LE(24);
  const channels = buffers[0].readUInt16LE(22);
  const bitsPerSample = buffers[0].readUInt16LE(34);
  return audioChunker.buildWavBuffer(Buffer.concat(pcmParts), sampleRate, channels, bitsPerSample);
}

async function runTests() {
  console.log('🧪 Starting Long Audio Chunking & Pipeline Verification...\n');

  // 1. Build a ~25s Tamil WAV from 3 samples
  const longWav = concatSampleWavs([
    'sarvam_sample_vijay.wav',
    'sarvam_sample_shruti.wav',
    'sarvam_sample_gokul.wav',
  ]);
  const pcm = await audioChunker.decodeAudioToPcm16k(longWav, 'long25s.wav');
  const durationSec = audioChunker.getPcmDurationSeconds(pcm);
  const { chunks } = audioChunker.splitPcmAtQuietPauses(pcm, { minSec: 9, maxSec: 12 });

  console.log(`1. Decoded 25s WAV: ${durationSec}s -> ${chunks.length} chunks:`, chunks.map((c) => `${c.durationSec}s`));
  assert(durationSec > 20, `Expected >20s audio, got ${durationSec}s`);
  assert(chunks.length === 3, `Expected 3 chunks, got ${chunks.length}`);
  assert(chunks.every((c) => c.durationSec <= 12.05), 'Every chunk must be <= 12s');

  // 2. Convert the 25s WAV into an OGG/Opus buffer (simulating WhatsApp voice note)
  const ffmpegPath = audioChunker.resolveFfmpegPath();
  const tmpWav = path.join(require('os').tmpdir(), `test_long_${Date.now()}.wav`);
  const tmpOgg = path.join(require('os').tmpdir(), `test_long_${Date.now()}.ogg`);
  fs.writeFileSync(tmpWav, longWav);
  let longOgg;
  try {
    execFileSync(ffmpegPath, ['-y', '-hide_banner', '-loglevel', 'error', '-i', tmpWav, '-c:a', 'libopus', tmpOgg]);
    longOgg = fs.readFileSync(tmpOgg);
  } finally {
    if (fs.existsSync(tmpWav)) fs.unlinkSync(tmpWav);
    if (fs.existsSync(tmpOgg)) fs.unlinkSync(tmpOgg);
  }
  console.log(`2. Encoded 25s OGG/Opus buffer: ${longOgg.length} bytes`);

  // 3. Transcribe the 25s OGG via voiceEngine.transcribeSingle (real remote ASR)
  console.log('3. Transcribing 25s OGG via remote ASR with automatic chunking...');
  const res = await voiceEngine.transcribeSingle(longOgg, 'long_tamil_note.ogg', 'audio/ogg');
  console.log('   Result:', {
    chunksProcessed: res.chunksProcessed,
    audioDurationSeconds: res.audioDurationSeconds,
    totalLatencyMs: res.totalLatencyMs,
    transcript: res.transcript,
  });

  assert(res.chunksProcessed === 3, `Expected chunksProcessed=3, got ${res.chunksProcessed}`);
  assert(res.transcript && res.transcript.includes('வணக்கம்'), 'Transcript should contain Tamil greeting');
  assert(!res.transcript.endsWith('மெம்பர்ஷிப'), 'Transcript must not end with mid-word truncation');
  assert(!res.transcript.startsWith('2 '), 'Transcript must not have stray "2 " hallucination');

  // 4. Test end-to-end WhatsApp voice handler with mocked Meta API
  console.log('4. Testing WhatsApp chatbot.handleIncomingMessage with 25s OGG...');
  const origDownload = whatsapp.downloadMediaBuffer;
  const origSendButtons = whatsapp.sendReplyButtons;
  let capturedReply = null;

  whatsapp.downloadMediaBuffer = async () => ({
    buffer: longOgg,
    mimeType: 'audio/ogg; codecs=opus',
    fileSize: longOgg.length,
  });
  whatsapp.sendReplyButtons = async (to, text, buttons) => {
    capturedReply = { to, text, buttons };
    return { success: true };
  };

  try {
    const testPhone = '919876543210';
    const beforeTickets = await dataStore.getMemberTickets(testPhone);
    const beforeIds = new Set(beforeTickets.map((t) => t.ticketCode || t.id));

    await chatbot.handleIncomingMessage(
      { from: testPhone, type: 'audio', audio: { id: 'mock_long_25s', mime_type: 'audio/ogg; codecs=opus' } },
      'Chunk Test User'
    );

    const afterTickets = await dataStore.getMemberTickets(testPhone);
    const created = afterTickets.find((t) => !beforeIds.has(t.ticketCode || t.id)) || afterTickets[0];
    assert(created, 'Expected a ticket to be created for 25s WhatsApp voice note');
    assert(capturedReply && capturedReply.text.includes(created.ticketCode), 'Expected confirmation reply with ticket code');
    console.log(`   Created Ticket #${created.ticketCode} cleanly with ${created.description.length} chars.`);
  } finally {
    whatsapp.downloadMediaBuffer = origDownload;
    whatsapp.sendReplyButtons = origSendButtons;
  }

  // 5. Verify optional maxDurationSeconds rejection guard
  console.log('5. Verifying VOICE_MAX_DURATION_SECONDS guard...');
  const blockedRes = await voiceEngine.transcribeWhatsAppVoice(longOgg, 'audio/ogg', { maxDurationSeconds: 20 });
  assert(blockedRes.errorCode === 'VOICE_DURATION_EXCEEDED', `Expected VOICE_DURATION_EXCEEDED, got ${blockedRes.errorCode}`);
  console.log('   Duration guard triggered cleanly:', blockedRes.error);

  console.log('\n🎉 ALL CHUNKING & PIPELINE TESTS PASSED!');
}

runTests().catch((err) => {
  console.error('❌ Test failed:', err);
  process.exit(1);
});
