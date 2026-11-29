import { createHmac, timingSafeEqual } from 'node:crypto';

// ─────────────────────────────────────────────────────────────────────────────
// Pickup OTP: a 4-digit code the customer shows at the counter.
//
// Nothing is stored at all: the code is DERIVED from the order id with an HMAC
// (a keyed hash) using a server secret:   otp = HMAC(secret, orderId) mod 10000
//   - the customer's app can always show it again (no "lost code")
//   - a stolen database contains no codes (you'd also need the server secret)
//   - staff screens never receive it; staff can only CHECK what the customer says
// 4 digits are guessable (10,000 options), so attempts are limited per order.
// ─────────────────────────────────────────────────────────────────────────────

export const MAX_OTP_ATTEMPTS = 5;

/** @returns {string} always 4 digits, e.g. "0427" */
export function pickupOtp(orderId, secret) {
  const digest = createHmac('sha256', secret).update(`pickup-otp:${orderId}`).digest();
  return String(digest.readUInt32BE(0) % 10_000).padStart(4, '0');
}

/** Constant-time comparison: response time doesn't reveal how many digits matched. */
export function otpMatches(orderId, secret, attempt) {
  const expected = Buffer.from(pickupOtp(orderId, secret));
  const given = Buffer.from(String(attempt));
  return given.length === expected.length && timingSafeEqual(given, expected);
}
