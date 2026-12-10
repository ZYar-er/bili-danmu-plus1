import { CONFIG } from '../config.js';
import { state } from '../state.js';

export function canSend(now) {
  if (!CONFIG.enableSendCooldown) return true;
  return now - state.lastSendAt >= CONFIG.cooldownMs;
}
