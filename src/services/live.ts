/**
 * Live tutoring session: connection, audio, transcription and note collection.
 *
 * Three things changed from the original implementation.
 *
 * 1. NO API KEY IN THE BROWSER. The session authenticates with a short-lived,
 *    single-use, server-locked ephemeral token fetched from /api/live-token.
 *
 * 2. NATIVE TRANSCRIPTION FOR BOTH SIDES. The original ran the browser's
 *    webkitSpeechRecognition alongside the Gemini stream to transcribe the
 *    learner, and read the tutor's words from `part.text`. Both were broken:
 *
 *    - Web Speech is Chrome-only, opened a *second* concurrent microphone
 *      capture, and had no relationship to the tutor's playback — so it
 *      regularly transcribed Mohi's own voice coming out of the speakers and
 *      filed it as something the learner said. The learner was then graded on
 *      the tutor's fluent English.
 *    - With responseModalities: [AUDIO], the model returns audio and no text
 *      parts, so `part.text` never fired and the tutor's side of the transcript
 *      was empty. Every evaluation was run against a one-sided monologue with
 *      the questions removed.
 *
 *    Both are replaced by the API's own inputAudioTranscription and
 *    outputAudioTranscription, enabled server-side in the locked token config.
 *
 * 3. THE TUTOR TAKES NOTES. Tool calls arriving mid-conversation are collected
 *    for the evaluator, capturing what the model *heard* rather than what ASR
 *    guessed.
 */

import { GoogleGenAI, type LiveServerMessage, type Session } from '@google/genai';
import { MicrophoneCapture } from '../audio/capture';
import { TutorAudioPlayer, base64ToPcm16 } from '../audio/player';
import { ObservationCollector } from '../pedagogy/tools';

export type SessionState =
  | 'idle'
  | 'requesting-token'
  | 'requesting-mic'
  | 'connecting'
  | 'live'
  | 'closing'
  | 'closed';

export type TutorErrorCode =
  | 'mic-denied'
  | 'mic-unavailable'
  | 'not-signed-in'
  | 'rate-limited'
  | 'server-not-configured'
  | 'connection-failed'
  /** The server was reached and responded — with an error. Distinct from
   * connection-failed (never reached it at all), which matters because
   * "check your internet" is actively wrong advice when a real HTTP
   * response came back; the internet plainly worked. */
  | 'server-error'
  | 'unknown';

export class TutorError extends Error {
  constructor(
    readonly code: TutorErrorCode,
    message: string,
    readonly detail?: string,
  ) {
    super(message);
    this.name = 'TutorError';
  }
}

/** Learner-facing copy. Previously every one of these failed silently to console. */
export function describeError(err: TutorError): { title: string; help: string } {
  switch (err.code) {
    case 'mic-denied':
      return {
        title: 'Microphone blocked',
        help: 'Your browser is blocking the microphone. Click the padlock in the address bar, allow microphone access, then try again.',
      };
    case 'mic-unavailable':
      return {
        title: 'No microphone found',
        help: 'We could not find a microphone. Check that one is connected and not in use by another app.',
      };
    case 'not-signed-in':
      return { title: 'Signed out', help: 'Please sign in again to start a conversation.' };
    case 'rate-limited':
      return {
        title: 'Too many sessions',
        help: 'You have started a lot of sessions recently. Please wait a few minutes and try again.',
      };
    case 'server-not-configured':
      return {
        title: 'Tutor unavailable',
        help: 'The server is missing its Gemini API key. This needs fixing by the site owner.',
      };
    case 'connection-failed':
      return {
        title: 'Could not connect',
        help: 'We could not reach the tutor. Check your internet connection and try again.',
      };
    case 'server-error':
      return {
        title: 'Could not start the conversation',
        help: 'The tutor reached our server, but something went wrong there. Please try again — if this keeps happening, let the site owner know.',
      };
    default:
      return { title: 'Something went wrong', help: err.message };
  }
}

export interface TranscriptTurn {
  role: 'user' | 'model';
  content: string;
}

export interface TutorSessionHandlers {
  onStateChange: (state: SessionState) => void;
  onTutorSpeaking: (speaking: boolean) => void;
  onMicLevel: (level: number) => void;
  /** Fired when a turn is finalised, so the UI can show a live transcript. */
  onTurn: (turn: TranscriptTurn) => void;
  /** Fired with in-progress transcription, for a live caption. */
  onPartial: (role: 'user' | 'model', text: string) => void;
  onError: (err: TutorError) => void;
  /** The server is about to drop the connection. */
  onGoAway: (secondsLeft: string | undefined) => void;
}

export interface StartOptions {
  systemInstruction: string;
  /** Text nudge so the tutor speaks first instead of both sides waiting in silence. */
  greeting: string;
  voiceName?: string;
  /** Firebase ID token, used to authenticate to our own API. */
  idToken: string;
}

export class TutorSession {
  private ai: GoogleGenAI | null = null;
  private session: Session | null = null;
  private capture = new MicrophoneCapture();
  private player: TutorAudioPlayer;
  private collector = new ObservationCollector();
  private transcript: TranscriptTurn[] = [];

  private pendingUser = '';
  private pendingModel = '';
  private state: SessionState = 'idle';
  private stopping = false;

  constructor(private handlers: TutorSessionHandlers) {
    this.player = new TutorAudioPlayer((speaking) => this.handlers.onTutorSpeaking(speaking));
  }

  private setState(next: SessionState): void {
    this.state = next;
    this.handlers.onStateChange(next);
  }

  get currentState(): SessionState {
    return this.state;
  }

  getTranscript(): TranscriptTurn[] {
    // Include anything still buffered, so ending mid-sentence does not lose it.
    const out = [...this.transcript];
    if (this.pendingUser.trim()) out.push({ role: 'user', content: this.pendingUser.trim() });
    if (this.pendingModel.trim()) out.push({ role: 'model', content: this.pendingModel.trim() });
    return out;
  }

  getObservations(): ObservationCollector {
    return this.collector;
  }

  async start(opts: StartOptions): Promise<void> {
    this.stopping = false;
    this.transcript = [];
    this.pendingUser = '';
    this.pendingModel = '';
    this.collector.clear();

    // --- 1. Mint an ephemeral token (the API key never reaches this code) ---
    this.setState('requesting-token');
    const { token } = await this.fetchToken(opts);

    if (this.stopping) return;

    // --- 2. Microphone permission, before connecting, so a denial doesn't
    //        leave a live session open with nothing to send it. ---
    this.setState('requesting-mic');
    await this.startCapture();

    if (this.stopping) {
      this.capture.stop();
      return;
    }

    // --- 3. Connect ---
    this.setState('connecting');
    this.ai = new GoogleGenAI({
      apiKey: token,
      // Ephemeral tokens are only accepted on v1alpha.
      httpOptions: { apiVersion: 'v1alpha' },
    });

    await this.connect(opts);
  }

  private async fetchToken(opts: StartOptions): Promise<{ token: string }> {
    let response: Response;
    try {
      response = await fetch('/api/live-token', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${opts.idToken}`,
        },
        body: JSON.stringify({
          systemInstruction: opts.systemInstruction,
          voiceName: opts.voiceName ?? 'Kore',
        }),
      });
    } catch (err) {
      throw new TutorError(
        'connection-failed',
        'Could not reach the server.',
        err instanceof Error ? err.message : String(err),
      );
    }

    if (response.status === 401) {
      throw new TutorError('not-signed-in', 'Your session expired.');
    }
    if (response.status === 429) {
      throw new TutorError('rate-limited', 'Too many requests.');
    }
    if (response.status === 503) {
      throw new TutorError('server-not-configured', 'The server is not configured.');
    }
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new TutorError('server-error', 'Could not start a session.', body.slice(0, 500));
    }

    const data = (await response.json()) as { token?: string };
    if (!data.token) throw new TutorError('server-error', 'The server returned no session token.');
    return { token: data.token };
  }

  private async startCapture(): Promise<void> {
    try {
      await this.capture.start({
        onChunk: (base64Pcm) => {
          if (!this.session || this.stopping) return;
          try {
            this.session.sendRealtimeInput({
              audio: { data: base64Pcm, mimeType: 'audio/pcm;rate=16000' },
            });
          } catch {
            // The socket closed underneath us; onclose will handle the state.
          }
        },
        onLevel: (level) => this.handlers.onMicLevel(level),
        onError: (err) => this.handlers.onError(new TutorError('unknown', err.message)),
      });
    } catch (err) {
      const name = (err as { name?: string })?.name;
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        throw new TutorError('mic-denied', 'Microphone permission was denied.');
      }
      if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        throw new TutorError('mic-unavailable', 'No microphone is available.');
      }
      throw new TutorError(
        'mic-unavailable',
        'Could not open the microphone.',
        err instanceof Error ? err.message : String(err),
      );
    }
  }

  private connect(opts: StartOptions): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (!this.ai) {
        reject(new TutorError('unknown', 'Client not initialised.'));
        return;
      }

      let settled = false;

      const sessionPromise = this.ai.live.connect({
        // The server locked the real config into the token; the model id here
        // must match what the token permits.
        model: 'gemini-3.1-flash-live-preview',
        callbacks: {
          onopen: () => {
            sessionPromise
              .then(async (session) => {
                this.session = session;
                await this.player.resume();
                this.setState('live');

                // Speak first. Previously both sides sat in silence after
                // connecting, which reads as "the app is broken".
                try {
                  session.sendClientContent({
                    turns: [{ role: 'user', parts: [{ text: opts.greeting }] }],
                    turnComplete: true,
                  });
                } catch {
                  // Non-fatal: the learner can still speak first.
                }

                if (!settled) {
                  settled = true;
                  resolve();
                }
              })
              .catch((err) => {
                if (!settled) {
                  settled = true;
                  reject(
                    new TutorError(
                      'connection-failed',
                      'The tutor connection failed.',
                      err instanceof Error ? err.message : String(err),
                    ),
                  );
                }
              });
          },
          onmessage: (message: LiveServerMessage) => this.handleMessage(message),
          onerror: (err: unknown) => {
            const detail =
              err instanceof Error ? err.message : (err as { message?: string })?.message;
            if (!settled) {
              settled = true;
              reject(new TutorError('connection-failed', 'The tutor connection failed.', detail));
              return;
            }
            this.handlers.onError(
              new TutorError('connection-failed', 'The connection dropped.', detail),
            );
          },
          onclose: () => {
            this.session = null;
            if (!this.stopping) {
              this.setState('closed');
              this.capture.stop();
              void this.player.close();
            }
          },
        },
      });
    });
  }

  private handleMessage(message: LiveServerMessage): void {
    const content = message.serverContent;

    if (content) {
      // --- audio out ---
      const parts = content.modelTurn?.parts;
      if (parts) {
        for (const part of parts) {
          if (part.inlineData?.data) {
            this.player.enqueue(base64ToPcm16(part.inlineData.data));
          }
        }
      }

      // --- transcription of the learner ---
      const inputText = content.inputTranscription?.text;
      if (inputText) {
        // The tutor's turn is over once the learner starts being transcribed.
        this.flushModelTurn();
        this.pendingUser += inputText;
        this.handlers.onPartial('user', this.pendingUser);
      }

      // --- transcription of the tutor ---
      const outputText = content.outputTranscription?.text;
      if (outputText) {
        this.flushUserTurn();
        this.pendingModel += outputText;
        this.handlers.onPartial('model', this.pendingModel);
      }

      if (content.interrupted) {
        // Barge-in: drop queued audio but keep the AudioContext alive.
        this.player.interrupt();
        this.flushModelTurn();
      }

      if (content.turnComplete) {
        this.flushUserTurn();
        this.flushModelTurn();
      }
    }

    // --- the tutor's silent notes ---
    if (message.toolCall?.functionCalls?.length) {
      const now = Date.now();
      const responses = message.toolCall.functionCalls.map((call) => {
        this.collector.record(
          call.name ?? '',
          call.args as Record<string, unknown> | undefined,
          now,
        );
        return {
          id: call.id,
          name: call.name,
          response: { status: 'recorded' },
        };
      });

      try {
        this.session?.sendToolResponse({ functionResponses: responses });
      } catch {
        // A dropped note must never break a conversation in progress.
      }
    }

    if (message.goAway) {
      this.handlers.onGoAway(message.goAway.timeLeft);
    }
  }

  private flushUserTurn(): void {
    const text = this.pendingUser.trim();
    this.pendingUser = '';
    if (!text) return;
    const turn: TranscriptTurn = { role: 'user', content: text };
    this.transcript.push(turn);
    this.handlers.onTurn(turn);
  }

  private flushModelTurn(): void {
    const text = this.pendingModel.trim();
    this.pendingModel = '';
    if (!text) return;
    const turn: TranscriptTurn = { role: 'model', content: text };
    this.transcript.push(turn);
    this.handlers.onTurn(turn);
  }

  async stop(): Promise<void> {
    this.stopping = true;
    this.setState('closing');

    this.flushUserTurn();
    this.flushModelTurn();

    this.capture.stop();

    try {
      this.session?.close();
    } catch {
      // Already closed.
    }
    this.session = null;

    await this.player.close();
    this.setState('closed');
  }
}
