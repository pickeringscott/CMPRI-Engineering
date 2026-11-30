// Cloudflare's Aura 2 speaker IDs and Deepgram's published voice styles.
// https://developers.cloudflare.com/workers-ai/models/aura-2-en/
// https://developers.cloudflare.com/workers-ai/models/aura-2-es/
// https://developers.deepgram.com/docs/tts-models
export const ASK_CLOUDFLARE_VOICES = {
  en: ["luna", "asteria", "apollo", "orion"],
  es: ["aquila", "celeste", "selena", "javier"],
} as const;

export type AskCloudflareVoiceLanguage = keyof typeof ASK_CLOUDFLARE_VOICES;
export type AskCloudflareVoice = typeof ASK_CLOUDFLARE_VOICES[AskCloudflareVoiceLanguage][number];

export const ASK_VOICE_READY_TEXT = {
  en: "Connected to Ask CMPRI. I'm listening.",
  es: "Conectado a Ask CMPRI. Te escucho.",
} as const;

const voiceStyle = {
  luna: "female", asteria: "female", apollo: "male", orion: "male",
  aquila: "male", celeste: "female", selena: "female", javier: "male",
} as const satisfies Record<AskCloudflareVoice, "female" | "male">;

export function isAskCloudflareVoice(value: unknown, language: AskCloudflareVoiceLanguage): value is AskCloudflareVoice {
  return ASK_CLOUDFLARE_VOICES[language].some(speaker => speaker === value);
}

export function askCloudflareVoice(value: unknown, language: AskCloudflareVoiceLanguage): AskCloudflareVoice {
  return isAskCloudflareVoice(value, language) ? value : ASK_CLOUDFLARE_VOICES[language][0];
}

export function askCloudflareVoiceLabel(speaker: AskCloudflareVoice, language: AskCloudflareVoiceLanguage): string {
  const labels = language === "es" ? { female: "Femenina", male: "Masculina" } : { female: "Female", male: "Male" };
  return `${speaker[0].toUpperCase()}${speaker.slice(1)} · ${labels[voiceStyle[speaker]]}`;
}
