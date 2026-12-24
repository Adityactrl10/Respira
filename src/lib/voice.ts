import type { Lang } from './i18n';

const VOICE_KEY = 'respira.v3.voiceGuide';

export function loadVoiceEnabled(): boolean {
  try {
    const val = localStorage.getItem(VOICE_KEY);
    return val === null ? true : val === 'true';
  } catch {
    return true;
  }
}

export function saveVoiceEnabled(enabled: boolean): void {
  try {
    localStorage.setItem(VOICE_KEY, String(enabled));
  } catch {
    // Ignore storage errors
  }
}

/**
 * Speaks a short instruction aloud using the browser's built-in SpeechSynthesis API
 * (zero API key, works offline on Android Chrome, iPhone Safari, and desktop browsers).
 */
export function speakInstruction(text: string, lang: Lang, enabled = true): void {
  if (!enabled || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = lang === 'hi' ? 'hi-IN' : 'en-IN';
    utterance.rate = lang === 'hi' ? 0.94 : 0.98;
    utterance.pitch = 1.0;

    // Pick a matching voice when available
    const voices = window.speechSynthesis.getVoices();
    const targetPrefix = lang === 'hi' ? 'hi' : 'en';
    const preferred =
      voices.find((v) => v.lang.toLowerCase() === (lang === 'hi' ? 'hi-in' : 'en-in')) ??
      voices.find((v) => v.lang.toLowerCase().startsWith(targetPrefix));
    if (preferred) utterance.voice = preferred;

    window.speechSynthesis.speak(utterance);
  } catch {
    // Ignore speech synthesis errors on restricted browsers
  }
}

export function stopSpeaking(): void {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // Ignore
  }
}
