const voiceEngine = require('../src/services/voiceEngine.service');
const fs = require('fs');
const path = require('path');

async function runE2ETests() {
  console.log('--- 🧪 STARTING VOICE LAB E2E VERIFICATION ---');

  // 1. Test starting engine
  console.log('\n1. Checking Engine Status & Starting if needed...');
  let status = await voiceEngine.getStatus();
  console.log('Initial Status:', status);

  if (!status.isRunning) {
    console.log('Starting engine...');
    const startRes = await voiceEngine.startEngine();
    console.log('Start Result:', startRes);
  }

  status = await voiceEngine.getStatus();
  console.log('Final Online Status:', status);

  if (!status.isRunning) {
    throw new Error('Engine failed to start!');
  }

  // 2. Load audio sample
  const samplePath = path.join(__dirname, '../sarvam_samples/sarvam_sample_vijay.wav');
  if (!fs.existsSync(samplePath)) {
    throw new Error(`Sample file not found: ${samplePath}`);
  }
  const audioBuffer = fs.readFileSync(samplePath);
  console.log(`\nLoaded test audio: ${samplePath} (${audioBuffer.length} bytes)`);

  // 3. Test vasista22 Tamil Whisper
  console.log('\n2. Testing vasista22/whisper-tamil-small (Self-Hosted CPU INT8)...');
  const t0 = Date.now();
  const resVasista = await voiceEngine.transcribeSingle(
    audioBuffer,
    'sarvam_sample_vijay.wav',
    'audio/wav',
    'vasista22/whisper-tamil-small'
  );
  console.log('✅ vasista22 Result in', Date.now() - t0, 'ms:', {
    model: resVasista.modelDisplayName,
    latency: resVasista.modelLatencyMs,
    accuracy: resVasista.accuracyPercent,
    rtf: resVasista.rtf,
    cpu: resVasista.cpuPercent,
    ram: resVasista.memoryMb,
    transcript: resVasista.transcript,
  });

  // 4. Test ai4bharat/indicwav2vec-tamil (Pure FP32)
  console.log('\n3. Testing ai4bharat/indicwav2vec-tamil (Self-Hosted CPU Pure FP32 CTC)...');
  const tWav = Date.now();
  const resWav = await voiceEngine.transcribeSingle(
    audioBuffer,
    'sarvam_sample_vijay.wav',
    'audio/wav',
    'ai4bharat/indicwav2vec-tamil'
  );
  console.log('✅ indicwav2vec (FP32) Result in', Date.now() - tWav, 'ms:', {
    model: resWav.modelDisplayName,
    latency: resWav.modelLatencyMs,
    accuracy: resWav.accuracyPercent,
    rtf: resWav.rtf,
    cpu: resWav.cpuPercent,
    ram: resWav.memoryMb,
    transcript: resWav.transcript,
  });

  // 4b. Test ai4bharat/indicwav2vec-tamil-int8 (Compressed INT8)
  console.log('\n3b. Testing ai4bharat/indicwav2vec-tamil-int8 (Self-Hosted CPU Compressed INT8 CTC)...');
  const tWavInt8 = Date.now();
  const resWavInt8 = await voiceEngine.transcribeSingle(
    audioBuffer,
    'sarvam_sample_vijay.wav',
    'audio/wav',
    'ai4bharat/indicwav2vec-tamil-int8'
  );
  console.log('✅ indicwav2vec (INT8) Result in', Date.now() - tWavInt8, 'ms:', {
    model: resWavInt8.modelDisplayName,
    latency: resWavInt8.modelLatencyMs,
    accuracy: resWavInt8.accuracyPercent,
    rtf: resWavInt8.rtf,
    cpu: resWavInt8.cpuPercent,
    ram: resWavInt8.memoryMb,
    transcript: resWavInt8.transcript,
  });

  // 4c. Test dataoceanai/dolphin-tamil-int8 (Sherpa-ONNX INT8)
  console.log('\n3c. Testing dataoceanai/dolphin-tamil-int8 (Self-Hosted CPU Sherpa-ONNX INT8 CTC)...');
  const tDolphin = Date.now();
  const resDolphin = await voiceEngine.transcribeSingle(
    audioBuffer,
    'sarvam_sample_vijay.wav',
    'audio/wav',
    'dataoceanai/dolphin-tamil-int8'
  );
  console.log('✅ dolphin (INT8) Result in', Date.now() - tDolphin, 'ms:', {
    model: resDolphin.modelDisplayName,
    latency: resDolphin.modelLatencyMs,
    accuracy: resDolphin.accuracyPercent,
    rtf: resDolphin.rtf,
    cpu: resDolphin.cpuPercent,
    ram: resDolphin.memoryMb,
    transcript: resDolphin.transcript,
  });

  // 5. Test openai/whisper-tiny
  console.log('\n4. Testing openai/whisper-tiny (Self-Hosted CPU INT8 Baseline)...');
  const t1 = Date.now();
  const resTiny = await voiceEngine.transcribeSingle(
    audioBuffer,
    'sarvam_sample_vijay.wav',
    'audio/wav',
    'openai/whisper-tiny'
  );
  console.log('✅ whisper-tiny Result in', Date.now() - t1, 'ms:', {
    model: resTiny.modelDisplayName,
    latency: resTiny.modelLatencyMs,
    accuracy: resTiny.accuracyPercent,
    rtf: resTiny.rtf,
    cpu: resTiny.cpuPercent,
    ram: resTiny.memoryMb,
    transcript: resTiny.transcript,
  });

  // 6. Test Google Gemini Cloud
  console.log('\n5. Testing gemini-3.1-flash-lite (Cloud Multimodal)...');
  const t2 = Date.now();
  try {
    const resGemini = await voiceEngine.transcribeSingle(
      audioBuffer,
      'sarvam_sample_vijay.wav',
      'audio/wav',
      'gemini-3.1-flash-lite'
    );
    console.log('✅ Gemini Result in', Date.now() - t2, 'ms:', {
      model: resGemini.modelDisplayName,
      latency: resGemini.totalLatencyMs,
      intent: resGemini.intent,
      replyText: resGemini.replyText,
      transcript: resGemini.transcript,
    });
  } catch (err) {
    console.log('⚠️ Gemini test note (needs network):', err.message);
  }

  // 7. Test Multi-Model Comparison
  console.log('\n6. Testing Multi-Model Comparison Matrix...');
  const t3 = Date.now();
  const compRes = await voiceEngine.runComparison(audioBuffer, 'sarvam_sample_vijay.wav', 'audio/wav');
  console.log('✅ Comparison Complete in', Date.now() - t3, 'ms:');
  console.log('- Vasista Transcript:', compRes.vasista?.transcript, `(RAM: ${compRes.vasista?.memoryMb} MB)`);
  console.log('- IndicWav2Vec (FP32) Transcript:', compRes.indicwav2vec?.transcript, `(RAM: ${compRes.indicwav2vec?.memoryMb} MB)`);
  console.log('- IndicWav2Vec (INT8) Transcript:', compRes.indicwav2vec_int8?.transcript, `(RAM: ${compRes.indicwav2vec_int8?.memoryMb} MB)`);
  console.log('- Dolphin (INT8) Transcript:', compRes.dolphin?.transcript, `(RAM: ${compRes.dolphin?.memoryMb} MB)`);
  console.log('- Tiny Transcript:', compRes.tiny?.transcript, `(RAM: ${compRes.tiny?.memoryMb} MB)`);
  console.log('- Gemini Transcript:', compRes.gemini?.transcript || compRes.gemini?.error);

  console.log('\n🎉 ALL TESTS COMPLETED SUCCESSFULLY!');
}

runE2ETests().catch((err) => {
  console.error('❌ E2E Test Failed:', err);
  process.exit(1);
});
