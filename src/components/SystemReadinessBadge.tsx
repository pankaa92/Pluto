import React, { useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Mic,
  RefreshCw,
  Server,
  ShieldCheck,
  Smartphone,
  Volume2,
  Wifi,
  X,
  XCircle,
} from 'lucide-react';

export type ReadinessStatus = 'checking' | 'ok' | 'warn' | 'error';

export interface ReadinessCheckItem {
  id: 'network' | 'backend' | 'gemini' | 'mic' | 'audio' | 'auth';
  label: string;
  status: ReadinessStatus;
  detail: string;
  fixHint?: string;
}

export interface SystemReadinessState {
  overall: ReadinessStatus;
  checks: ReadinessCheckItem[];
  runtime: string;
  deviceLabel: string;
  latencyMs: number | null;
  lastCheckedAt: number | null;
  checking: boolean;
  recheck: () => Promise<void>;
}

function detectDeviceLabel(): string {
  if (typeof navigator === 'undefined') return 'Browser';
  const ua = navigator.userAgent || '';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'Mobile (iOS)';
  if (/Android/i.test(ua)) return 'Mobile (Android)';
  if (/Mobile/i.test(ua)) return 'Mobile';
  return 'Desktop';
}

function getRuntimeLabel(raw?: string): string {
  if (raw === 'cloudflare-workers') return 'Cloudflare Worker';
  if (raw === 'node-express') return 'Express Server';
  if (raw) return raw;
  return 'Backend API';
}

export function useSystemReadiness(isSignedIn: boolean, micStatus: 'ready' | 'active' | 'denied'): SystemReadinessState {
  const [checks, setChecks] = useState<ReadinessCheckItem[]>([]);
  const [overall, setOverall] = useState<ReadinessStatus>('checking');
  const [runtime, setRuntime] = useState('Checking…');
  const [latencyMs, setLatencyMs] = useState<number | null>(null);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);
  const [checking, setChecking] = useState(true);
  const deviceLabel = detectDeviceLabel();

  const runChecks = useCallback(async () => {
    setChecking(true);
    const items: ReadinessCheckItem[] = [];

    // 1. Network connectivity
    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    items.push({
      id: 'network',
      label: 'Internet Connection',
      status: online ? 'ok' : 'error',
      detail: online ? 'Online' : 'Offline — reconnect to use cloud AI',
      fixHint: online ? undefined : 'Turn on Wi-Fi or mobile data and tap Recheck.',
    });

    // 2. Backend / Cloudflare Worker + 3. Gemini API Key
    let detectedRuntime = 'Backend API';
    let measuredLatency: number | null = null;
    if (!online) {
      items.push({
        id: 'backend',
        label: 'PLUTO Backend API',
        status: 'error',
        detail: 'Skipped while offline',
      });
      items.push({
        id: 'gemini',
        label: 'Gemini API Secret',
        status: 'error',
        detail: 'Cannot verify while offline',
      });
    } else {
      const started = performance.now();
      try {
        const ctrl = new AbortController();
        const timer = setTimeout(() => ctrl.abort(), 6000);
        const res = await fetch('/api/health', { cache: 'no-store', signal: ctrl.signal });
        clearTimeout(timer);
        measuredLatency = Math.max(1, Math.round(performance.now() - started));
        if (!res.ok) {
          throw new Error(`HTTP ${res.status}`);
        }
        const data = (await res.json()) as {
          status?: string;
          runtime?: string;
          hasGeminiKey?: boolean;
        };
        detectedRuntime = getRuntimeLabel(data.runtime);
        items.push({
          id: 'backend',
          label: 'PLUTO Backend API',
          status: data.status === 'ok' ? 'ok' : 'warn',
          detail: `${detectedRuntime} · ${measuredLatency}ms`,
        });
        items.push({
          id: 'gemini',
          label: 'Gemini API Secret',
          status: data.hasGeminiKey ? 'ok' : 'error',
          detail: data.hasGeminiKey
            ? 'Configured & active on server'
            : 'Missing GEMINI_API_KEY in runtime',
          fixHint: data.hasGeminiKey
            ? undefined
            : 'Cloudflare: Worker "pluto" → Settings → Variables and secrets (top link, NOT Builds) → Production → Secret GEMINI_API_KEY → Deploy.',
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Unreachable';
        items.push({
          id: 'backend',
          label: 'PLUTO Backend API',
          status: 'error',
          detail: `Could not reach /api/health (${msg})`,
          fixHint: 'Verify your Worker deployment succeeded and hard-refresh the page.',
        });
        items.push({
          id: 'gemini',
          label: 'Gemini API Secret',
          status: 'error',
          detail: 'Unverified — backend unreachable',
        });
      }
    }

    // 4. Microphone access (non-intrusive check — never pops up a permission prompt)
    const hasMediaDevices =
      typeof navigator !== 'undefined' && Boolean(navigator.mediaDevices?.getUserMedia);
    if (!hasMediaDevices) {
      items.push({
        id: 'mic',
        label: 'Microphone Access',
        status: 'error',
        detail: 'Requires HTTPS or supported browser',
        fixHint: 'Open PLUTO on an https:// URL in Chrome, Edge, or Safari.',
      });
    } else if (micStatus === 'denied') {
      items.push({
        id: 'mic',
        label: 'Microphone Access',
        status: 'error',
        detail: 'Blocked in browser settings',
        fixHint: 'Tap the lock/site-settings icon in the address bar and allow Microphone.',
      });
    } else {
      let permState: PermissionState | 'unknown' = 'unknown';
      try {
        if (navigator.permissions?.query) {
          const perm = await navigator.permissions.query({
            name: 'microphone' as PermissionName,
          });
          permState = perm.state;
        }
      } catch {
        permState = 'unknown';
      }
      if (permState === 'denied') {
        items.push({
          id: 'mic',
          label: 'Microphone Access',
          status: 'error',
          detail: 'Blocked in browser settings',
          fixHint: 'Allow Microphone in browser site settings, then tap Recheck.',
        });
      } else if (permState === 'granted' || micStatus === 'active') {
        items.push({
          id: 'mic',
          label: 'Microphone Access',
          status: 'ok',
          detail: 'Permission granted',
        });
      } else {
        items.push({
          id: 'mic',
          label: 'Microphone Access',
          status: 'warn',
          detail: 'Ready to ask on first voice tap',
          fixHint: 'Tap Talk to PLUTO once and choose Allow.',
        });
      }
    }

    // 5. Voice Recording & Audio Playback support
    const hasRecorder = typeof window !== 'undefined' && 'MediaRecorder' in window;
    const hasAudioCtx =
      typeof window !== 'undefined' &&
      ('AudioContext' in window || 'webkitAudioContext' in window);
    const hasSupportedMime =
      hasRecorder &&
      typeof MediaRecorder.isTypeSupported === 'function'
        ? ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus'].some(
            (m) => MediaRecorder.isTypeSupported(m)
          )
        : hasRecorder;
    if (hasRecorder && hasAudioCtx) {
      items.push({
        id: 'audio',
        label: 'Voice & Audio Engine',
        status: hasSupportedMime ? 'ok' : 'warn',
        detail: hasSupportedMime
          ? `${deviceLabel} audio ready`
          : 'Basic audio mode (fallback enabled)',
      });
    } else {
      items.push({
        id: 'audio',
        label: 'Voice & Audio Engine',
        status: 'error',
        detail: 'Voice recording unavailable in this browser',
        fixHint: 'Use latest Chrome (Android/Desktop) or Safari (iOS).',
      });
    }

    // 6. Account & Cloud Sync
    items.push({
      id: 'auth',
      label: 'Cloud Sync & Account',
      status: isSignedIn ? 'ok' : 'warn',
      detail: isSignedIn ? 'Signed in & synced' : 'Not signed in',
      fixHint: isSignedIn
        ? undefined
        : 'Ensure your Cloudflare domain is listed in Firebase Authorized domains.',
    });

    const hasError = items.some((i) => i.status === 'error');
    const hasWarn = items.some((i) => i.status === 'warn');

    setChecks(items);
    setRuntime(detectedRuntime);
    setLatencyMs(measuredLatency);
    setLastCheckedAt(Date.now());
    setOverall(hasError ? 'error' : hasWarn ? 'warn' : 'ok');
    setChecking(false);
  }, [deviceLabel, isSignedIn, micStatus]);

  useEffect(() => {
    void runChecks();
    const onOnline = () => void runChecks();
    const onOffline = () => void runChecks();
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, [runChecks]);

  return {
    overall,
    checks,
    runtime,
    deviceLabel,
    latencyMs,
    lastCheckedAt,
    checking,
    recheck: runChecks,
  };
}

function itemIcon(id: ReadinessCheckItem['id']) {
  switch (id) {
    case 'network':
      return Wifi;
    case 'backend':
      return Server;
    case 'gemini':
      return ShieldCheck;
    case 'mic':
      return Mic;
    case 'audio':
      return Volume2;
    case 'auth':
      return Smartphone;
  }
}

interface SystemReadinessBadgeProps {
  readiness: SystemReadinessState;
  compact?: boolean;
  onOpenSettings?: () => void;
}

export const SystemReadinessBadge: React.FC<SystemReadinessBadgeProps> = ({
  readiness,
  compact = false,
  onOpenSettings,
}) => {
  const [open, setOpen] = useState(false);

  const badgeConfig =
    readiness.overall === 'ok'
      ? {
          dot: 'bg-[#10B981]',
          border: 'border-[#10B981]/35 hover:border-[#10B981]/60',
          text: 'text-[#6EE7B7]',
          bg: 'bg-[#06211B]/80',
          label: compact ? 'Ready' : 'Good to go',
          title: 'All systems aligned — good to go',
        }
      : readiness.overall === 'warn'
      ? {
          dot: 'bg-[#F59E0B]',
          border: 'border-[#F59E0B]/35 hover:border-[#F59E0B]/60',
          text: 'text-[#FCD34D]',
          bg: 'bg-[#241A08]/80',
          label: compact ? 'Check' : 'Almost ready',
          title: 'Minor check needed — tap for details',
        }
      : readiness.overall === 'error'
      ? {
          dot: 'bg-[#EF4444]',
          border: 'border-[#EF4444]/40 hover:border-[#EF4444]/70',
          text: 'text-[#FCA5A5]',
          bg: 'bg-[#260D11]/85',
          label: compact ? 'Fix' : 'Needs fix',
          title: 'Configuration issue detected — tap to inspect',
        }
      : {
          dot: 'bg-[#00D9FF]',
          border: 'border-[#00D9FF]/30',
          text: 'text-[#75ECFF]',
          bg: 'bg-[#0A1324]',
          label: compact ? 'Check' : 'Checking…',
          title: 'Checking system readiness…',
        };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title={badgeConfig.title}
        aria-label={`System readiness: ${badgeConfig.label}`}
        className={`inline-flex items-center gap-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          compact ? 'min-h-[38px] px-2.5 py-1 text-xs' : 'px-2.5 py-1.5 text-xs'
        } ${badgeConfig.bg} ${badgeConfig.border} ${badgeConfig.text} font-medium`}
      >
        {readiness.checking ? (
          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
        ) : (
          <span className={`w-2 h-2 rounded-full shrink-0 ${badgeConfig.dot}`} />
        )}
        <span>{badgeConfig.label}</span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="readiness-modal-title"
            onClick={() => setOpen(false)}
          >
          <div
            className="w-full max-w-md rounded-2xl bg-[#0A1222] border border-[#00D9FF]/30 p-5 text-left shadow-2xl space-y-4 max-h-[88vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <div
                  className={`w-10 h-10 rounded-xl border flex items-center justify-center shrink-0 ${
                    readiness.overall === 'ok'
                      ? 'bg-[#10B981]/15 border-[#10B981]/35 text-[#34D399]'
                      : readiness.overall === 'warn'
                      ? 'bg-[#F59E0B]/15 border-[#F59E0B]/35 text-[#FBBF24]'
                      : 'bg-[#EF4444]/15 border-[#EF4444]/35 text-[#F87171]'
                  }`}
                >
                  {readiness.overall === 'ok' ? (
                    <CheckCircle2 className="w-5 h-5" />
                  ) : readiness.overall === 'warn' ? (
                    <AlertTriangle className="w-5 h-5" />
                  ) : (
                    <XCircle className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3
                    id="readiness-modal-title"
                    className="font-display text-base font-semibold text-[#F3F8FF]"
                  >
                    {readiness.overall === 'ok'
                      ? 'All Aligned — Good to Go'
                      : readiness.overall === 'warn'
                      ? 'Almost Ready'
                      : readiness.overall === 'checking'
                      ? 'Checking Setup…'
                      : 'Action Needed'}
                  </h3>
                  <p className="text-xs text-[#91A5BE]">
                    {readiness.deviceLabel} · {readiness.runtime}
                    {readiness.latencyMs !== null ? ` · ${readiness.latencyMs}ms` : ''}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Close readiness panel"
                className="p-1.5 rounded-lg text-[#91A5BE] hover:text-[#F3F8FF] hover:bg-[#0F1E36] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-2">
              {readiness.checks.map((item) => {
                const Icon = itemIcon(item.id);
                const statusColor =
                  item.status === 'ok'
                    ? 'text-[#34D399]'
                    : item.status === 'warn'
                    ? 'text-[#FBBF24]'
                    : 'text-[#F87171]';
                const rowBorder =
                  item.status === 'ok'
                    ? 'border-white/10'
                    : item.status === 'warn'
                    ? 'border-[#F59E0B]/30'
                    : 'border-[#EF4444]/35';
                return (
                  <div
                    key={item.id}
                    className={`rounded-xl bg-[#070D19]/80 border ${rowBorder} px-3.5 py-2.5 flex items-start gap-3`}
                  >
                    <Icon className="w-4 h-4 text-[#91A5BE] mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-medium text-[#F3F8FF]">
                          {item.label}
                        </span>
                        {item.status === 'ok' ? (
                          <CheckCircle2 className={`w-3.5 h-3.5 shrink-0 ${statusColor}`} />
                        ) : item.status === 'warn' ? (
                          <AlertTriangle className={`w-3.5 h-3.5 shrink-0 ${statusColor}`} />
                        ) : (
                          <XCircle className={`w-3.5 h-3.5 shrink-0 ${statusColor}`} />
                        )}
                      </div>
                      <p className="text-[11px] text-[#91A5BE]">{item.detail}</p>
                      {item.fixHint && (
                        <p className="text-[11px] text-[#CBD5E1] pt-0.5 leading-snug">
                          {item.fixHint}
                        </p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            <div className="flex flex-col sm:flex-row gap-2 pt-1">
              <button
                type="button"
                onClick={() => void readiness.recheck()}
                disabled={readiness.checking}
                className="flex-1 min-h-[40px] inline-flex items-center justify-center gap-2 rounded-xl bg-[#00D9FF] text-[#050912] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-60 transition-colors cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${readiness.checking ? 'animate-spin' : ''}`}
                />
                {readiness.checking ? 'Checking…' : 'Recheck Now'}
              </button>
              {onOpenSettings && (
                <button
                  type="button"
                  onClick={() => {
                    setOpen(false);
                    onOpenSettings();
                  }}
                  className="flex-1 min-h-[40px] inline-flex items-center justify-center rounded-xl bg-[#0F1E36] border border-[#00D9FF]/25 text-xs font-medium text-[#F3F8FF] hover:border-[#00D9FF]/55 transition-colors cursor-pointer"
                >
                  Open Diagnostics
                </button>
              )}
            </div>

            {readiness.lastCheckedAt && (
              <p className="text-[10px] text-center text-[#64748B]">
                Last checked {new Date(readiness.lastCheckedAt).toLocaleTimeString()}
              </p>
            )}
          </div>
        </div>,
          document.body
        )}
    </>
  );
};
