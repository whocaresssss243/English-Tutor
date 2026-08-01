/**
 * Playback of the tutor's streamed audio, with proper barge-in.
 *
 * The bug this replaces was subtle and would have looked like a random crash.
 * The old AudioStreamer closed its AudioContext and constructed a brand new one
 * on every interruption:
 *
 *     streamerRef.current?.stop();              // context.close() — async
 *     streamerRef.current = new AudioStreamer(); // new AudioContext()
 *
 * `close()` returns a promise that was never awaited, so under rapid barge-in
 * several contexts are closing at once while new ones are being constructed.
 * Browsers cap concurrent AudioContexts (Chrome at 6), and past that the
 * constructor throws — so a learner who interrupts the tutor a handful of times
 * in one session, which is exactly what a confident learner does, breaks audio
 * for the rest of the session with no error shown anywhere.
 *
 * Here there is exactly one AudioContext for the lifetime of the player.
 * Interruption stops the scheduled buffer sources instead of destroying the
 * context.
 */

export const PLAYBACK_SAMPLE_RATE = 24000;

/** Fade applied before a hard stop, so barge-in does not produce an audible click. */
const FADE_SECONDS = 0.015;

export class TutorAudioPlayer {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private active = new Set<AudioBufferSourceNode>();
  private nextTime = 0;
  private speaking = false;
  private speakingTimer: ReturnType<typeof setTimeout> | null = null;
  private onSpeakingChange?: (speaking: boolean) => void;

  constructor(onSpeakingChange?: (speaking: boolean) => void) {
    this.onSpeakingChange = onSpeakingChange;
  }

  /** Created lazily so we never hold an audio context while idle. */
  private ensureContext(): AudioContext {
    if (!this.context || this.context.state === 'closed') {
      this.context = new AudioContext({ sampleRate: PLAYBACK_SAMPLE_RATE });
      this.masterGain = this.context.createGain();
      this.masterGain.gain.value = 1;
      this.masterGain.connect(this.context.destination);
      this.nextTime = 0;
      this.active.clear();
    }
    return this.context;
  }

  async resume(): Promise<void> {
    const ctx = this.ensureContext();
    if (ctx.state === 'suspended') await ctx.resume();
  }

  enqueue(pcm16: Int16Array): void {
    const ctx = this.ensureContext();
    if (!this.masterGain) return;

    const float = new Float32Array(pcm16.length);
    for (let i = 0; i < pcm16.length; i++) float[i] = pcm16[i] / 32768;

    const buffer = ctx.createBuffer(1, float.length, PLAYBACK_SAMPLE_RATE);
    buffer.getChannelData(0).set(float);

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.masterGain);

    // A small lead avoids scheduling in the past when chunks arrive late,
    // which produces gaps and clicks.
    const startAt = Math.max(this.nextTime, ctx.currentTime + 0.02);
    source.start(startAt);
    this.nextTime = startAt + buffer.duration;

    this.active.add(source);
    source.onended = () => {
      this.active.delete(source);
    };

    this.setSpeaking(true);
    this.scheduleSpeakingEnd();
  }

  /**
   * Barge-in: the learner started talking, so drop everything the tutor had
   * queued. Crucially this keeps the AudioContext alive.
   */
  interrupt(): void {
    if (!this.context || !this.masterGain) return;
    const ctx = this.context;
    const now = ctx.currentTime;

    // Ramp down first so the cut is inaudible.
    const gain = this.masterGain.gain;
    gain.cancelScheduledValues(now);
    gain.setValueAtTime(gain.value, now);
    gain.linearRampToValueAtTime(0, now + FADE_SECONDS);

    const stopping = Array.from(this.active);
    this.active.clear();

    window.setTimeout(() => {
      for (const source of stopping) {
        try {
          source.onended = null;
          source.stop();
          source.disconnect();
        } catch {
          // Already ended — harmless.
        }
      }
      if (this.masterGain && this.context && this.context.state !== 'closed') {
        const t = this.context.currentTime;
        this.masterGain.gain.cancelScheduledValues(t);
        this.masterGain.gain.setValueAtTime(1, t);
      }
    }, FADE_SECONDS * 1000 + 10);

    this.nextTime = 0;
    this.clearSpeakingTimer();
    this.setSpeaking(false);
  }

  /** Full teardown, on disconnect or unmount. */
  async close(): Promise<void> {
    this.clearSpeakingTimer();
    for (const source of this.active) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Already ended.
      }
    }
    this.active.clear();
    this.setSpeaking(false);
    this.nextTime = 0;

    const ctx = this.context;
    this.context = null;
    this.masterGain = null;
    if (ctx && ctx.state !== 'closed') {
      await ctx.close().catch(() => undefined);
    }
  }

  private setSpeaking(next: boolean): void {
    if (this.speaking === next) return;
    this.speaking = next;
    this.onSpeakingChange?.(next);
  }

  /**
   * Fire "stopped speaking" when the audio actually runs out, rather than after
   * a fixed 800ms timeout as before — that guessed wrong in both directions,
   * flickering during pauses and lingering after the tutor finished.
   */
  private scheduleSpeakingEnd(): void {
    this.clearSpeakingTimer();
    if (!this.context) return;
    const remainingMs = Math.max(0, (this.nextTime - this.context.currentTime) * 1000);
    this.speakingTimer = setTimeout(() => {
      if (this.active.size === 0) this.setSpeaking(false);
    }, remainingMs + 60);
  }

  private clearSpeakingTimer(): void {
    if (this.speakingTimer) {
      clearTimeout(this.speakingTimer);
      this.speakingTimer = null;
    }
  }
}

/** Decode a base64 PCM16 frame from the Live API. */
export function base64ToPcm16(base64: string): Int16Array {
  const binary = atob(base64);
  // Int16Array requires an even byte length. A truncated frame would otherwise
  // throw a RangeError from inside the message handler and kill audio playback
  // for the rest of the conversation, so drop the odd trailing byte instead.
  const usableLength = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(usableLength);
  for (let i = 0; i < usableLength; i++) bytes[i] = binary.charCodeAt(i);
  // Copy rather than view: the byte offset is not guaranteed to be 2-aligned,
  // and Int16Array requires alignment.
  return new Int16Array(bytes.buffer);
}
