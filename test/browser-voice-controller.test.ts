import { describe, expect, it } from "vitest";
import {
  createBrowserVoiceController,
  type BrowserVoiceControllerOptions,
} from "../src/lib/voice-controller";

class FakeSpeechSynthesisUtterance {
  lang = "";
  rate = 1;
  pitch = 1;
  volume = 1;
  voice:
    | {
        name: string;
        lang: string;
        default?: boolean;
        localService?: boolean;
      }
    | null = null;
  onend: (() => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(public readonly text: string) {}
}

function createRecognitionCtor(finalTranscript: string | null) {
  return class FakeSpeechRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onstart: (() => void) | null = null;
    onresult:
      | ((event: {
          results: Array<{
            isFinal: boolean;
            0: { transcript: string };
          }>;
        }) => void)
      | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;

    start() {
      queueMicrotask(() => {
        this.onstart?.();
      });
    }

    stop() {
      queueMicrotask(() => {
        if (finalTranscript) {
          this.onresult?.({
            results: [
              {
                isFinal: true,
                0: { transcript: finalTranscript },
              },
            ],
          });
        }
        this.onend?.();
      });
    }
  };
}

function createAutoEndingRecognitionCtor(finalTranscript: string | null) {
  return class FakeSpeechRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onstart: (() => void) | null = null;
    onresult:
      | ((event: {
          results: Array<{
            isFinal: boolean;
            0: { transcript: string };
          }>;
        }) => void)
      | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;

    start() {
      queueMicrotask(() => {
        this.onstart?.();
        if (finalTranscript) {
          this.onresult?.({
            results: [
              {
                isFinal: true,
                0: { transcript: finalTranscript },
              },
            ],
          });
        }
        this.onend?.();
      });
    }

    stop() {}
  };
}

function createSegmentedRecognitionCtor(segments: string[]) {
  let instanceIndex = 0;

  return class FakeSpeechRecognition {
    lang = "";
    continuous = false;
    interimResults = false;
    maxAlternatives = 1;
    onstart: (() => void) | null = null;
    onresult:
      | ((event: {
          results: Array<{
            isFinal: boolean;
            0: { transcript: string };
          }>;
        }) => void)
      | null = null;
    onerror: ((event: { error: string }) => void) | null = null;
    onend: (() => void) | null = null;
    private readonly segmentIndex = instanceIndex++;

    start() {
      queueMicrotask(() => {
        this.onstart?.();
        if (this.segmentIndex >= segments.length - 1) return;

        this.onresult?.({
          results: [
            {
              isFinal: true,
              0: { transcript: segments[this.segmentIndex] },
            },
          ],
        });
        this.onend?.();
      });
    }

    stop() {
      queueMicrotask(() => {
        const transcript = segments[this.segmentIndex];
        if (transcript) {
          this.onresult?.({
            results: [
              {
                isFinal: true,
                0: { transcript },
              },
            ],
          });
        }
        this.onend?.();
      });
    }
  };
}

function createVoiceController(options: Partial<BrowserVoiceControllerOptions> = {}) {
  const utterances: FakeSpeechSynthesisUtterance[] = [];
  const voiceController = createBrowserVoiceController({
    lang: "en-US",
    speechSynthesisImpl: {
      cancel() {},
      getVoices() {
        return [];
      },
      speak(utterance) {
        utterances.push(utterance as FakeSpeechSynthesisUtterance);
        queueMicrotask(() => {
          (utterance as FakeSpeechSynthesisUtterance).onend?.();
        });
      },
    },
    SpeechSynthesisUtteranceCtor: FakeSpeechSynthesisUtterance,
    ...options,
  });

  return { voiceController, utterances };
}

describe("browser voice controller", () => {
  it("rejects listening when speech recognition is unavailable", async () => {
    const { voiceController } = createVoiceController({
      SpeechRecognitionCtor: undefined,
    });

    await expect(voiceController.startListening()).rejects.toThrow(
      "Speech recognition is not available in this browser."
    );
  });

  it("returns the final recognized transcript when listening stops", async () => {
    const { voiceController } = createVoiceController({
      SpeechRecognitionCtor: createRecognitionCtor("show me settings"),
    });

    await voiceController.startListening();

    await expect(voiceController.stopListening()).resolves.toBe("show me settings");
  });

  it("keeps listening across pauses until stop is requested", async () => {
    const results: Array<string | null> = [];
    const { voiceController } = createVoiceController({
      SpeechRecognitionCtor: createSegmentedRecognitionCtor([
        "where is",
        "the save button",
      ]),
    });

    const unsubscribe = voiceController.onListeningResult?.((result) => {
      results.push(result.transcript);
    });

    await voiceController.startListening({ keepAliveDuringPauses: true });
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(results).toEqual([]);
    await expect(voiceController.stopListening()).resolves.toBe(
      "where is the save button"
    );

    unsubscribe?.();
  });

  it("emits the final transcript when recognition ends naturally", async () => {
    const results: Array<string | null> = [];
    const { voiceController } = createVoiceController({
      SpeechRecognitionCtor: createAutoEndingRecognitionCtor("show me settings"),
    });

    const unsubscribe = voiceController.onListeningResult?.((result) => {
      results.push(result.transcript);
    });

    await voiceController.startListening();
    await new Promise((resolve) => setTimeout(resolve, 0));
    unsubscribe?.();

    expect(results).toEqual(["show me settings"]);
  });

  it("speaks replies through browser speech synthesis", async () => {
    const { voiceController, utterances } = createVoiceController({
      SpeechRecognitionCtor: createRecognitionCtor(null),
    });

    await voiceController.speak("Here is the save button");

    expect(utterances.map((utterance) => utterance.text)).toEqual([
      "Here is the save button",
    ]);
  });

  it("chooses a clearer matching voice and normalizes speech playback", async () => {
    const { voiceController, utterances } = createVoiceController({
      SpeechRecognitionCtor: createRecognitionCtor(null),
      speechSynthesisImpl: {
        cancel() {},
        getVoices() {
          return [
            {
              name: "Generic English",
              lang: "en-US",
              default: false,
              localService: false,
            },
            {
              name: "Google US English",
              lang: "en-US",
              default: true,
              localService: true,
            },
          ];
        },
        speak(utterance) {
          utterances.push(utterance as FakeSpeechSynthesisUtterance);
          queueMicrotask(() => {
            (utterance as FakeSpeechSynthesisUtterance).onend?.();
          });
        },
      },
    });

    await voiceController.speak("**Here**\n- is the `save` button");

    expect(utterances).toHaveLength(1);
    expect(utterances[0].text).toBe("Here. is the save button");
    expect(utterances[0].rate).toBe(0.96);
    expect(utterances[0].pitch).toBe(1);
    expect(utterances[0].volume).toBe(1);
    expect(utterances[0].voice?.name).toBe("Google US English");
  });
});
