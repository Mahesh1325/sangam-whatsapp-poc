const env = require('../config/env');

/**
 * Low-level sender for Meta WhatsApp Cloud API
 */
async function sendWhatsAppMessage(payload) {
  try {
    const res = await fetch(env.GRAPH_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ messaging_product: 'whatsapp', ...payload }),
    });

    const data = await res.json();
    if (!res.ok) {
      console.error('WhatsApp API Error:', JSON.stringify(data, null, 2));
    }
    return data;
  } catch (err) {
    console.error('WhatsApp API network error:', err.message);
    return null;
  }
}

/**
 * Enforce Meta Cloud API body text bounds (Min 1 char, Max maxLen chars).
 */
function clampBodyText(text, maxLen = 1024) {
  const clean = String(text ?? '').trim() || ' ';
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, Math.max(1, maxLen - 3)).trimEnd()}...`;
}

/**
 * Send plain text message
 */
async function sendTextMessage(to, text) {
  return sendWhatsAppMessage({
    to,
    type: 'text',
    text: { body: clampBodyText(text, 4096) },
  });
}

/**
 * Send interactive reply buttons (max 3 buttons, button title max 20 chars, body max 1024 chars)
 */
async function sendReplyButtons(to, bodyText, buttons) {
  return sendWhatsAppMessage({
    to,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: clampBodyText(bodyText, 1024) },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: 'reply',
          reply: {
            id: b.id,
            title: b.title.slice(0, 20),
          },
        })),
      },
    },
  });
}

/**
 * Send interactive list message (sections with rows)
 */
async function sendListMessage(to, headerText, bodyText, footerText, buttonLabel, sections) {
  return sendWhatsAppMessage({
    to,
    type: 'interactive',
    interactive: {
      type: 'list',
      header: { type: 'text', text: headerText.slice(0, 60) },
      body: { text: clampBodyText(bodyText, 1024) },
      footer: { text: footerText.slice(0, 60) },
      action: {
        button: buttonLabel.slice(0, 20),
        sections,
      },
    },
  });
}

/**
 * Send WhatsApp Flow interactive message
 */
async function sendFlowMessage({
  to,
  headerText = 'Sangam Support Ticket',
  bodyText = 'Please tap below to open our interactive form and submit your support ticket details.',
  footerText = 'Sangam Community Association',
  ctaText = 'Raise Ticket',
  flowId = env.FLOW_ID,
  flowToken = env.FLOW_TOKEN,
  initialScreen = 'START',
  flowActionPayload = {},
}) {
  const payload = {
    to,
    type: 'interactive',
    interactive: {
      type: 'flow',
      header: {
        type: 'text',
        text: headerText.slice(0, 60),
      },
      body: {
        text: bodyText,
      },
      footer: {
        text: footerText.slice(0, 60),
      },
      action: {
        name: 'flow',
        parameters: {
          ...(env.FLOW_MODE === 'draft' ? { mode: 'draft' } : {}),
          flow_message_version: '3',
          flow_token: flowToken,
          flow_id: flowId,
          flow_cta: ctaText.slice(0, 20),
          flow_action: 'navigate',
          flow_action_payload: {
            screen: initialScreen,
            ...flowActionPayload,
          },
        },
      },
    },
  };

  return sendWhatsAppMessage(payload);
}

/**
 * Download media buffer (voice note, audio, image) from Meta Cloud API
 */
async function downloadMediaBuffer(mediaId) {
  try {
    const metaRes = await fetch(`https://graph.facebook.com/${env.GRAPH_API_VERSION}/${mediaId}`, {
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
      },
    });

    if (!metaRes.ok) {
      console.error(`[WhatsApp Media] Failed to get media metadata for ID ${mediaId}:`, metaRes.status, metaRes.statusText);
      return null;
    }

    const mediaInfo = await metaRes.json();
    const mediaUrl = mediaInfo.url;
    const mimeType = mediaInfo.mime_type || 'audio/ogg';

    if (!mediaUrl) {
      console.error('[WhatsApp Media] No direct download URL in Meta response for ID:', mediaId);
      return null;
    }

    // Download actual binary stream from CDN
    const fileRes = await fetch(mediaUrl, {
      headers: {
        Authorization: `Bearer ${env.WHATSAPP_ACCESS_TOKEN}`,
      },
    });

    if (!fileRes.ok) {
      console.error(`[WhatsApp Media] Failed to download media binary from ${mediaUrl}:`, fileRes.status, fileRes.statusText);
      return null;
    }

    const arrayBuffer = await fileRes.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    console.log(`📥 [WhatsApp Media] Downloaded ${buffer.length} bytes (${mimeType}) for media ID: ${mediaId}`);
    return {
      buffer,
      mimeType,
      fileSize: mediaInfo.file_size,
    };
  } catch (err) {
    console.error('[WhatsApp Media] Network/download error:', err.message);
    return null;
  }
}

/**
 * Send 3-Button Main Menu
 */
async function sendMainMenu(to, customGreeting) {
  const greeting = customGreeting || 'Welcome to Sangam Support! How can we help you today?';
  return sendReplyButtons(to, greeting, [
    { id: 'MENU_INFO', title: 'Info' },
    { id: 'MENU_UPDATE', title: 'Update Details' },
    { id: 'MENU_TICKET', title: 'Raise a Ticket' },
  ]);
}

module.exports = {
  sendWhatsAppMessage,
  sendTextMessage,
  sendReplyButtons,
  sendListMessage,
  sendFlowMessage,
  sendMainMenu,
  downloadMediaBuffer,
};
