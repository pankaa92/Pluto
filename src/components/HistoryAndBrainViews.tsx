import React, { useEffect, useState } from 'react';
import {
  Check,
  Cpu,
  Gauge,
  Globe,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  Trash2,
  Volume2,
} from 'lucide-react';
import { DEFAULT_JARVIS_SETTINGS, type ConversationThread, type JarvisSettings } from '../types/jarvis';
import { pickIndianBrowserVoice } from '../lib/voiceUtils';
import {
  loadDailyQuotaUsage,
  loadQuotaPrefs,
  resetDailyQuotaUsage,
  saveQuotaPrefs,
  subscribeQuotaUpdates,
  type DailyQuotaUsage,
  type QuotaPreferences,
  type VoiceQuotaMode,
} from '../lib/quotaTracker';

interface HistoryProps {
  conversations: ConversationThread[];
  activeId: string | null;
  onSelectThread: (id: string) => void;
  onNewThread: () => void;
  onDeleteThread: (id: string) => void;
}

export const ConversationHistoryView: React.FC<HistoryProps> = ({
  conversations,
  activeId,
  onSelectThread,
  onNewThread,
  onDeleteThread,
}) => {
  const [search, setSearch] = useState('');

  const filtered = conversations.filter(
    (c) =>
      c.title.toLowerCase().includes(search.toLowerCase()) ||
      c.lastMessagePreview.toLowerCase().includes(search.toLowerCase())
  );

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
              Conversation History
            </h1>
            <p className="mt-1 text-sm text-[#91A5BE]">
              Synchronized sessions across Web, Desktop, and Mobile devices.
            </p>
          </div>
          <button
            type="button"
            onClick={onNewThread}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            New Conversation
          </button>
        </div>

        <div className="relative">
          <Search className="w-4 h-4 text-[#91A5BE] absolute left-3.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search conversations…"
            className="w-full jarvis-surface rounded-xl pl-10 pr-4 py-2.5 text-sm text-[#F3F8FF] placeholder-[#91A5BE]/60 focus:outline-none focus:border-[#00D9FF]"
          />
        </div>

        {filtered.length === 0 ? (
          <div className="jarvis-surface rounded-2xl p-8 text-center space-y-3">
            <MessageSquare className="w-8 h-8 text-[#00D9FF]/60 mx-auto" />
            <p className="text-sm text-[#F3F8FF] font-medium">
              {conversations.length === 0
                ? 'No saved conversations yet'
                : 'No matching conversations found'}
            </p>
            <p className="text-xs text-[#91A5BE]">
              Start a conversation in PLUTO Home to sync transcripts here automatically.
            </p>
          </div>
        ) : (
          <div className="divide-y divide-[#00D9FF]/12 jarvis-surface rounded-2xl overflow-hidden">
            {filtered.map((conv) => (
              <div
                key={conv.id}
                className={`p-4 flex items-center justify-between gap-4 hover:bg-[#14243A]/60 transition-colors ${
                  conv.id === activeId ? 'bg-[#14243A]/80' : ''
                }`}
              >
                <button
                  type="button"
                  onClick={() => onSelectThread(conv.id)}
                  className="flex-1 text-left min-w-0 cursor-pointer"
                >
                  <div className="flex items-center gap-2 text-xs text-[#91A5BE]">
                    <span className="capitalize text-[#00D9FF]">{conv.platform}</span>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono-tabular">{conv.messageCount} messages</span>
                  </div>
                  <p className="mt-1 text-sm font-medium text-[#F3F8FF] truncate">
                    {conv.title}
                  </p>
                  <p className="mt-0.5 text-xs text-[#91A5BE] truncate">
                    {conv.lastMessagePreview}
                  </p>
                </button>
                <button
                  type="button"
                  onClick={() => onDeleteThread(conv.id)}
                  aria-label="Delete conversation"
                  className="p-2 rounded-lg text-[#91A5BE] hover:text-[#EF4444] hover:bg-[#080D18]/60 transition-colors cursor-pointer shrink-0"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};

interface BrainProps {
  settings: JarvisSettings;
  onSaveSettings: (patch: Partial<JarvisSettings>) => Promise<void>;
  localAiConnected: boolean;
  onTestLocalAi: (endpoint: string) => Promise<boolean>;
}

const VOICES: Array<{ id: JarvisSettings['voiceName']; desc: string }> = [
  { id: 'Charon', desc: 'Composed, warm Indian analytical voice' },
  { id: 'Fenrir', desc: 'Crisp, confident Indian technical timbre' },
  { id: 'Puck', desc: 'Light, responsive Indian conversational delivery' },
  { id: 'Kore', desc: 'Clear, balanced Indian studio briefing voice' },
  { id: 'Zephyr', desc: 'Calm, natural Indian ambient assistant' },
];

const LANGUAGE_MODES: Array<{
  id: JarvisSettings['languageMode'];
  title: string;
  desc: string;
}> = [
  {
    id: 'hinglish_auto',
    title: 'Hinglish + English (1st Priority)',
    desc: 'Hinglish native priority — automatically replies in Hindi/Hinglish or English based on whichever you speak first.',
  },
  {
    id: 'english',
    title: 'English Only',
    desc: 'Responds strictly in crisp, conversational English.',
  },
  {
    id: 'hindi',
    title: 'Hindi / Hinglish',
    desc: 'Always responds in natural conversational Hindi / Hinglish.',
  },
];

export const AIBrainView: React.FC<BrainProps> = ({
  settings,
  onSaveSettings,
  localAiConnected,
  onTestLocalAi,
}) => {
  const [draft, setDraft] = useState<JarvisSettings>(settings);
  const [saving, setSaving] = useState(false);
  const [savedToast, setSavedToast] = useState(false);
  const [testingLocal, setTestingLocal] = useState(false);
  const [previewingVoice, setPreviewingVoice] = useState(false);
  const [quotaPrefs, setQuotaPrefs] = useState<QuotaPreferences>(() => loadQuotaPrefs());
  const [quotaUsage, setQuotaUsage] = useState<DailyQuotaUsage>(() => loadDailyQuotaUsage());
  const [providers, setProviders] = useState<{
    gemini: boolean;
    groq: boolean;
    openrouter: boolean;
    liveVoice: boolean;
  } | null>(null);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    const refresh = () => {
      setQuotaPrefs(loadQuotaPrefs());
      setQuotaUsage(loadDailyQuotaUsage());
    };
    return subscribeQuotaUpdates(refresh);
  }, []);

  useEffect(() => {
    let active = true;
    fetch('/api/pluto/providers')
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (active && data) setProviders(data);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const handleSave = async () => {
    setSaving(true);
    await onSaveSettings(draft);
    setSaving(false);
    setSavedToast(true);
    setTimeout(() => setSavedToast(false), 2000);
  };

  const handleVoicePreview = async () => {
    setPreviewingVoice(true);
    const sampleText =
      draft.languageMode === 'english'
        ? 'Hello, PLUTO is ready. Always Ready, Always Intelligent — how can I help you today?'
        : 'Ji, PLUTO ready hai. Hinglish aur English dono mein baat kar sakte hain, bataiye kya karna hai?';
    const rate = Math.min(1.5, Math.max(0.75, draft.voiceRate || 1.05));
    try {
      const resp = await fetch('/api/pluto/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: sampleText,
          voiceName: draft.voiceName,
          voiceStyle: draft.voiceStyle,
          voiceRate: rate,
        }),
      });
      const data = await resp.json().catch(() => ({}));
      if (resp.ok && data.audioBase64) {
        const audio = new Audio(`data:audio/wav;base64,${data.audioBase64}`);
        audio.playbackRate = rate;
        await audio.play();
      } else if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
        window.speechSynthesis.cancel();
        const preferHindi = draft.languageMode !== 'english';
        const indianVoice = pickIndianBrowserVoice(preferHindi);
        const utter = new SpeechSynthesisUtterance(sampleText);
        if (indianVoice) utter.voice = indianVoice;
        utter.lang = indianVoice?.lang || (preferHindi ? 'hi-IN' : 'en-IN');
        utter.rate = rate;
        window.speechSynthesis.speak(utter);
      }
    } finally {
      setPreviewingVoice(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
              AI Brain & Voice Matrix
            </h1>
            <p className="mt-1 text-sm text-[#91A5BE]">
              Configure hybrid cloud/local routing, reasoning depth, and voice persona.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Check className="w-4 h-4" />
            {savedToast ? 'Saved' : saving ? 'Saving…' : 'Save Configuration'}
          </button>
        </div>

        {/* Routing Mode */}
        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
              Hybrid Routing Policy
            </h2>
            <span className="text-xs text-[#91A5BE]">
              {draft.brainMode === 'hybrid'
                ? 'Cloud + Local Fallback'
                : draft.brainMode === 'online'
                ? 'Cloud Priority'
                : 'Local Node Priority'}
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {(['hybrid', 'online', 'local'] as const).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setDraft({ ...draft, brainMode: mode })}
                className={`p-3.5 rounded-xl text-left border transition-colors cursor-pointer ${
                  draft.brainMode === mode
                    ? 'bg-[#14243A] border-[#00D9FF] text-[#F3F8FF]'
                    : 'bg-[#080D18]/50 border-[#00D9FF]/15 text-[#91A5BE] hover:text-[#F3F8FF]'
                }`}
              >
                <p className="text-sm font-medium capitalize">{mode} Mode</p>
                <p className="mt-1 text-xs text-[#91A5BE]">
                  {mode === 'hybrid'
                    ? 'Routes sensitive local automation to desktop service & complex tasks to Gemini 4.'
                    : mode === 'online'
                    ? 'Full multimodal reasoning, Search grounding, and function calling.'
                    : 'Prioritizes local Ollama / Python endpoint when reachable.'}
                </p>
              </button>
            ))}
          </div>
        </section>

        {/* Online & Local Engines */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <section className="jarvis-surface rounded-2xl p-5 space-y-4">
            <div className="flex items-center gap-2 text-[#00D9FF]">
              <Globe className="w-4 h-4" />
              <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
                Online Cloud Engine
              </h2>
            </div>

            <div className="space-y-3">
              <div>
                <span className="block text-xs text-[#91A5BE] mb-1.5">
                  Active Model & Speed
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {(
                    [
                      { id: 'smart-auto', label: 'Smart Auto' },
                      { id: 'gemini-4-hydrogen', label: 'Hydrogen' },
                      { id: 'gemini-3.5-flash-lite', label: 'Flash-Lite' },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => setDraft({ ...draft, onlineModel: m.id })}
                      className={`py-2 px-2.5 rounded-lg text-xs font-medium border cursor-pointer truncate ${
                        draft.onlineModel === m.id
                          ? 'bg-[#14243A] border-[#00D9FF] text-[#75ECFF]'
                          : 'bg-[#080D18] border-[#00D9FF]/15 text-[#91A5BE]'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-[11px] text-[#91A5BE]">
                  {draft.onlineModel === 'smart-auto'
                    ? 'Routes everyday chat & voice to Flash-Lite, and coding, vision, and deep reasoning to Hydrogen.'
                    : draft.onlineModel === 'gemini-3.5-flash-lite'
                    ? 'Maximum speed and lowest daily token burn across all text & voice turns.'
                    : 'Prioritizes Gemini 4 Hydrogen for maximum reasoning depth.'}
                </p>
              </div>

              <div>
                <span className="block text-xs text-[#91A5BE] mb-1.5">
                  Reasoning Depth
                </span>
                <div className="grid grid-cols-3 gap-2">
                  {(['LOW', 'MEDIUM', 'HIGH'] as const).map((lvl) => (
                    <button
                      key={lvl}
                      type="button"
                      onClick={() => setDraft({ ...draft, thinkingLevel: lvl })}
                      className={`py-2 rounded-lg text-xs font-medium border cursor-pointer ${
                        draft.thinkingLevel === lvl
                          ? 'bg-[#14243A] border-[#00D9FF] text-[#75ECFF]'
                          : 'bg-[#080D18] border-[#00D9FF]/15 text-[#91A5BE]'
                      }`}
                    >
                      {lvl}
                    </button>
                  ))}
                </div>
              </div>

              <label className="flex items-center justify-between pt-2 cursor-pointer">
                <span className="text-xs text-[#F3F8FF]">
                  Live Web Search Grounding
                </span>
                <input
                  type="checkbox"
                  checked={draft.groundingEnabled}
                  onChange={(e) =>
                    setDraft({ ...draft, groundingEnabled: e.target.checked })
                  }
                  className="accent-[#00D9FF] w-4 h-4"
                />
              </label>
            </div>
          </section>

          <section className="jarvis-surface rounded-2xl p-5 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-[#3478F6]">
                <Cpu className="w-4 h-4" />
                <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
                  Local AI Bridge
                </h2>
              </div>
              <span
                className={`text-xs font-medium ${
                  localAiConnected ? 'text-[#22C55E]' : 'text-[#91A5BE]'
                }`}
              >
                {localAiConnected ? 'Connected' : 'Not Detected'}
              </span>
            </div>

            <div className="space-y-3">
              <label className="block text-xs text-[#91A5BE]">
                Local Endpoint (Ollama / Python Service)
                <input
                  type="text"
                  value={draft.localEndpoint}
                  onChange={(e) => setDraft({ ...draft, localEndpoint: e.target.value })}
                  className="mt-1.5 w-full rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-sm text-[#F3F8FF] font-mono-tabular focus:outline-none focus:border-[#00D9FF]"
                />
              </label>

              <label className="block text-xs text-[#91A5BE]">
                Local Model Identifier
                <input
                  type="text"
                  value={draft.localModel}
                  onChange={(e) => setDraft({ ...draft, localModel: e.target.value })}
                  className="mt-1.5 w-full rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-sm text-[#F3F8FF] font-mono-tabular focus:outline-none focus:border-[#00D9FF]"
                />
              </label>

              <button
                type="button"
                onClick={async () => {
                  setTestingLocal(true);
                  await onTestLocalAi(draft.localEndpoint);
                  setTestingLocal(false);
                }}
                disabled={testingLocal}
                className="inline-flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[#14243A] border border-[#00D9FF]/25 text-xs font-medium text-[#75ECFF] hover:border-[#00D9FF] cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${testingLocal ? 'animate-spin' : ''}`} />
                Test Local Endpoint
              </button>
            </div>
          </section>
        </div>

        {/* Daily Token & Quota Optimizer */}
        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Gauge className="w-4 h-4 text-[#00D9FF]" />
              <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
                Daily Token & Quota Optimizer
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setQuotaUsage(resetDailyQuotaUsage())}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#080D18] border border-[#00D9FF]/20 text-[11px] text-[#91A5BE] hover:text-[#F3F8FF] cursor-pointer self-start sm:self-auto"
            >
              <RotateCcw className="w-3 h-3" />
              Reset Today
            </button>
          </div>

          <div className="rounded-xl bg-[#080D18]/70 border border-[#00D9FF]/15 p-4 space-y-3">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#91A5BE]">Today&apos;s Token Budget</span>
              <span className="font-mono-tabular text-[#F3F8FF]">
                {quotaUsage.totalTokens.toLocaleString()} / {quotaPrefs.dailyTokenBudget.toLocaleString()} tokens (
                {Math.min(100, Math.round((quotaUsage.totalTokens / Math.max(1, quotaPrefs.dailyTokenBudget)) * 100))}%)
              </span>
            </div>
            <div className="h-2 rounded-full bg-[#101A2B] overflow-hidden">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  quotaUsage.totalTokens / quotaPrefs.dailyTokenBudget >= 0.85
                    ? 'bg-[#F59E0B]'
                    : 'bg-gradient-to-r from-[#00D9FF] to-[#3478F6]'
                }`}
                style={{
                  width: `${Math.min(
                    100,
                    Math.round((quotaUsage.totalTokens / Math.max(1, quotaPrefs.dailyTokenBudget)) * 100)
                  )}%`,
                }}
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1">
              <div className="rounded-lg bg-[#101A2B]/80 px-3 py-2">
                <p className="text-[11px] text-[#91A5BE]">Tokens Saved</p>
                <p className="mt-0.5 font-mono-tabular text-sm font-semibold text-[#22C55E]">
                  +{quotaUsage.estimatedSavedTokens.toLocaleString()}
                </p>
              </div>
              <div className="rounded-lg bg-[#101A2B]/80 px-3 py-2">
                <p className="text-[11px] text-[#91A5BE]">Fast / Deep Turns</p>
                <p className="mt-0.5 font-mono-tabular text-sm font-semibold text-[#75ECFF]">
                  {quotaUsage.liteCalls} / {quotaUsage.hydrogenCalls}
                </p>
              </div>
              <div className="rounded-lg bg-[#101A2B]/80 px-3 py-2">
                <p className="text-[11px] text-[#91A5BE]">TTS Saved / Cached</p>
                <p className="mt-0.5 font-mono-tabular text-sm font-semibold text-[#00D9FF]">
                  {quotaUsage.ttsCallsSaved} ({quotaUsage.cacheHits} cached)
                </p>
              </div>
              <div className="rounded-lg bg-[#101A2B]/80 px-3 py-2">
                <p className="text-[11px] text-[#91A5BE]">Local Offloads</p>
                <p className="mt-0.5 font-mono-tabular text-sm font-semibold text-[#F3F8FF]">
                  {quotaUsage.localCalls}
                </p>
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-3">
              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <span className="block text-xs font-medium text-[#F3F8FF]">
                    Adaptive Quota Saver
                  </span>
                  <span className="block text-[11px] text-[#91A5BE]">
                    Uses Flash-Lite for quick chat/voice and reserves Hydrogen for complex work.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={quotaPrefs.quotaSaverEnabled}
                  onChange={(e) =>
                    setQuotaPrefs(saveQuotaPrefs({ quotaSaverEnabled: e.target.checked }))
                  }
                  className="accent-[#00D9FF] w-4 h-4 mt-0.5 shrink-0"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <span className="block text-xs font-medium text-[#F3F8FF]">
                    Context & Tool Compaction
                  </span>
                  <span className="block text-[11px] text-[#91A5BE]">
                    Summarizes older turns and attaches only relevant workspace tools (~45% fewer input tokens).
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={quotaPrefs.contextCompaction}
                  onChange={(e) =>
                    setQuotaPrefs(saveQuotaPrefs({ contextCompaction: e.target.checked }))
                  }
                  className="accent-[#00D9FF] w-4 h-4 mt-0.5 shrink-0"
                />
              </label>

              <label className="flex items-start justify-between gap-3 cursor-pointer">
                <div>
                  <span className="block text-xs font-medium text-[#F3F8FF]">
                    Local Offload on High Usage
                  </span>
                  <span className="block text-[11px] text-[#91A5BE]">
                    Offloads casual text chat to local Ollama when daily usage passes 75%.
                  </span>
                </div>
                <input
                  type="checkbox"
                  checked={quotaPrefs.localOffloadEnabled}
                  onChange={(e) =>
                    setQuotaPrefs(saveQuotaPrefs({ localOffloadEnabled: e.target.checked }))
                  }
                  className="accent-[#00D9FF] w-4 h-4 mt-0.5 shrink-0"
                />
              </label>
            </div>

            <div className="space-y-3">
              <div>
                <span className="block text-xs font-medium text-[#F3F8FF] mb-1.5">
                  Daily Token Budget Target
                </span>
                <div className="grid grid-cols-4 gap-1.5">
                  {[50_000, 150_000, 300_000, 500_000].map((target) => (
                    <button
                      key={target}
                      type="button"
                      onClick={() => setQuotaPrefs(saveQuotaPrefs({ dailyTokenBudget: target }))}
                      className={`py-1.5 rounded-lg text-xs font-mono-tabular border cursor-pointer ${
                        quotaPrefs.dailyTokenBudget === target
                          ? 'bg-[#14243A] border-[#00D9FF] text-[#75ECFF]'
                          : 'bg-[#080D18] border-[#00D9FF]/15 text-[#91A5BE]'
                      }`}
                    >
                      {target / 1000}K
                    </button>
                  ))}
                </div>
              </div>

              <div>
                <span className="block text-xs font-medium text-[#F3F8FF] mb-1.5">
                  Voice Quota Mode
                </span>
                <div className="grid grid-cols-3 gap-1.5">
                  {(
                    [
                      { id: 'smart', label: 'Smart Mix' },
                      { id: 'always_cloud', label: 'Always Cloud' },
                      { id: 'device_only', label: 'Zero Quota' },
                    ] as Array<{ id: VoiceQuotaMode; label: string }>
                  ).map((mode) => (
                    <button
                      key={mode.id}
                      type="button"
                      onClick={() => setQuotaPrefs(saveQuotaPrefs({ voiceQuotaMode: mode.id }))}
                      className={`py-1.5 px-2 rounded-lg text-xs font-medium border cursor-pointer truncate ${
                        quotaPrefs.voiceQuotaMode === mode.id
                          ? 'bg-[#14243A] border-[#00D9FF] text-[#75ECFF]'
                          : 'bg-[#080D18] border-[#00D9FF]/15 text-[#91A5BE]'
                      }`}
                    >
                      {mode.label}
                    </button>
                  ))}
                </div>
                <p className="mt-1 text-[11px] text-[#91A5BE] flex items-center gap-1">
                  <Sparkles className="w-3 h-3 text-[#00D9FF] shrink-0" />
                  <span>
                    Smart Mix batches voice sentences, caches replays, and saves cloud TTS for full answers.
                  </span>
                </p>
              </div>
            </div>
          </div>

          {providers && (
            <div className="rounded-xl bg-[#080D18]/70 border border-[#00D9FF]/12 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
              <span className="text-[11px] font-medium text-[#91A5BE]">
                Free-Tier Fallback Pool (Server-Configured)
              </span>
              <div className="flex flex-wrap items-center gap-3 text-[11px]">
                <span className={providers.gemini ? 'text-[#22C55E]' : 'text-[#91A5BE]'}>
                  Gemini {providers.gemini ? 'Active' : 'Off'}
                </span>
                <span className={providers.groq ? 'text-[#22C55E]' : 'text-[#91A5BE]'}>
                  Groq {providers.groq ? 'Ready' : 'Optional'}
                </span>
                <span className={providers.openrouter ? 'text-[#22C55E]' : 'text-[#91A5BE]'}>
                  OpenRouter {providers.openrouter ? 'Ready' : 'Optional'}
                </span>
                <span className={localAiConnected ? 'text-[#22C55E]' : 'text-[#91A5BE]'}>
                  Ollama {localAiConnected ? 'Connected' : 'Standby'}
                </span>
              </div>
            </div>
          )}
        </section>

        {/* Language Priority */}
        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
              Language Priority
            </h2>
            <span className="text-xs text-[#91A5BE]">
              1st Priority: Hinglish + First-Heard Mirroring
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            {LANGUAGE_MODES.map((lang) => (
              <button
                key={lang.id}
                type="button"
                onClick={() => setDraft({ ...draft, languageMode: lang.id })}
                className={`p-3.5 rounded-xl text-left border transition-colors cursor-pointer ${
                  (draft.languageMode || 'hinglish_auto') === lang.id
                    ? 'bg-[#14243A] border-[#00D9FF] text-[#F3F8FF]'
                    : 'bg-[#080D18]/50 border-[#00D9FF]/15 text-[#91A5BE] hover:text-[#F3F8FF]'
                }`}
              >
                <p className="text-sm font-medium">{lang.title}</p>
                <p className="mt-1 text-xs text-[#91A5BE]">{lang.desc}</p>
              </button>
            ))}
          </div>
        </section>

        {/* Voice Preferences */}
        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
              Voice Synthesis Preferences
            </h2>
            <button
              type="button"
              onClick={handleVoicePreview}
              disabled={previewingVoice}
              className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-lg bg-[#14243A] border border-[#00D9FF]/30 text-xs font-medium text-[#75ECFF] hover:border-[#00D9FF] cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" />
              {previewingVoice ? 'Synthesizing…' : 'Test Voice'}
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {VOICES.map((v) => (
              <button
                key={v.id}
                type="button"
                onClick={() => setDraft({ ...draft, voiceName: v.id })}
                className={`p-3 rounded-xl text-left border cursor-pointer ${
                  draft.voiceName === v.id
                    ? 'bg-[#14243A] border-[#00D9FF] text-[#F3F8FF]'
                    : 'bg-[#080D18]/50 border-[#00D9FF]/15 text-[#91A5BE]'
                }`}
              >
                <p className="text-sm font-medium">{v.id}</p>
                <p className="mt-0.5 text-[11px] text-[#91A5BE]">{v.desc}</p>
              </button>
            ))}
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="text-[#91A5BE]">Speaking Speed</span>
              <span className="font-mono-tabular text-[#75ECFF]">
                {(draft.voiceRate || 1.05).toFixed(2)}x
              </span>
            </div>
            <div className="flex flex-col sm:flex-row sm:items-center gap-3">
              <input
                type="range"
                min={0.75}
                max={1.45}
                step={0.05}
                value={draft.voiceRate || 1.05}
                onChange={(e) =>
                  setDraft({ ...draft, voiceRate: Number(e.target.value) })
                }
                aria-label="Speaking speed"
                className="flex-1 accent-[#00D9FF] cursor-pointer"
              />
              <div className="flex items-center gap-1.5 shrink-0">
                {[
                  { label: 'Calm', rate: 0.9 },
                  { label: 'Natural', rate: 1.05 },
                  { label: 'Brisk', rate: 1.2 },
                  { label: 'Fast', rate: 1.35 },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => setDraft({ ...draft, voiceRate: preset.rate })}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-medium border cursor-pointer whitespace-nowrap ${
                      Math.abs((draft.voiceRate || 1.05) - preset.rate) < 0.03
                        ? 'bg-[#14243A] border-[#00D9FF] text-[#75ECFF]'
                        : 'bg-[#080D18] border-[#00D9FF]/15 text-[#91A5BE] hover:text-[#F3F8FF]'
                    }`}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-[#91A5BE]">Voice Direction Style</span>
              <button
                type="button"
                onClick={() =>
                  setDraft({ ...draft, voiceStyle: DEFAULT_JARVIS_SETTINGS.voiceStyle })
                }
                className="text-[11px] text-[#00D9FF] hover:text-[#75ECFF] cursor-pointer whitespace-nowrap"
              >
                Use Indian Accent Preset
              </button>
            </div>
            <input
              type="text"
              value={draft.voiceStyle}
              onChange={(e) => setDraft({ ...draft, voiceStyle: e.target.value })}
              aria-label="Voice Direction Style"
              className="w-full rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
          </div>

          <label className="flex items-center justify-between pt-1 cursor-pointer">
            <span className="text-xs text-[#F3F8FF]">
              Automatically speak PLUTO replies
            </span>
            <input
              type="checkbox"
              checked={draft.autoSpeak}
              onChange={(e) => setDraft({ ...draft, autoSpeak: e.target.checked })}
              className="accent-[#00D9FF] w-4 h-4"
            />
          </label>
        </section>
      </div>
    </div>
  );
};
