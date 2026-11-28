// Shared with plugin A (orca-plugin/src), which bundles it: no zod, no ws, only node built-ins. The framing of the
// messages on the wire belongs next to this file too, so both sides read and write it the same way.
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** Nonces are 16 random bytes as hex on both sides; anything else is refused. */
export const NONCE = /^[0-9a-f]{32}$/;
export const newNonce = (): string => randomBytes(16).toString('hex');

/**
 * Handshake MACs: HMAC-SHA256 over a direction label and two fixed-length nonces, so an answer
 * can neither be reflected nor spliced into another session. A sends authMac(B's nonce, A's
 * nonce), B answers proofMac(A's nonce, B's nonce).
 */
export const authMac = (token: string, nonceB: string, nonceA: string): string =>
  createHmac('sha256', token)
    .update('orca-deck/auth/v1')
    .update(nonceB)
    .update(nonceA)
    .digest('hex');
export const proofMac = (token: string, nonceA: string, nonceB: string): string =>
  createHmac('sha256', token)
    .update('orca-deck/proof/v1')
    .update(nonceA)
    .update(nonceB)
    .digest('hex');

/** Constant-time comparison of a MAC that arrived with the one expected. */
export function macMatches(given: string, expected: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
