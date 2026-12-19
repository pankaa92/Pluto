export type VoiceQuotaMode = 'smart' | 'always_cloud' | 'device_only';

export interface QuotaPreferences {
  quotaSaverEnabled: boolean;
  contextCompaction: boolean;
  voiceQuotaMode: VoiceQuotaMode;
  dailyTokenBudget: number;
  localOffloadEnabled: boolean;
}

export interface DailyQuotaUsage {
  date: string;
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  estimatedSavedTokens: number;
  hydrogenCalls: number;
  liteCalls: number;
  ttsCalls: number;
  ttsCallsSaved: number;
  localCalls: number;
  cacheHits: number;
}

const PREFS_KEY = 'pluto_quota_prefs_v1';
const USAGE_KEY = 'pluto_daily_quota_v1';
const USAGE_EVENT = 'pluto:quota-updated';

export const DEFAULT_QUOTA_PREFS: QuotaPreferences = {
  quotaSaverEnabled: true,
  contextCompaction: true,
  voiceQuotaMode: 'smart',
  dailyTokenBudget: 150_000,
  localOffloadEnabled: true,
};

function getTodayKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function emptyUsage(date = getTodayKey()): DailyQuotaUsage {
  return {
    date,
    promptTokens: 0,
    outputTokens: 0,
    thinkingTokens: 0,
    totalTokens: 0,
    estimatedSavedTokens: 0,
    hydrogenCalls: 0,
    liteCalls: 0,
    ttsCalls: 0,
    ttsCallsSaved: 0,
    localCalls: 0,
    cacheHits: 0,
  };
}

export function loadQuotaPrefs(): QuotaPreferences {
  if (typeof window === 'undefined') return DEFAULT_QUOTA_PREFS;
  try {
    const raw = window.localStorage.getItem(PREFS_KEY);
    if (!raw) return DEFAULT_QUOTA_PREFS;
    const parsed = JSON.parse(raw) as Partial<QuotaPreferences>;
    return {
      quotaSaverEnabled: parsed.quotaSaverEnabled !== false,
      contextCompaction: parsed.contextCompaction !== false,
      voiceQuotaMode:
        parsed.voiceQuotaMode === 'always_cloud' ||
        parsed.voiceQuotaMode === 'device_only' ||
        parsed.voiceQuotaMode === 'smart'
          ? parsed.voiceQuotaMode
          : 'smart',
      dailyTokenBudget:
        typeof parsed.dailyTokenBudget === 'number' && parsed.dailyTokenBudget >= 20_000
          ? Math.min(2_000_000, parsed.dailyTokenBudget)
          : DEFAULT_QUOTA_PREFS.dailyTokenBudget,
      localOffloadEnabled: parsed.localOffloadEnabled !== false,
    };
  } catch {
    return DEFAULT_QUOTA_PREFS;
  }
}

export function saveQuotaPrefs(patch: Partial<QuotaPreferences>): QuotaPreferences {
  const next = { ...loadQuotaPrefs(), ...patch };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(USAGE_EVENT));
    } catch {
      // ignore storage failure
    }
  }
  return next;
}

export function loadDailyQuotaUsage(): DailyQuotaUsage {
  const today = getTodayKey();
  if (typeof window === 'undefined') return emptyUsage(today);
  try {
    const raw = window.localStorage.getItem(USAGE_KEY);
    if (!raw) return emptyUsage(today);
    const parsed = JSON.parse(raw) as Partial<DailyQuotaUsage>;
    if (parsed.date !== today) {
      const fresh = emptyUsage(today);
      window.localStorage.setItem(USAGE_KEY, JSON.stringify(fresh));
      return fresh;
    }
    return { ...emptyUsage(today), ...parsed, date: today };
  } catch {
    return emptyUsage(today);
  }
}

export function recordQuotaUsage(delta: {
  promptTokens?: number;
  outputTokens?: number;
  thinkingTokens?: number;
  totalTokens?: number;
  estimatedSavedTokens?: number;
  modelUsed?: string;
  ttsCalls?: number;
  ttsCallsSaved?: number;
  localCalls?: number;
  cacheHits?: number;
}): DailyQuotaUsage {
  const current = loadDailyQuotaUsage();
  const model = delta.modelUsed || '';
  const isHydrogen = model.includes('hydrogen');
  const isLite = model.includes('flash-lite') && !model.includes('tts');

  const next: DailyQuotaUsage = {
    ...current,
    promptTokens: current.promptTokens + Math.max(0, Math.round(delta.promptTokens || 0)),
    outputTokens: current.outputTokens + Math.max(0, Math.round(delta.outputTokens || 0)),
    thinkingTokens: current.thinkingTokens + Math.max(0, Math.round(delta.thinkingTokens || 0)),
    totalTokens: current.totalTokens + Math.max(0, Math.round(delta.totalTokens || 0)),
    estimatedSavedTokens:
      current.estimatedSavedTokens + Math.max(0, Math.round(delta.estimatedSavedTokens || 0)),
    hydrogenCalls: current.hydrogenCalls + (isHydrogen ? 1 : 0),
    liteCalls: current.liteCalls + (isLite ? 1 : 0),
    ttsCalls: current.ttsCalls + Math.max(0, Math.round(delta.ttsCalls || 0)),
    ttsCallsSaved: current.ttsCallsSaved + Math.max(0, Math.round(delta.ttsCallsSaved || 0)),
    localCalls: current.localCalls + Math.max(0, Math.round(delta.localCalls || 0)),
    cacheHits: current.cacheHits + Math.max(0, Math.round(delta.cacheHits || 0)),
  };

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(USAGE_KEY, JSON.stringify(next));
      window.dispatchEvent(new CustomEvent(USAGE_EVENT));
    } catch {
      // ignore storage failure
    }
  }
  return next;
}

export function resetDailyQuotaUsage(): DailyQuotaUsage {
  const fresh = emptyUsage();
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(USAGE_KEY, JSON.stringify(fresh));
      window.dispatchEvent(new CustomEvent(USAGE_EVENT));
    } catch {
      // ignore
    }
  }
  return fresh;
}

export function subscribeQuotaUpdates(cb: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const handler = () => cb();
  window.addEventListener(USAGE_EVENT, handler);
  window.addEventListener('storage', handler);
  return () => {
    window.removeEventListener(USAGE_EVENT, handler);
    window.removeEventListener('storage', handler);
  };
}

export function getQuotaPressureRatio(): number {
  const prefs = loadQuotaPrefs();
  const usage = loadDailyQuotaUsage();
  return Math.min(1.5, usage.totalTokens / Math.max(20_000, prefs.dailyTokenBudget));
}
