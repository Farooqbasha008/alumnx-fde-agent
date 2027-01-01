'use strict';

const GEMINI_PROVIDER = process.env.GEMINI_PROVIDER || 'google';
const USE_ALUMNX_GATEWAY = GEMINI_PROVIDER === 'alumnx_gateway';
const GATEWAY_SAFE_MODE = USE_ALUMNX_GATEWAY;
const RESUME_PROCESSING_ENABLED = !GATEWAY_SAFE_MODE && process.env.RESUME_PROCESSING_ENABLED !== 'false';

// The gateway preview accepts only fixed, public Alumnx questions. Keeping this
// allowlist server-side prevents arbitrary or personal text from reaching the
// gateway, even if a caller bypasses the browser UI.
const SAFE_GATEWAY_QUESTIONS = new Set([
  'What programs do you offer?',
  'Fees and dates?',
  'How does placement support work?',
  'What is the FDE Talent Hunt?'
]);

module.exports = {
  GEMINI_PROVIDER,
  USE_ALUMNX_GATEWAY,
  GATEWAY_SAFE_MODE,
  RESUME_PROCESSING_ENABLED,
  SAFE_GATEWAY_QUESTIONS
};
