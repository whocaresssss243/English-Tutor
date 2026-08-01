/**
 * Request authentication and rate limiting for the API routes.
 *
 * These routes spend money on the operator's Gemini quota, so they must not be
 * open to the internet. Every request has to carry a Firebase ID token from a
 * signed-in user.
 */

import type { NextFunction, Request, Response } from 'express';

export interface AuthedRequest extends Request {
  uid?: string;
  userEmail?: string;
}

type TokenVerifier = (idToken: string) => Promise<{ uid: string; email?: string }>;

let verifier: TokenVerifier | null = null;
let verifierReady = false;
let verifierError: string | null = null;

/**
 * Initialise Firebase Admin using Application Default Credentials.
 *
 * On Cloud Run this works with no configuration — the runtime service account
 * and project id come from the metadata server. Locally it needs either
 * GOOGLE_APPLICATION_CREDENTIALS or `gcloud auth application-default login`.
 */
export async function initAuth(): Promise<void> {
  try {
    const admin = await import('firebase-admin/app');
    const adminAuth = await import('firebase-admin/auth');

    const projectId =
      process.env.FIREBASE_PROJECT_ID ||
      process.env.GOOGLE_CLOUD_PROJECT ||
      process.env.GCLOUD_PROJECT;

    const apps = admin.getApps();
    const app =
      apps.length > 0
        ? apps[0]
        : admin.initializeApp({
            credential: admin.applicationDefault(),
            ...(projectId ? { projectId } : {}),
          });

    const auth = adminAuth.getAuth(app);
    verifier = async (idToken: string) => {
      const decoded = await auth.verifyIdToken(idToken);
      return { uid: decoded.uid, email: decoded.email };
    };
    verifierReady = true;
    console.log('[auth] Firebase Admin initialised — API routes require a valid ID token.');
  } catch (err) {
    verifierError = err instanceof Error ? err.message : String(err);
    verifierReady = false;
    console.warn(
      `[auth] Firebase Admin could not initialise (${verifierError}).\n` +
        `[auth] API routes will REFUSE requests in production.\n` +
        `[auth] Set GOOGLE_APPLICATION_CREDENTIALS or run on a Google service account.`,
    );
  }
}

/**
 * Simple in-memory sliding-window limiter.
 *
 * Per-process only, so it resets on restart and does not coordinate across
 * instances. That is acceptable as a backstop against runaway cost; it is not a
 * substitute for the auth check above.
 */
class RateLimiter {
  private hits = new Map<string, number[]>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  check(key: string, now: number): boolean {
    const times = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (times.length >= this.limit) {
      this.hits.set(key, times);
      return false;
    }
    times.push(now);
    this.hits.set(key, times);
    return true;
  }

  /** Drop stale keys so the map cannot grow without bound. */
  sweep(now: number): void {
    for (const [key, times] of this.hits) {
      const fresh = times.filter((t) => now - t < this.windowMs);
      if (fresh.length === 0) this.hits.delete(key);
      else this.hits.set(key, fresh);
    }
  }
}

// A live tutoring session is long, so token requests are naturally infrequent.
// 20/hour per user is generous for real use and still caps abuse.
const tokenLimiter = new RateLimiter(20, 60 * 60 * 1000);
const evaluateLimiter = new RateLimiter(40, 60 * 60 * 1000);

setInterval(() => {
  const now = Date.now();
  tokenLimiter.sweep(now);
  evaluateLimiter.sweep(now);
}, 10 * 60 * 1000).unref?.();

export function requireAuth() {
  return async (req: AuthedRequest, res: Response, next: NextFunction): Promise<void> => {
    if (!verifierReady || !verifier) {
      // Fail closed in production rather than silently serving an open endpoint.
      if (process.env.NODE_ENV === 'production') {
        res.status(503).json({
          error: 'auth_unavailable',
          message:
            'Server authentication is not configured. Set up Application Default Credentials for Firebase Admin.',
        });
        return;
      }
      // In development, allow through but make it obvious in the logs.
      console.warn('[auth] DEV MODE: serving an unauthenticated request.');
      req.uid = 'dev-user';
      next();
      return;
    }

    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'missing_token' });
      return;
    }

    try {
      const { uid, email } = await verifier(header.slice(7));
      req.uid = uid;
      req.userEmail = email;
      next();
    } catch {
      res.status(401).json({ error: 'invalid_token' });
    }
  };
}

export function rateLimit(kind: 'token' | 'evaluate') {
  const limiter = kind === 'token' ? tokenLimiter : evaluateLimiter;
  return (req: AuthedRequest, res: Response, next: NextFunction): void => {
    const key = req.uid ?? req.ip ?? 'anonymous';
    if (!limiter.check(key, Date.now())) {
      res.status(429).json({
        error: 'rate_limited',
        message: 'Too many requests. Please wait a little while before trying again.',
      });
      return;
    }
    next();
  };
}
