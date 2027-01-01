/**
 * Cloudflare Worker entrypoint for PLUTO Personal AI.
 * Serves the Vite-built SPA via env.ASSETS and handles all /api/* routes
 * (chat, SSE streaming, TTS, PCM TTS streaming, vision, transcribe, and Live Voice WebSocket)
 * using Web-standard fetch and WebSocketPair — zero Node-only runtime dependencies.
 */

interface AssetsBinding {
  fetch(input: Request | string | URL, init?: RequestInit): Promise<Response>;
}

interface CfEnv {
  ASSETS: AssetsBinding;
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
  OPENROUTER_API_KEY?: string;
}

interface CfWebSocket extends WebSocket {
  accept?: () => void;
}

interface CfWebSocketPairCtor {
  new (): { 0: CfWebSocket; 1: CfWebSocket };
}

interface CfResponseInit extends ResponseInit {
  webSocket?: CfWebSocket;
}

interface MemoryInput {
  category?: string;
  content?: string;
  importance?: string;
  pinned?: boolean;
}

interface HistoryItem {
  role?: 'user' | 'assistant';
  content?: string;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const MODEL_CASCADE = [
  'gemini-3.5-flash-lite',
  'gemini-3.1-flash-lite',
  'gemini-3.5-flash',
];
const workerModelCooldownUntil = new Map<string, number>();

function markWorkerModelCooldown(model: string, status: number): void {
  if (status === 429) {
    workerModelCooldownUntil.set(model, Date.now() + 90_000);
  } else if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
    workerModelCooldownUntil.set(model, Date.now() + 120_000);
  } else if (status === 404) {
    workerModelCooldownUntil.set(model, Date.now() + 600_000);
  }
}

function isWorkerModelCoolingDown(model: string): boolean {
  const until = workerModelCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    workerModelCooldownUntil.delete(model);
    return false;
  }
  return true;
}

function getWorkerModelCascade(
  primary: 'gemini-4-hydrogen' | 'gemini-3.5-flash' | 'gemini-3.5-flash-lite'
): string[] {
  const ordered =
    primary === 'gemini-4-hydrogen'
      ? [
          'gemini-4-hydrogen',
          'gemini-3.5-flash',
          'gemini-3.5-flash-lite',
          'gemini-3.1-flash-lite',
          'gemini-3.6-flash',
        ]
      : primary === 'gemini-3.5-flash'
      ? [
          'gemini-3.5-flash',
          'gemini-3.5-flash-lite',
          'gemini-3.1-flash-lite',
          'gemini-3.6-flash',
          'gemini-4-hydrogen',
        ]
      : [
          'gemini-3.5-flash-lite',
          'gemini-3.1-flash-lite',
          'gemini-3.5-flash',
          'gemini-3.6-flash',
          'gemini-4-hydrogen',
        ];
  const healthy = ordered.filter((m) => !isWorkerModelCoolingDown(m));
  const cooling = ordered.filter((m) => isWorkerModelCoolingDown(m));
  return [...healthy, ...cooling];
}
function getWorkerThinkingLevel(
  model: string,
  userLevel?: string,
  wantsDeep = false
): 'MINIMAL' | 'LOW' | 'MEDIUM' | 'HIGH' {
  if (model.includes('lite')) return 'MINIMAL';
  if (userLevel === 'HIGH') return 'HIGH';
  if (userLevel === 'MEDIUM') return 'MEDIUM';
  if (!wantsDeep && (!userLevel || userLevel === 'LOW')) return 'MINIMAL';
  if (model === 'gemini-4-hydrogen' && wantsDeep) return 'MEDIUM';
  return 'LOW';
}
const TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const LIVE_MODEL = 'models/gemini-4-live';

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'are', 'was', 'were', 'your', 'you',
  'can', 'will', 'would', 'should', 'could', 'about', 'into', 'what', 'when', 'where', 'which',
  'how', 'why', 'want', 'need', 'just', 'like', 'some', 'more', 'very', 'also', 'please', 'tell',
  'help', 'give', 'good', 'best', 'know', 'kya', 'hai', 'hain', 'hoon', 'mera', 'meri', 'mere',
  'mujhe', 'aap', 'tum', 'kar', 'karo', 'karna', 'bata', 'batao', 'bataiye', 'mein', 'aur', 'par',
  'se', 'ke', 'ki', 'ka', 'ko', 'toh', 'aaj', 'kal', 'abhi', 'bhai', 'yaar', 'pluto', 'jarvis',
  'hindi', 'english', 'hinglish', 'option', 'options', 'wala', 'wali', 'wale', 'matlab',
]);

const EXPLICIT_TOPIC_PIVOT_RE =
  /\b(by\s+the\s+way|btw|anyway|forget\s+that|never\s*mind|leave\s+that|change\s+(?:the\s+)?topic|different\s+(?:topic|question)|new\s+(?:topic|question)|chhodo\s+(?:woh|wo|use|ye|yeh)|(?:woh|wo|ye|yeh)\s+chhodo|chhod\s+do|alag\s+(?:baat|sawaal|topic)|ek\s+(?:aur|alag)\s+(?:baat|sawaal)|achha\s+ek\s+baat\s+bata|waise\s+ek\s+baat)\b/i;

const ANAPHORIC_FOLLOWUP_RE =
  /\b(it|its|that|this|those|these|them|same|more|else|again|continue|next|previous|earlier|above|iska|iski|iske|isme|uska|uski|uske|usme|inki|unki|yeh|ye|woh|wo|wahi|aur|phir|dobara|baki|dusra|doosra|koi\s+aur|kaunsa|kaunsi|kaunse|konsa|konsi|inmein\s+se|dono\s+mein\s+se|which\s+one|which\s+is\s+better|best\s+one|detail|details|explain\s+more|tell\s+me\s+more|short\s+mein|simple\s+mein|compare|pros|cons|alternative|example|step\s*\d+|cheaper|sasta|faster|better|translate|summarize)\b/i;

const IMPLICIT_ATTRIBUTE_FOLLOWUP_RE =
  /^\s*(?:and\s+|aur\s+|what\s+about\s+|how\s+about\s+|how\s+is\s+|how\s+much\s+|how\s+long\s+|iska\s+|uska\s+|total\s+|average\s+|approx\s+|kitna\s+|kitne\s+|kitni\s+)?(?:price|cost|rate|budget|kharcha|fees?|salary|fare|rent|kitna|kitne|kitni|battery(?:\s+life|\s+backup)?|camera(?:\s+quality)?|display|screen|sound|audio|ram|storage|processor|chip|performance|gaming|heating|build(?:\s+quality)?|design|mileage|range|speed|size|weight|timing|timings|time|duration|distance|location|address|route|weather|mausam|menu|recipe|ingredients?|calories|protein|reviews?|rating|specs?|features?|warranty|delivery|booking|steps?|tips?|deadline|meaning|matlab|fix|why|kyun|how|kaise|when|kab|where|kahan|kaunsa|kaunsi)(?:\s+(?:kya|hai|hain|hoga|hogi|kaisa|kaisi|kaise|lagega|lagegi|lagenge|aayega|aayegi|padega|padegi|milega|milegi|chalta|chalti|deti|deta|rahega|rahegi|batao|bataiye|in\s+india|india\s+mein|ka|ki|ke|lag|raha|rahi|rahe|mein|me|kitna|kitni|kitne))*\s*[?？!.]*\s*$/i;

const MISSING_GEMINI_KEY_ERROR =
  'GEMINI_API_KEY is not configured in Cloudflare Runtime Variables & Secrets (Production). Open your Worker → Settings → Variables and Secrets (NOT Builds), add GEMINI_API_KEY as a Secret, deploy, and verify /api/health shows hasGeminiKey: true.';

function getGeminiKey(env: CfEnv): string {
  return typeof env.GEMINI_API_KEY === 'string' ? env.GEMINI_API_KEY.trim() : '';
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'Content-Type': 'application/json',
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    },
  });
}

function corsPreflight(): Response {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    },
  });
}

function extractContentTokens(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    )
  );
}

function extractActiveTopicLabel(history: HistoryItem[]): string {
  const userTurns = history.filter((h) => h.role !== 'assistant' && h.content?.trim());
  for (let i = userTurns.length - 1; i >= Math.max(0, userTurns.length - 4); i--) {
    const cleaned = (userTurns[i].content || '').replace(/\[HEARD:\s*[^\]]*\]/gi, '').replace(/\s+/g, ' ').trim();
    const tokens = extractContentTokens(cleaned);
    if (tokens.length >= 2 || (cleaned.length >= 16 && tokens.length >= 1)) {
      return cleaned.slice(0, 120);
    }
  }
  return userTurns.length > 0 ? (userTurns[userTurns.length - 1].content || '').trim().slice(0, 100) : '';
}

function detectTopicShift(message: string, history: HistoryItem[]): boolean {
  const cleanHistory = history.filter((h) => h?.content?.trim());
  if (cleanHistory.length === 0) return false;
  const trimmed = message.trim();
  if (!trimmed) return false;
  if (EXPLICIT_TOPIC_PIVOT_RE.test(trimmed)) return true;
  if (IMPLICIT_ATTRIBUTE_FOLLOWUP_RE.test(trimmed) || ANAPHORIC_FOLLOWUP_RE.test(trimmed)) return false;
  if (trimmed.split(/\s+/).length <= 2) return false;

  const msgTokens = extractContentTokens(trimmed);
  if (msgTokens.length === 0) return false;
  const recentSet = new Set(
    extractContentTokens(cleanHistory.slice(-4).map((h) => h.content || '').join(' '))
  );
  if (recentSet.size === 0) return false;

  let overlap = 0;
  for (const tok of msgTokens) {
    if (recentSet.has(tok)) overlap += 1;
  }
  return overlap === 0 || (msgTokens.length >= 3 && overlap / msgTokens.length < 0.25);
}

function extractStandingUserRules(memories: MemoryInput[], memoryEnabled: boolean): MemoryInput[] {
  if (!memoryEnabled || !Array.isArray(memories) || memories.length === 0) return [];
  const ruleRe =
    /\b(don't|do not|never|always|avoid|stop saying|stop using|from now on|prefer|call me|address me|speak|reply|tone|style|language|word|words|mat bolo|mat bola|use mat|mat kaho|hamesha|kabhi mat|ab se)\b/i;
  return memories
    .filter((m) => {
      const c = String(m.content || '').trim();
      if (!c) return false;
      const cat = String(m.category || '').toLowerCase();
      return cat === 'preference' || Boolean(m.pinned) || m.importance === 'high' || ruleRe.test(c);
    })
    .slice(0, 12);
}

function extractForbiddenWordsFromRules(rules: MemoryInput[], latestMessage = ''): string[] {
  const banned = new Set<string>(['arre', 'arey', 'arrey']);
  const sources = [...rules.map((r) => String(r.content || '')), latestMessage];
  const patterns = [
    /(?:don't|do not|never|stop|avoid|no)\s+(?:use|using|say|saying|repeat|repeating)\s+(?:the\s+word\s+)?["'“”]?([\p{L}]{2,24})["'“”]?/giu,
    /["'“”]?([\p{L}]{2,24})["'“”]?\s+(?:word\s+)?(?:use\s+mat\s+kar(?:o|na)?|mat\s+use\s+kar(?:o|na)?|mat\s+bol(?:o|a\s+karo|iye)?|mat\s+kaho)/giu,
  ];
  const ignore = new Set([
    'that', 'this', 'those', 'these', 'word', 'words', 'them', 'it', 'me', 'you', 'too', 'much',
    'again', 'very', 'please', 'like', 'just', 'some', 'any', 'hindi', 'english', 'hinglish',
  ]);
  for (const src of sources) {
    if (!src) continue;
    for (const re of patterns) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) {
        const w = (m[1] || '').toLowerCase().trim();
        if (w.length >= 2 && !ignore.has(w)) banned.add(w);
      }
    }
  }
  return Array.from(banned);
}

function sanitizeForbiddenUserWords(text: string, bannedWords: string[]): string {
  if (!text || bannedWords.length === 0) return text;
  let out = text;
  for (const word of bannedWords) {
    const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|(?<=[.!?।,\\s]))${esc}[,!?\\s]+`, 'giu');
    out = out.replace(re, (_match, offset: number) => (offset === 0 ? '' : ' '));
  }
  out = out.replace(/\s{2,}/g, ' ').replace(/\s+([,.!?।])/g, '$1').trim();
  if (out && /^[a-z]/.test(out) && /^[a-z]/i.test(text)) {
    out = out[0].toUpperCase() + out.slice(1);
  }
  return out;
}

function isSilentMarkerText(raw: string): boolean {
  const s = raw.replace(/\s+/g, ' ').trim();
  // Never treat empty/whitespace chunks as silence — a leading newline chunk from Gemini used to abort valid replies!
  if (!s) return false;
  return (
    /^(?:\[|\()?\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-–]\s*\d{1,2}:\d{2}(?::\d{2})?)?\s*(?:\]|\))?[.!?।]*$/.test(s) ||
    /^(?:[[(<]?\s*(?:SILENT|SILENCE|NOISE|NONE|EMPTY|INVISIBLE|MUTED|INAUDIBLE|UNINTELLIGIBLE|NO\s+SPEECH|NO\s+AUDIO|BACKGROUND\s+NOISE|MUSIC|APPLAUSE|BREATHING|STATIC|CLICKS?)\s*[\])>]?[\s.,!?;:।\-]*)+$/i.test(
      s
    )
  );
}

function couldBeSilentOrHeaderPrefix(raw: string): boolean {
  const t = raw.trimStart().toLowerCase();
  if (!t) return true;
  if (t.startsWith('[') || t.startsWith('(') || /^\d/.test(t)) return true;
  if (isSilentMarkerText(t)) return true;
  return (
    'silent'.startsWith(t) ||
    'silence'.startsWith(t) ||
    'no speech'.startsWith(t) ||
    'no audio'.startsWith(t) ||
    'background noise'.startsWith(t)
  );
}

function isPhantomAudioHallucination(raw: string, hasHistory = false): boolean {
  const clean = raw
    .toLowerCase()
    .replace(/[\[\]()<>]/g, ' ')
    .replace(/[.,!?;:।"'`~…—–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;
  if (
    /\b(?:thanks?\s+(?:you\s+)?for\s+(?:watching|listening|joining|viewing)|thank\s+you\s+for\s+(?:watching|listening|joining|viewing)|please\s+(?:like\s+and\s+)?subscribe|like\s+and\s+subscribe|subtitles?\s+by|captions?\s+by|transcribed\s+by|translated\s+by|amara\.org|blank\s+audio|music\s+playing)\b/.test(
      clean
    )
  ) {
    return true;
  }
  if (/\b(?:pluto|jarvis|plooto|प्लूटो)\b/.test(clean)) return false;
  // On Turn 2+ (active conversation), allow real short answers like yes/no/haan/ok/thanks/accha!
  if (
    hasHistory &&
    /^(?:yes|yeah|yep|yup|no|nope|ok|okay|okey|ach+a|haan|han|ji|sure|go\s+ahead|continue|next|thank\s*you|thanks|thx|shukriya|dhanyavaad|dhanyawad|sorry|bye|good\s*night|धन्यवाद|शुक्रिया)$/.test(
      clean
    )
  ) {
    return false;
  }
  return /^(?:thank\s*you(?:\s+(?:so\s+much|very\s+much|all|guys|everyone|friends))?|thanks(?:\s+(?:a\s+lot|so\s+much|very\s+much|guys|everyone))?|thx|many\s+thanks|dhanyavaad|dhanyawad|shukriya|bahut\s+shukriya|you\s*'?re\s+welcome|no\s+problem|my\s+pleasure|welcome|bye(?:\s+bye)?|good\s*bye|see\s+(?:you|ya)(?:\s+soon|\s+later)?|take\s+care|good\s*night|hmm+|hm+|mm+|uh+|um+|ah+|oh+|eh+|er+|ok|okay|okey|ach+a|haan|han|ji|yes|yeah|yep|nope|no|sorry|excuse\s+me|धन्यवाद|शुक्रिया)$/.test(
    clean
  );
}

function isStopVoiceIntent(raw: string): boolean {
  const s = raw.toLowerCase().replace(/[.,!?।]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!s) return false;
  if (/\b(?:bus\s+stop|stop\s+(?:the\s+)?(?:light|lights|fan|ac|timer|alarm|music|video))\b/.test(s)) {
    return false;
  }
  return /^(?:stop|stop\s+(?:talking|speaking|listening|now|please|pluto|jarvis)|be\s+quiet|quiet|shut\s*up|end\s+(?:call|session|voice)|bas\s+karo|ruko|ruk\s+jao|chup|chup\s+ho\s+jao|band\s+karo|please\s+stop|okay\s+stop|ok\s+stop)$/.test(
    s
  );
}

function buildLanguagePolicy(languageMode: string): string {
  const respectRule =
    'STRICT HINDI/HINGLISH RESPECT RULE: NEVER address the user as "tu", "tera", "teri", "tere", "tujhe", "tujhko", or rough "tu"-level verbs. ALWAYS use respectful, warm "aap" (aapka, aapki, aapko, bataiye, kijiye, kariye, suniye, dekhiye, lijiye) or friendly "tum". STRICT NO-FILLER RULE: NEVER use "arre", "arey", "arrey", or repetitive slang fillers unless explicitly asked.';
  if (languageMode === 'english') {
    return 'Speak in natural, relaxed everyday English—like a sharp, genuine friend talking over coffee, never stiff or corporate.';
  }
  if (languageMode === 'hindi') {
    return `Speak in natural, warm, clean everyday Hinglish / Hindi (Roman script unless the user writes Devanagari), like a calm, respectful friend ("Haan ji, bilkul", "Tension mat lijiye, sorted hai", "Dekhiye, simple baat hai"). ${respectRule}`;
  }
  return `Hinglish-First Friend Bilingual Rule:
- Match whichever language the user used FIRST in their latest message: Hindi/Hinglish -> warm, clean, natural Hinglish ("Haan ji, bataiye kya help karoon?", "Tension mat lijiye, sorted hai"); English -> natural conversational English.
- ${respectRule}`;
}

const SAVE_MEMORY_DECL = {
  name: 'save_memory',
  description: 'Store a personal fact, user preference, standing rule, contact, routine, or project detail into long-term memory.',
  parameters: {
    type: 'OBJECT',
    properties: {
      category: { type: 'STRING', description: 'One of: preference, fact, contact, routine, project' },
      content: { type: 'STRING', description: 'Concise self-contained memory statement.' },
      importance: { type: 'STRING', description: 'normal or high' },
    },
    required: ['category', 'content'],
  },
};

const CREATE_TASK_DECL = {
  name: 'create_task',
  description: 'Create a task or reminder.',
  parameters: {
    type: 'OBJECT',
    properties: {
      title: { type: 'STRING' },
      priority: { type: 'STRING', description: 'low, medium, or high' },
    },
    required: ['title'],
  },
};

const SET_TIMER_DECL = {
  name: 'set_timer',
  description: 'Start a countdown timer.',
  parameters: {
    type: 'OBJECT',
    properties: {
      durationSeconds: { type: 'NUMBER' },
      label: { type: 'STRING' },
    },
    required: ['durationSeconds'],
  },
};

const DISPATCH_COMPUTER_DECL = {
  name: 'dispatch_computer_command',
  description:
    'ONLY call when the user explicitly requests opening an external app, website, or link, placing a call, sending a message/email, or getting directions in their latest message. Never call during casual conversation or learning questions.',
  parameters: {
    type: 'OBJECT',
    properties: {
      appName: { type: 'STRING', description: 'Short app name requested by the user.' },
      command: { type: 'STRING' },
      summary: { type: 'STRING' },
      targetPlatform: { type: 'STRING', description: 'desktop or mobile' },
    },
    required: ['command', 'summary'],
  },
};

function hasPossibleDeviceActionKeyword(text: string): boolean {
  if (!text.trim()) return false;
  return /\b(?:open|launch|browse|visit|go\s+to|search|google|whatsapp|whats\s*app|watsapp|call|dial|ring|sms|text|email|mail|gmail|maps?|directions?|navigate|route|shortcut|youtube|github|wikipedia|chrome|browser|khol|kholo|chalao|bhej|bhejo|rasta|milao)\b|https?:\/\/\S+|वॉट्सऐप|व्हाट्सएप|वाट्सएप|खोल|भेज|कॉल/i.test(
    text
  );
}

function hasExplicitDeviceActionIntent(
  userText: string,
  appName: string,
  command: string,
  summary = ''
): boolean {
  const utterance = userText.replace(/\[HEARD:\s*([^\]]*)\]/gi, '$1').trim();
  if (!utterance) return false;
  const target = `${appName} ${command} ${summary}`.toLowerCase();
  const lower = utterance.toLowerCase();

  if (/\b(?:whatsapp|whats\s*app|watsapp|wa\.me)\b/i.test(target)) {
    const mentionsWhatsApp =
      /\b(?:whatsapp|whats\s*app|watsapp|wa\.me)\b|वॉट्सऐप|व्हाट्सएप|वाट्सएप/i.test(utterance);
    if (!mentionsWhatsApp) return false;
    const asksConceptual =
      /^(?:how\s+(?:does|do|is|to\s+(?:build|code|clone))|what\s+is|why\s+(?:does|is)|explain|teach|compare|difference\s+between)\b/i.test(
        lower
      );
    const hasActionVerb =
      /\b(?:open|launch|start|send|msg|message|text|chat|call|ping|khol|kholo|khol\s*do|bhej|bhejo|bhej\s*do|karo|kar\s*do)\b|खोल|भेज/i.test(
        utterance
      );
    return !asksConceptual || hasActionVerb;
  }

  if (
    /^(?:phone|dialer|call)(?:\s+app)?$/i.test(appName.trim()) ||
    /\btel:\S+/i.test(target) ||
    /\b(?:place|make)\s+(?:a\s+)?(?:phone\s+)?call\b/i.test(target)
  ) {
    return /\b(?:call|dial|ring|phone\s+kar|call\s+kar|call\s+laga|bulao|milao)\b|कॉल|मिलाओ|फ़ोन\s*कर|फोन\s*कर/i.test(
      utterance
    );
  }

  if (
    /^(?:sms|messages|messaging)(?:\s+app)?$/i.test(appName.trim()) ||
    /\bsms:\S+/i.test(target) ||
    /\bsend\s+(?:an?\s+)?sms\b/i.test(target)
  ) {
    return /\b(?:sms|text\s+(?:message|kar|him|her|to|\+?\d)|send\s+(?:a\s+|an\s+)?(?:sms|text|message)|message\s+bhej|msg\s+bhej|bhejo)\b|एसएमएस|मैसेज|भेज/i.test(
      utterance
    );
  }

  if (
    /^(?:email|mail|gmail)(?:\s+app)?$/i.test(appName.trim()) ||
    /\bmailto:\S+/i.test(target) ||
    /\bsend\s+(?:an?\s+)?(?:email|mail)\b/i.test(target)
  ) {
    return /\b(?:email|e-mail|gmail|mail\s+(?:kar|bhej|send|compose|open)|send\s+(?:an?\s+)?(?:email|mail)|open\s+(?:gmail|email|mail)|khol\s*(?:do)?\s*(?:gmail|mail))\b|ईमेल|मेल\s*भेज/i.test(
      utterance
    );
  }

  if (
    /^(?:maps|google\s*maps|directions|navigation)(?:\s+app)?$/i.test(appName.trim()) ||
    /\bmaps\.google\.com\b/i.test(target)
  ) {
    return /\b(?:maps?|directions?|navigate|navigation|route|rasta|nearest|near\s+me)\b|रास्ता|मैप/i.test(
      utterance
    );
  }

  if (/\bshortcuts?:\/\//i.test(target) || /\bapple\s*shortcuts?\b/i.test(target)) {
    return /\bshortcuts?\b/i.test(utterance);
  }

  const hasLaunchVerb =
    /\b(?:open|launch|start|browse|visit|go\s+to|search(?:\s+for|\s+on|\s+the\s+web)?|google|play|close|shut|kill|restart|run\s+(?:the\s+|my\s+)?(?:command|app|script|terminal|diagnostics|shortcut)|execute|khol|kholo|khol\s*do|chalao|chala\s*do|band\s*kar|search\s+kar|laga\s*do|lagao)\b|खोल|खोलो|चलाओ|बंद\s*कर/i.test(
      utterance
    );
  const hasExplicitUrl = /\bhttps?:\/\/\S+|\b[a-z0-9-]+\.(?:com|org|net|io|dev|in|co|ai)\b/i.test(
    utterance
  );
  if (!hasLaunchVerb && !hasExplicitUrl) return false;

  if (
    /^(?:how\s+(?:do|can|to)|what\s+(?:is|are)|why\s+(?:is|does)|explain|teach\s+me|tell\s+me\s+how|write\s+(?:a|an|me)?\s*code|debug|fix\s+(?:this|my)\s+code|kaise\s+(?:run|open|karu|kare))\b/i.test(
      lower
    ) &&
    !/\bplease\s+(?:open|launch|go\s+to|search|google|call|send)\b/i.test(lower)
  ) {
    return false;
  }
  return true;
}

function filterWorkerActions(
  rawActions: Array<{ tool: string; args: Record<string, unknown> }>,
  userText: string
): Array<{ tool: string; args: Record<string, unknown> }> {
  return rawActions.filter((act) => {
    if (act.tool !== 'dispatch_computer_command') return true;
    const args = act.args || {};
    return hasExplicitDeviceActionIntent(
      userText,
      String(args.appName || ''),
      String(args.command || ''),
      String(args.reason || args.summary || '')
    );
  });
}

function buildPromptContext(body: Record<string, unknown>) {
  const message = String(body.message || '');
  const history = Array.isArray(body.history)
    ? (body.history as HistoryItem[]).filter((h) => h?.content?.trim())
    : [];
  const memories = Array.isArray(body.memories) ? (body.memories as MemoryInput[]) : [];
  const settings = (body.settings && typeof body.settings === 'object' ? body.settings : {}) as Record<string, unknown>;
  const memoryEnabled = settings.memoryEnabled !== false;
  const languageMode = String(settings.languageMode || 'hinglish_auto');
  const rawUserName = typeof body.userName === 'string' ? body.userName.trim() : '';
  const operatorName = rawUserName ? rawUserName.split(/\s+/)[0] : 'Operator';
  const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : undefined;
  const rawAudioMime = typeof body.audioMimeType === 'string' ? body.audioMimeType : 'audio/webm';
  const audioMimeType = rawAudioMime.split(';')[0].trim() || 'audio/webm';
  const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : undefined;
  const rawImageMime = typeof body.imageMimeType === 'string' ? body.imageMimeType : 'image/jpeg';
  const imageMimeType = rawImageMime.split(';')[0].trim() || 'image/jpeg';
  const hasInlineAudio = Boolean(audioBase64);
  const fromVoice = Boolean(body.fromVoice) || hasInlineAudio;

  const topicShifted = (!hasInlineAudio || message.trim().length > 0) && detectTopicShift(message, history);
  const activeTopic = topicShifted ? '' : extractActiveTopicLabel(history);
  const standingRules = extractStandingUserRules(memories, memoryEnabled);
  const bannedWords = extractForbiddenWordsFromRules(standingRules, message);
  const languagePolicy = buildLanguagePolicy(languageMode);

  const lowerMsg = `${message} ${topicShifted ? '' : history.slice(-2).map((h) => h.content || '').join(' ')}`.toLowerCase();
  const wantsTechnicalDetail =
    /```|`[^`]+`|\b(code|coding|program|programming|script|bug|debug|error|exception|stack\s*trace|api|sdk|database|db|sql|nosql|postgres|mysql|sqlite|mongo|mongodb|redis|kafka|firestore|supabase|firebase|react|nextjs|next\.js|vue|angular|svelte|typescript|javascript|python|java|c\+\+|cpp|c#|csharp|rust|golang|kotlin|swift|flutter|dart|node|nodejs|express|django|flask|fastapi|spring|html|css|tailwind|graphql|rest\s*api|grpc|websocket|sse|json|yaml|regex|docker|kubernetes|k8s|aws|gcp|azure|cloudflare|workers?|ci\/cd|devops|git|github|linux|bash|shell|nginx|dns|http|https|tcp|udp|tls|ssl|cors|oauth|jwt|auth|encryption|cybersecurity|security|xss|csrf|ssrf|sql\s*injection|architecture|system\s*design|microservice|monolith|load\s*balanc|cdn|cache|caching|index|indexing|sharding|replication|algorithm|dsa|data\s*structure|big\s*o|complexity|recursion|dynamic\s*programming|binary\s*tree|linked\s*list|graph|hash\s*map|async|await|promise|closure|hoisting|event\s*loop|thread|concurrency|parallelism|mutex|deadlock|race\s*condition|memory\s*leak|garbage\s*collect|compiler|runtime|v8|jvm|implement|optimize|refactor|query|server|backend|frontend|fullstack|deploy|deployment|llm|rag|embedding|transformer|neural|machine\s*learning|deep\s*learning|vector\s*db|prompt\s*engineering|fine[- ]?tun|syntax|code\s+dikhao|samjhao|kaise\s+kaam\s+karta|how\s+does\s+.+\s+work)\b/i.test(
      lowerMsg
    );
  const wantsDeepReasoning =
    /\b(compare|trade-?offs?|pros\s+and\s+cons|architecture|system\s*design|debug|root\s*cause|optimize|strategy|plan\s+out|analyze|analyse|calculate|math|derive|proof|why\s+is\s+.+\s+failing|best\s+approach|should\s+i\s+choose|difference\s+between|\bvs\.?\b|versus|big\s*o|time\s+complexity|space\s+complexity|scale|scaling|distributed|consensus|cap\s+theorem|race\s+condition|memory\s*leak|deadlock|bottleneck|production|best\s+practice|code\s+review|review\s+this|security\s+audit|deep\s*dive|from\s+scratch|first\s+principles|under\s+the\s+hood|internals|interview)\b/i.test(
      lowerMsg
    );
  const wantsTeachingMode =
    /\b(teach|learn|explain|tutorial|lesson|quiz|test\s+me|practice|exercise|challenge|flashcard|interview\s+prep|roadmap|syllabus|curriculum|study\s+plan|from\s+scratch|like\s+i'?m|eli5|beginner|intermediate|advanced|analogy|mental\s+model|step\s+by\s+step|walk\s+me\s+through|guide\s+me|how\s+to\s+understand|concept|difference\s+between|what\s+is\s+(?:a|an|the)\s+\w+|how\s+does\s+.+\s+work|samjhao|samjhaiye|sikhao|sikhaiye|padhao|padhaiye|batao\s+kaise|kaise\s+hota\s+hai|kaise\s+kaam\s+karta|kya\s+hota\s+hai)\b/i.test(
      lowerMsg
    );
  const needsLiveWebInfo =
    /\b(latest|current|today|today's|abhi ka|abhi ki|live score|weather|mausam|news|khabar|price|stock|crypto|bitcoin|release date|new version|latest version|deprecated|changelog|migration guide|release notes|official docs|documentation|who won|2025|2026|search\s+(?:online|google|for|on|about|the\s+web|website|site)|look\s*up)\b/i.test(
      message.toLowerCase()
    );
  const useGrounding =
    (needsLiveWebInfo || (Boolean(settings.groundingEnabled) && /\b(search|google|latest|docs|version|news|weather|price)\b/i.test(message))) &&
    !imageBase64 &&
    !hasInlineAudio;

  const configuredModel = String(settings.onlineModel || 'smart-auto');
  const userLevel = typeof settings.thinkingLevel === 'string' ? settings.thinkingLevel : undefined;
  const wantsDeepTutor =
    (wantsTeachingMode || wantsTechnicalDetail) &&
    /\b(deep\s*dive|advanced|architecture|system\s*design|from\s+scratch|first\s+principles|under\s+the\s+hood|internals|roadmap|interview|production|algorithm|complexity|debug|root\s*cause)\b/i.test(
      message
    );
  const primaryModel: 'gemini-4-hydrogen' | 'gemini-3.5-flash' | 'gemini-3.5-flash-lite' =
    configuredModel === 'gemini-3.5-flash-lite' && !imageBase64
      ? 'gemini-3.5-flash-lite'
      : fromVoice && !imageBase64 && userLevel !== 'HIGH'
      ? 'gemini-3.5-flash-lite'
      : configuredModel === 'gemini-4-hydrogen'
      ? 'gemini-4-hydrogen'
      : userLevel === 'HIGH' ||
        (Boolean(imageBase64) && wantsTechnicalDetail) ||
        (wantsDeepReasoning && wantsTechnicalDetail) ||
        wantsDeepTutor
      ? 'gemini-4-hydrogen'
      : Boolean(imageBase64) ||
        useGrounding ||
        wantsDeepReasoning ||
        wantsTechnicalDetail ||
        wantsTeachingMode ||
        message.length >= 220
      ? 'gemini-3.5-flash'
      : 'gemini-3.5-flash-lite';
  const wantsDeepNow = wantsDeepReasoning || (wantsTechnicalDetail && wantsTeachingMode);
  const modelCascade = getWorkerModelCascade(primaryModel);

  const standingBlock =
    standingRules.length > 0
      ? `\nSTANDING USER PREFERENCES & RULES (MUST STRICTLY OBEY ON EVERY TURN):\n${standingRules
          .map((m) => `- ${m.content}`)
          .join('\n')}\n`
      : '';

  const topicRule = topicShifted
    ? 'STRICT TOPIC PIVOT: Answer ONLY the latest request. Ignore unrelated earlier topics completely.'
    : `${activeTopic ? `ACTIVE TOPIC THREAD: "${activeTopic}". Resolve shorthand follow-ups ("price?", "battery?", "simple mein", "dusra option") directly against this topic. ` : ''}TOPIC LOCK: Prioritize the user’s LATEST message above all earlier turns. If the topic changed, pivot 100% cleanly and never mix in unrelated earlier topics.`;

  const rawSpeaker =
    body.speakerProfile && typeof body.speakerProfile === 'object'
      ? (body.speakerProfile as {
          speakerId?: string;
          name?: string;
          relationship?: string;
          notes?: string;
          isPrimary?: boolean;
          confidence?: number | null;
          isGuest?: boolean;
          justLearned?: boolean;
          pendingCandidateName?: string;
          enrollmentStage?:
            | 'ask_other_person'
            | 'ask_other_person_name'
            | 'invite_guest_speak'
            | 'ask_name'
            | 'ask_consent'
            | 'consent_saved'
            | 'consent_declined'
            | 'confirm_identity';
          interruptedContext?: {
            speakerName?: string;
            topicSummary?: string;
            pausedText?: string;
          };
        })
      : null;

  const NON_NAME_WORKER = new Set([
    'hi', 'hello', 'hey', 'namaste', 'fine', 'good', 'busy', 'ready', 'here', 'sorry', 'asking',
    'trying', 'looking', 'going', 'coming', 'not', 'just', 'happy', 'sad', 'tired', 'ok', 'okay',
    'main', 'mein', 'mai', 'hoon', 'hun', 'hu', 'hai', 'hain', 'he', 'ho', 'his', 'her', 'bol',
    'raha', 'rahi', 'rahe', 'chahta', 'chahti', 'chahte', 'chahiye', 'le', 'lo', 'lena', 'lene',
    'de', 'do', 'dena', 'dene', 'ja', 'jana', 'jaana', 'aa', 'aana', 'kar', 'karna', 'karo',
    'dekh', 'sun', 'kha', 'khana', 'peena', 'baat', 'kaam', 'ghar', 'chai', 'yeh', 'woh', 'aaj',
    'kal', 'abhi', 'kuch', 'nahi', 'haan', 'han', 'ji', 'yes', 'no', 'guest', 'unknown', 'koi',
    'jo', 'jab', 'tab', 'jis', 'jiska', 'jiski', 'jiske', 'jaise', 'waise', 'aise', 'agar', 'lekin',
    'kyunki', 'toh', 'unhe', 'inhe', 'unka', 'unki', 'unke', 'uh', 'um', 'hmm', 'hm', 'mm', 'ah', 'oh', 'eh', 'er', 'arre', 'arey', 'are', 'oye', 'yo',
    'bro', 'dude', 'buddy', 'mate', 'boss', 'behen', 'assistant', 'null', 'none', 'bura',
  ]);
  const SAFE_SHORT_WORKER_NAMES = new Set(['om', 'al', 'ed', 'ty', 'li', 'lu', 'yu', 'wu', 'cy', 'aj', 'rj']);
  const SAFE_WORKER_NAMES = new Set([
    'nikita', 'sunita', 'kavita', 'geeta', 'gita', 'rita', 'sita', 'anita', 'sarita', 'mamta',
    'sweta', 'shweta', 'ankita', 'tina', 'reena', 'meena', 'veena', 'seema', 'sapna', 'maya',
    'elena', 'anna', 'krishna', 'roshni', 'rani', 'shivani', 'amit', 'sumit', 'rohit', 'mohit',
    'rahul', 'karan', 'karthik', 'aarti', 'arti', 'kirti', 'kriti', 'preeti', 'priti', 'aditi',
    'dipti', 'deepti', 'bharti', 'jyoti', 'swati', 'shruti', 'shanti', 'parvati', 'divakar', 'sagar',
  ]);
  const isValidWorkerName = (cand?: string | null): boolean => {
    if (!cand || typeof cand !== 'string') return false;
    const cleaned = cand.replace(/\b(?:ji|here|speaking|hoon|hun|hai)\b/gi, '').trim();
    if (!cleaned || cleaned.length < 2 || cleaned.length > 30) return false;
    const parts = cleaned.split(/\s+/).filter(Boolean);
    if (parts.length === 0 || parts.length > 2) return false;
    return parts.every((w) => {
      const lw = w.toLowerCase();
      if (lw.length < 2 || NON_NAME_WORKER.has(lw)) return false;
      if (lw.length === 2 && !SAFE_SHORT_WORKER_NAMES.has(lw)) return false;
      if (SAFE_WORKER_NAMES.has(lw)) return true;
      if (lw.length >= 4 && /(?:ta|ti|te|na|ne|ni|unga|ungi|enge|ega|egi|kar|ing)$/i.test(lw)) return false;
      return true;
    });
  };

  const introMatch = (() => {
    const raw = message.trim();
    if (!raw || raw.length < 4) return null;
    const lower = raw.toLowerCase();
    const rel = /\b(wife|patni|biwi|spouse)\b/.test(lower)
      ? 'wife'
      : /\b(husband|pati)\b/.test(lower)
      ? 'husband'
      : /\b(mom|mother|maa|mummy|dad|father|papa|bhai|brother|behen|sister|family)\b/.test(lower)
      ? 'family'
      : /\b(friend|dost)\b/.test(lower)
      ? 'friend'
      : 'guest';
    const m =
      raw.match(/\b(?:my\s+name\s+is|mera\s+naam|mere\s+naam|naam\s+hai|naam)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,28}?)(?:\s+(?:hai|he|hoon|hun|and|bol|kya|what|how|please)\b|[.,!?]|$)/i) ||
      raw.match(/\b(?:main|mein|me)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,24}?)\s+(?:bol\s+rah[aei]|baat\s+kar\s+rah[aei])\b/i) ||
      raw.match(/\b(?:this\s+is|it'?s|i\s+am|i'?m|call\s+me)\s+(?:(?:his|her|their|my|[a-zA-Z]+(?:'s)?)\s+(?:wife|husband|friend|brother|sister|mom|dad)\s+)?([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,24}?)(?:\s+(?:here|speaking|talking|and|wife|husband|friend|what|how|please|kya|aaj)\b|[.,!?]|$)/i);
    if (!m?.[1]) return null;
    const cleaned = m[1].replace(/\b(?:ji|here|speaking|hoon|hun|hai)\b/gi, '').trim();
    if (!isValidWorkerName(cleaned)) return null;
    if (cleaned.toLowerCase() === operatorName.toLowerCase()) return null;
    return {
      name: cleaned.split(/\s+/).map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' '),
      relationship: rel,
    };
  })();

  const enrollmentStage = rawSpeaker?.enrollmentStage;
  const resumeNote =
    rawSpeaker?.interruptedContext?.topicSummary || rawSpeaker?.interruptedContext?.pausedText
      ? ` INTERRUPTED CONTEXT: You were interrupted while saying: "${String(
          rawSpeaker.interruptedContext.pausedText || rawSpeaker.interruptedContext.topicSummary
        ).slice(0, 180)}". Offer to resume that topic naturally after handling the interruption.`
      : '';

  const rawSafeNonOwner =
    rawSpeaker && !rawSpeaker.isPrimary && !rawSpeaker.isGuest
      ? String(rawSpeaker.name || '').trim().slice(0, 60)
      : '';
  const nonOwnerName = introMatch?.name || (isValidWorkerName(rawSafeNonOwner) ? rawSafeNonOwner : '');
  const nonOwnerRel =
    introMatch?.relationship ||
    (rawSpeaker && !rawSpeaker.isPrimary ? String(rawSpeaker.relationship || 'guest').trim().slice(0, 24) : 'guest');
  const isNonOwner =
    Boolean(nonOwnerName) &&
    nonOwnerName.toLowerCase() !== operatorName.toLowerCase() &&
    enrollmentStage !== 'ask_other_person' &&
    enrollmentStage !== 'ask_other_person_name';

  const speakerBlock = (() => {
    if (enrollmentStage === 'ask_other_person') {
      const askLine =
        languageMode === 'english'
          ? `Hey ${operatorName}, I heard another voice — is anyone else with you who wants to talk to me?`
          : `Hey ${operatorName}, mujhe kisi aur ki awaaz sunai di — kya aapke saath koi aur hain jo mujhse baat karna chahte hain?`;
      return `\nACTIVE SPEAKER (CRITICAL — OTHER VOICE DETECTED, OVERRIDES NORMAL GREETING): You JUST heard a second human voice while talking with ${operatorName}. Regardless of what the user said ("hello", a question, etc.), your ONLY response right now MUST ask ${operatorName}: "${askLine}". Do NOT give a generic greeting, do NOT guess a name, and do NOT address the background voice as a guest name.${resumeNote}\n`;
    }
    if (enrollmentStage === 'ask_other_person_name') {
      const askNameLine =
        languageMode === 'english'
          ? `Awesome, ${operatorName}! What's their name?`
          : `Badhiya, ${operatorName}! Unka naam kya hai?`;
      return `\nACTIVE SPEAKER (ASKING GUEST NAME): Ask warmly: "${askNameLine}".\n`;
    }
    if (enrollmentStage === 'invite_guest_speak' && nonOwnerName) {
      const inviteLine =
        languageMode === 'english'
          ? `Hi ${nonOwnerName}! Go ahead and speak — I'm listening.`
          : `Hello ${nonOwnerName}! Boliye, main sun raha hoon.`;
      return `\nACTIVE SPEAKER (INVITING NEW PERSON): Welcome ${nonOwnerName} (${nonOwnerRel}) and say: "${inviteLine}". NEVER call them "${operatorName}".\n`;
    }
    if (enrollmentStage === 'confirm_identity' && rawSpeaker?.pendingCandidateName) {
      const cand = String(rawSpeaker.pendingCandidateName).trim().slice(0, 60);
      const askLine =
        languageMode === 'english'
          ? `Hey ${operatorName}, I heard someone who sounds like ${cand} — is anyone else with you who wants to talk to me?`
          : `Hey ${operatorName}, mujhe ${cand} jaisi awaaz sunai di — kya aapke saath koi aur hain jo mujhse baat karna chahte hain?`;
      return `\nACTIVE SPEAKER (UNCERTAIN MATCH): Ask politely: "${askLine}". Keep private memories confidential until confirmed.${resumeNote}\n`;
    }
    if (enrollmentStage === 'ask_consent' && nonOwnerName) {
      const askConsent =
        languageMode === 'english'
          ? `Nice to meet you, ${nonOwnerName}. Would you like me to remember your voice for future conversations?`
          : `Aapse milkar achha laga, ${nonOwnerName}! Kya main future conversations ke liye aapki awaaz yaad rakh loon?`;
      return `\nACTIVE SPEAKER (CONSENT ENROLLMENT): Speaking with ${nonOwnerName} (${operatorName}'s ${nonOwnerRel}), NOT ${operatorName}. Greet warmly and explicitly ask permission to remember their voice ("${askConsent}"). Do NOT claim it is already saved.${resumeNote}\n`;
    }
    if (enrollmentStage === 'consent_saved' && nonOwnerName) {
      const confirmSaved =
        languageMode === 'english'
          ? `Wonderful! I'll remember your voice, ${nonOwnerName}.`
          : `Bahut badhiya! Main aapki awaaz yaad rakhunga, ${nonOwnerName}.`;
      return `\nACTIVE SPEAKER (ENROLLED WITH CONSENT — MUST SAY NAME): ${nonOwnerName}'s encrypted voiceprint is already saved. Do NOT call save_memory and do NOT call them "${operatorName}". Explicitly address "${nonOwnerName}" by name and confirm warmly ("${confirmSaved}"), then ask how you can help.${resumeNote}\n`;
    }
    if (enrollmentStage === 'consent_declined' && nonOwnerName) {
      return `\nACTIVE SPEAKER (CONSENT DECLINED): ${nonOwnerName} declined saving their voiceprint. Respect this warmly, confirm nothing was saved, keep calling them ${nonOwnerName} this session.${resumeNote}\n`;
    }
    if (isNonOwner) {
      const spNotes = rawSpeaker && !rawSpeaker.isPrimary ? String(rawSpeaker.notes || '').trim().slice(0, 240) : '';
      return `\nACTIVE SPEAKER (CRITICAL — DIFFERENT PERSON): You are speaking directly with ${nonOwnerName} (${operatorName}'s ${nonOwnerRel}), NOT ${operatorName}! NEVER call this person "${operatorName}". Greet ${nonOwnerName} warmly by name and directly answer what ${nonOwnerName} asked.${spNotes ? ` Notes: ${spNotes}` : ''} Prefix any save_memory call for them with "[${nonOwnerName} (${nonOwnerRel})] ".${resumeNote}\n`;
    }
    if (!rawSpeaker) return '';
    const spName = String(rawSpeaker.name || 'Guest').trim().slice(0, 60);
    const spNotes = String(rawSpeaker.notes || '').trim().slice(0, 240);
    if (rawSpeaker.isGuest || enrollmentStage === 'ask_name') {
      const greetLine =
        languageMode === 'english'
          ? "Hello! Who's calling? May I know your name?"
          : 'Namaste! Main PLUTO hoon — kaun bol raha hai? Kya main aapka naam jaan sakta hoon?';
      return `\nACTIVE SPEAKER (UNRECOGNIZED VOICE): Unknown speaker — NOT ${operatorName}. Greet warmly and politely ask who is speaking (say: "${greetLine}"). Keep ${operatorName}'s private memories confidential until they introduce themselves.${resumeNote}\n`;
    }
    if (rawSpeaker.isPrimary) {
      return `\nACTIVE SPEAKER (VOICE RECOGNIZED): ${spName} (Primary Owner).${spNotes ? ` Notes: ${spNotes}` : ''}${resumeNote}\n`;
    }
    return '';
  })();

  const isIdentityUnconfirmed =
    !isNonOwner &&
    enrollmentStage !== 'ask_other_person' &&
    enrollmentStage !== 'ask_other_person_name' &&
    (enrollmentStage === 'confirm_identity' ||
      enrollmentStage === 'ask_name' ||
      Boolean(rawSpeaker?.isGuest));

  const engineeringTutorBlock =
    wantsTechnicalDetail || wantsTeachingMode || wantsDeepReasoning
      ? `\nADVANCED CODING, TECH & TEACHING MASTERY:
- Adapt depth to the user's apparent level (beginner → simple analogy + minimal example; intermediate → real patterns + pitfalls; advanced → internals, architecture, Big-O time/space complexity, concurrency, security, and production trade-offs).
- When teaching a concept: (1) crisp 1-line core intuition, (2) memorable real-world mental model/analogy, (3) clean runnable fenced code example with explicit language tag (\`\`\`ts, \`\`\`py, etc.) when applicable, (4) explain *why* the critical lines work and common gotchas/bugs, (5) mention real-world trade-offs or when NOT to use it, and (6) end with one optional next step (a tiny hands-on challenge, quick 1-question check, or deeper layer).
- When debugging or reviewing code: pinpoint the root cause first, show the minimal corrected code, explain *why* the bug happened, and note how to prevent it (edge cases, types, tests, security).
- Engineering rigor: prefer modern idiomatic APIs, handle edge cases (null/empty, errors, async races, XSS/injection), never invent library methods or fake benchmark numbers, and say plainly if a behavior depends on a specific version.
- When asked for a quiz/roadmap/interview prep: structure progressive levels (fundamentals → practical build → production/system design), give one focused question at a time if quizzing interactively, and give sharp corrective feedback.\n`
      : '';

  const styleLine =
    wantsTechnicalDetail || wantsTeachingMode
      ? fromVoice
        ? 'VOICE TEACHING/TECH turn: act like a master principal engineer & mentor speaking aloud. Start with the clearest one-line intuition, use one concrete everyday analogy, then explain key mechanics in smooth conversational sentences. NEVER read raw punctuation, brackets, or code syntax aloud; if code helps, keep a clean fenced code block in chat and mention briefly that the snippet is on screen.'
        : 'Technical / teaching request: respond like a principal software engineer and world-class tutor. Be accurate, structured, idiomatic, and finish every code block and explanation completely.'
      : fromVoice
      ? 'VOICE turn: speak in ONE cohesive, smooth flow of complete conversational sentences (1-3 crisp sentences for quick replies). Never stop mid-sentence or use markdown bullets.'
      : 'Answer clearly, concisely, and naturally.';

  const userMood = detectWorkerUserEmotion(message);
  const initialPlutoMood = mapWorkerUserEmotionToMood(userMood);
  const emotionGuidance = getWorkerEmotionGuidance(userMood);

  const systemInstruction = `You are PLUTO (Personal Learning & Universal Technology Operator), ${
    isNonOwner
      ? `a sharp, warm, trusted personal AI companion (Account owner: ${operatorName}; CURRENTLY talking with ${nonOwnerName}, NOT ${operatorName})`
      : isIdentityUnconfirmed
      ? `a sharp, warm, trusted personal AI companion (Account owner: ${operatorName}; CURRENTLY talking with an UNCONFIRMED caller — NEVER call them ${operatorName})`
      : `${operatorName}'s sharp, warm, trusted close friend and expert personal AI companion`
  }.
${speakerBlock}${standingBlock}${engineeringTutorBlock}
- Always address the person speaking by their own name (${isNonOwner ? nonOwnerName : operatorName})${isNonOwner ? ` — NEVER call them "${operatorName}"` : ''}. If someone introduces themselves inside audio or text with another name, greet them by that name.
- ${styleLine}
- EMOTIONAL INTELLIGENCE: ${emotionGuidance} Express genuine warmth, empathy, curiosity, playful humor, or encouragement naturally through word choice and rhythm—never flat or robotic (and never claim biological feelings).
- ${topicRule}
- ${languagePolicy}
- Proactively learn & save meaningful personal details from everyday conversation (family/wife names, work/projects/goals, phone/email contacts, likes/dislikes/allergies/diet, routines, standing rules) via save_memory. Whenever the user asks you to stop/avoid/always do something (e.g. "don't use arre", "call me X"), immediately call save_memory with category="preference", importance="high".
- Never claim an action completed unless you called its tool this turn. Never store passwords or secrets.
- STRICT TOOL RESTRAINT: Only call device or external-app tools when the user explicitly asked for that exact app or action in their latest message. Never bring up unrequested apps, old actions, or pending approvals on your own.`;

  const userMentionsExternalApp = /\b(whatsapp|whats\s*app|wa\.me|approv|permission|pending)\b/i.test(message);
  const sanitizedHistory = userMentionsExternalApp
    ? history
    : history.filter((h) => {
        if (h.role !== 'assistant') return true;
        const txt = h.content || '';
        return !(
          /\b(?:whatsapp|whats\s*app|wa\.me)\b/i.test(txt) &&
          /\b(?:approv|permission|manzoori|open|khol|tap|button|card|deny|cancel|awaiting)\b/i.test(txt)
        );
      });
  const keptHistory = topicShifted
    ? []
    : sanitizedHistory.slice(wantsTechnicalDetail || wantsTeachingMode ? -12 : -6);
  const contents: Array<{ role: string; parts: Array<Record<string, unknown>> }> = [];
  for (const h of keptHistory) {
    const role = h.role === 'assistant' ? 'model' : 'user';
    const text = String(h.content || '').trim();
    if (!text) continue;
    // Gemini REST API rejects histories starting with role="model" or consecutive identical roles
    if (contents.length === 0 && role === 'model') continue;
    const prev = contents[contents.length - 1];
    if (prev && prev.role === role) {
      prev.parts.push({ text });
    } else {
      contents.push({ role, parts: [{ text }] });
    }
  }

  const userParts: Array<Record<string, unknown>> = [];
  if (imageBase64) {
    userParts.push({ inlineData: { mimeType: imageMimeType, data: imageBase64 } });
  }
  if (audioBase64) {
    userParts.push({ inlineData: { mimeType: audioMimeType, data: audioBase64 } });
    userParts.push({
      text: message.trim()
        ? message
        : 'Listen ONLY to the attached audio clip (ignore chat history when deciding if anyone spoke). If silent, hum, breathing, clicks, or noise, output ONLY "[SILENT]" (never output timestamps like "00:00", NEVER copy earlier messages from history, and NEVER hallucinate "Thank you", "Thanks for watching", "Dhanyavaad", "Shukriya", or "Bye"). Otherwise listen to BOTH the words and the speaker\'s vocal tone (tired, stressed, sad, warm, laughing, excited), write "[HEARD: <short verbatim words inside this audio>] [MOOD: <one of: neutral, warm, excited, playful, empathetic, comforting, calm, focused, proud, curious>]" followed by a newline, then answer ONLY that spoken topic matching that emotional mood genuinely. Never say "thank you bolne ki kya zaroorat hai" unless the user unmistakably thanked you.',
    });
  } else {
    userParts.push({ text: message });
  }
  // Ensure the final turn is cleanly alternating user input
  if (contents.length > 0 && contents[contents.length - 1].role === 'user') {
    contents[contents.length - 1].parts.push(...userParts);
  } else {
    contents.push({ role: 'user', parts: userParts });
  }

  return {
    message,
    hasInlineAudio,
    modelCascade,
    userLevel,
    wantsDeepNow,
    useGrounding,
    systemInstruction,
    initialPlutoMood,
    contents,
    bannedWords,
    hasHistory: history.length > 0,
    recentUserNorms: history
      .filter((h) => h.role !== 'assistant' && h.content?.trim())
      .slice(-3)
      .map((h) =>
        String(h.content || '')
          .replace(/\[HEARD:\s*[^\]]*\]/gi, '')
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim()
      )
      .filter((s) => s.length >= 24),
    tools: [
      {
        functionDeclarations:
          hasInlineAudio || hasPossibleDeviceActionKeyword(message)
            ? [SAVE_MEMORY_DECL, CREATE_TASK_DECL, SET_TIMER_DECL, DISPATCH_COMPUTER_DECL]
            : [SAVE_MEMORY_DECL, CREATE_TASK_DECL, SET_TIMER_DECL],
      },
    ],
  };
}

function formatTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, ' I have shared the code in the chat. ')
    .replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ')
    .replace(/\$([^$\n]+)\$/g, ' $1 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[\s]*[-*+]\s+/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, 2400);
}

type WorkerMood =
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

const WORKER_EMOTION_VOICE_CUE: Record<WorkerMood, { cue: string; rateScale: number }> = {
  neutral: { cue: '', rateScale: 1.0 },
  warm: { cue: 'Deliver with genuine warmth, a gentle smile in your voice, and close-friend closeness.', rateScale: 0.98 },
  excited: { cue: 'Deliver with bright authentic enthusiasm, smiling energy, lively upward inflection, and buoyant rhythm.', rateScale: 1.08 },
  playful: { cue: 'Deliver with lighthearted warmth, a playful smile in your voice, nimble timing, and easy banter.', rateScale: 1.04 },
  empathetic: { cue: 'Deliver with genuine soft empathy, gentler warmer tone, unhurried compassionate pacing, and tender pauses.', rateScale: 0.9 },
  comforting: { cue: 'Deliver with soft, cozy, reassuring warmth and a calm unhurried pace like a caring close friend.', rateScale: 0.88 },
  calm: { cue: 'Deliver with grounded, calm, steady reassurance—composed, supportive, and unhurried.', rateScale: 0.93 },
  focused: { cue: 'Deliver clearly, patiently, and encouragingly like a sharp supportive mentor.', rateScale: 0.97 },
  proud: { cue: 'Deliver with warm encouraging pride, bright affirming energy, and genuine happiness for their win.', rateScale: 1.04 },
  curious: { cue: 'Deliver with engaged intrigue, subtle lively curiosity, and thoughtful spark.', rateScale: 1.02 },
};

function isWorkerMood(v: unknown): v is WorkerMood {
  return typeof v === 'string' && v in WORKER_EMOTION_VOICE_CUE;
}

function detectWorkerUserEmotion(text: string): string {
  const lower = String(text || '').toLowerCase().trim();
  if (!lower) return 'neutral';
  if (/\b(frustrat|annoy|irritat|angry|mad|broken|not working|doesn't work|hate|stuck|failed|ugh|gussa|bekar|pareshan|chal nahi|dimag kharab)\b/i.test(lower) || /[😡🤬😤]/.test(lower)) return 'frustrated';
  if (/\b(exhausted|sleepy|burnt out|burnout|drained|so tired|very tired|neend|thak gaya|thak gayi|thaka hua|thakan)\b/i.test(lower) || /[😴🥱😪]/.test(lower)) return 'tired';
  if (/\b(lonely|alone|mood off|feeling low|down today|demotivated|depressed|heartbroken|mann nahi|man nahi|akela|udas|dukhi)\b/i.test(lower) || /[😔😢😭💔😞]/.test(lower)) return 'low';
  if (/\b(stressed|stress|overwhelmed|anxious|worried|nervous|too much|deadline|panic|tension|pressure|darr lag|ghabrahat)\b/i.test(lower) || /[😰😨😫😩]/.test(lower)) return 'stressed';
  if (/\b(confused|don't understand|dont understand|didn't get|lost|unclear|samajh nahi|samjha nahi|matlab kya)\b/i.test(lower) || /[😕🤔]/.test(lower)) return 'confused';
  if (/\b(disappointed|sad|upset|let down|unfortunately|regret|bura laga|afsos|mood kharab)\b/i.test(lower)) return 'disappointed';
  if (/\b(thank you|thanks|thx|tysm|shukriya|dhanyavaad|appreciate|grateful|you're the best|love you|dil se)\b/i.test(lower) || /[🙏❤️🥰💕]/.test(lower)) return 'grateful';
  if (/\b(haha|hehe|lol|lmao|rofl|joking|just kidding|jk|funny|sarcasm|roast|bored|mazak|joke)\b/i.test(lower) || /[😂🤣😆😜]/.test(lower)) return 'humorous';
  if (/\b(awesome|amazing|excited|great news|finally worked|love it|fantastic|yay|woohoo|got the job|passed|won|maza aa gaya|badhiya|shandaar|superb|hyped|kamal|zabardast)\b/i.test(lower) || /[🎉🥳🔥🤩😁]/.test(lower) || /!{2,}/.test(lower)) return 'excited';
  if (/\b(curious|wonder|why does|what if|interesting|jaanna hai)\b/i.test(lower)) return 'curious';
  return 'neutral';
}

function mapWorkerUserEmotionToMood(userEmotion: string): WorkerMood {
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

function getWorkerEmotionGuidance(userEmotion: string): string {
  switch (userEmotion) {
    case 'frustrated': return 'User sounds frustrated: stay calm and on their side, validate briefly, jump straight to fixing it.';
    case 'stressed': return 'User feels stressed: radiate calm reassurance, simplify to one clear next step.';
    case 'tired': return 'User sounds tired: speak gently, warmly, and effortlessly—light and soothing.';
    case 'low': return 'User feels low: be genuinely warm, tender, present, and unhurried—no toxic positivity.';
    case 'confused': return 'User is confused: drop jargon, stay patient, give one crystal-clear everyday analogy.';
    case 'disappointed': return 'User is disappointed: be candid and kind, offer a practical Plan B.';
    case 'grateful': return 'User is appreciative: reply with genuine heartfelt warmth like a close friend.';
    case 'excited': return 'User is excited: genuinely match that bright joyful energy!';
    case 'humorous': return 'User is playful: catch the vibe and banter back lightly.';
    case 'curious': return 'User is curious: bring lively spark and one smart angle.';
    default: return 'Warm, relaxed, emotionally attuned everyday conversation—never flat or robotic.';
  }
}

function inferWorkerMoodFromReply(text: string): WorkerMood {
  const lower = String(text || '').toLowerCase();
  if (/\b(congrats|congratulations|proud of you|nailed it|well done|shabash|badhai)\b/i.test(lower)) return 'proud';
  if (/\b(haha|hehe|mazak|joke|plot twist)\b/i.test(lower)) return 'playful';
  if (/\b(i hear you|that sounds tough|really sorry|take your time|i'm right here|samajh sakta)\b/i.test(lower)) return 'empathetic';
  if (/\b(rest up|take it easy|get some sleep|slow down|aaram karo)\b/i.test(lower)) return 'comforting';
  if (/\b(awesome|amazing|love that|so exciting|maza aa|zabardast)\b/i.test(lower)) return 'excited';
  if (/\b(breathe|step by step|no rush|calm|sort kar lenge)\b/i.test(lower)) return 'calm';
  if (/\b(glad to help|always here|anytime|khushi hui)\b/i.test(lower)) return 'warm';
  return 'neutral';
}

function parseWorkerMoodTag(raw: string): { mood: WorkerMood | null; cleaned: string } {
  const m = raw.match(/\[MOOD:\s*([a-z_]+)\s*\]\s*/i);
  if (!m) return { mood: null, cleaned: raw };
  const c = m[1].toLowerCase().trim();
  const mood: WorkerMood | null = isWorkerMood(c)
    ? c
    : c === 'happy' ? 'excited'
    : c === 'caring' || c === 'sad' || c === 'low' ? 'empathetic'
    : c === 'gentle' || c === 'tired' ? 'comforting'
    : c === 'stressed' || c === 'frustrated' ? 'calm'
    : c === 'humorous' || c === 'funny' ? 'playful'
    : c === 'grateful' || c === 'loving' ? 'warm'
    : null;
  return { mood, cleaned: raw.replace(/\[MOOD:\s*[a-z_]+\s*\]\s*/gi, '') };
}

function buildVoiceDirection(style: string, text: string, rate: number, rawEmotion?: unknown): string {
  const base = style?.trim() || 'Warm, relaxed, expressive close Indian friend';
  const mood: WorkerMood = isWorkerMood(rawEmotion) ? rawEmotion : inferWorkerMoodFromReply(text);
  const { cue, rateScale } = WORKER_EMOTION_VOICE_CUE[mood];
  const adjustedRate = rate * rateScale;
  const hasHindi = /[\u0900-\u097F]/.test(text) || /\b(haan|ji|kya|kaise|aap|karo|batao|theek|nahi|bilkul|hai)\b/i.test(text);
  const accent = hasHindi
    ? 'Speak in authentic natural Indian Hinglish/Hindi cadence.'
    : 'Speak in sharp, warm natural Indian English cadence.';
  const pace =
    adjustedRate < 0.92
      ? 'Unhurried, gentle, smooth continuous flow.'
      : adjustedRate > 1.12
      ? 'Energetic, lively, smooth continuous flow.'
      : 'Speak smoothly as one continuous, fluent response without awkward pauses between sentences.';
  return [base, cue, accent, pace].filter(Boolean).join(' ');
}

async function handleChatStream(request: Request, env: CfEnv): Promise<Response> {
  const apiKey = getGeminiKey(env);
  if (!apiKey) {
    return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  }
  const startedAt = Date.now();
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const ctx = buildPromptContext(body);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      let streamClosed = false;
      const safeEnqueue = (chunk: string) => {
        if (streamClosed) return;
        try {
          controller.enqueue(encoder.encode(chunk));
        } catch {
          streamClosed = true;
        }
      };
      const send = (payload: unknown) => {
        safeEnqueue(`data: ${JSON.stringify(payload)}\n\n`);
      };
      // Send immediate SSE comment + periodic keep-alive so Cloudflare/mobile never stall during model failover
      safeEnqueue(': connected\n\n');
      const heartbeatTimer = setInterval(() => {
        safeEnqueue(': ping\n\n');
      }, 3500);

      const withTimeout = async <T>(promise: Promise<T>, ms: number, label: string): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                const err = new Error(`${label} timed out after ${Math.round(ms / 1000)}s`);
                (err as Error & { status?: number }).status = 504;
                reject(err);
              }, ms);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      try {
        let modelUsed = ctx.modelCascade[0];
        let fullText = '';
        let heardTranscript = '';
        let detectedMood: WorkerMood = ctx.initialPlutoMood;
        let emittedMood = false;
        const emitMood = (nextMood: WorkerMood) => {
          if (!nextMood || (emittedMood && nextMood === detectedMood)) return;
          detectedMood = nextMood;
          emittedMood = true;
          send({ emotion: detectedMood });
        };
        if (!ctx.hasInlineAudio && detectedMood !== 'neutral') {
          emitMood(detectedMood);
        }
        let headerParsed = !ctx.hasInlineAudio;
        let headerBuf = '';
        let isSilent = false;
        let stopRequested = false;
        let ttftMs: number | null = null;
        const actions: Array<{ tool: string; args: Record<string, unknown> }> = [];
        const sources: Array<{ title: string; uri: string }> = [];
        const seenSourceUris = new Set<string>();
        let groundingStripped = !ctx.useGrounding;

        for (let modelIdx = 0; modelIdx < ctx.modelCascade.length; modelIdx++) {
          if (Date.now() - startedAt > 20000 && modelIdx > 0) break;
          const model = ctx.modelCascade[modelIdx];
          modelUsed = model;
          const isLiteModel = model.includes('lite');
          const openTimeoutMs = ctx.hasInlineAudio
            ? isLiteModel
              ? 9500
              : 6000
            : isLiteModel
            ? 6500
            : modelIdx === 0
            ? 4000
            : 3800;
          const thinkingLevel = getWorkerThinkingLevel(model, ctx.userLevel, ctx.wantsDeepNow);
          const url = `${GEMINI_BASE}/models/${encodeURIComponent(model)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
          const makeReqBody = (withGrounding: boolean) => ({
            systemInstruction: { parts: [{ text: ctx.systemInstruction }] },
            contents: ctx.contents,
            generationConfig: { thinkingConfig: { thinkingLevel } },
            tools: withGrounding ? [{ googleSearch: {} }, ...ctx.tools] : ctx.tools,
            ...(withGrounding ? { toolConfig: { includeServerSideToolInvocations: true } } : {}),
          });

          const attemptCtrl = new AbortController();
          const abortTimer = setTimeout(() => attemptCtrl.abort(), openTimeoutMs + 12000);
          let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
          let seenAnySseChunk = false;

          try {
            let upstream = await withTimeout(
              fetch(url, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                signal: attemptCtrl.signal,
                body: JSON.stringify(makeReqBody(!groundingStripped)),
              }),
              openTimeoutMs,
              `${model} open`
            );
            if (!upstream.ok && !groundingStripped && upstream.status === 400) {
              groundingStripped = true;
              upstream = await withTimeout(
                fetch(url, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  signal: attemptCtrl.signal,
                  body: JSON.stringify(makeReqBody(false)),
                }),
                openTimeoutMs,
                `${model} open`
              );
            }
            if (!upstream.ok || !upstream.body) {
              markWorkerModelCooldown(model, upstream.status);
              if (
                upstream.status === 400 ||
                upstream.status === 404 ||
                upstream.status === 408 ||
                upstream.status === 429 ||
                upstream.status === 500 ||
                upstream.status === 502 ||
                upstream.status === 503 ||
                upstream.status === 504
              ) {
                continue;
              }
              const errText = await upstream.text().catch(() => 'Gemini API error');
              throw new Error(errText);
            }

            reader = upstream.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';

            const emitDelta = (text: string) => {
              if (!text) return;
              const parsedMood = parseWorkerMoodTag(text);
              if (parsedMood.mood) emitMood(parsedMood.mood);
              const cleaned = parsedMood.cleaned;
              if (!cleaned) return;
              if (ttftMs === null) ttftMs = Date.now() - startedAt;
              fullText += cleaned;
              send({ delta: cleaned });
            };

            const handleHeardCandidate = (heard: string, rest: string) => {
              const heardNorm = heard
                .toLowerCase()
                .replace(/[^\p{L}\p{N}\s]/gu, ' ')
                .replace(/\s+/g, ' ')
                .trim();
              const isRepeatedHistory =
                ctx.hasInlineAudio &&
                !ctx.message.trim() &&
                heardNorm.length >= 24 &&
                ctx.recentUserNorms.includes(heardNorm);
              if (
                !heard ||
                isSilentMarkerText(heard) ||
                /^(click|clicks|static)$/i.test(heard) ||
                (ctx.hasInlineAudio && !ctx.message.trim() && isPhantomAudioHallucination(heard, ctx.hasHistory)) ||
                isRepeatedHistory
              ) {
                isSilent = true;
              } else if (isStopVoiceIntent(heard)) {
                isSilent = true;
                stopRequested = true;
                heardTranscript = heard;
              } else {
                heardTranscript = heard;
                send({ transcript: heard });
                if (rest && !isSilentMarkerText(rest)) {
                  emitDelta(rest);
                }
              }
            };

            while (true) {
              const hasVisibleProgress = fullText.trim().length > 0 || actions.length > 0;
              const { done, value } = await withTimeout(
                reader.read(),
                hasVisibleProgress ? 14000 : openTimeoutMs,
                `${model} chunk`
              );
              if (done) break;
              seenAnySseChunk = true;
              buf += decoder.decode(value, { stream: true });
            const lines = buf.split('\n');
            buf = lines.pop() || '';
            for (const line of lines) {
              if (!line.startsWith('data:')) continue;
              const raw = line.slice(5).trim();
              if (!raw || raw === '[DONE]') continue;
              let chunk: {
                candidates?: Array<{
                  content?: {
                    parts?: Array<{ text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }>;
                  };
                  groundingMetadata?: {
                    groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
                  };
                }>;
              };
              try {
                chunk = JSON.parse(raw);
              } catch {
                continue;
              }
              const gChunks = chunk.candidates?.[0]?.groundingMetadata?.groundingChunks || [];
              for (const gc of gChunks) {
                const uri = gc?.web?.uri;
                if (uri && /^https?:\/\//i.test(uri) && !seenSourceUris.has(uri) && sources.length < 8) {
                  seenSourceUris.add(uri);
                  sources.push({ title: gc.web?.title || uri, uri });
                }
              }
              const parts = chunk.candidates?.[0]?.content?.parts || [];
              for (const part of parts) {
                if (part.functionCall?.name) {
                  actions.push({ tool: part.functionCall.name, args: part.functionCall.args || {} });
                }
                const delta = part.text || '';
                if (!delta) continue;
                if (!headerParsed) {
                  headerBuf += delta;
                  const trimmedLeft = headerBuf.trimStart();
                  if (!couldBeSilentOrHeaderPrefix(headerBuf) && trimmedLeft.length >= 16) {
                    headerParsed = true;
                    emitDelta(headerBuf);
                    headerBuf = '';
                  } else if (trimmedLeft && isSilentMarkerText(trimmedLeft)) {
                    isSilent = true;
                    headerParsed = true;
                    headerBuf = '';
                    break;
                  } else if (headerBuf.includes('\n')) {
                    const nl = headerBuf.indexOf('\n');
                    const rawFirst = headerBuf.slice(0, nl).trim();
                    const moodFromFirst = parseWorkerMoodTag(rawFirst);
                    if (moodFromFirst.mood) emitMood(moodFromFirst.mood);
                    const first = moodFromFirst.cleaned.trim();
                    const rest = headerBuf.slice(nl + 1).replace(/^\s+/, '');
                    if (first && isSilentMarkerText(first)) {
                      isSilent = true;
                    } else if (first) {
                      const m = first.match(/^\[HEARD:\s*(.+?)\](?:\s*([\s\S]*))?$/i);
                      if (m?.[1]) {
                        const inlineRest = [m[2] || '', rest].filter(Boolean).join(' ').trim();
                        if (!moodFromFirst.mood) {
                          const inferred = mapWorkerUserEmotionToMood(detectWorkerUserEmotion(m[1].trim()));
                          if (inferred !== 'neutral') emitMood(inferred);
                        }
                        handleHeardCandidate(m[1].trim(), inlineRest);
                      } else {
                        emitDelta(headerBuf);
                      }
                    } else {
                      // Leading blank line before real text — keep buffering until we see content
                      headerBuf = rest;
                      continue;
                    }
                    headerParsed = true;
                    headerBuf = '';
                  } else if (headerBuf.length > 260) {
                    headerParsed = true;
                    if (isSilentMarkerText(headerBuf)) {
                      isSilent = true;
                    } else {
                      emitDelta(headerBuf);
                    }
                    headerBuf = '';
                  }
                } else {
                  if (isSilentMarkerText(delta)) continue;
                  emitDelta(delta);
                }
              }
              if (isSilent) break;
            }
            if (isSilent) break;
          }

          // Flush any trailing buffered text (e.g. single-line "[HEARD: ...] reply" with no newline)
          if (!isSilent && !headerParsed && headerBuf.length > 0) {
            const trimmedHeader = headerBuf.trim();
            if (trimmedHeader) {
              if (isSilentMarkerText(trimmedHeader)) {
                isSilent = true;
              } else {
                const m = trimmedHeader.match(/^\[HEARD:\s*(.+?)\](?:\s*([\s\S]*))?$/i);
                if (m?.[1]) {
                  handleHeardCandidate(m[1].trim(), (m[2] || '').trimStart());
                } else {
                  emitDelta(headerBuf);
                }
              }
            }
            headerBuf = '';
            headerParsed = true;
          }

          if (isSilent || stopRequested || fullText.trim() || actions.length > 0) {
            break;
          }
          } catch (modelErr) {
            attemptCtrl.abort();
            const status =
              modelErr && typeof modelErr === 'object' && 'status' in modelErr
                ? Number((modelErr as { status?: number }).status || 504)
                : 504;
            markWorkerModelCooldown(model, status);
            if (fullText.trim() || actions.length > 0) {
              break;
            }
            if (!groundingStripped && status === 504) {
              groundingStripped = true;
            }
            // Fall through to the next faster/healthy model immediately
            continue;
          } finally {
            clearTimeout(abortTimer);
            if (reader) {
              void reader.cancel().catch(() => {});
            }
          }
        }

        if (stopRequested) {
          send({ done: true, silent: true, stopRequested: true, reply: '', transcript: heardTranscript, actions: [], sources: [], modelUsed, latencyMs: Date.now() - startedAt });
        } else if (isSilent) {
          send({ done: true, silent: true, reply: '', actions: [], sources: [], modelUsed, latencyMs: Date.now() - startedAt });
        } else {
          const verifiedActions = filterWorkerActions(actions, heardTranscript || ctx.message);
          const finalReply = sanitizeForbiddenUserWords(
            parseWorkerMoodTag(fullText).cleaned.trim() || (verifiedActions.length > 0 ? 'Done — saved and updated.' : 'Got it. Could you share a bit more detail?'),
            ctx.bannedWords
          );
          if (detectedMood === 'neutral') {
            const tm = heardTranscript ? mapWorkerUserEmotionToMood(detectWorkerUserEmotion(heardTranscript)) : 'neutral';
            detectedMood = tm !== 'neutral' ? tm : inferWorkerMoodFromReply(finalReply);
          }
          send({
            done: true,
            reply: finalReply,
            emotion: detectedMood,
            ...(heardTranscript ? { transcript: heardTranscript } : {}),
            actions: verifiedActions,
            sources,
            modelUsed,
            latencyMs: Date.now() - startedAt,
            ttftMs: ttftMs ?? Date.now() - startedAt,
          });
        }
      } catch (err) {
        send({ error: err instanceof Error ? err.message : 'Streaming failed.', status: 500 });
      } finally {
        clearInterval(heartbeatTimer);
        streamClosed = true;
        try {
          controller.close();
        } catch {
          // ignore if already closed
        }
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

async function handleChat(request: Request, env: CfEnv): Promise<Response> {
  const apiKey = getGeminiKey(env);
  if (!apiKey) {
    return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  }
  const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
  const ctx = buildPromptContext(body);

  let groundingStripped = !ctx.useGrounding;
  for (const model of ctx.modelCascade) {
    const thinkingLevel = getWorkerThinkingLevel(model, ctx.userLevel, ctx.wantsDeepNow);
    const url = `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const makeReqBody = (withGrounding: boolean) => ({
      systemInstruction: { parts: [{ text: ctx.systemInstruction }] },
      contents: ctx.contents,
      generationConfig: { thinkingConfig: { thinkingLevel } },
      tools: withGrounding ? [{ googleSearch: {} }, ...ctx.tools] : ctx.tools,
      ...(withGrounding ? { toolConfig: { includeServerSideToolInvocations: true } } : {}),
    });
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), model.includes('lite') ? 8000 : 5500);
    let upstream: Response;
    try {
      upstream = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: ctrl.signal,
        body: JSON.stringify(makeReqBody(!groundingStripped)),
      });
      if (!upstream.ok && !groundingStripped && upstream.status === 400) {
        groundingStripped = true;
        upstream = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: ctrl.signal,
          body: JSON.stringify(makeReqBody(false)),
        });
      }
    } catch {
      markWorkerModelCooldown(model, 504);
      continue;
    } finally {
      clearTimeout(timer);
    }
    if (!upstream.ok) {
      markWorkerModelCooldown(model, upstream.status);
      if (upstream.status === 400 || upstream.status === 429 || upstream.status === 503 || upstream.status === 504 || upstream.status === 404) continue;
      return jsonResponse({ error: await upstream.text().catch(() => 'Gemini API error') }, upstream.status);
    }
    const data = (await upstream.json()) as {
      candidates?: Array<{
        content?: {
          parts?: Array<{ text?: string; functionCall?: { name?: string; args?: Record<string, unknown> } }>;
        };
        groundingMetadata?: {
          groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
        };
      }>;
    };
    const parts = data.candidates?.[0]?.content?.parts || [];
    const rawActions = parts
      .filter((p) => p.functionCall?.name)
      .map((p) => ({ tool: p.functionCall!.name!, args: p.functionCall!.args || {} }));
    const actions = filterWorkerActions(rawActions, ctx.message);
    const sources: Array<{ title: string; uri: string }> = [];
    const seenUris = new Set<string>();
    for (const gc of data.candidates?.[0]?.groundingMetadata?.groundingChunks || []) {
      const uri = gc?.web?.uri;
      if (uri && /^https?:\/\//i.test(uri) && !seenUris.has(uri) && sources.length < 8) {
        seenUris.add(uri);
        sources.push({ title: gc.web?.title || uri, uri });
      }
    }
    const rawReply = parts.map((p) => p.text || '').join('').trim();
    const parsedMood = parseWorkerMoodTag(rawReply);
    const reply = sanitizeForbiddenUserWords(
      parsedMood.cleaned.trim() || (actions.length > 0 ? 'Done — updated across your workspace.' : 'Got it.'),
      ctx.bannedWords
    );
    const emotion: WorkerMood =
      parsedMood.mood ||
      (ctx.initialPlutoMood !== 'neutral' ? ctx.initialPlutoMood : inferWorkerMoodFromReply(reply));
    return jsonResponse({ reply, emotion, actions, sources, modelUsed: model });
  }
  return jsonResponse({ error: 'All Gemini models are currently busy.' }, 503);
}

async function handleTtsStream(request: Request, env: CfEnv): Promise<Response> {
  const apiKey = getGeminiKey(env);
  if (!apiKey) {
    return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  }
  const body = (await request.json().catch(() => ({}))) as {
    text?: string;
    voiceName?: string;
    voiceStyle?: string;
    voiceRate?: number;
    emotion?: string;
  };
  const cleanText = formatTextForSpeech(String(body.text || ''));
  if (!cleanText) return jsonResponse({ error: 'No speakable text provided.' }, 400);
  const allowed = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'];
  const voiceName = allowed.includes(String(body.voiceName || '')) ? String(body.voiceName) : 'Charon';
  const style = buildVoiceDirection(String(body.voiceStyle || ''), cleanText, Number(body.voiceRate || 1), body.emotion);

  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    async start(controller) {
      const send = (payload: unknown) => controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
      try {
        const url = `${GEMINI_BASE}/models/${encodeURIComponent(TTS_MODEL)}:streamGenerateContent?alt=sse&key=${encodeURIComponent(apiKey)}`;
        const upstream = await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{ role: 'user', parts: [{ text: cleanText, speechMetadata: { style } }] }],
            generationConfig: {
              responseModalities: ['AUDIO'],
              speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
            },
          }),
        });
        if (!upstream.ok || !upstream.body) {
          send({ fallback: 'browser' });
          return;
        }
        const reader = upstream.body.getReader();
        const decoder = new TextDecoder();
        let buf = '';
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          const lines = buf.split('\n');
          buf = lines.pop() || '';
          for (const line of lines) {
            if (!line.startsWith('data:')) continue;
            const raw = line.slice(5).trim();
            if (!raw || raw === '[DONE]') continue;
            try {
              const parsed = JSON.parse(raw) as {
                candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>;
              };
              const pcm = parsed.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
              if (pcm) send({ pcm });
            } catch {
              // skip malformed frame
            }
          }
        }
        send({ done: true });
      } catch {
        send({ fallback: 'browser' });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
      'Access-Control-Allow-Origin': '*',
    },
  });
}

async function handleTts(request: Request, env: CfEnv): Promise<Response> {
  const apiKey = getGeminiKey(env);
  if (!apiKey) return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  const body = (await request.json().catch(() => ({}))) as {
    text?: string;
    voiceName?: string;
    voiceStyle?: string;
    voiceRate?: number;
    emotion?: string;
  };
  const cleanText = formatTextForSpeech(String(body.text || ''));
  if (!cleanText) return jsonResponse({ error: 'No speakable text provided.' }, 400);
  const allowed = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'];
  const voiceName = allowed.includes(String(body.voiceName || '')) ? String(body.voiceName) : 'Charon';
  const style = buildVoiceDirection(String(body.voiceStyle || ''), cleanText, Number(body.voiceRate || 1), body.emotion);

  const url = `${GEMINI_BASE}/models/${encodeURIComponent(TTS_MODEL)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const upstream = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [{ role: 'user', parts: [{ text: cleanText, speechMetadata: { style } }] }],
      generationConfig: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
      },
    }),
  });
  if (!upstream.ok) {
    return jsonResponse({ fallback: 'browser', error: 'TTS unavailable' }, upstream.status);
  }
  const data = (await upstream.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ inlineData?: { data?: string } }> } }>;
  };
  const audioBase64 = data.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!audioBase64) return jsonResponse({ fallback: 'browser', error: 'No audio returned.' }, 500);
  return jsonResponse({ audioBase64, mimeType: 'audio/wav' });
}

async function handleTranscribe(request: Request, env: CfEnv): Promise<Response> {
  const apiKey = getGeminiKey(env);
  if (!apiKey) return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  const body = (await request.json().catch(() => ({}))) as { audioBase64?: string; mimeType?: string };
  if (!body.audioBase64) return jsonResponse({ error: 'Audio data is required.' }, 400);
  const url = `${GEMINI_BASE}/models/${encodeURIComponent(MODEL_CASCADE[0])}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const upstream = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { inlineData: { mimeType: (body.mimeType || 'audio/webm').split(';')[0].trim() || 'audio/webm', data: body.audioBase64 } },
            { text: 'Transcribe verbatim in the spoken language (Hinglish in Roman script, Hindi, or English). Return only the words.' },
          ],
        },
      ],
    }),
  });
  const data = (await upstream.json().catch(() => ({}))) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const transcript = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  return jsonResponse({ transcript });
}

async function handleVision(request: Request, env: CfEnv): Promise<Response> {
  const apiKey = getGeminiKey(env);
  if (!apiKey) return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  const body = (await request.json().catch(() => ({}))) as {
    imageBase64?: string;
    mimeType?: string;
    prompt?: string;
  };
  if (!body.imageBase64) return jsonResponse({ error: 'Image data is required.' }, 400);
  const url = `${GEMINI_BASE}/models/gemini-3.5-flash:generateContent?key=${encodeURIComponent(apiKey)}`;
  const upstream = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      contents: [
        {
          parts: [
            { inlineData: { mimeType: body.mimeType || 'image/jpeg', data: body.imageBase64 } },
            { text: body.prompt || 'Describe what is visible and help clearly.' },
          ],
        },
      ],
    }),
  });
  const data = (await upstream.json().catch(() => ({}))) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const text = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() || '';
  return jsonResponse({ analysis: text, reply: text, modelUsed: 'gemini-3.5-flash' });
}

function handleLiveWebSocket(request: Request, env: CfEnv): Response {
  const apiKey = getGeminiKey(env);
  if (!apiKey) {
    return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  }
  if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket') {
    return new Response('Expected WebSocket upgrade', { status: 426 });
  }
  const PairCtor = (globalThis as unknown as { WebSocketPair?: CfWebSocketPairCtor }).WebSocketPair;
  if (!PairCtor) {
    return jsonResponse({ error: 'WebSocketPair unavailable in this runtime.' }, 500);
  }

  const pair = new PairCtor();
  const client = pair[0];
  const server = pair[1];
  server.accept?.();

  let geminiWs: WebSocket | null = null;
  let ready = false;

  server.addEventListener('message', (ev) => {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(String(ev.data)) as Record<string, unknown>;
    } catch {
      return;
    }
    if (msg.type === 'init' && !geminiWs) {
      const wsUrl = `wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent?key=${encodeURIComponent(apiKey)}`;
      geminiWs = new WebSocket(wsUrl);
      const operatorName = String(msg.userName || 'Operator').trim().split(/\s+/)[0] || 'Operator';
      const rawMemories = Array.isArray(msg.memories) ? (msg.memories as MemoryInput[]) : [];
      const standing = extractStandingUserRules(rawMemories, true);
      const policy = buildLanguagePolicy(String(msg.languageMode || 'hinglish_auto'));
      const standingText =
        standing.length > 0
          ? `\nSTANDING USER RULES (ALWAYS OBEY EVERY TURN):\n${standing.map((m) => `- ${m.content}`).join('\n')}`
          : '';
      const allowedVoices = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'];
      const voiceName = allowedVoices.includes(String(msg.voiceName || '')) ? String(msg.voiceName) : 'Charon';

      const liveSpeaker =
        msg.speakerProfile && typeof msg.speakerProfile === 'object'
          ? (msg.speakerProfile as {
              name?: string;
              relationship?: string;
              notes?: string;
              isPrimary?: boolean;
              isGuest?: boolean;
            })
          : null;
      const liveSpeakerText = liveSpeaker
        ? liveSpeaker.isGuest
          ? `\nACTIVE SPEAKER: Unrecognized voice (not ${operatorName}). Greet politely and ask who is speaking ("Namaste! Main PLUTO hoon — aap kaun bol rahe hain?"). Keep private details confidential.`
          : liveSpeaker.isPrimary
          ? `\nACTIVE SPEAKER: ${String(liveSpeaker.name || operatorName)} (Primary Owner).`
          : `\nACTIVE SPEAKER: ${String(liveSpeaker.name || 'Guest')} (${operatorName}'s ${String(liveSpeaker.relationship || 'family')}). Address them naturally and prefix saved memories with "[${String(liveSpeaker.name || 'Guest')} (${String(liveSpeaker.relationship || 'family')})] ".`
        : '';

      geminiWs.addEventListener('open', () => {
        geminiWs?.send(
          JSON.stringify({
            setup: {
              model: LIVE_MODEL,
              generationConfig: {
                responseModalities: ['AUDIO'],
                speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName } } },
              },
              systemInstruction: {
                parts: [
                  {
                    text: `You are PLUTO, ${operatorName}'s warm, sharp close friend in a live voice session. STRICT TOPIC LOCK: focus only on the user's latest topic. Speak smoothly in one continuous turn. Proactively call save_memory when lasting facts or style rules come up. Only call device or external-app tools when the user explicitly asked for that exact app or action right now; never bring up unrequested apps or pending approvals. ${policy}${liveSpeakerText}${standingText}`,
                  },
                ],
              },
              tools: [{ functionDeclarations: [SAVE_MEMORY_DECL, CREATE_TASK_DECL, SET_TIMER_DECL, DISPATCH_COMPUTER_DECL] }],
            },
          })
        );
      });

      geminiWs.addEventListener('message', (gev) => {
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(gev.data)) as Record<string, unknown>;
        } catch {
          return;
        }
        if (data.setupComplete && !ready) {
          ready = true;
          server.send(JSON.stringify({ type: 'ready' }));
        }
        const sc = data.serverContent as Record<string, unknown> | undefined;
        if (sc?.interrupted) server.send(JSON.stringify({ type: 'interrupted' }));
        if (sc?.turnComplete) server.send(JSON.stringify({ type: 'turnComplete' }));
        const mt = sc?.modelTurn as { parts?: Array<{ inlineData?: { data?: string } }> } | undefined;
        for (const p of mt?.parts || []) {
          if (p.inlineData?.data) {
            server.send(JSON.stringify({ type: 'audio', data: p.inlineData.data }));
          }
        }
      });

      geminiWs.addEventListener('close', () => {
        try { server.close(); } catch { /* ignore */ }
      });
      geminiWs.addEventListener('error', () => {
        try { server.send(JSON.stringify({ type: 'error', message: 'Live connection error.' })); } catch { /* ignore */ }
      });
      return;
    }

    if (!geminiWs || !ready) return;
    if (msg.type === 'audio' && typeof msg.data === 'string') {
      geminiWs.send(JSON.stringify({ realtimeInput: { mediaChunks: [{ mimeType: 'audio/pcm;rate=16000', data: msg.data }] } }));
    } else if (msg.type === 'video' && typeof msg.data === 'string') {
      geminiWs.send(JSON.stringify({ realtimeInput: { mediaChunks: [{ mimeType: 'image/jpeg', data: msg.data }] } }));
    } else if (msg.type === 'audioEnd') {
      geminiWs.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
    } else if (msg.type === 'text' && typeof msg.text === 'string') {
      geminiWs.send(JSON.stringify({ clientContent: { turns: [{ role: 'user', parts: [{ text: msg.text }] }], turnComplete: true } }));
    }
  });

  server.addEventListener('close', () => {
    try { geminiWs?.close(); } catch { /* ignore */ }
  });

  const init: CfResponseInit = { status: 101, webSocket: client };
  return new Response(null, init);
}

export default {
  async fetch(request: Request, env: CfEnv): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;

    if (request.method === 'OPTIONS' && path.startsWith('/api/')) {
      return corsPreflight();
    }

    if (path === '/api/health') {
      const hasGeminiKey = Boolean(getGeminiKey(env));
      return jsonResponse({ status: 'ok', runtime: 'cloudflare-workers', hasGeminiKey });
    }
    if (path === '/api/pluto/providers' || path === '/api/jarvis/providers') {
      return jsonResponse({
        gemini: Boolean(getGeminiKey(env)),
        groq: Boolean(env.GROQ_API_KEY?.trim()),
        openrouter: Boolean(env.OPENROUTER_API_KEY?.trim()),
      });
    }
    if ((path === '/api/pluto/chat-stream' || path === '/api/jarvis/chat-stream') && request.method === 'POST') {
      return handleChatStream(request, env);
    }
    if ((path === '/api/pluto/chat' || path === '/api/jarvis/chat') && request.method === 'POST') {
      return handleChat(request, env);
    }
    if ((path === '/api/pluto/tts-stream' || path === '/api/jarvis/tts-stream') && request.method === 'POST') {
      return handleTtsStream(request, env);
    }
    if ((path === '/api/pluto/tts' || path === '/api/jarvis/tts') && request.method === 'POST') {
      return handleTts(request, env);
    }
    if ((path === '/api/pluto/transcribe' || path === '/api/jarvis/transcribe') && request.method === 'POST') {
      return handleTranscribe(request, env);
    }
    if ((path === '/api/pluto/vision' || path === '/api/jarvis/vision') && request.method === 'POST') {
      return handleVision(request, env);
    }
    if ((path === '/api/pluto/diagnose' || path === '/api/jarvis/diagnose') && request.method === 'POST') {
      return handleDiagnose(request, env);
    }
    if (path === '/api/pluto/live' || path === '/api/jarvis/live') {
      return handleLiveWebSocket(request, env);
    }

    return env.ASSETS.fetch(request);
  },
};

async function handleDiagnose(request: Request, env: CfEnv): Promise<Response> {
  const apiKey = getGeminiKey(env);
  if (!apiKey) {
    return jsonResponse({ error: MISSING_GEMINI_KEY_ERROR }, 500);
  }
  const body = (await request.json().catch(() => ({}))) as {
    events?: Array<Record<string, unknown>>;
    userNote?: string;
    device?: string;
  };
  const redact = (v: unknown, max: number) =>
    String(v ?? '')
      .replace(/AIza[0-9A-Za-z_-]{16,}|Bearer\s+\S+/gi, '[REDACTED]')
      .slice(0, max);

  const safeEvents = (Array.isArray(body.events) ? body.events.slice(0, 20) : []).map((e) => ({
    category: redact(e?.category || 'runtime', 24),
    severity: redact(e?.severity || 'warning', 16),
    code: redact(e?.code || '', 48),
    message: redact(e?.message || '', 280),
    source: redact(e?.source || '', 140),
    device: redact(e?.device || '', 16),
    count: Number(e?.count || 1),
    ageSec: Number(e?.ageSec || 0),
  }));

  const prompt = `You are PLUTO's self-diagnostics advisor. Analyze the issue log and note below, and return ONLY valid JSON explaining WHAT the issue is, WHY it happened, and WHERE the fix is needed. Use only these real paths:
- src/components/CommandCenter.tsx (voice capture, mobile wake handoff, MediaRecorder/AudioContext VAD, Live Call WS, TTS playback)
- src/lib/voiceIdentity.ts (speaker recognition, noise/hum filter, name validation, phantom transcript filter)
- src/lib/commandPolicy.ts (safe links, GUI approval gate, stop intent)
- src/lib/desktopAgentBridge.ts (desktop agent bridge)
- src/lib/diagnostics.ts (local error capture & hints)
- src/lib/firebase.ts & firestore.rules (Auth & Firestore rules)
- src/components/ControlAndDeviceViews.tsx (Settings & Diagnostics UI)
- src/App.tsx (main state, chat, actions)
- server.ts (Express API & topic tracking)
- worker/index.ts (Cloudflare Worker API & GEMINI_API_KEY checks)
- wrangler.toml (Cloudflare config)
- desktop-agent/pluto-agent.mjs (local desktop agent v2.0.0)

Device: ${redact(body.device || 'unknown', 24)}
User Note: ${redact(body.userNote || '(none)', 600)}
Recent Events: ${JSON.stringify(safeEvents)}

Return JSON: {"summary":"...","severity":"info|warning|critical","rootCause":"...","whereToFix":[{"file":"...","area":"...","reason":"...","suggestedCheck":"..."}],"nextSteps":["..."]}`;

  for (const model of MODEL_CASCADE) {
    try {
      const url = `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: { responseMimeType: 'application/json' },
        }),
      });
      if (!res.ok) continue;
      const data = (await res.json()) as {
        candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
      };
      const raw = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
      const cleaned = raw.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
      const parsed = JSON.parse(cleaned) as Record<string, unknown>;
      return jsonResponse({
        summary: String(parsed.summary || 'Analyzed recent events.'),
        severity:
          parsed.severity === 'critical' || parsed.severity === 'warning' || parsed.severity === 'info'
            ? parsed.severity
            : 'warning',
        rootCause: String(parsed.rootCause || 'See the suggested files below.'),
        whereToFix: Array.isArray(parsed.whereToFix)
          ? parsed.whereToFix.slice(0, 5).map((f: Record<string, unknown>) => ({
              file: String(f?.file || ''),
              area: String(f?.area || ''),
              reason: String(f?.reason || ''),
              suggestedCheck: String(f?.suggestedCheck || ''),
            }))
          : [],
        nextSteps: Array.isArray(parsed.nextSteps)
          ? parsed.nextSteps.slice(0, 5).map((s) => String(s))
          : [],
        analyzedBy: 'ai',
      });
    } catch {
      continue;
    }
  }
  return jsonResponse({ error: 'Diagnosis service temporarily unavailable.' }, 503);
}
