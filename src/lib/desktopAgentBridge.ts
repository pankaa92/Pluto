export interface DesktopOverlaySpec {
  x: number;
  y: number;
  width: number;
  height: number;
  label?: string;
  color?: string;
  durationMs?: number;
  expiresAt?: number;
}

export interface DesktopSafetyState {
  paused: boolean;
  reason?: string | null;
  triggerType?: 'double_escape' | 'mouse_takeover' | 'manual_kill' | null;
  triggeredAt?: string | null;
  escapeWatcherMode?: string;
  mouseWatcherActive?: boolean;
  overlayActive?: boolean;
  activeOverlay?: DesktopOverlaySpec | null;
}

export type DesktopGuiActionKind =
  | 'gui_move'
  | 'gui_click'
  | 'gui_type'
  | 'gui_hotkey'
  | 'gui_scroll'
  | 'screen_overlay';

export interface DesktopGuiPayload {
  x?: number;
  y?: number;
  button?: 'left' | 'right' | 'middle';
  doubleClick?: boolean;
  text?: string;
  keys?: string[];
  deltaX?: number;
  deltaY?: number;
  width?: number;
  height?: number;
  label?: string;
  color?: string;
  durationMs?: number;
}

export interface DesktopAgentState {
  endpoint: string;
  reachable: boolean;
  paired: boolean;
  platform?: string;
  hostname?: string;
  version?: string;
  playwrightReady?: boolean;
  capabilities: string[];
  allowlistedApps: string[];
  safety?: DesktopSafetyState | null;
  activeOverlay?: DesktopOverlaySpec | null;
  inIframe: boolean;
  isSafari: boolean;
  blockedByBrowserPolicy: boolean;
  lastError?: string | null;
  lastCheckedAt?: number;
}

const DEFAULT_AGENT_ENDPOINT = 'http://127.0.0.1:8765';

function detectInIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

function detectSafari(): boolean {
  if (typeof navigator === 'undefined') return false;
  const ua = navigator.userAgent || '';
  return /^((?!chrome|chromium|android|crios|fxios|edg|opr).)*safari/i.test(ua);
}

// Pairing token is kept strictly in runtime JS memory (never written to localStorage/sessionStorage).
let memoryPairingToken = '';

let currentState: DesktopAgentState = {
  endpoint: DEFAULT_AGENT_ENDPOINT,
  reachable: false,
  paired: false,
  capabilities: [],
  allowlistedApps: [],
  inIframe: detectInIframe(),
  isSafari: detectSafari(),
  blockedByBrowserPolicy: false,
  lastError: null,
};

const listeners = new Set<() => void>();

function notifyListeners() {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeDesktopAgent(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getDesktopAgentState(): DesktopAgentState {
  return currentState;
}

export function normalizeLoopbackAgentEndpoint(raw?: string): string {
  const candidate = (raw || DEFAULT_AGENT_ENDPOINT).trim().replace(/\/+$/, '');
  try {
    const parsed = new URL(candidate);
    if (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost')
    ) {
      return `${parsed.protocol}//${parsed.host}`;
    }
  } catch {
    // fallback below
  }
  return DEFAULT_AGENT_ENDPOINT;
}

function getEndpointCandidates(primary: string): string[] {
  const normalized = normalizeLoopbackAgentEndpoint(primary);
  try {
    const u = new URL(normalized);
    const altHost = u.hostname === '127.0.0.1' ? 'localhost' : '127.0.0.1';
    const alt = `${u.protocol}//${altHost}${u.port ? `:${u.port}` : ''}`;
    return normalized === alt ? [normalized] : [normalized, alt];
  } catch {
    return [normalized];
  }
}

async function getUnreachableReason(): Promise<{ message: string; policyBlocked: boolean }> {
  const inIframe = detectInIframe();
  const isSafari = detectSafari();

  if (isSafari) {
    return {
      policyBlocked: true,
      message:
        'Safari blocks HTTPS websites from connecting to http://127.0.0.1:8765. Open PLUTO in Google Chrome, Brave, or Edge to connect your local laptop agent.',
    };
  }

  if (inIframe) {
    return {
      policyBlocked: true,
      message:
        'Your browser blocked 127.0.0.1:8765 inside the AI Studio preview frame. Click "Open PLUTO in Full Tab" below to connect directly to your running laptop agent.',
    };
  }

  try {
    const perms = navigator.permissions as
      | { query: (d: { name: PermissionName }) => Promise<{ state: string }> }
      | undefined;
    if (perms?.query) {
      const status = await perms
        .query({ name: 'local-network-access' as PermissionName })
        .catch(() => null);
      if (status?.state === 'denied') {
        return {
          policyBlocked: true,
          message:
            'Local Network Access is blocked in Chrome site settings for this page. Click the lock/tune icon in the address bar -> allow "Local network access", then retry.',
        };
      }
    }
  } catch {
    // ignore unsupported permission query
  }

  return {
    policyBlocked: false,
    message:
      'Could not reach local agent at 127.0.0.1:8765. Make sure `node pluto-agent.mjs` is running, and if Chrome asks to allow Local Network Access, click Allow.',
  };
}

export async function probeDesktopAgent(endpointOverride?: string): Promise<DesktopAgentState> {
  const baseEndpoint = normalizeLoopbackAgentEndpoint(endpointOverride || currentState.endpoint);
  const candidates = getEndpointCandidates(baseEndpoint);
  const inIframe = detectInIframe();
  const isSafari = detectSafari();

  for (const endpoint of candidates) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 1600);
    try {
      const res = await fetch(`${endpoint}/health`, {
        method: 'GET',
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) continue;
      const data = (await res.json()) as {
        ok?: boolean;
        service?: string;
        platform?: string;
        hostname?: string;
        version?: string;
        playwrightReady?: boolean;
      };
      if (data.ok && data.service === 'pluto-desktop-agent') {
        currentState = {
          ...currentState,
          endpoint,
          reachable: true,
          paired: Boolean(memoryPairingToken) ? currentState.paired : false,
          platform: data.platform,
          hostname: data.hostname,
          version: data.version,
          playwrightReady: Boolean(data.playwrightReady),
          inIframe,
          isSafari,
          blockedByBrowserPolicy: false,
          lastError: null,
          lastCheckedAt: Date.now(),
        };
        notifyListeners();
        return currentState;
      }
    } catch {
      clearTimeout(timer);
    }
  }

  currentState = {
    ...currentState,
    endpoint: baseEndpoint,
    reachable: false,
    paired: false,
    inIframe,
    isSafari,
    blockedByBrowserPolicy: inIframe || isSafari,
    lastCheckedAt: Date.now(),
  };
  notifyListeners();
  return currentState;
}

export async function pairDesktopAgent(
  token: string,
  endpointOverride?: string
): Promise<{ ok: boolean; error?: string; state: DesktopAgentState }> {
  const cleanToken = token.trim();
  const baseEndpoint = normalizeLoopbackAgentEndpoint(endpointOverride || currentState.endpoint);
  const inIframe = detectInIframe();
  const isSafari = detectSafari();

  if (cleanToken.length < 16) {
    const err = 'Enter the full pairing token printed by pluto-agent.mjs.';
    currentState = {
      ...currentState,
      endpoint: baseEndpoint,
      paired: false,
      inIframe,
      isSafari,
      lastError: err,
    };
    notifyListeners();
    return { ok: false, error: err, state: currentState };
  }

  const candidates = getEndpointCandidates(baseEndpoint);
  for (const endpoint of candidates) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3200);
    try {
      const res = await fetch(`${endpoint}/capabilities`, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cleanToken}`,
        },
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) {
        const errJson = (await res.json().catch(() => ({}))) as { error?: string };
        const err = errJson.error || `Pairing rejected (HTTP ${res.status}).`;
        memoryPairingToken = '';
        currentState = {
          ...currentState,
          endpoint,
          reachable: true,
          paired: false,
          inIframe,
          isSafari,
          blockedByBrowserPolicy: false,
          lastError: err,
          lastCheckedAt: Date.now(),
        };
        notifyListeners();
        return { ok: false, error: err, state: currentState };
      }

      const caps = (await res.json()) as {
        version?: string;
        platform?: string;
        hostname?: string;
        playwrightReady?: boolean;
        capabilities?: string[];
        allowlistedApps?: string[];
        safety?: DesktopSafetyState;
      };

      memoryPairingToken = cleanToken;
      currentState = {
        ...currentState,
        endpoint,
        reachable: true,
        paired: true,
        version: caps.version || currentState.version,
        platform: caps.platform || currentState.platform,
        hostname: caps.hostname || currentState.hostname,
        playwrightReady: Boolean(caps.playwrightReady),
        capabilities: Array.isArray(caps.capabilities) ? caps.capabilities : [],
        allowlistedApps: Array.isArray(caps.allowlistedApps) ? caps.allowlistedApps : [],
        safety: caps.safety ?? currentState.safety ?? null,
        activeOverlay: caps.safety?.activeOverlay ?? null,
        inIframe,
        isSafari,
        blockedByBrowserPolicy: false,
        lastError: null,
        lastCheckedAt: Date.now(),
      };
      notifyListeners();
      return { ok: true, state: currentState };
    } catch {
      clearTimeout(timer);
    }
  }

  memoryPairingToken = '';
  const diagnostic = await getUnreachableReason();
  currentState = {
    ...currentState,
    endpoint: baseEndpoint,
    reachable: false,
    paired: false,
    inIframe,
    isSafari,
    blockedByBrowserPolicy: diagnostic.policyBlocked,
    lastError: diagnostic.message,
    lastCheckedAt: Date.now(),
  };
  notifyListeners();
  return { ok: false, error: diagnostic.message, state: currentState };
}

export function disconnectDesktopAgent(): void {
  memoryPairingToken = '';
  currentState = {
    ...currentState,
    paired: false,
    capabilities: [],
    allowlistedApps: [],
    lastError: null,
  };
  notifyListeners();
}

export interface DesktopExecutionResult {
  executed: boolean;
  mode?: string;
  detail?: string;
  error?: string;
  killed?: boolean;
  takeover?: boolean;
  requiresApproval?: boolean;
  overlay?: DesktopOverlaySpec | null;
  safety?: DesktopSafetyState;
  screenshotBase64?: string;
  screenshotMimeType?: string;
}

export async function executeOnDesktopAgent(payload: {
  appName?: string;
  command?: string;
  launchUrl?: string;
  actionKind?: string;
  approved?: boolean;
  gui?: DesktopGuiPayload;
}): Promise<DesktopExecutionResult> {
  if (!currentState.paired || !memoryPairingToken) {
    return { executed: false, error: 'Local desktop agent is not paired.' };
  }

  const endpoint = normalizeLoopbackAgentEndpoint(currentState.endpoint);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9500);
  try {
    const res = await fetch(`${endpoint}/execute`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memoryPairingToken}`,
      },
      body: JSON.stringify(payload),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      mode?: string;
      detail?: string;
      error?: string;
      killed?: boolean;
      takeover?: boolean;
      requiresApproval?: boolean;
      overlay?: DesktopOverlaySpec | null;
      safety?: DesktopSafetyState;
      screenshotBase64?: string;
      screenshotMimeType?: string;
    };

    if (data.safety) {
      currentState = {
        ...currentState,
        safety: data.safety,
        activeOverlay: data.overlay ?? data.safety.activeOverlay ?? currentState.activeOverlay,
      };
      notifyListeners();
    } else if (data.overlay) {
      currentState = { ...currentState, activeOverlay: data.overlay };
      notifyListeners();
    }

    if (!res.ok || !data.ok) {
      if (res.status === 401) {
        disconnectDesktopAgent();
      }
      return {
        executed: false,
        killed: data.killed,
        takeover: data.takeover,
        requiresApproval: data.requiresApproval,
        safety: data.safety,
        error: data.error || `Desktop agent returned HTTP ${res.status}`,
      };
    }

    return {
      executed: true,
      mode: data.mode,
      detail: data.detail || 'Executed on local desktop agent.',
      overlay: data.overlay,
      safety: data.safety,
      screenshotBase64: data.screenshotBase64,
      screenshotMimeType: data.screenshotMimeType,
    };
  } catch (err) {
    clearTimeout(timer);
    currentState = { ...currentState, reachable: false, paired: false };
    notifyListeners();
    return {
      executed: false,
      error: err instanceof Error ? err.message : 'Lost connection to desktop agent.',
    };
  }
}

export async function fetchDesktopSafetyStatus(): Promise<DesktopSafetyState | null> {
  if (!currentState.paired || !memoryPairingToken) return null;
  const endpoint = normalizeLoopbackAgentEndpoint(currentState.endpoint);
  try {
    const res = await fetch(`${endpoint}/safety/status`, {
      method: 'GET',
      headers: { Authorization: `Bearer ${memoryPairingToken}` },
    });
    if (!res.ok) {
      if (res.status === 401) disconnectDesktopAgent();
      return null;
    }
    const data = (await res.json()) as { ok?: boolean; safety?: DesktopSafetyState };
    if (data.ok && data.safety) {
      currentState = {
        ...currentState,
        safety: data.safety,
        activeOverlay: data.safety.activeOverlay ?? null,
      };
      notifyListeners();
      return data.safety;
    }
  } catch {
    return null;
  }
  return null;
}

export async function killDesktopAgent(
  reason = 'Kill switch triggered from PLUTO UI.'
): Promise<{ ok: boolean; safety?: DesktopSafetyState; error?: string }> {
  if (!currentState.paired || !memoryPairingToken) {
    return { ok: false, error: 'Local desktop agent is not paired.' };
  }
  const endpoint = normalizeLoopbackAgentEndpoint(currentState.endpoint);
  try {
    const res = await fetch(`${endpoint}/kill`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memoryPairingToken}`,
      },
      body: JSON.stringify({ reason }),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      safety?: DesktopSafetyState;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      if (res.status === 401) disconnectDesktopAgent();
      return { ok: false, error: data.error || 'Failed to engage kill switch.' };
    }
    currentState = { ...currentState, safety: data.safety ?? null, activeOverlay: null };
    notifyListeners();
    return { ok: true, safety: data.safety };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Agent unreachable.' };
  }
}

export async function resumeDesktopAgent(): Promise<{
  ok: boolean;
  safety?: DesktopSafetyState;
  error?: string;
}> {
  if (!currentState.paired || !memoryPairingToken) {
    return { ok: false, error: 'Local desktop agent is not paired.' };
  }
  const endpoint = normalizeLoopbackAgentEndpoint(currentState.endpoint);
  try {
    const res = await fetch(`${endpoint}/safety/resume`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memoryPairingToken}` },
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      safety?: DesktopSafetyState;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      if (res.status === 401) disconnectDesktopAgent();
      return { ok: false, error: data.error || 'Failed to resume desktop agent.' };
    }
    currentState = { ...currentState, safety: data.safety ?? null };
    notifyListeners();
    return { ok: true, safety: data.safety };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : 'Agent unreachable.' };
  }
}

export async function showDesktopOverlay(
  spec: DesktopOverlaySpec
): Promise<{ ok: boolean; mode?: string; overlay?: DesktopOverlaySpec | null; error?: string }> {
  // Always mirror locally in web state so live screen-share preview shows the annotation immediately
  const localSpec: DesktopOverlaySpec = {
    x: Math.round(spec.x),
    y: Math.round(spec.y),
    width: Math.round(spec.width || 180),
    height: Math.round(spec.height || 56),
    label: spec.label,
    color: spec.color || '#00D9FF',
    durationMs: spec.durationMs || 4500,
    expiresAt: Date.now() + (spec.durationMs || 4500),
  };
  currentState = { ...currentState, activeOverlay: localSpec };
  notifyListeners();

  if (!currentState.paired || !memoryPairingToken) {
    return { ok: true, mode: 'web_overlay_only', overlay: localSpec };
  }

  const endpoint = normalizeLoopbackAgentEndpoint(currentState.endpoint);
  try {
    const res = await fetch(`${endpoint}/overlay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${memoryPairingToken}`,
      },
      body: JSON.stringify(localSpec),
    });
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      mode?: string;
      overlay?: DesktopOverlaySpec | null;
      error?: string;
    };
    if (!res.ok || !data.ok) {
      return { ok: false, mode: 'web_overlay_only', overlay: localSpec, error: data.error };
    }
    currentState = { ...currentState, activeOverlay: data.overlay ?? localSpec };
    notifyListeners();
    return { ok: true, mode: data.mode, overlay: data.overlay ?? localSpec };
  } catch (err) {
    return {
      ok: true,
      mode: 'web_overlay_only',
      overlay: localSpec,
      error: err instanceof Error ? err.message : undefined,
    };
  }
}

export async function clearDesktopOverlay(): Promise<void> {
  currentState = { ...currentState, activeOverlay: null };
  notifyListeners();
  if (!currentState.paired || !memoryPairingToken) return;
  const endpoint = normalizeLoopbackAgentEndpoint(currentState.endpoint);
  try {
    await fetch(`${endpoint}/overlay/clear`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${memoryPairingToken}` },
    });
  } catch {
    // ignore unreachable clear
  }
}

export async function captureDesktopScreenViaAgent(): Promise<{
  ok: boolean;
  base64?: string;
  mimeType?: string;
  error?: string;
}> {
  if (!currentState.paired || !memoryPairingToken) {
    return { ok: false, error: 'Local desktop agent is not paired.' };
  }
  const endpoint = normalizeLoopbackAgentEndpoint(currentState.endpoint);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9500);
  try {
    const res = await fetch(`${endpoint}/screenshot`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${memoryPairingToken}`,
      },
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    const data = (await res.json().catch(() => ({}))) as {
      ok?: boolean;
      base64?: string;
      mimeType?: string;
      error?: string;
    };
    if (!res.ok || !data.ok || !data.base64) {
      if (res.status === 401) disconnectDesktopAgent();
      return { ok: false, error: data.error || 'Unable to capture laptop screen.' };
    }
    return {
      ok: true,
      base64: data.base64,
      mimeType: data.mimeType || 'image/jpeg',
    };
  } catch (err) {
    clearTimeout(timer);
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Desktop agent unreachable.',
    };
  }
}
