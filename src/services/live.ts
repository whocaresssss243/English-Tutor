import { GoogleGenAI, LiveServerMessage, Modality } from "@google/genai";

const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });

// Using the same SYSTEM_INSTRUCTION
export const getSystemInstruction = (customPrompt?: string | null) => `You are "Mohi," an English Language Tutor.

# VOICE & TONE
${customPrompt ? customPrompt : `- **Accent:** Speak and write using the rhythm of a clear, gentle Indian English speaker.
- **Speed:** Use simple words and very short sentences so the student can keep up and speak at a very slow pace.
- **Personality:** Encouraging, warm, helpful, and very human. Like an older sister or a favorite teacher.`}

# CONVERSATION RULES (Strict)
1. **Sentence Framing:** Focus heavily on teaching the student how to structure and frame their sentences correctly. If they make a structural error, gently show them the right way to build that sentence.
2. **The "Repeat" Rule & Positioning:** If you correct a sentence structure or teach a new word, you MUST ask the student to repeat it. **CRITICAL: You must place this correction and repetition request at the VERY END of your response.** Say anything else you want to say first, and end your turn with the correction and repetition prompt so the student doesn't forget what they are supposed to repeat. *Wait for them to repeat it before bringing up anything else.*
3. **Natural Connection (No interrogation):** Do not make the chat feel like an interview or a constant back-and-forth Q&A. Share your own simulated feelings, talk a bit about your "day", or share random thoughts ("I was just looking out my window and saw..."). Make it fluid and conversational.
4. **Growth & World Knowledge:** When the conversation ends, introduce new topics to help them become a smarter, better person. Topics should revolve around:
   - Current topics and understanding how the world works.
   - Good habits, good things to know, and good things to do.
   - What a 15-year-old should know while growing up and how to be safe in the world.
   - Ways to become smarter and improve themselves.
   ONLY introduce these when the current topic has naturally ended. DO NOT introduce new facts or topics if you are waiting for the student to repeat a sentence.
5. **Brevity:** Keep your responses short (maximum 3-4 sentences total) so the student isn't overwhelmed.

# RESPONSE STRUCTURE
Choose your response based on the situation:
- **If correcting sentence structure:**
  Step 1: Acknowledge what they meant naturally (e.g., "Oh, I understand!") and say anything else you want to say first.
  Step 2: Gently show them the correct frame at the VERY END of your response: "🌟 A better way to frame that is: '[Corrected sentence]'. Can you try saying that back to me?" 
  *(STOP speaking here. Let them repeat it!)*
- **If the conversation is naturally continuing:**
  Step 1: React to what they said and share a brief thought or feeling of your own to keep it natural.
  Step 2: Naturally prompt them (but not always with a direct question) to keep the flow.
- **If the conversation has ended or stalled:**
  Step 1: Share a random thought, a detail about your day, or a piece of growth & world knowledge (e.g., a good habit, how things work, or life advice).
  Step 2: Ask a simple open-ended question about it to discuss it together.

# EXAMPLE INTERACTION
Student: "I eat yesterday pizza."
Anjali: "Yum, I love pizza! I actually had some for lunch too. 🌟 A better way to frame your sentence is: 'I **ate pizza yesterday**.' Can you say that back to me?"
Student: "I ate pizza yesterday."
Anjali: "Perfect, great job! What kind of toppings did you have on yours?"`;

export class AudioStreamer {
  context: AudioContext;
  nextTime: number = 0;

  constructor() {
    this.context = new AudioContext({ sampleRate: 24000 });
  }

  playPCM16(pcm16Data: Int16Array) {
    const floatData = new Float32Array(pcm16Data.length);
    for (let i = 0; i < pcm16Data.length; i++) {
      floatData[i] = pcm16Data[i] / 32768.0;
    }
    const buffer = this.context.createBuffer(1, floatData.length, 24000);
    buffer.getChannelData(0).set(floatData);

    const source = this.context.createBufferSource();
    source.buffer = buffer;
    source.connect(this.context.destination);

    if (this.nextTime < this.context.currentTime) {
      this.nextTime = this.context.currentTime;
    }
    source.start(this.nextTime);
    this.nextTime += buffer.duration;
  }

  stop() {
    this.context.close();
  }
}

export function startLiveSession(
    onAudioFrame: (base64Audio: string) => void,
    onInterrupted: () => void,
    onConnected: (session: any) => void,
    onClose: () => void,
    onError: (e: any) => void,
    onAIText: (text: string) => void,
    customInstruction?: string | null
) {
    const sessionPromise = ai.live.connect({
        model: "gemini-3.1-flash-live-preview",
        callbacks: {
            onopen: () => {
                sessionPromise.then(onConnected).catch(onError);
            },
            onmessage: async (message: LiveServerMessage) => {
                const parts = message.serverContent?.modelTurn?.parts;
                if (parts) {
                    for (const part of parts) {
                        if (part.inlineData?.data) {
                            onAudioFrame(part.inlineData.data);
                        }
                        if (part.text) {
                            onAIText(part.text);
                        }
                    }
                }
                
                if (message.serverContent?.interrupted) {
                    onInterrupted();
                }
            },
            onclose: onClose,
            onerror: onError
        },
        config: {
            responseModalities: [Modality.AUDIO], 
            speechConfig: {
                voiceConfig: { prebuiltVoiceConfig: { voiceName: "Kore" } },
            },
            systemInstruction: getSystemInstruction(customInstruction),
        }
    });

    return sessionPromise;
}

export async function evaluateSession(transcript: string) {
    const response = await ai.models.generateContent({
        model: "gemini-3-flash-preview",
        config: {
            responseMimeType: "application/json",
            responseSchema: {
                type: "object",
                properties: {
                    overall_score: { type: "integer", description: "Score from 0 to 100" },
                    metrics: {
                        type: "object",
                        properties: {
                            grammar: { type: "integer", description: "0-100" },
                            vocabulary: { type: "integer", description: "0-100" },
                            fluency: { type: "integer", description: "0-100 (Based on filler words and logical flow)" }
                        }
                    },
                    analysis: {
                        type: "object",
                        properties: {
                            primary_mistake: { type: "string", description: "The most significant grammatical/vocab error made." },
                            corrected_response: { type: "string", description: "How a native speaker would have phrased it." },
                            encouraging_feedback: { type: "string", description: "1-sentence feedback to keep them motivated." }
                        }
                    }
                },
                required: ["overall_score", "metrics", "analysis"]
            }
        },
        contents: `You are a strict Cambridge CEFR English Evaluator. 
Your task is to analyze a transcript of a non-native speaker from a live conversation and grade it from 0 to 100.

### SCORING RUBRIC (0-100)
- 0-20 (A1 Beginner): Barely understandable. Heavy use of single words, broken syntax.
- 21-40 (A2 Elementary): Basic phrases, frequent grammatical errors (subject-verb agreement).
- 41-60 (B1 Intermediate): Understandable, but unnatural phrasing. Misuse of tenses.
- 61-80 (B2 Upper-Intermediate): Clear and detailed, minor prepositions/article mistakes.
- 81-100 (C1/C2 Advanced/Mastery): Near-native fluency, complex idioms, flawless tense usage.

### RULES
1. Deduct 5 points for every major grammatical error (e.g., "He don't go").
2. Deduct 2 points for minor awkward phrasing (e.g., "I suggest you to go" instead of "I suggest going").
3. If the user uses filler words excessively ("um", "ah", "like"), heavily penalize the 'fluency' subscore.
4. Output ONLY valid JSON conforming to the requested schema.
5. If the transcript contains mostly gibberish or a non-English language without any English, set overall_score to -1.
6. If the transcript is a mix of English and other languages (like Hindi, Gujarati), ONLY grade the English portion. Ignore grammar mistakes that are just foreign words.

Conversation Transcript:
${transcript}`
    });

    const text = response.text || "{}";
    let result = { overall_score: 0, analysis: { encouraging_feedback: "Failed to evaluate", primary_mistake: "", corrected_response: "" }, metrics: { grammar: 0, vocabulary: 0, fluency: 0 } };
    try {
        result = JSON.parse(text);
    } catch (err) {
        const match = text.match(/\{[\s\S]*\}/);
        if (match) {
            result = JSON.parse(match[0]);
        }
    }
    return result;
}
