/**
 * Microphone capture.
 *
 * Replaces ScriptProcessorNode, which is deprecated and — more importantly —
 * runs its callback on the main thread. In the previous implementation that
 * callback also called setIsUserSpeaking() on every audio frame, so React
 * re-renders were being triggered from inside the audio path several times a
 * second. That is a reliable way to produce audio dropouts on a mid-range
 * phone, which is exactly the device most of these learners are using.
 *
 * The worklet runs on the audio rendering thread instead, converts to PCM16
 * there, and posts a level measurement alongside each chunk so the UI can show
 * mic activity without doing any work in the audio path.
 */

/**
 * Worklet source, inlined and loaded from a blob URL.
 *
 * Inlined deliberately: shipping it as a separate file means it must be served
 * at a stable public path, and `addModule()` fails silently-ish in a way that
 * only shows up in production if the bundler moves it. A blob URL always works.
 */
const WORKLET_SOURCE = `
class PCMCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const frameSize = (options && options.processorOptions && options.processorOptions.frameSize) || 2048;
    this._frameSize = frameSize;
    this._buffer = new Int16Array(frameSize);
    this._offset = 0;
    this._peak = 0;
  }

  process(inputs) {
    const channel = inputs[0] && inputs[0][0];
    if (!channel) return true;

    for (let i = 0; i < channel.length; i++) {
      const clamped = Math.max(-1, Math.min(1, channel[i]));
      // Asymmetric scaling: Int16 range is -32768..32767, so using 0x7FFF for
      // negatives (as the original did) clips the most negative sample.
      this._buffer[this._offset++] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7FFF;

      const magnitude = clamped < 0 ? -clamped : clamped;
      if (magnitude > this._peak) this._peak = magnitude;

      if (this._offset === this._frameSize) {
        const copy = this._buffer.slice();
        this.port.postMessage({ pcm: copy.buffer, peak: this._peak }, [copy.buffer]);
        this._offset = 0;
        this._peak = 0;
      }
    }
    return true;
  }
}
registerProcessor('pcm-capture', PCMCaptureProcessor);
`;

export const CAPTURE_SAMPLE_RATE = 16000;

export interface CaptureHandlers {
  /** Called with base64-encoded PCM16 ready to send to the Live API. */
  onChunk: (base64Pcm: string) => void;
  /** Smoothed 0-1 input level, for the UI. */
  onLevel: (level: number) => void;
  onError: (err: Error) => void;
}

/**
 * Base64-encode without spreading the array into function arguments.
 *
 * `String.fromCharCode(...new Uint8Array(buf))` — the original approach — passes
 * one argument per byte. At 4096 samples that is 8192 arguments per frame, which
 * works until a longer frame or a stricter engine pushes it over the argument
 * limit and it throws inside the audio path.
 */
function pcmToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode.apply(
      null,
      bytes.subarray(i, i + CHUNK) as unknown as number[],
    );
  }
  return btoa(binary);
}

export class MicrophoneCapture {
  private context: AudioContext | null = null;
  private stream: MediaStream | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private node: AudioWorkletNode | null = null;
  private sink: GainNode | null = null;
  private workletUrl: string | null = null;
  private smoothedLevel = 0;
  private stopped = false;

  async start(handlers: CaptureHandlers): Promise<void> {
    this.stopped = false;

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        // Without these the tutor's own voice, coming out of the speakers, is
        // captured and sent back as if the learner had said it.
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });

    this.context = new AudioContext({ sampleRate: CAPTURE_SAMPLE_RATE });
    // Autoplay policy can leave a freshly constructed context suspended.
    if (this.context.state === 'suspended') await this.context.resume();

    const blob = new Blob([WORKLET_SOURCE], { type: 'application/javascript' });
    this.workletUrl = URL.createObjectURL(blob);
    await this.context.audioWorklet.addModule(this.workletUrl);

    if (this.stopped) {
      // stop() was called while we were awaiting permission or module load.
      this.teardown();
      return;
    }

    this.source = this.context.createMediaStreamSource(this.stream);
    this.node = new AudioWorkletNode(this.context, 'pcm-capture', {
      numberOfInputs: 1,
      // A worklet with zero outputs is a "sink node", and engines differ on
      // whether such a node is reliably pulled every render quantum. Giving it
      // one (silent) output and terminating it at the destination through a
      // zero-gain node guarantees it is scheduled everywhere — the failure mode
      // otherwise is the microphone silently capturing nothing at all.
      numberOfOutputs: 1,
      outputChannelCount: [1],
      processorOptions: { frameSize: 2048 },
    });

    this.node.port.onmessage = (event: MessageEvent) => {
      if (this.stopped) return;
      const { pcm, peak } = event.data as { pcm: ArrayBuffer; peak: number };
      try {
        handlers.onChunk(pcmToBase64(pcm));
      } catch (err) {
        handlers.onError(err instanceof Error ? err : new Error(String(err)));
        return;
      }
      // Asymmetric smoothing: rise fast so the indicator feels responsive,
      // fall slowly so it does not flicker between syllables.
      const target = Math.min(1, peak * 3);
      this.smoothedLevel =
        target > this.smoothedLevel
          ? this.smoothedLevel * 0.4 + target * 0.6
          : this.smoothedLevel * 0.85 + target * 0.15;
      handlers.onLevel(this.smoothedLevel);
    };

    // The worklet writes nothing to its output, and the gain is zero anyway, so
    // no microphone audio ever reaches the speakers.
    this.sink = this.context.createGain();
    this.sink.gain.value = 0;

    this.source.connect(this.node);
    this.node.connect(this.sink);
    this.sink.connect(this.context.destination);
  }

  private teardown(): void {
    this.node?.port.close();
    this.node?.disconnect();
    this.node = null;

    this.sink?.disconnect();
    this.sink = null;

    this.source?.disconnect();
    this.source = null;

    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;

    if (this.context && this.context.state !== 'closed') {
      void this.context.close().catch(() => undefined);
    }
    this.context = null;

    if (this.workletUrl) {
      URL.revokeObjectURL(this.workletUrl);
      this.workletUrl = null;
    }
  }

  stop(): void {
    this.stopped = true;
    this.teardown();
  }

  get isRunning(): boolean {
    return !this.stopped && this.context !== null;
  }
}
