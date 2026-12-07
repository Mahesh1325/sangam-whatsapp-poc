require('dotenv').config();

module.exports = {
  PORT: process.env.PORT || 3000,
  VERIFY_TOKEN: process.env.VERIFY_TOKEN || 'sangam_poc_verify_2026',
  PHONE_NUMBER_ID: process.env.PHONE_NUMBER_ID,
  WHATSAPP_ACCESS_TOKEN: process.env.WHATSAPP_ACCESS_TOKEN,
  GRAPH_API_VERSION: process.env.GRAPH_API_VERSION || 'v21.0',
  FLOW_ID: process.env.FLOW_ID || '123456789012345',
  FLOW_MODE: process.env.FLOW_MODE || 'published',
  JWT_SECRET: process.env.JWT_SECRET || 'sangam_super_secure_jwt_secret_2026',
  SUPABASE_URL: process.env.SUPABASE_URL || '',
  SUPABASE_ANON_KEY: process.env.SUPABASE_ANON_KEY || '',
  GEMINI_API_KEY: process.env.GEMINI_API_KEY || '',
  SARVAM_API_KEY: process.env.SARVAM_API_KEY || '',
  VOICE_ENGINE_URL: (process.env.VOICE_ENGINE_URL || '').trim().replace(/\/+$/, ''),
  VOICE_ENGINE_AUTH_TYPE: (process.env.VOICE_ENGINE_AUTH_TYPE || '').trim().toLowerCase(),
  VOICE_ENGINE_AUTH_USER: (process.env.VOICE_ENGINE_AUTH_USER || '').trim(),
  VOICE_ENGINE_AUTH_PASS: (process.env.VOICE_ENGINE_AUTH_PASS || '').trim(),
  VOICE_ENGINE_BASIC_AUTH: (process.env.VOICE_ENGINE_BASIC_AUTH || '').trim(),
  VOICE_ENGINE_AUTH_HEADER: (process.env.VOICE_ENGINE_AUTH_HEADER || '').trim(),
  VOICE_ENGINE_API_KEY: (process.env.VOICE_ENGINE_API_KEY || '').trim(),
  VOICE_RATE_LIMIT_ENABLED: process.env.VOICE_RATE_LIMIT_ENABLED === 'true',
  VOICE_RATE_LIMIT_MAX: Math.max(1, parseInt(process.env.VOICE_RATE_LIMIT_MAX || '5', 10)),
  VOICE_RATE_LIMIT_WINDOW_MINUTES: Math.max(1, parseInt(process.env.VOICE_RATE_LIMIT_WINDOW_MINUTES || '10', 10)),
  MIN_AUDIO_BUFFER_BYTES: Math.max(0, parseInt(process.env.MIN_AUDIO_BUFFER_BYTES || '4000', 10)),
  get GRAPH_URL() {
    return `https://graph.facebook.com/${this.GRAPH_API_VERSION}/${this.PHONE_NUMBER_ID}/messages`;
  },
};
