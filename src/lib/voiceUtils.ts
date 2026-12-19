export function isHindiOrHinglishText(text: string): boolean {
  if (/[\u0900-\u097F]/.test(text)) return true;
  return /\b(suno|sunno|sun|haan|han|ji|kya|kaise|kahan|kab|kaun|kyun|karo|karna|kardo|karde|bolo|boliye|batao|bataiye|chalu|band|chalao|dikhao|mera|meri|mere|mujhe|aaj|kal|bhai|yaar|arey|theek|naam|yaad|rakho|rakhna|samjhao|madad|kaam|abhi|nahi|mat|bilkul|mein|hum|aap|toh|bhi|aur|par|se|ke|ki|ka|ko|hai|hain|hoon|hu|tha|the|thi|chahiye|kuch|bataye)\b/i.test(
    text
  );
}

export function pickIndianBrowserVoice(preferHindi: boolean): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  const voices = window.speechSynthesis.getVoices();
  if (!voices || voices.length === 0) return null;

  const isHindiVoice = (v: SpeechSynthesisVoice) =>
    /^hi[-_]?IN$/i.test(v.lang) ||
    v.lang.toLowerCase().startsWith('hi') ||
    /hindi|हिन्दी|swara|madhur|lekha|hemant|kalpana/i.test(v.name);

  const isIndianEnglishVoice = (v: SpeechSynthesisVoice) =>
    /^en[-_]?IN$/i.test(v.lang) ||
    /india|rishi|veena|neerja|prabhat|raveena|aditi|kajal|heera/i.test(v.name);

  if (preferHindi) {
    return (
      voices.find((v) => isHindiVoice(v) && /google|microsoft|natural|neural/i.test(v.name)) ||
      voices.find(isHindiVoice) ||
      voices.find((v) => isIndianEnglishVoice(v) && /google|microsoft|natural|neural/i.test(v.name)) ||
      voices.find(isIndianEnglishVoice) ||
      null
    );
  }

  return (
    voices.find((v) => isIndianEnglishVoice(v) && /google|microsoft|natural|neural/i.test(v.name)) ||
    voices.find(isIndianEnglishVoice) ||
    voices.find(isHindiVoice) ||
    null
  );
}
