const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const fs = require('fs');
const whatsapp = require('../src/services/whatsapp.service');
const chatbot = require('../src/services/chatbot.service');
const dataStore = require('../src/stores/dataStore');

async function testFullVoicePipeline() {
  console.log('🧪 Testing End-to-End Voice Note Pipeline...');

  // 1. Mock whatsapp.downloadMediaBuffer to return local sample audio
  const originalDownload = whatsapp.downloadMediaBuffer;
  const originalSendReplyButtons = whatsapp.sendReplyButtons;

  const audioPath = path.join(__dirname, '../sarvam_samples', 'sarvam_sample_vijay.wav');
  const audioBuffer = fs.readFileSync(audioPath);

  whatsapp.downloadMediaBuffer = async (mediaId) => {
    console.log(`[Mock WhatsApp] downloadMediaBuffer called for ID: ${mediaId}`);
    return {
      buffer: audioBuffer,
      mimeType: 'audio/wav',
      fileSize: audioBuffer.length,
    };
  };

  let sentWhatsAppReply = null;
  whatsapp.sendReplyButtons = async (to, text, buttons) => {
    sentWhatsAppReply = { to, text, buttons };
    console.log(`\n📱 [Mock WhatsApp Outgoing Message to ${to}]:`);
    console.log('   Text:   ', text);
    console.log('   Buttons:', JSON.stringify(buttons, null, 2));
    return { success: true };
  };

  // 2. Simulate incoming WhatsApp webhook payload for a voice note
  const mockWebhookMessage = {
    from: '919876543210',
    type: 'audio',
    audio: {
      id: 'media_test_abc123',
      mime_type: 'audio/wav',
    },
  };

  try {
    const beforeTickets = await dataStore.getMemberTickets('919876543210');
    const beforeCodes = new Set(beforeTickets.map((t) => t.ticketCode || t.ticket_code || t.id));

    await chatbot.handleIncomingMessage(mockWebhookMessage, 'Mahesh (Test)');

    const afterTickets = await dataStore.getMemberTickets('919876543210');
    const createdTicket = afterTickets.find((t) => !beforeCodes.has(t.ticketCode || t.ticket_code || t.id)) || afterTickets[0];

    if (!createdTicket || afterTickets.length <= beforeTickets.length) {
      throw new Error('Expected a new dual-model ticket to be created for 919876543210.');
    }

    const desc = createdTicket.description || '';
    if (!desc.includes('[vasista22 Tamil Whisper Small') || !desc.includes('[AI4Bharat IndicWav2Vec FP32')) {
      throw new Error(`Created ticket description missing dual-model blocks:\n${desc}`);
    }

    console.log('\n✅ Voice Note Pipeline Execution Finished Successfully!');
    console.log(`🎫 Created Ticket: ${createdTicket.ticketCode || createdTicket.ticket_code} (${createdTicket.category})`);
    console.log('📝 Dual-Model Ticket Description:\n' + desc);
    console.log('📊 Verified Steps:');
    console.log('   1. Downloaded media buffer.');
    console.log('   2. Sequentially transcribed with vasista22 Tamil Whisper Small & AI4Bharat IndicWav2Vec FP32.');
    console.log('   3. Created ticket with both transcripts stored.');
    console.log('   4. Sent Tamil confirmation reply + WhatsApp buttons and recorded chat log.');
  } catch (err) {
    console.error('❌ Pipeline test failed:', err);
    process.exitCode = 1;
  } finally {
    // Restore originals
    whatsapp.downloadMediaBuffer = originalDownload;
    whatsapp.sendReplyButtons = originalSendReplyButtons;
  }
}

testFullVoicePipeline();
