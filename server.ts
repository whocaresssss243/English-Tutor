import "dotenv/config";
import express from "express";
import { createServer as createViteServer } from "vite";
import path from "path";
import { GoogleGenAI, Modality } from "@google/genai";

import { initAuth, rateLimit, requireAuth, type AuthedRequest } from "./server/auth";
import { isQuotaError, isSpendCapError } from "./server/quota";
import {
  EVALUATION_SCHEMA,
  EVALUATION_THINKING_BUDGET,
  QUICK_EVALUATION_SCHEMA,
  QUICK_MODEL,
  QUICK_THINKING_BUDGET,
  buildEvaluationPrompt,
  buildQuickEvaluationPrompt,
  normalizeEvaluation,
  normalizeQuickEvaluation,
} from "./src/pedagogy/evaluation";
import { computeMetrics, isGradeable, toTurns } from "./src/pedagogy/metrics";
import { TUTOR_TOOLS } from "./src/pedagogy/tools";
import type { SkillScores } from "./src/pedagogy/types";

/**
 * The Gemini API key lives here and ONLY here.
 *
 * It used to be injected into the browser bundle by a `define` in
 * vite.config.ts, which meant the raw key string sat in the deployed JavaScript
 * for anyone to read out of devtools and spend against this project's billing.
 * The browser now receives short-lived, single-use, config-locked ephemeral
 * tokens instead.
 */
const API_KEY = process.env.GEMINI_API_KEY;
if (!API_KEY) {
  console.error("[fatal] GEMINI_API_KEY is not set. The tutor cannot start.");
}

const ai = new GoogleGenAI({ apiKey: API_KEY });

export const LIVE_MODEL = "gemini-3.1-flash-live-preview";
export const EVALUATION_MODEL = "gemini-3-flash-preview";

/** Guard against the token endpoint being used as a free general-purpose Gemini proxy. */
const MAX_SYSTEM_INSTRUCTION_CHARS = 24_000;
const MAX_TRANSCRIPT_CHARS = 200_000;

/** Longest a single tutoring session may run on one token. */
const SESSION_TTL_MINUTES = 40;

const ALLOWED_VOICES = new Set([
  "Kore",
  "Puck",
  "Charon",
  "Fenrir",
  "Aoede",
  "Leda",
  "Orus",
  "Zephyr",
]);

async function startServer() {
  const app = express();
  const PORT = Number(process.env.PORT) || 3000;

  app.use(express.json({ limit: "1mb" }));

  await initAuth();

  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok", keyConfigured: Boolean(API_KEY) });
  });

  /**
   * Mint an ephemeral Live API token.
   *
   * The session config is assembled and locked HERE, not on the client, via
   * liveConnectConstraints. Setting that field already locks every field
   * named inside it (per the SDK's own docs) — a stolen token is therefore
   * only usable to hold one English-tutoring conversation, once, within the
   * next two minutes; it cannot be repurposed to call the model for anything
   * else, override the system instruction, or drop the tool definitions.
   *
   * There is deliberately no lockAdditionalFields here. It was here
   * originally (redundantly — everything that needs locking is already named
   * above) and, combined specifically with `tools` being present, the live
   * API rejects the request outright with "field_mask is invalid for
   * BidiGenerateContentSetup" (400 INVALID_ARGUMENT). Confirmed by isolation
   * against the real API: tools alone works, lockAdditionalFields: [] alone
   * works, the two together fail every time. Do not re-add it without
   * re-testing against a live token mint call first.
   */
  app.post(
    "/api/live-token",
    requireAuth(),
    rateLimit("token"),
    async (req: AuthedRequest, res) => {
      if (!API_KEY) {
        res.status(503).json({ error: "not_configured", message: "Server has no Gemini API key." });
        return;
      }

      const { systemInstruction, voiceName } = req.body ?? {};

      if (typeof systemInstruction !== "string" || systemInstruction.length === 0) {
        res.status(400).json({ error: "missing_system_instruction" });
        return;
      }
      if (systemInstruction.length > MAX_SYSTEM_INSTRUCTION_CHARS) {
        res.status(400).json({ error: "system_instruction_too_long" });
        return;
      }

      const voice = ALLOWED_VOICES.has(voiceName) ? voiceName : "Kore";

      try {
        const now = Date.now();
        const token = await ai.authTokens.create({
          config: {
            uses: 1,
            // How long the resulting conversation may run.
            expireTime: new Date(now + SESSION_TTL_MINUTES * 60 * 1000).toISOString(),
            // How long the client has to actually open the session.
            newSessionExpireTime: new Date(now + 2 * 60 * 1000).toISOString(),
            liveConnectConstraints: {
              model: LIVE_MODEL,
              config: {
                responseModalities: [Modality.AUDIO],
                speechConfig: {
                  voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
                  languageCode: "en-US",
                },
                systemInstruction,
                // Server-side transcription of BOTH sides. This replaced the
                // browser's Web Speech API, which was Chrome-only, opened a
                // second microphone capture, and transcribed the tutor's own
                // voice back in as if the learner had said it.
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                tools: [{ functionDeclarations: TUTOR_TOOLS }],
                // Without this, the model's internal reasoning (technique
                // selection — recast vs. elicit vs. explicit correction) leaks
                // into the output transcription as raw "<thought>...</thought>"
                // text, verified directly against the real API: a two-turn
                // test conversation with no thinkingConfig produced a reply
                // whose transcript opened with several sentences of exposed
                // reasoning before the actual spoken reply. Disabling thinking
                // entirely removed the leak with no drop in correction
                // quality on the same test (still recast correctly turn over
                // turn) — this is a live, real-time voice call, so unlike the
                // evaluation calls a small budget isn't worth the latency;
                // zero is the right value here, not just a cap.
                thinkingConfig: { thinkingBudget: 0 },
                // Long conversations are the goal, so compress context rather
                // than letting the session die at the window limit.
                contextWindowCompression: {
                  slidingWindow: {},
                  triggerTokens: "16000",
                },
              },
            },
          },
        });

        res.json({ token: token.name, model: LIVE_MODEL, expiresInMinutes: SESSION_TTL_MINUTES });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[live-token] failed:", message);
        res.status(502).json({ error: "token_mint_failed", message });
      }
    },
  );

  /**
   * Score a finished session, in two parts.
   *
   * /api/evaluate/quick runs on QUICK_MODEL (gemini-3.1-flash-lite)
   * PERMANENTLY, not just as a fallback — it has its own separate free-tier
   * quota, so it never touches the deep model's 20/day budget at all. This
   * is what lets the app offer both an instant scorecard AND a healthy daily
   * conversation count, rather than trading one for the other.
   *
   * /api/evaluate runs the full rubric on EVALUATION_MODEL
   * (gemini-3-flash-preview) primarily. If THAT hits a per-model quota error
   * (not a project-wide spend-cap error — see server/quota.ts), it
   * transparently retries the same request on QUICK_MODEL instead, so
   * conversations keep getting scored past the 20/day mark rather than
   * failing outright. The client never needs to know which model actually
   * answered; it just gets an EvaluationResult back either way.
   *
   * KNOWN GAP: QUICK_MODEL's output quality and consistency with
   * EVALUATION_MODEL have not been verified against a real transcript — the
   * project's spend cap blocked that comparison. See QUICK_MODEL's own doc
   * comment in evaluation.ts for the full account. This was the owner's
   * explicit, informed call, not a default I'd reach for.
   */
  app.post(
    "/api/evaluate/quick",
    requireAuth(),
    rateLimit("evaluate"),
    async (req: AuthedRequest, res) => {
      if (!API_KEY) {
        res.status(503).json({ error: "not_configured" });
        return;
      }

      const { turns, priorLevel, priorProficiencyIndex } = req.body ?? {};
      if (!Array.isArray(turns)) {
        res.status(400).json({ error: "missing_turns" });
        return;
      }

      const normalizedTurns = toTurns(
        turns
          .filter((t: unknown): t is { role: string; content: string } =>
            Boolean(t && typeof (t as { content?: unknown }).content === "string"),
          )
          .slice(0, 2000),
      );
      const metrics = computeMetrics(normalizedTurns);
      const priorIndex = Number(priorProficiencyIndex) || 35;

      if (!isGradeable(metrics)) {
        res.json({
          evaluation: normalizeQuickEvaluation(
            { gradeable: false, not_gradeable_reason: "Not enough speech to assess." },
            priorIndex,
          ),
          metrics,
        });
        return;
      }

      const transcript = normalizedTurns
        .map((t) => `${t.role === "user" ? "LEARNER" : "TUTOR"}: ${t.content}`)
        .join("\n")
        .slice(0, MAX_TRANSCRIPT_CHARS);

      try {
        const response = await ai.models.generateContent({
          model: QUICK_MODEL,
          config: {
            temperature: 0,
            responseMimeType: "application/json",
            responseSchema: QUICK_EVALUATION_SCHEMA,
            thinkingConfig: { thinkingBudget: QUICK_THINKING_BUDGET },
          },
          contents: buildQuickEvaluationPrompt({
            transcript,
            metrics,
            priorLevel: typeof priorLevel === "string" ? priorLevel : "A2",
            priorProficiencyIndex: priorIndex,
          }),
        });

        res.json({
          evaluation: normalizeQuickEvaluation(parseJsonLoosely(response.text ?? ""), priorIndex),
          metrics,
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        console.error("[evaluate/quick] failed:", message);
        res.status(502).json({ error: "evaluation_failed", message });
      }
    },
  );

  app.post(
    "/api/evaluate",
    requireAuth(),
    rateLimit("evaluate"),
    async (req: AuthedRequest, res) => {
      if (!API_KEY) {
        res.status(503).json({ error: "not_configured" });
        return;
      }

      const {
        turns,
        tutorNotes,
        priorLevel,
        priorProficiencyIndex,
        priorSkills,
        sessionCount,
        reviewQueue,
        trackedWeaknesses,
      } = req.body ?? {};

      if (!Array.isArray(turns)) {
        res.status(400).json({ error: "missing_turns" });
        return;
      }

      const normalizedTurns = toTurns(
        turns
          .filter((t: unknown): t is { role: string; content: string } =>
            Boolean(t && typeof (t as { content?: unknown }).content === "string"),
          )
          .slice(0, 2000),
      );

      const metrics = computeMetrics(normalizedTurns);

      const fallbackSkills: SkillScores = {
        grammar: 40,
        vocabulary: 40,
        fluency: 40,
        pronunciation: 40,
        discourse: 40,
        ...(priorSkills ?? {}),
      };
      const priorIndex = Number(priorProficiencyIndex) || 35;

      // Short sessions are rejected here rather than sent to the model. Asking
      // for a CEFR placement from eight words yields a confident number with no
      // information in it, which then pollutes the learner's long-run average.
      if (!isGradeable(metrics)) {
        res.json({
          evaluation: normalizeEvaluation(
            {
              gradeable: false,
              not_gradeable_reason: "Not enough speech to assess.",
              topic: "",
            },
            metrics,
            fallbackSkills,
            priorIndex,
          ),
          metrics,
        });
        return;
      }

      const transcript = normalizedTurns
        .map((t) => `${t.role === "user" ? "LEARNER" : "TUTOR"}: ${t.content}`)
        .join("\n")
        .slice(0, MAX_TRANSCRIPT_CHARS);

      // Same prompt regardless of which model ends up answering it — built
      // once so the primary attempt and the fallback attempt can never drift
      // out of sync with each other.
      const promptContents = buildEvaluationPrompt({
        transcript,
        metrics,
        tutorNotes: typeof tutorNotes === "string" ? tutorNotes : "(no notes)",
        priorLevel: typeof priorLevel === "string" ? priorLevel : "A2",
        priorProficiencyIndex: priorIndex,
        priorPronunciation: fallbackSkills.pronunciation,
        sessionCount: Number(sessionCount) || 0,
        reviewQueue: Array.isArray(reviewQueue) ? reviewQueue.slice(0, 10) : [],
        trackedWeaknesses: Array.isArray(trackedWeaknesses)
          ? trackedWeaknesses.slice(0, 40).map(String)
          : [],
      });

      const runDeepEvaluation = (model: string, thinkingBudget: number) =>
        ai.models.generateContent({
          model,
          config: {
            // Deterministic: the same transcript must produce the same score,
            // or the progress calendar is plotting sampling noise.
            temperature: 0,
            responseMimeType: "application/json",
            responseSchema: EVALUATION_SCHEMA,
            thinkingConfig: { thinkingBudget },
          },
          contents: promptContents,
        });

      let response;
      try {
        // Without the thinking-budget cap, measured latency on a real
        // 12-minute transcript was 217.5s. With it, 5.0s. See
        // EVALUATION_THINKING_BUDGET's definition for the full measurements.
        response = await runDeepEvaluation(EVALUATION_MODEL, EVALUATION_THINKING_BUDGET);
      } catch (primaryErr) {
        if (!isQuotaError(primaryErr) || isSpendCapError(primaryErr)) {
          // Not a per-model quota error (or it's the project-wide spend cap,
          // which a different model can't route around) — no point retrying.
          const message = primaryErr instanceof Error ? primaryErr.message : String(primaryErr);
          console.error("[evaluate] failed:", message);
          res.status(502).json({ error: "evaluation_failed", message });
          return;
        }

        console.warn(
          `[evaluate] ${EVALUATION_MODEL} quota exhausted, falling back to ${QUICK_MODEL} for this request`,
        );
        try {
          response = await runDeepEvaluation(QUICK_MODEL, QUICK_THINKING_BUDGET);
        } catch (fallbackErr) {
          const message = fallbackErr instanceof Error ? fallbackErr.message : String(fallbackErr);
          console.error("[evaluate] fallback model also failed:", message);
          res.status(502).json({ error: "evaluation_failed", message });
          return;
        }
      }

      const raw = parseJsonLoosely(response.text ?? "");
      res.json({
        evaluation: normalizeEvaluation(raw, metrics, fallbackSkills, priorIndex),
        metrics,
      });
    },
  );

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    console.log(`Server running on http://localhost:${PORT}`);
  });
}

/**
 * responseSchema makes well-formed JSON overwhelmingly likely, but a truncated
 * response would otherwise discard a session the learner has already finished.
 */
function parseJsonLoosely(text: string): Record<string, unknown> {
  try {
    return JSON.parse(text);
  } catch {
    const match = text.match(/\{[\s\S]*\}/);
    if (match) {
      try {
        return JSON.parse(match[0]);
      } catch {
        /* fall through to the not-gradeable fallback */
      }
    }
    return { gradeable: false, not_gradeable_reason: "Could not read the evaluation response." };
  }
}

startServer();
