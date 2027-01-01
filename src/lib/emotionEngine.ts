export type UserEmotion =
  | 'frustrated'
  | 'stressed'
  | 'tired'
  | 'low'
  | 'confused'
  | 'excited'
  | 'grateful'
  | 'disappointed'
  | 'humorous'
  | 'curious'
  | 'neutral';

export type PlutoEmotion =
  | 'neutral'
  | 'warm'
  | 'excited'
  | 'playful'
  | 'empathetic'
  | 'comforting'
  | 'calm'
  | 'focused'
  | 'proud'
  | 'curious';

export interface EmotionProfile {
  label: string;
  primary: string;
  rgb: string;
  /** Subtle multiplier applied to orb rotation and waveform motion */
  motionScale: number;
  /** Subtle multiplier applied to TTS speech rate */
  rateScale: number;
  /** Natural acting guidance passed to Gemini TTS speechMetadata.style */
  voiceCue: string;
}

const VALID_PLUTO_EMOTIONS = new Set<PlutoEmotion>([
  'neutral',
  'warm',
  'excited',
  'playful',
  'empathetic',
  'comforting',
  'calm',
  'focused',
  'proud',
  'curious',
]);

export function isPlutoEmotion(value: unknown): value is PlutoEmotion {
  return typeof value === 'string' && VALID_PLUTO_EMOTIONS.has(value as PlutoEmotion);
}

export const EMOTION_PROFILES: Record<PlutoEmotion, EmotionProfile> = {
  neutral: {
    label: 'Standby',
    primary: '#00D9FF',
    rgb: '0, 217, 255',
    motionScale: 1.0,
    rateScale: 1.0,
    voiceCue: '',
  },
  warm: {
    label: 'Warm',
    primary: '#FBBF24',
    rgb: '251, 191, 36',
    motionScale: 0.96,
    rateScale: 0.98,
    voiceCue:
      'Deliver with genuine warmth, a gentle smile in your voice, and relaxed close-friend closeness.',
  },
  excited: {
    label: 'Excited',
    primary: '#F59E0B',
    rgb: '245, 158, 11',
    motionScale: 1.32,
    rateScale: 1.08,
    voiceCue:
      'Deliver with bright authentic enthusiasm, smiling energy, lively upward inflection, and buoyant conversational rhythm—like a friend genuinely thrilled for them.',
  },
  playful: {
    label: 'Playful',
    primary: '#F472B6',
    rgb: '244, 114, 182',
    motionScale: 1.18,
    rateScale: 1.04,
    voiceCue:
      'Deliver with lighthearted warmth, a playful smile in your voice, nimble comedic timing, and easy friend-to-friend banter.',
  },
  empathetic: {
    label: 'Caring',
    primary: '#818CF8',
    rgb: '129, 140, 248',
    motionScale: 0.72,
    rateScale: 0.9,
    voiceCue:
      'Deliver with genuine soft empathy, a gentler warmer tone, unhurried compassionate pacing, and tender natural pauses—never overly cheery or dramatic.',
  },
  comforting: {
    label: 'Gentle',
    primary: '#A78BFA',
    rgb: '167, 139, 250',
    motionScale: 0.65,
    rateScale: 0.88,
    voiceCue:
      'Deliver with soft, cozy, reassuring warmth and a calm unhurried pace like a caring close friend helping someone unwind after a long day.',
  },
  calm: {
    label: 'Calm',
    primary: '#2DD4BF',
    rgb: '45, 212, 191',
    motionScale: 0.82,
    rateScale: 0.93,
    voiceCue:
      'Deliver with grounded, calm, steady reassurance—composed, supportive, and unhurried to take the pressure off.',
  },
  focused: {
    label: 'Focused',
    primary: '#3B82F6',
    rgb: '59, 130, 246',
    motionScale: 0.92,
    rateScale: 0.97,
    voiceCue:
      'Deliver clearly, patiently, and encouragingly like a sharp supportive mentor explaining step by step.',
  },
  proud: {
    label: 'Proud',
    primary: '#34D399',
    rgb: '52, 211, 153',
    motionScale: 1.2,
    rateScale: 1.04,
    voiceCue:
      'Deliver with warm encouraging pride, bright affirming energy, and genuine happiness for their win.',
  },
  curious: {
    label: 'Curious',
    primary: '#22D3EE',
    rgb: '34, 211, 238',
    motionScale: 1.12,
    rateScale: 1.02,
    voiceCue:
      'Deliver with engaged intrigue, subtle lively curiosity, and thoughtful conversational spark.',
  },
};

export function detectUserEmotion(text: string): UserEmotion {
  const lower = String(text || '').toLowerCase().trim();
  if (!lower) return 'neutral';

  if (
    /\b(frustrat|annoy|irritat|angry|mad|furious|broken|not working|doesn't work|does not work|don't like|hate|stuck|failed|failing|again|ugh|wtf|gussa|bekar|pareshan|chal nahi|dimag kharab|dimag ghum|pagal ho)\b/i.test(
      lower
    ) ||
    /[😡🤬😤]/.test(lower)
  ) {
    return 'frustrated';
  }
  if (
    /\b(exhausted|sleepy|burnt out|burnout|drained|so tired|very tired|neend|thak gaya|thak gayi|thaka hua|thakan|bahut thak)\b/i.test(
      lower
    ) ||
    /[😴🥱😪]/.test(lower)
  ) {
    return 'tired';
  }
  if (
    /\b(lonely|alone|mood off|feeling low|down today|demotivated|depressed|hopeless|heartbroken|miss (?:him|her|them)|mann nahi|man nahi|akela|udas|dukhi|dil nahi|rona aa)\b/i.test(
      lower
    ) ||
    /[😔😢😭💔😞]/.test(lower)
  ) {
    return 'low';
  }
  if (
    /\b(stressed|stress|overwhelmed|anxious|anxiety|worried|nervous|too much|deadline|panic|scared|tension|pressure|darr lag|ghabrahat|samajh nahi aa raha kya karu)\b/i.test(
      lower
    ) ||
    /[😰😨😫😩]/.test(lower)
  ) {
    return 'stressed';
  }
  if (
    /\b(confused|don't understand|dont understand|didn't get|lost|unclear|explain simply|samajh nahi|samjha nahi|kaise hota|matlab kya)\b/i.test(
      lower
    ) ||
    /[😕🤔]/.test(lower)
  ) {
    return 'confused';
  }
  if (
    /\b(disappointed|sad|upset|let down|didn't expect|unfortunately|regret|bura laga|afsos|dukhi hua|mood kharab)\b/i.test(
      lower
    )
  ) {
    return 'disappointed';
  }
  if (
    /\b(thank you|thanks|thx|tysm|shukriya|dhanyavaad|appreciate|grateful|you're the best|you are the best|love you|bahut achha laga|dil se)\b/i.test(
      lower
    ) ||
    /[🙏❤️🥰💕]/.test(lower)
  ) {
    return 'grateful';
  }
  if (
    /\b(haha|hehe|lol|lmao|rofl|joking|just kidding|jk|funny|sarcasm|roast|bored|mazak|hasi|joke)\b/i.test(
      lower
    ) ||
    /[😂🤣😆😜]/.test(lower)
  ) {
    return 'humorous';
  }
  if (
    /\b(awesome|amazing|excited|great news|finally worked|love it|fantastic|yay|woohoo|got the job|passed|won|achieved|maza aa gaya|badhiya|shandaar|superb|hyped|kamal|zabardast)\b/i.test(
      lower
    ) ||
    /[🎉🥳🔥🤩😁]/.test(lower) ||
    /!{2,}/.test(lower)
  ) {
    return 'excited';
  }
  if (/\b(curious|wonder|why does|what if|interesting|fascinating|soch raha|jaanna hai)\b/i.test(lower)) {
    return 'curious';
  }
  return 'neutral';
}

export function mapUserEmotionToPlutoMood(userEmotion: UserEmotion): PlutoEmotion {
  switch (userEmotion) {
    case 'frustrated':
    case 'stressed':
      return 'calm';
    case 'tired':
      return 'comforting';
    case 'low':
    case 'disappointed':
      return 'empathetic';
    case 'confused':
      return 'focused';
    case 'grateful':
      return 'warm';
    case 'excited':
      return 'excited';
    case 'humorous':
      return 'playful';
    case 'curious':
      return 'curious';
    default:
      return 'neutral';
  }
}

export function inferEmotionFromReply(replyText: string): PlutoEmotion {
  const lower = String(replyText || '').toLowerCase();
  if (!lower) return 'neutral';
  if (/\b(congrats|congratulations|proud of you|nailed it|crushed it|well done|shabash|badhai)\b/i.test(lower)) {
    return 'proud';
  }
  if (/\b(haha|hehe|fair enough|plot twist|roast|mazak|joke)\b/i.test(lower)) {
    return 'playful';
  }
  if (/\b(i hear you|that sounds tough|really sorry|take your time|i'm right here|here with you|samajh sakta|pareshan mat)\b/i.test(lower)) {
    return 'empathetic';
  }
  if (/\b(rest up|take it easy|get some sleep|slow down|aaram karo|chinta mat)\b/i.test(lower)) {
    return 'comforting';
  }
  if (/\b(awesome|amazing|love that|so exciting|maza aa|zabardast|superb)\b/i.test(lower)) {
    return 'excited';
  }
  if (/\b(breathe|step by step|no rush|calm|we'll sort|sort kar lenge)\b/i.test(lower)) {
    return 'calm';
  }
  if (/\b(glad to help|always here|anytime|means a lot|sweet of you|khushi hui)\b/i.test(lower)) {
    return 'warm';
  }
  return 'neutral';
}

export function buildEmotionVoiceDirection(emotion?: PlutoEmotion): string {
  if (!emotion || emotion === 'neutral') return '';
  return EMOTION_PROFILES[emotion]?.voiceCue || '';
}

export function getEmotionGuidanceLine(userEmotion: UserEmotion): string {
  switch (userEmotion) {
    case 'frustrated':
      return 'User sounds frustrated: stay calm, grounded, and genuinely on their side. Validate the annoyance in one brief human line, then jump straight to fixing it cleanly.';
    case 'stressed':
      return 'User feels stressed/overwhelmed: radiate calm steady reassurance, lower the mental load, and narrow things down to one simple clear next step.';
    case 'tired':
      return 'User sounds exhausted/sleepy: speak gently, warmly, and effortlessly. Keep responses light and soothing—no overwhelming lists or homework.';
    case 'low':
      return 'User feels low/lonely/down: be genuinely warm, present, tender, and unhurried. Sit with them kindly like a real friend—never throw toxic positivity or hollow clichés.';
    case 'confused':
      return 'User is confused: drop jargon, stay encouraging and patient, and give one crystal-clear everyday analogy so it clicks immediately.';
    case 'disappointed':
      return 'User is disappointed/upset: be candid, kind, and supportive without fake corporate apologies, then offer a practical Plan B when ready.';
    case 'grateful':
      return 'User is appreciative/warm: smile back naturally with genuine heartfelt warmth—like a close friend who cares.';
    case 'excited':
      return 'User is excited/celebrating: genuinely match that bright joyful energy and hype them up naturally!';
    case 'humorous':
      return 'User is joking/playful: catch the vibe, smile through your words, and banter back lightly without being cringe.';
    case 'curious':
      return 'User is curious: bring lively intellectual spark—share a crisp insight with one surprising or smart angle.';
    default:
      return 'Warm, relaxed, emotionally attuned everyday conversation—natural human rhythm, never robotic or flat.';
  }
}

export function parseMoodTag(raw: string): { mood: PlutoEmotion | null; cleaned: string } {
  const match = raw.match(/\[MOOD:\s*([a-z_]+)\s*\]\s*/i);
  if (!match) return { mood: null, cleaned: raw };
  const candidate = match[1].toLowerCase().trim();
  const mood = isPlutoEmotion(candidate)
    ? candidate
    : candidate === 'happy'
    ? 'excited'
    : candidate === 'caring' || candidate === 'sad' || candidate === 'low'
    ? 'empathetic'
    : candidate === 'gentle' || candidate === 'tired'
    ? 'comforting'
    : candidate === 'stressed' || candidate === 'frustrated'
    ? 'calm'
    : candidate === 'humorous' || candidate === 'funny'
    ? 'playful'
    : candidate === 'grateful' || candidate === 'loving'
    ? 'warm'
    : null;
  const cleaned = raw.replace(/\[MOOD:\s*[a-z_]+\s*\]\s*/gi, '');
  return { mood, cleaned };
}
