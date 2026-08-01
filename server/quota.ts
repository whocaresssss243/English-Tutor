/**
 * Distinguishing a per-model quota error from the project-wide spend cap.
 *
 * Both surface as the same 429 RESOURCE_EXHAUSTED status from the Gemini API
 * — Google does not publish a structured field that separates them. This
 * matters because only one of the two is something a DIFFERENT model's
 * separate quota can route around:
 *
 * - A per-model request-quota error (RPD/RPM/TPM) is specific to the model
 *   that was called. A different model, with its own quota bucket, can serve
 *   the request instead.
 * - A spend-cap error is project-wide. It blocks every model equally, so
 *   retrying on a different model just fails again identically — wasted
 *   latency, and a second request burned against whatever's left of the cap.
 *
 * isSpendCapError() matches the SPECIFIC spend-cap message, verified twice
 * against the real API in the same session this was written, byte-for-byte
 * identical both times:
 *   "Your project has exceeded its monthly spending cap. Please go to
 *    AI Studio at https://ai.studio/spend to manage your project spend cap."
 *
 * This message-text match is the best signal available. If Google ever
 * changes the wording, isSpendCapError stops matching and every 429 falls
 * through to isQuotaError — the safe failure direction (one wasted retry
 * attempt, not a missed fallback).
 *
 * Extracted to its own module, separate from server.ts, specifically so it
 * can be unit-tested (scripts/verify-pedagogy.ts) without booting the
 * express server or touching the network.
 */

import { ApiError } from '@google/genai';

export function isSpendCapError(err: unknown): boolean {
  const message = err instanceof Error ? err.message : String(err);
  return message.includes('spending cap') || message.includes('spend cap');
}

export function isQuotaError(err: unknown): boolean {
  return err instanceof ApiError && err.status === 429;
}
