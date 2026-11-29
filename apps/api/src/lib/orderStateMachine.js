import { ORDER_STATUS as S } from '@trayline/shared';

// ─────────────────────────────────────────────────────────────────────────────
// The order state machine (SPEC §4.8). The ONLY place that decides which
// status changes are allowed, and by whom.
//
//   PLACED ──staff──▶ PREPARING ──staff──▶ READY ──staff (OTP)──▶ COLLECTED
//     │                  │                   │
//     │ customer/staff   │ staff             │ system (not collected in time)
//     ▼                  ▼                   ▼
//  CANCELLED          CANCELLED           EXPIRED
//
// COLLECTED, CANCELLED and EXPIRED are final: nothing leaves them.
// ─────────────────────────────────────────────────────────────────────────────

/** @typedef {'customer' | 'staff' | 'system'} Actor */

const TRANSITIONS = {
  [S.PLACED]: { [S.PREPARING]: ['staff'], [S.CANCELLED]: ['customer', 'staff'] },
  [S.PREPARING]: { [S.READY]: ['staff'], [S.CANCELLED]: ['staff'] },
  [S.READY]: { [S.COLLECTED]: ['staff'], [S.EXPIRED]: ['system'] },
  [S.COLLECTED]: {},
  [S.CANCELLED]: {},
  [S.EXPIRED]: {},
};

/**
 * @param {string} from current status
 * @param {string} to wanted status
 * @param {Actor} actor who is asking
 */
export function canTransition(from, to, actor) {
  return TRANSITIONS[from]?.[to]?.includes(actor) ?? false;
}

/** Statuses that still need the kitchen's attention (and count as "active"). */
export const ACTIVE_STATUSES = Object.freeze([S.PLACED, S.PREPARING, S.READY]);

/** Kitchen steps that can be undone within a few seconds (a mis-tap). */
export const UNDOABLE = Object.freeze({ [S.PREPARING]: S.PLACED, [S.READY]: S.PREPARING });
