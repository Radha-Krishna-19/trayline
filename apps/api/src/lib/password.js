import bcrypt from 'bcrypt';
import { COMMON_PASSWORDS } from './commonPasswords.js';

// ─────────────────────────────────────────────────────────────────────────────
// Passwords are HASHED, never encrypted.
//   encryption: reversible with a key  → whoever steals the key reads every password
//   hashing:    one-way fingerprint    → we can only CHECK a guess, never recover it
// bcrypt is deliberately SLOW (cost 12 ≈ 0.25 s) and adds a random salt per password,
// so a stolen database can't be cracked in bulk with precomputed tables.
// ─────────────────────────────────────────────────────────────────────────────

/**
 * @param {string} plain
 * @param {number} rounds bcrypt cost (12 in production, lower in tests for speed)
 */
export function hashPassword(plain, rounds) {
  return bcrypt.hash(plain, rounds);
}

export function verifyPassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

/**
 * A real hash of a random string. When the email doesn't exist, login still
 * runs one bcrypt compare against this, so "unknown email" takes as long as
 * "wrong password". Otherwise response TIME would reveal which emails exist.
 */
const DUMMY_HASH = bcrypt.hashSync('dummy-password-for-timing-safety', 10);

export function burnTimeVerify(plain) {
  return bcrypt.compare(plain, DUMMY_HASH);
}

/**
 * Reject passwords attackers try first. Returns a reason string, or null if OK.
 * (v2: check the Have I Been Pwned breach list via its k-anonymity API.)
 * @param {string} plain
 * @param {{ email?: string, name?: string }} context
 */
export function weakPasswordReason(plain, { email = '', name = '' } = {}) {
  const lower = plain.toLowerCase();
  if (COMMON_PASSWORDS.has(lower)) return 'This password is too common';
  if (/^(.)\1+$/.test(plain)) return 'Password cannot be one repeated character';
  const emailUser = email.split('@')[0]?.toLowerCase();
  if (emailUser && emailUser.length >= 4 && lower.includes(emailUser)) {
    return 'Password cannot contain your email name';
  }
  const first = name.trim().split(/\s+/)[0]?.toLowerCase();
  if (first && first.length >= 4 && lower.includes(first)) {
    return 'Password cannot contain your name';
  }
  return null;
}
