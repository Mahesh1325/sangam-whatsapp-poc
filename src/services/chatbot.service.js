const dataStore = require('../stores/dataStore');
const whatsapp = require('./whatsapp.service');
const voiceEngine = require('./voiceEngine.service');
const env = require('../config/env');

// Anti-Spam & Token Optimization Guards (all configurable via .env)
const VOICE_RATE_LIMIT_ENABLED = env.VOICE_RATE_LIMIT_ENABLED;
const voiceRateLimits = new Map(); // phone -> [timestamp1, timestamp2, ...]
const MAX_VOICE_NOTES_PER_WINDOW = env.VOICE_RATE_LIMIT_MAX;
const RATE_LIMIT_WINDOW_MS = env.VOICE_RATE_LIMIT_WINDOW_MINUTES * 60 * 1000;
const MIN_AUDIO_BUFFER_BYTES = env.MIN_AUDIO_BUFFER_BYTES;

/**
 * Chatbot Service: Handles incoming message logic and conversation state transitions
 */
class ChatbotService {
  /**
   * Helper: Check if a user has exceeded voice note rate limits (Anti-Spam Guard)
   */
  checkVoiceRateLimit(phone) {
    const now = Date.now();
    const timestamps = (voiceRateLimits.get(phone) || []).filter(
      (ts) => now - ts < RATE_LIMIT_WINDOW_MS
    );

    if (timestamps.length >= MAX_VOICE_NOTES_PER_WINDOW) {
      const oldestInWindow = timestamps[0];
      const waitMinutes = Math.ceil((oldestInWindow + RATE_LIMIT_WINDOW_MS - now) / 60000);
      return { allowed: false, waitMinutes: Math.max(1, waitMinutes) };
    }

    timestamps.push(now);
    voiceRateLimits.set(phone, timestamps);
    return { allowed: true };
  }

  /**
   * Main entrypoint for processing any incoming message from WhatsApp Webhook
   */
  async handleIncomingMessage(message, profileName = null) {
    if (!message) return;

    const phone = message.from;

    // 0. Handle Audio / Voice Note messages (Pipeline 1: Gemini Multimodal)
    if (message.type === 'audio' || message.audio) {
      await this.handleIncomingVoiceNote(phone, message, profileName);
      return;
    }

    const rawText = message.text?.body?.trim() || '';
    const textLower = rawText.toLowerCase();

    // Extract ID if an interactive button or list item was clicked
    const interactive = message.interactive;
    const actionId = interactive?.button_reply?.id || interactive?.list_reply?.id;
    const session = dataStore.getSession(phone);

    console.log(`📩 [Chatbot] From ${phone} (${profileName || 'Unknown'}) | Action: ${actionId || interactive?.type || 'none'} | Step: ${session.step} | Text: "${rawText}"`);

    // Log user message to Live Chat Store with profile name
    const userDisplayMsg = rawText || (actionId ? `[Button/Option: ${actionId}]` : (interactive?.type === 'nfm_reply' ? '[Flow Submitted]' : '[Media/Other]'));
    await dataStore.addChatMessage({ 
      phone, 
      sender: 'user', 
      text: userDisplayMsg,
      name: profileName
    });

    // 1. Global Reset / Navigation Commands
    if (actionId === 'MENU_MAIN' || ['hi', 'hello', 'menu', 'start', 'help', 'main menu'].includes(textLower)) {
      dataStore.clearSession(phone);
      await whatsapp.sendMainMenu(phone);
      return;
    }

    // 2. Check My Tickets Command or Button
    if (actionId === 'CHECK_MY_TICKETS' || ['my tickets', 'check tickets', 'check my tickets', 'tickets', 'status'].includes(textLower)) {
      dataStore.clearSession(phone);
      await this.handleCheckMyTickets(phone);
      return;
    }

    // 3. WhatsApp Flow Completion Reply (nfm_reply)
    if (interactive?.type === 'nfm_reply') {
      await this.handleFlowCompletionReply(phone, interactive.nfm_reply);
      return;
    }

    // 4. Trigger WhatsApp Flow for Tickets
    if (actionId === 'MENU_TICKET' || ['ticket', 'raise ticket', 'raise a ticket', 'support ticket'].includes(textLower)) {
      dataStore.clearSession(phone);
      await this.sendTicketFlow(phone);
      return;
    }

    // 5. Main Menu Button Actions
    if (actionId === 'MENU_INFO') {
      dataStore.setSession(phone, { step: 'IN_INFO_MENU' });
      await this.sendInfoList(phone);
      return;
    }

    if (actionId === 'MENU_UPDATE') {
      dataStore.setSession(phone, { step: 'AWAITING_UPDATE_CATEGORY' });
      await this.sendUpdateCategoryButtons(phone);
      return;
    }

    // 6. "Info" Topic Selections (from List Message)
    if (['INFO_MEMBERSHIP', 'INFO_EVENTS', 'INFO_OFFICE'].includes(actionId)) {
      await this.handleInfoTopicSelection(phone, actionId);
      return;
    }

    // 7. "Update Details" - Step 1: Category Selection
    if (['UPD_PHONE_EMAIL', 'UPD_ADDRESS', 'UPD_FAMILY'].includes(actionId)) {
      await this.handleUpdateCategoryChosen(phone, actionId);
      return;
    }

    // 8. Multi-step Text Input Processing (Update Details)
    if (session.step === 'AWAITING_UPDATE_TEXT' && rawText) {
      await this.handleUpdateTextReceived(phone, session, rawText);
      return;
    }

    // Fallback ticket text reply handler (if session was previously waiting for description)
    if (session.step === 'AWAITING_TICKET_DESC' && rawText) {
      await this.handleTicketDescriptionReceived(phone, session, rawText);
      return;
    }

    // 9. Fallback for unrecognized text or messages
    dataStore.setSession(phone, { step: 'MAIN_MENU' });
    await whatsapp.sendMainMenu(
      phone,
      `Hello! We received your message: "${rawText.slice(0, 45)}"\n\nPlease select an option from the menu below:`
    );
  }

  // --- Handlers for WhatsApp Flow (Requirement 4) ---
  async sendTicketFlow(phone) {
    const flowId = env.FLOW_ID || '123456789012345';
    // Generate a unique per-user token and map it in dataStore
    const flowToken = `flow_${phone}_${Date.now()}`;
    dataStore.saveFlowSession(flowToken, phone);

    console.log(`🚀 [Chatbot] Sending WhatsApp Flow interactive message to ${phone}`);
    console.log(`   • Flow ID:    ${flowId}`);
    console.log(`   • Flow Token: ${flowToken} (tied to member: +${phone})`);

    return whatsapp.sendFlowMessage({
      to: phone,
      headerText: 'Sangam Support Ticket',
      bodyText: 'Please tap the button below to open our interactive form and submit your support ticket details.',
      footerText: 'Sangam Community Association',
      ctaText: 'Raise Ticket',
      flowId,
      flowToken,
      initialScreen: 'TICKET_SCREEN',
    });
  }

  async handleFlowCompletionReply(phone, nfmReply) {
    let responseData = {};
    try {
      responseData = JSON.parse(nfmReply?.response_json || '{}');
    } catch (err) {
      console.warn('Could not parse nfm_reply response_json:', nfmReply?.response_json);
    }

    console.log('📋 [Chatbot] Flow completed by member (nfm_reply):', responseData);

    const category = responseData.category || 'General';
    const description = responseData.description || 'Submitted via WhatsApp Flow';

    // If ticket was not already created by flow endpoint, create it now
    let ticketCode = responseData.ticket_id;
    if (!ticketCode) {
      const newTicket = await dataStore.createTicket({
        phone,
        category,
        description,
      });
      ticketCode = newTicket.ticketCode;
    }

    await whatsapp.sendReplyButtons(
      phone,
      `✅ Your support ticket *#${ticketCode}* has been submitted via WhatsApp Flow!\n\n• *Category:* ${category}\n• *Status:* 🟢 OPEN\n\nOur administration team will review and update you shortly.`,
      [
        { id: 'CHECK_MY_TICKETS', title: 'Check My Tickets' },
        { id: 'MENU_MAIN', title: 'Main Menu' },
      ]
    );
  }

  // --- Handlers for Info Flow ---
  async sendInfoList(phone) {
    return whatsapp.sendListMessage(
      phone,
      'Sangam Information',
      'Please select a topic from the list below to view details:',
      'Sangam Community Support',
      'View Topics',
      [
        {
          title: 'Information Directory',
          rows: [
            {
              id: 'INFO_MEMBERSHIP',
              title: 'Membership & Renewal',
              description: 'Rules, annual fees & renewal dates',
            },
            {
              id: 'INFO_EVENTS',
              title: 'Events & Meetings',
              description: 'Upcoming community schedule & meetings',
            },
            {
              id: 'INFO_OFFICE',
              title: 'Office Contact',
              description: 'Office hours, address & helpline info',
            },
          ],
        },
      ]
    );
  }

  async handleInfoTopicSelection(phone, topicId) {
    dataStore.clearSession(phone);

    if (topicId === 'INFO_MEMBERSHIP') {
      await whatsapp.sendReplyButtons(
        phone,
        '📜 *Sangam Membership & Renewal*\n\n' +
        '• *Renewal Window:* Annual renewal is due by March 31st each year.\n' +
        '• *Member Privileges:* Access to community hall, cultural festival passes, library, and AGM voting rights.\n' +
        '• *Fee Structure:* Annual Membership: ₹1,000/yr | Life Membership: ₹10,000 one-time.\n' +
        '• *Payment Options:* Pay online via the Sangam portal or at our Sangam Bhavan office counter.',
        [
          { id: 'MENU_MAIN', title: 'Main Menu' },
          { id: 'MENU_TICKET', title: 'Raise a Ticket' },
        ]
      );
      return;
    }

    if (topicId === 'INFO_EVENTS') {
      await whatsapp.sendReplyButtons(
        phone,
        '📅 *Upcoming Sangam Events & Meetings*\n\n' +
        '1. *Monthly Committee Meeting:* 1st Sunday of every month at 10:30 AM (Sangam Bhavan).\n' +
        '2. *Annual Cultural Fest & Dinner:* Dec 15–16 at Community Grounds.\n' +
        '3. *Youth Badminton Tournament:* Next Saturday, 8:00 AM onwards.\n\n' +
        'All members and their families are warmly welcome to participate!',
        [
          { id: 'MENU_MAIN', title: 'Main Menu' },
          { id: 'MENU_TICKET', title: 'Raise a Ticket' },
        ]
      );
      return;
    }

    if (topicId === 'INFO_OFFICE') {
      await whatsapp.sendReplyButtons(
        phone,
        '🏢 *Sangam Office Contact & Helpline*\n\n' +
        '• *Address:* Sangam Bhavan, 2nd Main Road, Sector 4\n' +
        '• *Working Hours:* Monday – Saturday | 9:00 AM – 6:00 PM (Closed Sundays)\n' +
        '• *Helpline:* +91 98765 43210\n' +
        '• *Support Email:* support@sangam.org\n' +
        '• *Secretary Desk:* Available Tue & Thu (4:00 PM – 6:00 PM)',
        [
          { id: 'MENU_MAIN', title: 'Main Menu' },
          { id: 'MENU_TICKET', title: 'Raise a Ticket' },
        ]
      );
      return;
    }
  }

  // --- Handlers for Update Details Flow ---
  async sendUpdateCategoryButtons(phone) {
    return whatsapp.sendReplyButtons(
      phone,
      '📝 *Update Member Details*\n\nPlease select which information you would like to update:',
      [
        { id: 'UPD_PHONE_EMAIL', title: 'Phone / Email' },
        { id: 'UPD_ADDRESS', title: 'Address' },
        { id: 'UPD_FAMILY', title: 'Family Info' },
      ]
    );
  }

  async handleUpdateCategoryChosen(phone, actionId) {
    const categoryMap = {
      UPD_PHONE_EMAIL: 'Phone / Email',
      UPD_ADDRESS: 'Address',
      UPD_FAMILY: 'Family Info',
    };
    const chosenCategory = categoryMap[actionId];
    dataStore.setSession(phone, { step: 'AWAITING_UPDATE_TEXT', category: chosenCategory });

    let prompt = '';
    if (chosenCategory === 'Phone / Email') {
      prompt = '✏️ *Update Phone / Email*\n\nPlease reply with your new phone number and/or email address:';
    } else if (chosenCategory === 'Address') {
      prompt = '✏️ *Update Address*\n\nPlease reply with your new full residential/postal address:';
    } else {
      prompt = '✏️ *Update Family Info*\n\nPlease reply with the updated family details (Names, Relationships, Age/DOB):';
    }

    await whatsapp.sendTextMessage(phone, prompt);
  }

  async handleUpdateTextReceived(phone, session, text) {
    const updateRecord = dataStore.addMemberUpdate({
      phone,
      category: session.category || 'General',
      details: text,
    });
    dataStore.clearSession(phone);

    console.log('📌 [Chatbot] Member update recorded:', updateRecord);

    await whatsapp.sendReplyButtons(
      phone,
      `✅ *Update Request Recorded!*\n\n` +
      `• *Category:* ${updateRecord.category}\n` +
      `• *Details:* ${text}\n\n` +
      `Our administration desk has logged your request and will verify your records within 24 hours.`,
      [
        { id: 'MENU_MAIN', title: 'Main Menu' },
        { id: 'CHECK_MY_TICKETS', title: 'Check My Tickets' },
      ]
    );
  }

  async handleTicketDescriptionReceived(phone, session, description) {
    const newTicket = await dataStore.createTicket({
      phone,
      category: session.category || 'General',
      description,
    });
    dataStore.clearSession(phone);

    console.log('🆕 [Chatbot] New ticket created via text:', newTicket);

    await whatsapp.sendReplyButtons(
      phone,
      `✅ Ticket *#${newTicket.ticketCode}* created successfully!\n\n` +
      `• *Category:* ${newTicket.category}\n` +
      `• *Issue:* ${description}\n` +
      `• *Status:* 🟢 OPEN\n\n` +
      `Our support team has been notified. You can track this ticket anytime using the button below.`,
      [
        { id: 'CHECK_MY_TICKETS', title: 'Check My Tickets' },
        { id: 'MENU_MAIN', title: 'Main Menu' },
      ]
    );
  }

  // --- Handlers for Check My Tickets Flow ---
  async handleCheckMyTickets(phone) {
    const userTickets = await dataStore.getMemberTickets(phone);

    if (userTickets.length === 0) {
      await whatsapp.sendReplyButtons(
        phone,
        '📋 *Sangam Ticket History*\n\nYou do not have any registered support tickets under this phone number.',
        [
          { id: 'MENU_TICKET', title: 'Raise a Ticket' },
          { id: 'MENU_MAIN', title: 'Main Menu' },
        ]
      );
      return;
    }

    const header = `📋 *Your Support Tickets (${userTickets.length})*\n\n`;
    const recent = userTickets.slice(0, 5);
    const blocks = [];

    for (const t of recent) {
      const statusIcon = t.status === 'OPEN' ? '🟢 *OPEN*' : '⚪ *CLOSED*';
      const rawIssue = String(t.description || t.query || '').replace(/\s+/g, ' ').trim();
      const issuePreview = rawIssue.length > 95 ? `${rawIssue.slice(0, 92)}...` : rawIssue;
      const formattedDate = new Date(t.createdAt).toLocaleDateString('en-IN', {
        day: 'numeric',
        month: 'short',
        hour: '2-digit',
        minute: '2-digit',
      });

      let block = `🎫 *#${t.ticketCode}* • ${statusIcon}\n`;
      block += `• *Category:* ${t.category}\n`;
      block += `• *Issue:* ${issuePreview || '—'}\n`;
      if (t.status === 'CLOSED' && t.remarks) {
        const cleanRemarks = String(t.remarks).replace(/\s+/g, ' ').trim();
        const remarksPreview = cleanRemarks.length > 80 ? `${cleanRemarks.slice(0, 77)}...` : cleanRemarks;
        block += `• *Admin Remarks:* ${remarksPreview}\n`;
      }
      block += `• *Date:* ${formattedDate}\n\n`;
      blocks.push(block);
    }

    // Meta WhatsApp interactive reply body limit is 1024 chars: pack complete ticket blocks cleanly
    let summaryText = header;
    let shownCount = 0;
    for (const block of blocks) {
      const remainingAfterThis = userTickets.length - (shownCount + 1);
      const footerReserve = remainingAfterThis > 0 ? 45 : 0;
      if (summaryText.length + block.length + footerReserve > 1024 && shownCount > 0) {
        break;
      }
      summaryText += block;
      shownCount += 1;
    }

    const hiddenCount = userTickets.length - shownCount;
    if (hiddenCount > 0) {
      summaryText += `_...and ${hiddenCount} older ticket(s)._`;
    }

    await whatsapp.sendReplyButtons(phone, summaryText.trim(), [
      { id: 'MENU_TICKET', title: 'Raise a Ticket' },
      { id: 'MENU_MAIN', title: 'Main Menu' },
    ]);
  }

  // --- Handlers for Voice Notes (Self-Hosted vasista22 Tamil Whisper -> Ticket) ---
  async handleIncomingVoiceNote(phone, message, profileName) {
    const audioObj = message.audio;
    const mediaId = audioObj?.id;
    const mimeType = audioObj?.mime_type || 'audio/ogg';

    console.log(`🎙️ [Chatbot] Voice note received from ${phone} (${profileName || 'Unknown'}) | Media ID: ${mediaId} | Mime: ${mimeType}`);

    // Guard 1: Anti-Spam / Rate Limit (bypassed while VOICE_RATE_LIMIT_ENABLED is false for testing)
    if (VOICE_RATE_LIMIT_ENABLED) {
      const rateCheck = this.checkVoiceRateLimit(phone);
      if (!rateCheck.allowed) {
        console.warn(`⏳ [Chatbot] Rate limit exceeded for ${phone}. Max ${MAX_VOICE_NOTES_PER_WINDOW} notes per 10m.`);
        await whatsapp.sendReplyButtons(
          phone,
          `You have sent multiple voice messages in a short time. Please wait ${rateCheck.waitMinutes} minute(s) before sending another voice note, or tap an option below:`,
          [
            { id: 'MENU_MAIN', title: 'Main Menu' },
            { id: 'MENU_TICKET', title: 'Raise Ticket' },
          ]
        );
        return;
      }
    }

    if (!mediaId) {
      await whatsapp.sendTextMessage(phone, 'Sorry, we could not retrieve your voice note ID. Please try again.');
      return;
    }

    // 1. Download media binary from WhatsApp Cloud API
    const media = await whatsapp.downloadMediaBuffer(mediaId);
    if (!media || !media.buffer) {
      await whatsapp.sendReplyButtons(
        phone,
        'Sorry, we were unable to download your voice note. Please send it again or explore the menu below:',
        [{ id: 'MENU_MAIN', title: 'Main Menu' }]
      );
      return;
    }

    // Guard 2: Filter Blank / Accidental Short Audio (< ~1.5s / 4KB)
    if (media.buffer.length < MIN_AUDIO_BUFFER_BYTES) {
      console.warn(`⚠️ [Chatbot] Audio from ${phone} too short/empty (${media.buffer.length} bytes). Skipping ASR.`);
      await whatsapp.sendReplyButtons(
        phone,
        'Your voice note was too short or unclear. Please record your complete message again, or choose an option below:',
        [{ id: 'MENU_MAIN', title: 'Main Menu' }]
      );
      return;
    }

    // 2. Transcribe using self-hosted vasista22/whisper-tamil-small (auto-chunked at pauses > 12s)
    const result = await voiceEngine.transcribeWhatsAppVoice(
      media.buffer,
      media.mimeType || mimeType,
      { maxDurationSeconds: env.VOICE_MAX_DURATION_SECONDS }
    );

    if (result?.errorCode === 'VOICE_DURATION_EXCEEDED') {
      await whatsapp.sendReplyButtons(
        phone,
        `Your voice note (${Math.round(result.durationSeconds)}s) exceeds the ${result.maxDurationSeconds}-second limit. Please send a shorter voice note or use the ticket form below:`,
        [
          { id: 'MENU_TICKET', title: 'Raise Ticket' },
          { id: 'MENU_MAIN', title: 'Main Menu' },
        ]
      );
      return;
    }

    const transcript = !result?.error ? result?.transcript?.trim() : '';

    if (!transcript) {
      await whatsapp.sendReplyButtons(
        phone,
        'Sorry, we encountered an issue transcribing your voice note. Please send it again or use the ticket form below:',
        [
          { id: 'MENU_TICKET', title: 'Raise Ticket' },
          { id: 'MENU_MAIN', title: 'Main Menu' },
        ]
      );
      return;
    }

    // 3. Automatically create ticket storing only the transcribed message (no model name)
    let newTicket = null;
    try {
      newTicket = await dataStore.createTicket({
        phone,
        category: 'Voice Support',
        description: transcript,
      });
      console.log(`🎫 [Chatbot] Auto-created voice ticket #${newTicket.ticketCode}`);
    } catch (err) {
      console.error('Error auto-creating ticket from voice:', err.message);
    }

    // 4. Log transcribed message into Live Chat
    const userVoiceText = `🎤 [Voice Note → Ticket #${newTicket?.ticketCode || 'NEW'}]\n${transcript}`;
    await dataStore.addChatMessage({
      phone,
      sender: 'user',
      text: userVoiceText,
      name: profileName,
    });

    // 5. Send clean confirmation back to WhatsApp user (keep within 1024-char interactive limit)
    const msgPreview = transcript.length > 700 ? `${transcript.slice(0, 697)}...` : transcript;
    const replyText = newTicket
      ? `✅ Thank you! Your voice support ticket *#${newTicket.ticketCode}* has been registered.\n\n` +
        `• *Category:* Voice Support\n` +
        `• *Message:* "${msgPreview}"\n` +
        `• *Status:* 🟢 OPEN\n\n` +
        `Our support team will review your request and update you shortly.`
      : `Thank you for your voice message ("${msgPreview}"). Our support team has received it and will respond shortly.`;

    const buttons = [
      { id: 'CHECK_MY_TICKETS', title: 'Check My Tickets' },
      { id: 'MENU_MAIN', title: 'Main Menu' },
    ];

    await whatsapp.sendReplyButtons(phone, replyText, buttons);

    // 6. Log bot reply to Live Chat
    await dataStore.addChatMessage({
      phone,
      sender: 'bot',
      text: replyText,
      name: 'Sangam Bot',
    });
  }
}

module.exports = new ChatbotService();
