import type {
  GroundingSource,
  JarvisSettings,
  MemoryCategory,
  MemoryItem,
  TaskItem,
} from '../types/jarvis';

export interface KnowledgeCacheEntry {
  id: string;
  question: string;
  normalizedKey: string;
  keywords: string[];
  answer: string;
  sourceLabel: string;
  sourceUri?: string;
  hitCount: number;
  learnedAt: number;
  lastUsedAt: number;
}

const CACHE_KEY_PREFIX = 'pluto_knowledge_cache_v1_';
const CACHE_EVENT = 'pluto:knowledge-updated';
const MAX_CACHE_ENTRIES = 250;

const STOP_WORDS = new Set([
  'a', 'an', 'the', 'is', 'are', 'was', 'were', 'am', 'be', 'been', 'being',
  'do', 'does', 'did', 'have', 'has', 'had', 'will', 'would', 'should', 'could',
  'can', 'may', 'might', 'what', 'whats', 'which', 'who', 'whom', 'where', 'when',
  'why', 'how', 'tell', 'me', 'about', 'please', 'pluto', 'jarvis', 'hey', 'suno',
  'you', 'your', 'yours', 'my', 'mine', 'i', 'im', 'in', 'on', 'at', 'of', 'for',
  'to', 'from', 'with', 'by', 'and', 'or', 'that', 'this', 'it', 'its',
  'kya', 'hai', 'hain', 'ho', 'hua', 'hota', 'hoti', 'ka', 'ki', 'ke', 'ko',
  'se', 'mein', 'me', 'par', 'pe', 'aur', 'ya', 'batao', 'bataiye', 'bata',
  'mujhe', 'mera', 'meri', 'mere', 'aap', 'tum', 'tumhe', 'aapko', 'tha', 'the',
  'thi', 'karo', 'kariye', 'kardo', 'kijiye', 'yaad', 'remember', 'know',
]);

const SYNONYM_MAP: Record<string, string[]> = {
  name: ['naam', 'called', 'call'],
  naam: ['name', 'called'],
  birthday: ['bday', 'janamdin', 'born', 'birth'],
  janamdin: ['birthday', 'bday', 'born'],
  city: ['live', 'stay', 'rehta', 'rehti', 'shehar', 'location', 'home', 'address'],
  live: ['city', 'rehta', 'rehti', 'stay', 'home', 'from'],
  rehta: ['live', 'city', 'stay', 'home'],
  rehti: ['live', 'city', 'stay', 'home'],
  work: ['job', 'company', 'office', 'kaam', 'profession', 'role', 'startup'],
  kaam: ['work', 'job', 'office', 'project', 'task'],
  favorite: ['favourite', 'fav', 'pasand', 'like', 'love', 'prefer'],
  pasand: ['favorite', 'favourite', 'fav', 'like', 'prefer'],
  phone: ['number', 'mobile', 'contact', 'call'],
  number: ['phone', 'mobile', 'contact'],
  email: ['mail', 'gmail', 'id'],
  project: ['app', 'build', 'code', 'repo', 'work'],
  routine: ['schedule', 'daily', 'habit', 'morning', 'evening', 'night'],
  family: ['mom', 'dad', 'mother', 'father', 'brother', 'sister', 'bhai', 'behen', 'wife', 'husband'],
};

export function containsSensitiveMemorySecret(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  return (
    /\b(password|passcode|pin code|otp|secret key|private key|api[_ ]?key|access[_ ]?token|refresh[_ ]?token|bearer\s+[a-z0-9._-]+|cvv|credit card|debit card|bank account)\b/i.test(
      s
    ) ||
    /\b(sk-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/.test(
      s
    )
  );
}

function isHindiOrHinglishQuery(text: string, languageMode: string): boolean {
  if (languageMode === 'hindi') return true;
  if (languageMode === 'english') return false;
  return (
    /[\u0900-\u097F]/.test(text) ||
    /\b(kya|kaun|kaise|kahan|kab|mera|meri|mere|mujhe|batao|bataiye|yaad|hai|hain|hoon|hu|tha|the|thi|ka|ki|ke|mein|par|se|aaj|kal|kitne|kitna|matlab|karo|kariye|bhai|yaar|ji)\b/i.test(
      text
    )
  );
}

export function normalizeQueryKey(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/^(?:hey\s+|suno\s+|ok\s+|hi\s+)?(?:pluto|jarvis)[,\s]*/i, '')
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function extractKeywords(raw: string): string[] {
  const normalized = normalizeQueryKey(raw);
  const tokens = normalized
    .split(' ')
    .map((t) => t.trim())
    .filter((t) => t.length >= 2 && !STOP_WORDS.has(t));
  return Array.from(new Set(tokens));
}

function expandWithSynonyms(tokens: string[]): string[] {
  const expanded = new Set(tokens);
  for (const t of tokens) {
    const syns = SYNONYM_MAP[t];
    if (syns) {
      for (const s of syns) expanded.add(s);
    }
  }
  return Array.from(expanded);
}

function getCacheStorageKey(uid?: string | null): string {
  return `${CACHE_KEY_PREFIX}${uid || 'guest'}`;
}

export function loadKnowledgeCache(uid?: string | null): KnowledgeCacheEntry[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(getCacheStorageKey(uid));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as KnowledgeCacheEntry[]) : [];
  } catch {
    return [];
  }
}

function persistKnowledgeCache(uid: string | null | undefined, items: KnowledgeCacheEntry[]): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(
      getCacheStorageKey(uid),
      JSON.stringify(items.slice(0, MAX_CACHE_ENTRIES))
    );
    window.dispatchEvent(new CustomEvent(CACHE_EVENT));
  } catch {
    // ignore quota/storage errors
  }
}

export function subscribeKnowledgeCacheUpdates(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => cb();
  window.addEventListener(CACHE_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(CACHE_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

export function deleteKnowledgeCacheEntry(uid: string | null | undefined, id: string): void {
  const items = loadKnowledgeCache(uid).filter((item) => item.id !== id);
  persistKnowledgeCache(uid, items);
}

export function clearKnowledgeCache(uid?: string | null): void {
  persistKnowledgeCache(uid, []);
}

export function isCacheableFactualTurn(question: string, answer: string): boolean {
  const q = question.trim();
  const a = answer.trim();
  if (!q || !a || q.length < 4 || q.length > 220 || a.length < 12 || a.length > 1800) {
    return false;
  }
  if (containsSensitiveMemorySecret(q) || containsSensitiveMemorySecret(a)) {
    return false;
  }
  const lowerQ = q.toLowerCase();
  // Skip ephemeral time-sensitive, creative-writing, code-gen, or action commands
  if (
    /\b(today|now|right now|current|live|latest|score|price|stock|weather|forecast|news|abhi|aaj|timer|remind|reminder|turn on|turn off|switch|open|launch|run command|remember that|forget|yaad rakh)\b/i.test(
      lowerQ
    )
  ) {
    return false;
  }
  const keywords = extractKeywords(q);
  if (keywords.length === 0) return false;

  return (
    /^(?:who|what|where|when|why|how|define|explain|meaning|difference|capital|full form|tell me about)\b/i.test(
      lowerQ
    ) ||
    /\b(kya hai|kaun hai|matlab|define|difference between|full form|meaning of|capital of|invented|discovered|founder of)\b/i.test(
      lowerQ
    ) ||
    q.endsWith('?')
  );
}

export function saveLearnedKnowledgeEntry(params: {
  uid?: string | null;
  question: string;
  answer: string;
  sourceLabel?: string;
  sourceUri?: string;
}): void {
  const q = params.question.trim();
  const a = params.answer.trim();
  if (!q || !a || containsSensitiveMemorySecret(q) || containsSensitiveMemorySecret(a)) return;
  const normalizedKey = normalizeQueryKey(q);
  const keywords = extractKeywords(q);
  if (!normalizedKey || keywords.length === 0) return;

  const existing = loadKnowledgeCache(params.uid);
  const now = Date.now();
  const matchIdx = existing.findIndex((item) => item.normalizedKey === normalizedKey);

  if (matchIdx >= 0) {
    const updated = [...existing];
    updated[matchIdx] = {
      ...updated[matchIdx],
      answer: a.slice(0, 1800),
      sourceLabel: params.sourceLabel || updated[matchIdx].sourceLabel,
      sourceUri: params.sourceUri || updated[matchIdx].sourceUri,
      lastUsedAt: now,
    };
    persistKnowledgeCache(params.uid, updated);
    return;
  }

  const nextEntry: KnowledgeCacheEntry = {
    id: `kc-${now}-${Math.random().toString(36).slice(2, 7)}`,
    question: q.slice(0, 220),
    normalizedKey,
    keywords: keywords.slice(0, 14),
    answer: a.slice(0, 1800),
    sourceLabel: params.sourceLabel || 'Conversation Knowledge',
    ...(params.sourceUri ? { sourceUri: params.sourceUri } : {}),
    hitCount: 0,
    learnedAt: now,
    lastUsedAt: now,
  };

  const sorted = [nextEntry, ...existing]
    .sort((x, y) => y.lastUsedAt - x.lastUsedAt)
    .slice(0, MAX_CACHE_ENTRIES);
  persistKnowledgeCache(params.uid, sorted);
}

function tryOfflineReferenceKnowledge(query: string, useHindi: boolean): string | null {
  const lower = query.toLowerCase().trim();
  if (lower.length > 100) return null;

  // Unit conversions (0 tokens, 0 internet)
  const convMatch = lower.match(
    /^(?:convert\s+|what is\s+|kitna\s+)?(\d+(?:\.\d+)?)\s*(km|kilometers?|kilometres?|miles?|mi|kg|kilograms?|lbs?|pounds?|c|celsius|f|fahrenheit|cm|inches?|inch|in|ft|feet|foot|meters?|metres?|m|liters?|litres?|l|gallons?|gal|gb|mb|hours?|hrs?|hr|mins?|minutes?)\s+(?:to|in|into|mein)\s+(km|kilometers?|kilometres?|miles?|mi|kg|kilograms?|lbs?|pounds?|c|celsius|f|fahrenheit|cm|inches?|inch|in|ft|feet|foot|meters?|metres?|m|liters?|litres?|l|gallons?|gal|gb|mb|hours?|hrs?|hr|mins?|minutes?)\??$/i
  );
  if (convMatch) {
    const val = Number(convMatch[1]);
    const fromU = convMatch[2].toLowerCase();
    const toU = convMatch[3].toLowerCase();
    if (!Number.isFinite(val)) return null;

    const normUnit = (u: string) => {
      if (u.startsWith('km') || u.startsWith('kilo') && u.includes('met')) return 'km';
      if (u === 'mi' || u.startsWith('mile')) return 'miles';
      if (u === 'kg' || u.startsWith('kilogram')) return 'kg';
      if (u.startsWith('lb') || u.startsWith('pound')) return 'lbs';
      if (u === 'c' || u === 'celsius') return 'c';
      if (u === 'f' || u === 'fahrenheit') return 'f';
      if (u === 'cm') return 'cm';
      if (u === 'in' || u.startsWith('inch')) return 'inch';
      if (u === 'ft' || u === 'feet' || u === 'foot') return 'feet';
      if (u === 'm' || u.startsWith('meter') || u.startsWith('metre')) return 'm';
      if (u === 'l' || u.startsWith('liter') || u.startsWith('litre')) return 'l';
      if (u.startsWith('gal')) return 'gal';
      if (u === 'gb') return 'gb';
      if (u === 'mb') return 'mb';
      if (u.startsWith('h')) return 'hr';
      if (u.startsWith('min')) return 'min';
      return u;
    };

    const f = normUnit(fromU);
    const t = normUnit(toU);
    let out: number | null = null;
    if (f === 'km' && t === 'miles') out = val * 0.621371;
    else if (f === 'miles' && t === 'km') out = val * 1.60934;
    else if (f === 'kg' && t === 'lbs') out = val * 2.20462;
    else if (f === 'lbs' && t === 'kg') out = val / 2.20462;
    else if (f === 'c' && t === 'f') out = (val * 9) / 5 + 32;
    else if (f === 'f' && t === 'c') out = ((val - 32) * 5) / 9;
    else if (f === 'inch' && t === 'cm') out = val * 2.54;
    else if (f === 'cm' && t === 'inch') out = val / 2.54;
    else if (f === 'feet' && t === 'm') out = val * 0.3048;
    else if (f === 'm' && t === 'feet') out = val / 0.3048;
    else if (f === 'l' && t === 'gal') out = val * 0.264172;
    else if (f === 'gal' && t === 'l') out = val * 3.78541;
    else if (f === 'gb' && t === 'mb') out = val * 1024;
    else if (f === 'mb' && t === 'gb') out = val / 1024;
    else if (f === 'hr' && t === 'min') out = val * 60;
    else if (f === 'min' && t === 'hr') out = val / 60;

    if (out !== null && Number.isFinite(out)) {
      const formatted = Number.isInteger(out) ? String(out) : Number(out.toFixed(3)).toString();
      return useHindi
        ? `${val} ${f.toUpperCase()} lagbhag ${formatted} ${t.toUpperCase()} ke barabar hota hai.`
        : `${val} ${f.toUpperCase()} equals ${formatted} ${t.toUpperCase()}.`;
    }
  }

  // Common HTTP status codes offline reference
  const httpMatch = lower.match(/\b(?:http(?:\s+status)?(?:\s+code)?|error|status)\s*(200|201|204|301|302|400|401|403|404|408|429|500|502|503|504)\b/);
  if (httpMatch) {
    const codeMap: Record<string, string> = {
      '200': '200 OK — request succeeded normally.',
      '201': '201 Created — new resource was successfully created.',
      '204': '204 No Content — succeeded with an empty response body.',
      '301': '301 Moved Permanently — URL permanently redirects to another location.',
      '302': '302 Found — temporary redirect to another URL.',
      '400': '400 Bad Request — invalid syntax or parameters sent by the client.',
      '401': '401 Unauthorized — authentication credentials are missing or invalid.',
      '403': '403 Forbidden — authenticated, but lacking permission to access this resource.',
      '404': '404 Not Found — the requested endpoint or resource does not exist.',
      '408': '408 Request Timeout — the server closed an idle or slow request.',
      '429': '429 Too Many Requests — rate limit or quota exceeded; slow down or retry later.',
      '500': '500 Internal Server Error — an unexpected error occurred on the server.',
      '502': '502 Bad Gateway — upstream proxy/server returned an invalid response.',
      '503': '503 Service Unavailable — the server or AI model is temporarily overloaded.',
      '504': '504 Gateway Timeout — an upstream service took too long to respond.',
    };
    const desc = codeMap[httpMatch[1]];
    if (desc) {
      return useHindi ? `HTTP ${desc}` : desc;
    }
  }

  return null;
}

export interface ZeroTokenRecallHit {
  reply: string;
  hitKind: 'memory-recall' | 'task-recall' | 'knowledge-cache' | 'offline-ref';
  sources: GroundingSource[];
  estimatedSavedTokens: number;
}

export function tryZeroTokenMemoryOrCacheRecall(params: {
  uid?: string | null;
  query: string;
  memories: MemoryItem[];
  tasks: TaskItem[];
  settings: JarvisSettings;
}): ZeroTokenRecallHit | null {
  const raw = params.query.trim();
  if (!raw || raw.length > 180) return null;

  const lower = raw.toLowerCase();
  const useHindi = isHindiOrHinglishQuery(raw, params.settings.languageMode);

  // Skip imperative mutating commands (let LLM or server smart-skill handle actions cleanly)
  if (
    /^(?:remember|yaad rakh|yaad rakhna|save memory|forget|delete memory|update memory|create task|add task|complete task|turn on|turn off|switch|set timer|start timer)\b/i.test(
      lower
    )
  ) {
    return null;
  }

  // 1. Offline reference knowledge (unit conversions, HTTP codes)
  const offlineRef = tryOfflineReferenceKnowledge(raw, useHindi);
  if (offlineRef) {
    return {
      reply: offlineRef,
      hitKind: 'offline-ref',
      sources: [],
      estimatedSavedTokens: 680,
    };
  }

  // 2. Zero-token Open Tasks Recall
  const isTaskRecall =
    /\b(what are my|show my|list my|pending|open)\s+(?:tasks?|reminders?|to-?dos?)\b/i.test(lower) ||
    /\b(mere|meri|aaj ke)\s+(?:pending\s+)?(?:tasks?|kaam|reminders?)\s+(?:kya|kaun|batao|bataiye|dikhao)\b/i.test(
      lower
    );
  if (isTaskRecall) {
    const open = params.tasks.filter(
      (t) => t.status === 'pending' || t.status === 'awaiting_approval' || t.status === 'in_progress'
    );
    if (open.length === 0) {
      return {
        reply: useHindi
          ? 'Abhi aapke koi pending tasks nahi hain — sab clear hai!'
          : 'You have no pending tasks right now — everything is clear.',
        hitKind: 'task-recall',
        sources: [],
        estimatedSavedTokens: 750,
      };
    }
    const listText = open
      .slice(0, 5)
      .map((t) => `${t.title} (${t.priority})`)
      .join(', ');
    return {
      reply: useHindi
        ? `Aapke ${open.length} pending tasks hain: ${listText}.`
        : `You have ${open.length} open task${open.length > 1 ? 's' : ''}: ${listText}.`,
      hitKind: 'task-recall',
      sources: [],
      estimatedSavedTokens: 820,
    };
  }

  // 3. Zero-token Personal Memory Recall from Firestore Vault
  if (params.settings.memoryEnabled !== false && params.memories.length > 0) {
    const isListAllMemories =
      /\b(what do you (?:remember|know) about me|show my memories|list my memories|tumhe mere baare mein kya yaad hai|aapko mere baare mein kya yaad hai|kya kya yaad hai)\b/i.test(
        lower
      );

    if (isListAllMemories) {
      const top = [...params.memories]
        .sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.importance === 'high' ? 1 : 0) - (a.importance === 'high' ? 1 : 0))
        .slice(0, 5)
        .map((m) => m.content)
        .join('; ');
      return {
        reply: useHindi
          ? `Mujhe aapki yeh baatein yaad hain: ${top}.`
          : `Here's what I remember about you: ${top}.`,
        hitKind: 'memory-recall',
        sources: [],
        estimatedSavedTokens: 850,
      };
    }

    const isPersonalRecallQuestion =
      /\b(what(?:'s| is| are| was| were) my|where do i|where am i|when is my|who is my|what did i (?:say|tell)|do you remember|did i tell you)\b/i.test(
        lower
      ) ||
      /\b(mera|meri|mere|maine)\b[\s\S]*\b(kya|kaun|kahan|kab|yaad)\b/i.test(lower);

    if (isPersonalRecallQuestion) {
      const queryTokens = extractKeywords(raw);
      const expandedQuery = expandWithSynonyms(queryTokens);

      const scored = params.memories
        .map((mem) => {
          const memLower = mem.content.toLowerCase();
          let score = 0;
          let directHits = 0;
          let synHits = 0;
          for (const tk of queryTokens) {
            if (memLower.includes(tk)) {
              score += 3;
              directHits += 1;
            }
          }
          for (const syn of expandedQuery) {
            if (!queryTokens.includes(syn) && memLower.includes(syn)) {
              score += 2.5;
              synHits += 1;
            }
          }
          if (mem.pinned) score += 0.5;
          if (mem.importance === 'high') score += 0.3;
          return { mem, score, directHits, synHits };
        })
        .filter(
          (x) =>
            x.score >= 3 ||
            ((x.directHits >= 1 || x.synHits >= 1) && queryTokens.length <= 2 && x.score >= 2.5)
        )
        .sort((a, b) => b.score - a.score);

      if (scored.length > 0) {
        const best = scored[0].mem;
        const second = scored.length > 1 && scored[1].score >= scored[0].score - 1 ? scored[1].mem : null;
        const combined = second ? `${best.content}. Also: ${second.content}` : best.content;
        return {
          reply: useHindi
            ? `Haan ji, mujhe yaad hai — ${combined}.`
            : `Yes, I remember — ${combined}.`,
          hitKind: 'memory-recall',
          sources: [],
          estimatedSavedTokens: 850,
        };
      }
    }
  }

  // 4. Zero-token Persistent Knowledge Cache lookup
  // Never serve cached answer for explicit real-time/live queries
  if (
    !/\b(today|now|right now|live|latest|current|news|weather|price|stock|score|abhi|aaj)\b/i.test(
      lower
    )
  ) {
    const cache = loadKnowledgeCache(params.uid);
    if (cache.length > 0) {
      const normKey = normalizeQueryKey(raw);
      const qTokens = extractKeywords(raw);

      let matchedEntry: KnowledgeCacheEntry | null = null;
      let bestScore = 0;

      for (const entry of cache) {
        if (entry.normalizedKey === normKey) {
          matchedEntry = entry;
          bestScore = 99;
          break;
        }
        if (qTokens.length === 0 || entry.keywords.length === 0) continue;
        const overlap = qTokens.filter((t) => entry.keywords.includes(t)).length;
        const coverageQ = overlap / qTokens.length;
        const coverageE = overlap / entry.keywords.length;
        const combined = (coverageQ + coverageE) / 2;
        if (overlap >= 2 && coverageQ >= 0.78 && coverageE >= 0.65 && combined > bestScore) {
          bestScore = combined;
          matchedEntry = entry;
        } else if (qTokens.length === 1 && entry.keywords.length === 1 && overlap === 1) {
          bestScore = 1;
          matchedEntry = entry;
        }
      }

      if (matchedEntry && bestScore >= 0.72) {
        // Bump hit count & lastUsedAt in localStorage
        const updated = cache.map((item) =>
          item.id === matchedEntry!.id
            ? { ...item, hitCount: item.hitCount + 1, lastUsedAt: Date.now() }
            : item
        );
        persistKnowledgeCache(params.uid, updated);

        return {
          reply: matchedEntry.answer,
          hitKind: 'knowledge-cache',
          sources: matchedEntry.sourceUri
            ? [{ title: matchedEntry.sourceLabel, uri: matchedEntry.sourceUri }]
            : [],
          estimatedSavedTokens: 900,
        };
      }
    }
  }

  return null;
}

export interface AutoLearnedMemoryCandidate {
  category: MemoryCategory;
  content: string;
  importance: 'normal' | 'high';
  pinned?: boolean;
}

export function extractAutoLearnMemories(
  userMessage: string,
  existingMemories: MemoryItem[],
  speakerLabel?: string
): AutoLearnedMemoryCandidate[] {
  const raw = userMessage.trim();
  if (!raw || raw.length > 380 || raw.endsWith('?')) return [];
  if (containsSensitiveMemorySecret(raw)) return [];

  const candidates: AutoLearnedMemoryCandidate[] = [];
  const prefix = speakerLabel ? `[${speakerLabel}] ` : '';

  // Standing speaking/style/behavior rules (English & Hinglish)
  const avoidWordEn = raw.match(
    /\b(?:don'?t|do not|never|stop|avoid)\s+(?:use|using|say|saying|repeat|repeating)\s+(.{2,80}?)(?:[.!]|$)/i
  );
  if (avoidWordEn?.[1]) {
    candidates.push({
      category: 'preference',
      content: `${prefix}Never use or say: ${avoidWordEn[1].replace(/\b(?:again|too much|please|pluto|jarvis)\b/gi, '').trim()}`,
      importance: 'high',
      pinned: true,
    });
  }

  const avoidWordHi = raw.match(
    /(.{2,55}?)\s+(?:word\s+)?(?:use\s+mat\s+kar(?:o|na|iye)?|mat\s+use\s+kar(?:o|na|iye)?|mat\s+bol(?:o|a\s+karo|iye)?|mat\s+kaho)\b/i
  );
  if (avoidWordHi?.[1]) {
    const cleaned = avoidWordHi[1].replace(/^(?:pluto|jarvis|please|yaar|bhai|aap|tum)\s+/i, '').trim();
    if (cleaned.length >= 2) {
      candidates.push({
        category: 'preference',
        content: `${prefix}Never use or say: ${cleaned}`,
        importance: 'high',
        pinned: true,
      });
    }
  }

  const alwaysRule = raw.match(
    /^(?:please\s+)?(?:from now on|ab se|always|hamesha)\s+(.{6,160})$/i
  );
  if (alwaysRule?.[1]) {
    candidates.push({
      category: 'preference',
      content: `${prefix}Always follow user instruction: ${alwaysRule[1].replace(/[.!]+$/, '').trim()}`,
      importance: 'high',
      pinned: true,
    });
  }

  // Explicit remember requests
  const explicitMatch = raw.match(
    /^(?:please\s+)?(?:remember(?:\s+that)?|yaad rakhna(?:\s+ki)?|yaad rakho(?:\s+ki)?|note kar lo(?:\s+ki)?)\s+(.{6,200})$/i
  );
  if (explicitMatch?.[1]) {
    candidates.push({
      category: 'preference',
      content: `${prefix}${explicitMatch[1].replace(/[.]+$/, '').trim()}`,
      importance: 'high',
      pinned: true,
    });
  }

  // Name
  const nameMatch = raw.match(
    /\b(?:my name is|mera naam|call me)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s]{1,36}?)(?:\s+(?:hai|he)\b|[.,!]|$)/i
  );
  if (nameMatch?.[1]) {
    candidates.push({
      category: 'fact',
      content: `${prefix}Preferred name is ${nameMatch[1].trim()}`,
      importance: 'high',
      pinned: true,
    });
  }

  // Family & Relationships (English & Hinglish)
  const relEn = raw.match(
    /\bmy\s+(wife|husband|spouse|mom|mother|dad|father|brother|sister|son|daughter|friend|boss|partner)(?:'s)?\s+(?:name\s+is|is)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s]{1,32}?)(?:\s+(?:and|but|who)\b|[.,!]|$)/i
  );
  let lastRelSubject = '';
  if (relEn?.[1] && relEn?.[2]) {
    lastRelSubject = `${relEn[2].trim()} (${relEn[1]})`;
    candidates.push({
      category: 'contact',
      content: `${relEn[1][0].toUpperCase()}${relEn[1].slice(1)} is ${relEn[2].trim()}`,
      importance: 'high',
      pinned: true,
    });
  }
  const relHi = raw.match(
    /\b(?:meri|mera|mere)\s+(wife|patni|husband|pati|maa|mummy|papa|bhai|behen|beta|beti|dost|boss)\s+ka\s+naam\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s]{1,32}?)(?:\s+hai\b|[.,!]|$)/i
  );
  if (relHi?.[1] && relHi?.[2]) {
    candidates.push({
      category: 'contact',
      content: `${relHi[1]}'s name is ${relHi[2].trim()}`,
      importance: 'high',
      pinned: true,
    });
  }

  // Phone / Email contacts
  const phoneMatch = raw.match(
    /\b([A-Za-z][A-Za-z\s]{1,24}?)(?:'s|\s+ka|\s+ki)\s+(?:phone|mobile|number|whatsapp)(?:\s+number)?\s+(?:is|hai)\s*([+\d][\d\s-]{7,16})/i
  );
  const pronounPhone =
    !phoneMatch && lastRelSubject
      ? raw.match(/\b(?:her|his|their|uska|uski)\s+(?:phone|mobile|number|whatsapp)(?:\s+number)?\s+(?:is|hai)\s*([+\d][\d\s-]{7,16})/i)
      : null;
  if (phoneMatch?.[1] && phoneMatch?.[2]) {
    candidates.push({
      category: 'contact',
      content: `${phoneMatch[1].trim()}'s phone number is ${phoneMatch[2].replace(/\s+/g, '')}`,
      importance: 'high',
    });
  } else if (pronounPhone?.[1] && lastRelSubject) {
    candidates.push({
      category: 'contact',
      content: `${lastRelSubject}'s phone number is ${pronounPhone[1].replace(/\s+/g, '')}`,
      importance: 'high',
    });
  }
  const emailMatch = raw.match(
    /\b([A-Za-z][A-Za-z\s]{1,24}?)(?:'s|\s+ka|\s+ki)\s+email(?:\s+is|\s+hai)\s+([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})/i
  );
  if (emailMatch?.[1] && emailMatch?.[2]) {
    candidates.push({
      category: 'contact',
      content: `${emailMatch[1].trim()}'s email is ${emailMatch[2].trim()}`,
      importance: 'high',
    });
  }

  // Work / Profession / Projects / Goals
  const workMatch = raw.match(
    /\b(?:i work as(?:\s+an?|\s+a)?|i am(?:\s+an?|\s+a)|i run(?:\s+an?|\s+a))\s+([a-zA-Z0-9\s&/-]{3,48}?)(?:\s+(?:at|in|for)\s+([a-zA-Z0-9\s&/-]{2,40}))?(?:\s+(?:and|but|who|which)\b|[.,!]|$)/i
  );
  if (
    workMatch?.[1] &&
    !/\b(ready|tired|bored|happy|sad|good|fine|okay|here|busy|sorry|going|asking|trying|looking|just)\b/i.test(
      workMatch[1]
    )
  ) {
    const role = workMatch[1].trim();
    const org = workMatch[2]?.trim();
    candidates.push({
      category: 'fact',
      content: `${prefix}Works as / is ${role}${org ? ` at ${org}` : ''}`,
      importance: 'normal',
    });
  }
  const projMatch = raw.match(
    /\b(?:i am building|i'm building|working on a project(?: called)?|my goal is to|mera project)\s+([^.,!?]{4,90})/i
  );
  if (projMatch?.[1]) {
    candidates.push({
      category: 'project',
      content: `${prefix}Project / goal: ${projMatch[1].trim()}`,
      importance: 'normal',
    });
  }

  // City / Location
  const cityMatch = raw.match(
    /\b(?:i live in|i am from|i'm from|main\s+([a-zA-Z\s]{2,32}?)\s+(?:mein\s+rehta|mein\s+rehti|se\s+hoon)|i stay in)\b(?:\s+([a-zA-Z\s]{2,32}))?/i
  );
  const cityVal = (cityMatch?.[1] || cityMatch?.[2] || '').trim();
  if (cityVal && cityVal.length >= 2 && !/^(here|there|home|yahan|wahan)$/i.test(cityVal)) {
    candidates.push({
      category: 'fact',
      content: `${prefix}Lives in ${cityVal.replace(/[.,!]+$/, '')}`,
      importance: 'normal',
    });
  }

  // Birthday / Anniversary
  const bdayMatch = raw.match(
    /\b(?:my birthday is(?: on)?|mera birthday|our anniversary is(?: on)?|anniversary)\s+([a-zA-Z0-9\s/-]{3,32}?)(?:\s+(?:ko\s+hai|hai)\b|[.,!]|$)/i
  );
  if (bdayMatch?.[1]) {
    candidates.push({
      category: 'fact',
      content: `${prefix}Important date: ${raw.toLowerCase().includes('anniversary') ? 'Anniversary' : 'Birthday'} is ${bdayMatch[1].trim()}`,
      importance: 'high',
      pinned: true,
    });
  }

  // Diet / Allergies / Dislikes
  const allergyMatch = raw.match(
    /\b(?:i am allergic to|i'm allergic to|i hate|i don'?t like|mujhe)\s+([^.,!?]{3,65}?)(?:\s+(?:pasand nahi|nahi pasand|se allergy))?(?:[.,!]|$)/i
  );
  if (
    allergyMatch?.[1] &&
    /(?:allergic|allergy|hate|don'?t like|nahi pasand|pasand nahi)/i.test(raw) &&
    !/\b(it|this|that|you)\b/i.test(allergyMatch[1].trim())
  ) {
    candidates.push({
      category: 'preference',
      content: `${prefix}${/allerg/i.test(raw) ? 'Allergic to' : 'Dislikes'}: ${allergyMatch[1].trim()}`,
      importance: /allerg/i.test(raw) ? 'high' : 'normal',
      pinned: /allerg/i.test(raw),
    });
  }
  if (/\b(?:i am|i'm|main)\s+(vegetarian|vegan|eggetarian|non-?veg|veg)\b/i.test(raw)) {
    const diet = raw.match(/\b(vegetarian|vegan|eggetarian|non-?veg|veg)\b/i)?.[1];
    if (diet) {
      candidates.push({
        category: 'preference',
        content: `${prefix}Diet preference: ${diet}`,
        importance: 'normal',
      });
    }
  }

  // Daily routines & schedules
  const routineMatch = raw.match(
    /\b(?:every\s+(?:morning|evening|night|day)|i usually|i wake up at|i go to (?:gym|office|work) at|main roz)\s+([^.,!?]{4,90})/i
  );
  if (routineMatch?.[1]) {
    candidates.push({
      category: 'routine',
      content: `${prefix}Routine: ${raw.slice(0, 120).replace(/[.,!]+$/, '').trim()}`,
      importance: 'normal',
    });
  }

  // General Preferences
  const prefMatch = raw.match(
    /\b(?:i (?:really )?(?:prefer|love)|my favorite|my favourite)\s+([^.,!?]{3,55}?)(?:\s+(?:and|but)\b|[.,!]|$)|\b(?:i (?:really )?(?:prefer|like|love)|mujhe)\s+([^.,!?]{3,65}?)\s+(?:pasand hai|over [^.,!?]{2,30})/i
  );
  const prefVal = (prefMatch?.[1] || prefMatch?.[2] || '').trim();
  if (prefVal && prefVal.length >= 4 && !/\b(you|aap|tum|pluto|it|this|that)\b/i.test(prefVal)) {
    candidates.push({
      category: 'preference',
      content: `${prefix}Prefers ${prefVal}`,
      importance: 'normal',
    });
  }

  // Deduplicate against existing Firestore memories
  const existingNorms = existingMemories.map((m) => normalizeQueryKey(m.content));
  return candidates.filter((c) => {
    const cNorm = normalizeQueryKey(c.content);
    const cTokens = extractKeywords(c.content);
    if (!cNorm || cTokens.length === 0) return false;
    return !existingNorms.some((ex) => {
      if (ex === cNorm || ex.includes(cNorm) || cNorm.includes(ex)) return true;
      const exTokens = extractKeywords(ex);
      const overlap = cTokens.filter((t) => exTokens.includes(t)).length;
      return overlap / Math.max(1, cTokens.length) >= 0.75;
    });
  });
}
