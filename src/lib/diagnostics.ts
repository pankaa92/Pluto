/**
 * PLUTO Self-Diagnostics & Fix-Location Engine
 * Captures sanitized runtime, API, voice/mic, Live Call, TTS, and desktop-agent errors locally
 * (never stores raw audio, prompts, or secrets) and maps known failure patterns to the exact
 * module/file where a fix is needed—even offline or when an API key is missing.
 */

export type DiagnosticCategory =
  | 'api'
  | 'voice'
  | 'wake_word'
  | 'tts'
  | 'live_call'
  | 'desktop_agent'
  | 'runtime'
  | 'storage';

export type DiagnosticSeverity = 'info' | 'warning' | 'critical';

export interface DiagnosticEvent {
  id: string;
  ts: number;
  category: DiagnosticCategory;
  severity: DiagnosticSeverity;
  code?: string;
  message: string;
  source?: string;
  device?: 'mobile' | 'desktop';
  count: number;
}

export interface FixLocation {
  file: string;
  area: string;
  reason: string;
  suggestedCheck: string;
}

export interface DiagnosisReport {
  summary: string;
  severity: DiagnosticSeverity;
  rootCause: string;
  whereToFix: FixLocation[];
  nextSteps: string[];
  analyzedBy: 'ai' | 'local';
  generatedAt: number;
}

const STORAGE_KEY = 'pluto_diagnostics_v1';
const MAX_EVENTS = 40;

let listeners: Array<(events: DiagnosticEvent[]) => void> = [];
let memoryEvents: DiagnosticEvent[] | null = null;
let globalCaptureInstalled = false;

function detectDevice(): 'mobile' | 'desktop' {
  if (typeof navigator === 'undefined') return 'desktop';
  return /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')
    ? 'mobile'
    : 'desktop';
}

export function sanitizeDiagnosticText(input: unknown, maxLen = 280): string {
  const raw = String(input ?? '').replace(/\s+/g, ' ').trim();
  if (!raw) return '';
  return raw
    .replace(/AIza[0-9A-Za-z_-]{16,}/g, '[REDACTED_API_KEY]')
    .replace(/sk-[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/gsk_[0-9A-Za-z_-]{16,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[0-9A-Za-z._-]+/gi, 'Bearer [REDACTED]')
    .replace(/(token|key|secret|password)=([^&\s]+)/gi, '$1=[REDACTED]')
    .slice(0, maxLen);
}

function loadEvents(): DiagnosticEvent[] {
  if (memoryEvents !== null) return memoryEvents;
  if (typeof window === 'undefined' || !window.localStorage) {
    memoryEvents = [];
    return memoryEvents;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      memoryEvents = [];
      return memoryEvents;
    }
    const parsed = JSON.parse(raw);
    memoryEvents = Array.isArray(parsed)
      ? parsed.filter((e) => e && typeof e.message === 'string' && typeof e.ts === 'number').slice(0, MAX_EVENTS)
      : [];
  } catch {
    memoryEvents = [];
  }
  return memoryEvents;
}

function persistEvents(events: DiagnosticEvent[]): void {
  memoryEvents = events;
  try {
    if (typeof window !== 'undefined' && window.localStorage) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(events));
    }
  } catch {
    // ignore storage quota errors
  }
  for (const fn of listeners) {
    try {
      fn(events);
    } catch {
      // ignore subscriber errors
    }
  }
}

export function getDiagnosticEvents(): DiagnosticEvent[] {
  return [...loadEvents()];
}

export function subscribeDiagnostics(fn: (events: DiagnosticEvent[]) => void): () => void {
  listeners.push(fn);
  fn(getDiagnosticEvents());
  return () => {
    listeners = listeners.filter((l) => l !== fn);
  };
}

export function clearDiagnostics(): void {
  persistEvents([]);
}

export function recordDiagnostic(entry: {
  category: DiagnosticCategory;
  severity?: DiagnosticSeverity;
  code?: string;
  message: string;
  source?: string;
}): void {
  const cleanMsg = sanitizeDiagnosticText(entry.message, 280);
  if (!cleanMsg) return;
  const cleanSource = entry.source ? sanitizeDiagnosticText(entry.source, 160) : undefined;
  const cleanCode = entry.code ? sanitizeDiagnosticText(entry.code, 48) : undefined;
  const severity: DiagnosticSeverity = entry.severity || 'warning';
  const now = Date.now();
  const current = loadEvents();

  // Deduplicate identical recent errors (within 2 minutes) so loops don't drown out real root causes
  const existingIdx = current.findIndex(
    (e) =>
      e.category === entry.category &&
      e.message === cleanMsg &&
      e.code === cleanCode &&
      now - e.ts < 120_000
  );

  let next: DiagnosticEvent[];
  if (existingIdx >= 0) {
    const existing = current[existingIdx];
    const updated: DiagnosticEvent = {
      ...existing,
      ts: now,
      count: existing.count + 1,
      source: cleanSource || existing.source,
    };
    next = [updated, ...current.filter((_, idx) => idx !== existingIdx)].slice(0, MAX_EVENTS);
  } else {
    const created: DiagnosticEvent = {
      id: `d_${now}_${Math.random().toString(36).slice(2, 7)}`,
      ts: now,
      category: entry.category,
      severity,
      code: cleanCode,
      message: cleanMsg,
      source: cleanSource,
      device: detectDevice(),
      count: 1,
    };
    next = [created, ...current].slice(0, MAX_EVENTS);
  }
  persistEvents(next);
}

/**
 * Installs lightweight global runtime error & unhandled promise rejection listeners once.
 */
export function installGlobalErrorCapture(): void {
  if (globalCaptureInstalled || typeof window === 'undefined') return;
  globalCaptureInstalled = true;

  window.addEventListener('error', (ev) => {
    const msg = ev.error?.message || ev.message || 'Unhandled runtime error';
    // Ignore benign browser WebSocket HMR / ResizeObserver noise
    if (/ResizeObserver loop|WebSocket.*3000|script error\.?$/i.test(msg)) return;
    const src = ev.filename
      ? `${ev.filename.split('/').slice(-2).join('/')}:${ev.lineno || 0}`
      : undefined;
    recordDiagnostic({
      category: 'runtime',
      severity: 'critical',
      code: ev.error?.name || 'Error',
      message: msg,
      source: src,
    });
  });

  window.addEventListener('unhandledrejection', (ev) => {
    const reason = ev.reason as { name?: string; message?: string } | string | undefined;
    const msg =
      typeof reason === 'string'
        ? reason
        : reason?.message || 'Unhandled promise rejection';
    if (/AbortError|aborted|ResizeObserver/i.test(msg)) return;
    recordDiagnostic({
      category: 'runtime',
      severity: 'warning',
      code: typeof reason === 'object' ? reason?.name : 'PromiseRejection',
      message: msg,
    });
  });
}

/**
 * Fast offline heuristic mapping from known PLUTO error signatures to the exact file/area needing a fix.
 */
export function diagnoseLocally(events: DiagnosticEvent[] = getDiagnosticEvents(), userNote = ''): DiagnosisReport {
  if (events.length === 0 && !userNote.trim()) {
    return {
      summary: 'No recent errors recorded — PLUTO looks healthy right now.',
      severity: 'info',
      rootCause: 'No runtime, API, voice, TTS, or desktop-agent failures have been captured in this session.',
      whereToFix: [],
      nextSteps: [
        'If something felt off, describe it in the box above and tap Diagnose Issue.',
      ],
      analyzedBy: 'local',
      generatedAt: Date.now(),
    };
  }

  const combined = `${userNote} ${events.map((e) => `${e.category} ${e.code || ''} ${e.message} ${e.source || ''}`).join(' | ')}`.toLowerCase();
  const whereToFix: FixLocation[] = [];
  const nextSteps: string[] = [];
  let severity: DiagnosticSeverity = events.some((e) => e.severity === 'critical') ? 'critical' : 'warning';
  let summary = events[0]?.message || userNote.trim();
  let rootCause = 'Detected one or more issues in the recent diagnostic log.';

  const pushFix = (fix: FixLocation) => {
    if (!whereToFix.some((f) => f.file === fix.file && f.area === fix.area)) {
      whereToFix.push(fix);
    }
  };

  if (/gemini_api_key.*not configured|hasgeminikey.*false|api key.*missing/i.test(combined)) {
    severity = 'critical';
    summary = 'Gemini API key is missing in the deployed backend environment.';
    rootCause = 'The Cloudflare Worker (or server) cannot call Gemini because GEMINI_API_KEY is not set as a Production secret.';
    pushFix({
      file: 'wrangler.toml / Cloudflare Dashboard',
      area: 'Variables and Secrets (Production)',
      reason: 'Missing GEMINI_API_KEY secret in worker runtime.',
      suggestedCheck: 'Add GEMINI_API_KEY as a Secret under Workers & Pages → pluto-personal-ai → Settings → Variables and Secrets, then Save & Deploy.',
    });
    pushFix({
      file: 'worker/index.ts',
      area: 'env.GEMINI_API_KEY check & /api/health',
      reason: 'Returns 500 when the secret binding is absent.',
      suggestedCheck: 'Open https://<your-domain>/api/health and confirm hasGeminiKey is true.',
    });
    nextSteps.push('Verify /api/health returns hasGeminiKey: true after deploying.');
  }

  if (/429|rate limit|quota|resource_exhausted|too many requests/i.test(combined)) {
    summary = 'AI or TTS API hit a rate limit / quota cap (HTTP 429).';
    rootCause = 'Too many requests in a short window or daily free-tier quota reached on Gemini.';
    pushFix({
      file: 'server.ts / worker/index.ts',
      area: 'Model cascade & cooldown handling',
      reason: 'Requests hit rate limits on primary Gemini model or TTS.',
      suggestedCheck: 'Check model cooldown fallback (gemini-3.5-flash-lite → fallback providers) or add GROQ_API_KEY / OPENROUTER_API_KEY.',
    });
    pushFix({
      file: 'src/lib/quotaTracker.ts',
      area: 'Quota Saver threshold',
      reason: 'Higher request volume triggers more frequent voice/chat calls.',
      suggestedCheck: 'Enable Quota Saver in Settings to cut tokens and fall back smoothly to device speech.',
    });
    nextSteps.push('Wait ~60 seconds or configure a fallback provider key.');
  }

  if (/notallowederror|permissiondenied|microphone permission|mic.*denied|notreadableerror|trackstarterror|audiocontext.*suspend|no speech heard|mediarecorder/i.test(combined)) {
    summary = 'Microphone capture or mobile wake-word handoff encountered a device/audio error.';
    rootCause = 'Either mic permission is blocked, the wake-word listener was still holding the mic, MediaRecorder format failed, or mobile AudioContext stayed suspended.';
    pushFix({
      file: 'src/components/CommandCenter.tsx',
      area: 'startVoiceCapture() & triggerWakeAck()',
      reason: 'Controls wake-word release timing, NotReadableError retry, MediaRecorder mimeType selection, and suspended AudioContext fallback.',
      suggestedCheck: 'Verify the mobile browser granted microphone access, test tapping the orb directly vs wake word, and check if vadSuspended triggered.',
    });
    nextSteps.push('Check site Microphone permission in mobile browser settings and redeploy if testing an older Cloudflare build.');
  }

  if (/thank you|phantom|hallucinat|off.?topic|wrong topic|topic/i.test(combined)) {
    summary = 'Voice transcript or topic-continuity issue detected.';
    rootCause = 'Ambient room hum/echo may have caused a phantom transcript, or a short follow-up phrase may have triggered a topic shift that dropped history.';
    pushFix({
      file: 'src/lib/voiceIdentity.ts',
      area: 'isPhantomAudioTranscript() & noise filters',
      reason: 'Filters silence hallucinations ("Thank you", "Thanks for watching", etc.) and non-speech clicks/hum.',
      suggestedCheck: 'Check if a new phantom phrase needs to be added to isPhantomAudioTranscript().',
    });
    pushFix({
      file: 'server.ts & worker/index.ts',
      area: 'IMPLICIT_ATTRIBUTE_FOLLOWUP_RE & analyzeTurnTopic()',
      reason: 'Decides whether a short follow-up keeps the active topic or resets history.',
      suggestedCheck: 'Add the missed Hinglish/English follow-up phrase to IMPLICIT_ATTRIBUTE_FOLLOWUP_RE in both server.ts and worker/index.ts.',
    });
  }

  if (/tts|incomplete|cut off|speechsynthesis|fallback.*browser/i.test(combined)) {
    summary = 'Speech playback hit a timeout or fell back to device voice.';
    rootCause = 'Cloud TTS was rate-limited, stalled mid-stream, or browser speechSynthesis paused on a long sentence.';
    pushFix({
      file: 'src/components/CommandCenter.tsx',
      area: 'speakChunkViaCloudPcm() & speakWithBrowserFallback()',
      reason: 'Handles streaming PCM playback drain, idle stall timeouts, and browser speech fallback watchdogs.',
      suggestedCheck: 'Inspect the TTS idle timeout and confirm browser speechSynthesis voices are loaded on your device.',
    });
    pushFix({
      file: 'server.ts / worker/index.ts',
      area: '/api/pluto/tts-stream',
      reason: 'Proxies streaming Gemini TTS and emits fallback/incomplete markers.',
      suggestedCheck: 'Confirm TTS cooldown and whether /api/pluto/tts-stream returns PCM or {"fallback":"browser"}.',
    });
  }

  if (/live_call|websocket|live.*disconnect|live.*timeout/i.test(combined)) {
    summary = 'Live Call WebSocket disconnected or timed out.';
    rootCause = 'Network blip, backend cold start, or missing WebSocket/Gemini key support on the host.';
    pushFix({
      file: 'src/components/CommandCenter.tsx',
      area: 'openLiveSocket() & processor.onaudioprocess',
      reason: 'Manages Live Call WS connection, silence gate, reconnects, and fallback to Voice Dialogue.',
      suggestedCheck: 'Check browser console/network tab for /api/pluto/live close code.',
    });
    pushFix({
      file: 'server.ts / worker/index.ts',
      area: '/api/pluto/live WebSocket relay',
      reason: 'Relays audio between browser and Gemini Live API.',
      suggestedCheck: 'Verify GEMINI_API_KEY is configured and server allows WebSocket upgrades.',
    });
  }

  if (/desktop_agent|8765|401|403|409|overlay|kill/i.test(combined)) {
    summary = 'Local Desktop Agent rejected or failed a request.';
    rootCause = 'Agent offline, mismatched pairing token (401), unapproved GUI action (403), or paused by Esc×2 kill switch (409).';
    pushFix({
      file: 'desktop-agent/pluto-agent.mjs',
      area: '/execute, /overlay, /kill, /safety/resume',
      reason: 'Enforces bearer token auth, explicit user approval gate, and kill switch pause state.',
      suggestedCheck: 'Verify the local agent is running on 127.0.0.1:8765, pairing token matches Settings, and click Resume if paused.',
    });
    pushFix({
      file: 'src/lib/desktopAgentBridge.ts',
      area: 'Agent request & pairing bridge',
      reason: 'Sends commands and handles auth/pause responses from the local agent.',
      suggestedCheck: 'Confirm the saved pairing token and URL match the agent startup output.',
    });
  }

  if (/firestore|permission-denied|firebase|auth/i.test(combined)) {
    summary = 'Database or authentication permission error.';
    rootCause = 'Firestore security rules rejected the operation or the signed-in session expired.';
    pushFix({
      file: 'firestore.rules',
      area: 'Collection access rules',
      reason: 'Enforces ownerUid / authentication checks on every read/write.',
      suggestedCheck: 'Confirm the user is signed in and the document path matches the authenticated user UID.',
    });
    pushFix({
      file: 'src/lib/firebase.ts',
      area: 'Firebase client initialization',
      reason: 'Connects the app to Firestore and Auth.',
      suggestedCheck: 'Check that firebase-applet-config.json matches the active project and databaseId.',
    });
  }

  if (whereToFix.length === 0) {
    const top = events[0];
    pushFix({
      file: top?.source || 'src/components/CommandCenter.tsx',
      area: top?.category || 'runtime',
      reason: top?.message || userNote.trim(),
      suggestedCheck: 'Inspect the stack source/line above or run AI Diagnosis while online for a deeper pinpointed report.',
    });
  }

  if (nextSteps.length === 0) {
    nextSteps.push('Open the suggested file/area above and check the listed condition.');
    nextSteps.push('Tap Diagnose Issue while online for a deeper AI explanation if needed.');
  }

  return {
    summary,
    severity,
    rootCause,
    whereToFix,
    nextSteps,
    analyzedBy: 'local',
    generatedAt: Date.now(),
  };
}

/**
 * Calls /api/pluto/diagnose for an AI-assisted root-cause & exact fix-location report,
 * gracefully falling back to local heuristic analysis if offline or API unavailable.
 */
export async function requestSmartDiagnosis(userNote = ''): Promise<DiagnosisReport> {
  const events = getDiagnosticEvents().slice(0, 20);
  try {
    const res = await fetch('/api/pluto/diagnose', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        events: events.map((e) => ({
          category: e.category,
          severity: e.severity,
          code: e.code,
          message: e.message,
          source: e.source,
          device: e.device,
          count: e.count,
          ageSec: Math.max(0, Math.round((Date.now() - e.ts) / 1000)),
        })),
        userNote: sanitizeDiagnosticText(userNote, 500),
        device: detectDevice(),
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = (await res.json()) as Partial<DiagnosisReport>;
    if (data && typeof data.summary === 'string' && typeof data.rootCause === 'string') {
      return {
        summary: data.summary,
        severity:
          data.severity === 'critical' || data.severity === 'warning' || data.severity === 'info'
            ? data.severity
            : 'warning',
        rootCause: data.rootCause,
        whereToFix: Array.isArray(data.whereToFix)
          ? data.whereToFix
              .filter((f) => f && typeof f.file === 'string')
              .slice(0, 5)
              .map((f) => ({
                file: String(f.file),
                area: String(f.area || ''),
                reason: String(f.reason || ''),
                suggestedCheck: String(f.suggestedCheck || ''),
              }))
          : [],
        nextSteps: Array.isArray(data.nextSteps)
          ? data.nextSteps.map((s) => String(s)).slice(0, 5)
          : [],
        analyzedBy: 'ai',
        generatedAt: Date.now(),
      };
    }
    throw new Error('Malformed diagnosis response');
  } catch {
    return diagnoseLocally(events, userNote);
  }
}

export function isDiagnosticQuestion(text: string): boolean {
  const s = text.toLowerCase().trim();
  if (!s || s.length > 140) return false;
  return /\b(what\s+(?:went\s+wrong|is\s+the\s+issue|issue\s+happened|error\s+happened)|why\s+(?:did\s+you\s+(?:stop|fail|crash|break)|are\s+you\s+(?:not\s+working|failing))|where\s+(?:is\s+the\s+(?:issue|bug|error|fix)|to\s+fix|does\s+it\s+need\s+(?:a\s+)?fix)|diagnos(?:e|tic|tics)|self[- ]check|kya\s+(?:issue|problem|error|bug|galti)\s+(?:hai|hua|aa\s+raha)|fix\s+kahan\s+(?:karna|chahiye)|issue\s+kahan\s+hai|error\s+kahan\s+hai)\b/i.test(
    s
  );
}
