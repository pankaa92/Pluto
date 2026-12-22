import React, { useEffect, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  Download,
  ExternalLink,
  Globe,
  Laptop,
  Layers,
  Link2,
  MonitorCog,
  Play,
  Plus,
  Power,
  RefreshCw,
  Shield,
  Smartphone,
  Terminal,
  Trash2,
  Unplug,
  Volume2,
} from 'lucide-react';
import type {
  ActiveSpeakerInfo,
  AppPermission,
  DeviceNode,
  JarvisSettings,
  SmartDevice,
  TaskItem,
  TaskStatus,
  VoiceProfile,
  VoiceRelationship,
} from '../types/jarvis';
import {
  extractBrowserLaunchLink,
  isBasicSafeCommand,
} from '../lib/commandPolicy';
import {
  clearDesktopOverlay,
  disconnectDesktopAgent,
  executeOnDesktopAgent,
  fetchDesktopSafetyStatus,
  getDesktopAgentState,
  killDesktopAgent,
  pairDesktopAgent,
  probeDesktopAgent,
  resumeDesktopAgent,
  showDesktopOverlay,
  subscribeDesktopAgent,
  type DesktopAgentState,
} from '../lib/desktopAgentBridge';
import { PWAInstallButton } from './PWAInstallButton';
import { VoiceProfilesPanel } from './VoiceProfilesPanel';
import { DiagnosticsPanel } from './DiagnosticsPanel';
import plutoAgentSource from '../../desktop-agent/pluto-agent.mjs?raw';

interface ComputerControlProps {
  permissions: AppPermission[];
  tasks: TaskItem[];
  onAddPermission: (input: {
    appName: string;
    category: string;
    accessLevel: AppPermission['accessLevel'];
    executableHint: string;
  }) => Promise<void>;
  onUpdatePermission: (id: string, accessLevel: AppPermission['accessLevel']) => Promise<void>;
  onDeletePermission: (id: string) => Promise<void>;
  onDispatchCommand: (input: {
    title: string;
    description: string;
    status: TaskStatus;
    priority: 'high';
    targetPlatform: 'desktop' | 'mobile';
    actionType: 'desktop_command' | 'mobile_action';
    commandPayload: string;
    steps: string[];
  }) => Promise<void>;
  onUpdateTaskStatus: (id: string, status: TaskStatus) => Promise<void>;
}

const DesktopAgentBridgeCard: React.FC = () => {
  const [agent, setAgent] = useState<DesktopAgentState>(() => getDesktopAgentState());
  const [endpointInput, setEndpointInput] = useState(() => getDesktopAgentState().endpoint);
  const [tokenInput, setTokenInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    setAgent(getDesktopAgentState());
    const unsub = subscribeDesktopAgent(() => setAgent(getDesktopAgentState()));
    void probeDesktopAgent();
    return unsub;
  }, []);

  const handleProbe = async () => {
    setBusy(true);
    setFeedback(null);
    const st = await probeDesktopAgent(endpointInput);
    setBusy(false);
    if (!st.reachable) {
      setFeedback('No agent detected on 127.0.0.1:8765 yet. Start pluto-agent.mjs first.');
    }
  };

  const handlePair = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    const res = await pairDesktopAgent(tokenInput, endpointInput);
    setBusy(false);
    if (res.ok) {
      setTokenInput('');
      setFeedback(`Paired with ${res.state.hostname || 'Laptop'} (${res.state.platform}).`);
    } else {
      setFeedback(res.error || 'Pairing failed.');
    }
  };

  const handleTestTab = async () => {
    setBusy(true);
    setFeedback(null);
    const res = await executeOnDesktopAgent({
      appName: 'Web Browser',
      command: 'Open Google Search',
      launchUrl: 'https://www.google.com',
    });
    setBusy(false);
    setFeedback(res.executed ? res.detail || 'Opened Google in laptop browser.' : res.error || 'Failed.');
  };

  const handleKillSwitch = async () => {
    setBusy(true);
    const res = await killDesktopAgent('Manual kill switch triggered from Computer Control.');
    setBusy(false);
    setFeedback(res.ok ? 'Kill switch engaged — all GUI control paused.' : res.error || 'Failed.');
  };

  const handleResumeAgent = async () => {
    setBusy(true);
    const res = await resumeDesktopAgent();
    setBusy(false);
    setFeedback(res.ok ? 'Desktop agent resumed and ready.' : res.error || 'Failed.');
  };

  const handleTestOverlay = async () => {
    setBusy(true);
    const res = await showDesktopOverlay({
      x: 160,
      y: 120,
      width: 240,
      height: 64,
      label: 'PLUTO Pointer — Test Highlight',
      color: '#00D9FF',
      durationMs: 4500,
    });
    setBusy(false);
    setFeedback(
      res.ok
        ? `Highlight overlay shown (${res.mode === 'web_overlay_only' ? 'in-app preview' : 'native click-through overlay'}).`
        : res.error || 'Overlay failed.'
    );
  };

  const handleClearOverlay = async () => {
    await clearDesktopOverlay();
    setFeedback('Cleared highlight overlay.');
  };

  const handleRefreshSafety = async () => {
    setBusy(true);
    const st = await fetchDesktopSafetyStatus();
    setBusy(false);
    setFeedback(
      st
        ? st.paused
          ? `Paused: ${st.reason || 'Kill switch active'}`
          : `Armed & ready · Escape watcher: ${st.escapeWatcherMode || 'terminal'}`
        : 'Unable to fetch safety status.'
    );
  };

  const handleDownloadScript = () => {
    const blob = new Blob([plutoAgentSource], {
      type: 'text/javascript;charset=utf-8',
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'pluto-agent.mjs';
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    setFeedback('Downloaded pluto-agent.mjs — run `node pluto-agent.mjs` in your Downloads folder.');
  };

  const handleCopyTerminalCommand = async () => {
    try {
      const bytes = new TextEncoder().encode(plutoAgentSource);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const b64 = btoa(binary);
      const cmd = `node -e "require('fs').writeFileSync('pluto-agent.mjs', Buffer.from('${b64}','base64'))" && node pluto-agent.mjs`;
      await navigator.clipboard.writeText(cmd);
      setFeedback('Copied 1-step terminal command! Paste & press Enter in Terminal to create and launch pluto-agent.mjs.');
    } catch {
      setFeedback('Clipboard access unavailable — click Download pluto-agent.mjs instead.');
    }
  };

  const handleCopyScript = async () => {
    try {
      await navigator.clipboard.writeText(plutoAgentSource);
      setFeedback('Copied full pluto-agent.mjs source to clipboard.');
    } catch {
      setFeedback('Clipboard access unavailable — use Download pluto-agent.mjs instead.');
    }
  };

  return (
    <section className="hud-panel rounded-2xl p-5 space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#0F1E36] border border-[#00D9FF]/30 flex items-center justify-center shrink-0 mt-0.5">
            <Laptop className="w-4 h-4 text-[#00D9FF]" />
          </div>
          <div>
            <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
              Local Laptop Desktop Agent (v2.0)
            </h2>
            <p className="text-xs text-[#91A5BE]">
              Approval-gated mouse/keyboard control, global <span className="font-mono-tabular text-[#F3F8FF]">Esc×2</span> kill switch, mouse-movement takeover, and click-through highlight overlays right on your laptop.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <span
            className={`text-xs font-medium whitespace-nowrap ${
              agent.paired
                ? 'text-[#22C55E]'
                : agent.reachable
                ? 'text-[#75ECFF]'
                : 'text-[#91A5BE]'
            }`}
          >
            {agent.paired
              ? `Paired · ${agent.hostname || 'Laptop'} (${agent.platform || 'desktop'})`
              : agent.reachable
              ? 'Agent Detected · Enter Token'
              : 'Not Running'}
          </span>
          <button
            type="button"
            onClick={() => void handleProbe()}
            disabled={busy}
            title="Detect local agent"
            aria-label="Detect local agent"
            className="p-1.5 rounded-lg bg-[#080D18] border border-[#00D9FF]/20 text-[#91A5BE] hover:text-[#75ECFF] cursor-pointer disabled:opacity-40"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${busy ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {!agent.paired && (agent.inIframe || agent.isSafari || agent.blockedByBrowserPolicy) && (
        <div className="rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 px-3.5 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs">
          <div className="space-y-0.5 text-[#FDE68A]">
            <p className="font-medium">
              {agent.isSafari
                ? 'Safari blocks HTTPS sites from reaching http://127.0.0.1:8765.'
                : 'Preview frame detected — browsers block embedded iframes from accessing 127.0.0.1.'}
            </p>
            <p className="text-[11px] text-[#FDE68A]/85">
              {agent.isSafari
                ? 'Open PLUTO in Google Chrome, Brave, or Edge to pair with your running laptop agent.'
                : 'Open PLUTO in its own Chrome tab (and click Allow if Chrome asks for Local Network Access), then click Pair Laptop.'}
            </p>
          </div>
          {!agent.isSafari && typeof window !== 'undefined' && (
            <a
              href={window.location.href}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#F59E0B] text-[#050912] font-semibold hover:bg-[#FBBF24] shrink-0 whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Open PLUTO in Full Tab
            </a>
          )}
        </div>
      )}

      {!agent.paired ? (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-1 border-t border-[#00D9FF]/10">
          <div className="lg:col-span-5 space-y-2.5 text-xs">
            <p className="font-medium text-[#75ECFF]">1. Install &amp; run on your laptop</p>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleDownloadScript}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#00D9FF]/15 border border-[#00D9FF]/40 text-[#75ECFF] hover:bg-[#00D9FF]/25 font-medium whitespace-nowrap cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                Download pluto-agent.mjs
              </button>
              <button
                type="button"
                onClick={() => void handleCopyTerminalCommand()}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F1E36] border border-[#00D9FF]/25 text-[#F3F8FF] hover:border-[#00D9FF] font-medium whitespace-nowrap cursor-pointer"
              >
                <Terminal className="w-3.5 h-3.5 text-[#00D9FF]" />
                Copy 1-Line Terminal Install
              </button>
              <button
                type="button"
                onClick={() => void handleCopyScript()}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#050912] border border-[#00D9FF]/18 text-[#91A5BE] hover:text-[#75ECFF] whitespace-nowrap cursor-pointer"
              >
                <Copy className="w-3 h-3" />
                Copy Code
              </button>
            </div>
            <p className="text-[11px] text-[#91A5BE]">
              Paste the 1-Line Install in Terminal (works in <span className="font-mono-tabular">~/Desktop</span> too) or run <span className="font-mono-tabular text-[#F3F8FF]">node pluto-agent.mjs</span> after downloading.
            </p>
          </div>

          <form onSubmit={handlePair} className="lg:col-span-7 space-y-2.5">
            <p className="text-xs font-medium text-[#75ECFF]">2. Paste terminal Pairing Token</p>
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
              <input
                type="text"
                value={endpointInput}
                onChange={(e) => setEndpointInput(e.target.value)}
                placeholder="http://127.0.0.1:8765"
                className="sm:col-span-4 rounded-xl bg-[#050912] border border-[#00D9FF]/20 px-3 py-2 text-xs font-mono-tabular text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
              />
              <input
                type="password"
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder="Paste Pairing Token…"
                className="sm:col-span-5 rounded-xl bg-[#050912] border border-[#00D9FF]/20 px-3 py-2 text-xs font-mono-tabular text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
              />
              <button
                type="submit"
                disabled={busy || tokenInput.trim().length < 16}
                className="sm:col-span-3 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-[#00D9FF] text-[#050912] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-40 cursor-pointer whitespace-nowrap"
              >
                <Link2 className="w-3.5 h-3.5" />
                Pair Laptop
              </button>
            </div>
          </form>
        </div>
      ) : (
        <div className="pt-2 border-t border-[#00D9FF]/10 space-y-3 text-xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-1 min-w-0">
              <p className="text-[#F3F8FF] font-medium">
                Direct OS execution active on{' '}
                <span className="font-mono-tabular text-[#75ECFF]">{agent.endpoint}</span>
                {agent.version ? <span className="text-[#91A5BE]"> · v{agent.version}</span> : null}
              </p>
              <p className="text-[11px] text-[#91A5BE] truncate">
                Capabilities: {agent.capabilities.join(' · ') || 'open_url · open_app · capture_screen'}
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleTestTab()}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F1E36] border border-[#00D9FF]/35 text-[#75ECFF] hover:border-[#00D9FF] cursor-pointer whitespace-nowrap disabled:opacity-40"
              >
                <Globe className="w-3.5 h-3.5" />
                Test Tab
              </button>
              <button
                type="button"
                onClick={() => void handleTestOverlay()}
                disabled={busy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0F1E36] border border-[#00D9FF]/35 text-[#75ECFF] hover:border-[#00D9FF] cursor-pointer whitespace-nowrap disabled:opacity-40"
              >
                Highlight Overlay
              </button>
              {agent.activeOverlay && (
                <button
                  type="button"
                  onClick={() => void handleClearOverlay()}
                  disabled={busy}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#050912] border border-[#00D9FF]/20 text-[#91A5BE] hover:text-[#75ECFF] cursor-pointer whitespace-nowrap"
                >
                  Clear Overlay
                </button>
              )}
              <button
                type="button"
                onClick={() => {
                  disconnectDesktopAgent();
                  setFeedback('Disconnected from local laptop agent.');
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EF4444]/12 border border-[#EF4444]/30 text-[#FCA5A5] hover:bg-[#EF4444]/20 cursor-pointer whitespace-nowrap"
              >
                <Unplug className="w-3.5 h-3.5" />
                Disconnect
              </button>
            </div>
          </div>

          <div
            className={`rounded-xl px-3.5 py-2.5 border flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 ${
              agent.safety?.paused
                ? 'bg-[#EF4444]/10 border-[#EF4444]/40 text-[#FCA5A5]'
                : 'bg-[#22C55E]/8 border-[#22C55E]/25 text-[#BBF7D0]'
            }`}
          >
            <div className="space-y-0.5 min-w-0">
              <p className="font-medium">
                {agent.safety?.paused
                  ? `Safety Pause Active (${agent.safety.triggerType || 'kill_switch'})`
                  : 'Safety Armed · Approval gate ON · Esc×2 & mouse takeover active'}
              </p>
              <p className="text-[11px] opacity-85 truncate">
                {agent.safety?.paused
                  ? agent.safety.reason || 'All mouse & keyboard control halted until resumed.'
                  : 'Every GUI click, type, hotkey, and scroll asks your approval first. Press Esc twice or move your mouse to pause.'}
              </p>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => void handleRefreshSafety()}
                disabled={busy}
                className="px-2.5 py-1.5 rounded-lg bg-[#050912]/70 border border-current/25 text-[11px] font-medium hover:opacity-100 opacity-85 cursor-pointer whitespace-nowrap disabled:opacity-40"
              >
                Status
              </button>
              {agent.safety?.paused ? (
                <button
                  type="button"
                  onClick={() => void handleResumeAgent()}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg bg-[#22C55E] text-[#050912] text-[11px] font-semibold hover:bg-[#4ADE80] cursor-pointer whitespace-nowrap disabled:opacity-40"
                >
                  Resume Agent
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => void handleKillSwitch()}
                  disabled={busy}
                  className="px-3 py-1.5 rounded-lg bg-[#EF4444] text-white text-[11px] font-semibold hover:bg-[#F87171] cursor-pointer whitespace-nowrap disabled:opacity-40"
                >
                  Kill Switch (Stop)
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {(feedback || agent.lastError) && (
        <p className="text-xs text-[#75ECFF] bg-[#050912]/80 border border-[#00D9FF]/15 rounded-lg px-3 py-2">
          {feedback || agent.lastError}
        </p>
      )}
    </section>
  );
};

export const ComputerControlView: React.FC<ComputerControlProps> = ({
  permissions,
  tasks,
  onAddPermission,
  onUpdatePermission,
  onDeletePermission,
  onDispatchCommand,
  onUpdateTaskStatus,
}) => {
  const [appName, setAppName] = useState('');
  const [category, setCategory] = useState('Development');
  const [accessLevel, setAccessLevel] = useState<AppPermission['accessLevel']>('ask');
  const [cmdApp, setCmdApp] = useState('Visual Studio Code');
  const [cmdText, setCmdText] = useState('');

  const commandTasks = tasks.filter(
    (t) => t.actionType === 'desktop_command' || t.actionType === 'mobile_action'
  );

  const handleQueueCommand = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cmdText.trim()) return;
    const perm = permissions.find((p) =>
      p.appName.toLowerCase().includes(cmdApp.toLowerCase())
    );
    const basicSafe = isBasicSafeCommand(cmdApp, cmdText);
    const launchLink = extractBrowserLaunchLink(cmdApp, cmdText);
    let status: TaskStatus =
      perm?.accessLevel === 'blocked'
        ? 'rejected'
        : basicSafe || perm?.accessLevel === 'auto'
        ? 'in_progress'
        : 'awaiting_approval';

    if (
      getDesktopAgentState().paired &&
      status === 'in_progress'
    ) {
      const execRes = await executeOnDesktopAgent({
        appName: cmdApp,
        command: cmdText.trim(),
        launchUrl: launchLink?.uri,
      });
      if (execRes.executed) {
        status = 'completed';
      }
    }

    await onDispatchCommand({
      title: `${cmdApp}: ${cmdText.trim()}`,
      description: 'Dispatched from Computer Control console',
      status,
      priority: 'high',
      targetPlatform: 'desktop',
      actionType: 'desktop_command',
      commandPayload: cmdText.trim(),
      steps: [`Verify ${cmdApp} policy (${perm?.accessLevel || 'ask'})`, `Run: ${cmdText.trim()}`],
    });
    setCmdText('');
  };

  const getCategoryIcon = (cat: string) => {
    switch (cat.toLowerCase()) {
      case 'development':
        return <Code2 className="w-4 h-4 text-[#00D9FF]" />;
      case 'shell':
        return <Terminal className="w-4 h-4 text-[#F59E0B]" />;
      case 'browser':
        return <Globe className="w-4 h-4 text-[#3478F6]" />;
      case 'media':
        return <Volume2 className="w-4 h-4 text-[#75ECFF]" />;
      default:
        return <Layers className="w-4 h-4 text-[#22C55E]" />;
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-start gap-3.5">
          <div className="w-10 h-10 rounded-xl bg-[#14243A] border border-[#00D9FF]/30 flex items-center justify-center shrink-0 mt-0.5">
            <MonitorCog className="w-5 h-5 text-[#00D9FF]" />
          </div>
          <div>
            <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
              Computer Control & Permissions
            </h1>
            <p className="mt-1 text-sm text-[#91A5BE]">
              Authorize desktop applications, enforce approval gates, and dispatch commands to your local Tauri + Python agent.
            </p>
          </div>
        </div>

        {/* Local Laptop Agent Bridge */}
        <DesktopAgentBridgeCard />

        {/* Dispatch Command */}
        <form onSubmit={handleQueueCommand} className="jarvis-surface rounded-2xl p-5 space-y-3">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#75ECFF]">
            <Play className="w-3.5 h-3.5 shrink-0" />
            <span>Dispatch Authorized Desktop Action</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
            <input
              type="text"
              value={cmdApp}
              onChange={(e) => setCmdApp(e.target.value)}
              placeholder="Target application"
              className="sm:col-span-4 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
            <input
              type="text"
              value={cmdText}
              onChange={(e) => setCmdText(e.target.value)}
              placeholder="Command or action (e.g. open workspace ~/projects/pluto)"
              className="sm:col-span-6 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3.5 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
            <button
              type="submit"
              disabled={!cmdText.trim()}
              className="sm:col-span-2 inline-flex items-center justify-center px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-50 cursor-pointer whitespace-nowrap"
            >
              Queue Action
            </button>
          </div>
        </form>

        {/* Application Permission Matrix */}
        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
            Application Authorization Policy
          </h2>

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!appName.trim()) return;
              await onAddPermission({
                appName: appName.trim(),
                category,
                accessLevel,
                executableHint: appName.trim().toLowerCase().replace(/\s+/g, '-'),
              });
              setAppName('');
            }}
            className="grid grid-cols-1 sm:grid-cols-12 gap-2.5"
          >
            <input
              type="text"
              value={appName}
              onChange={(e) => setAppName(e.target.value)}
              placeholder="Add application (e.g. Docker Desktop, Spotify)…"
              className="sm:col-span-5 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value)}
              className="sm:col-span-3 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF]"
            >
              <option value="Development">Development</option>
              <option value="Shell">Shell</option>
              <option value="Browser">Browser</option>
              <option value="Media">Media</option>
              <option value="Productivity">Productivity</option>
            </select>
            <select
              value={accessLevel}
              onChange={(e) =>
                setAccessLevel(e.target.value as AppPermission['accessLevel'])
              }
              className="sm:col-span-2 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-2.5 py-2 text-xs text-[#F3F8FF]"
            >
              <option value="auto">Auto</option>
              <option value="ask">Approval</option>
              <option value="blocked">Blocked</option>
            </select>
            <button
              type="submit"
              disabled={!appName.trim()}
              className="sm:col-span-2 inline-flex items-center justify-center gap-1 px-3.5 py-2 rounded-xl bg-[#14243A] border border-[#00D9FF]/35 text-xs font-medium text-[#75ECFF] hover:border-[#00D9FF] cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5 shrink-0" />
              Add Rule
            </button>
          </form>

          <div className="divide-y divide-[#00D9FF]/10">
            {permissions.map((perm) => (
              <div
                key={perm.id}
                className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              >
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#14243A] border border-[#00D9FF]/20 flex items-center justify-center shrink-0">
                    {getCategoryIcon(perm.category)}
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#F3F8FF] truncate">
                      {perm.appName}
                    </p>
                    <p className="text-xs text-[#91A5BE] truncate">
                      {perm.category} · <span className="font-mono-tabular">{perm.executableHint}</span>
                    </p>
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <div className="flex items-center gap-1 p-1 rounded-lg bg-[#080D18] border border-[#00D9FF]/15">
                    {(['auto', 'ask', 'blocked'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => onUpdatePermission(perm.id, lvl)}
                        className={`px-2.5 py-1 rounded-md text-[11px] font-medium capitalize cursor-pointer whitespace-nowrap ${
                          perm.accessLevel === lvl
                            ? lvl === 'blocked'
                              ? 'bg-[#EF4444]/20 text-[#EF4444]'
                              : lvl === 'ask'
                              ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                              : 'bg-[#22C55E]/20 text-[#22C55E]'
                            : 'text-[#91A5BE] hover:text-[#F3F8FF]'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                  <button
                    type="button"
                    onClick={() => onDeletePermission(perm.id)}
                    aria-label="Remove permission"
                    className="p-1.5 text-[#91A5BE] hover:text-[#EF4444] cursor-pointer shrink-0"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </section>

        {/* Command Queue */}
        <section className="jarvis-surface rounded-2xl p-5 space-y-3">
          <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
            Execution Queue
          </h2>
          {commandTasks.length === 0 ? (
            <p className="text-xs text-[#91A5BE]">
              No desktop or mobile commands queued yet.
            </p>
          ) : (
            <div className="divide-y divide-[#00D9FF]/10">
              {commandTasks.map((t) => (
                <div key={t.id} className="py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-medium text-[#F3F8FF] truncate">{t.title}</p>
                    <p className="text-xs text-[#91A5BE]">
                      {t.targetPlatform} · {t.status.replace('_', ' ')}
                    </p>
                  </div>
                  {t.status === 'awaiting_approval' && (
                    <div className="flex items-center gap-2 shrink-0">
                      <button
                        type="button"
                        onClick={() => onUpdateTaskStatus(t.id, 'in_progress')}
                        className="px-3 py-1 rounded-lg bg-[#22C55E]/15 text-[#22C55E] text-xs font-medium cursor-pointer"
                      >
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => onUpdateTaskStatus(t.id, 'rejected')}
                        className="px-3 py-1 rounded-lg bg-[#EF4444]/15 text-[#EF4444] text-xs font-medium cursor-pointer"
                      >
                        Deny
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};

interface SmartHomeProps {
  devices: SmartDevice[];
  onAddDevice: (input: {
    name: string;
    room: string;
    category: SmartDevice['category'];
  }) => Promise<void>;
  onUpdateDevice: (
    id: string,
    patch: Partial<Pick<SmartDevice, 'isOn' | 'level' | 'mode'>>
  ) => Promise<void>;
  onDeleteDevice: (id: string) => Promise<void>;
}

export const SmartHomeView: React.FC<SmartHomeProps> = ({
  devices,
  onAddDevice,
  onUpdateDevice,
  onDeleteDevice,
}) => {
  const [name, setName] = useState('');
  const [room, setRoom] = useState('Living Room');
  const [category, setCategory] = useState<SmartDevice['category']>('lighting');

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
            Smart Home Control
          </h1>
          <p className="mt-1 text-sm text-[#91A5BE]">
            Adjust environment systems directly or via PLUTO natural language commands.
          </p>
        </div>

        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name.trim()) return;
            await onAddDevice({ name: name.trim(), room: room.trim(), category });
            setName('');
          }}
          className="jarvis-surface rounded-2xl p-4 flex flex-col sm:flex-row gap-2.5"
        >
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Device name (e.g. Perimeter Lock, Studio Speakers)…"
            className="flex-1 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
          />
          <input
            type="text"
            value={room}
            onChange={(e) => setRoom(e.target.value)}
            placeholder="Room"
            className="sm:w-36 rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
          />
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value as SmartDevice['category'])}
            className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF]"
          >
            <option value="lighting">Lighting</option>
            <option value="climate">Climate</option>
            <option value="security">Security</option>
            <option value="media">Media</option>
            <option value="power">Power</option>
          </select>
          <button
            type="submit"
            disabled={!name.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Add Device
          </button>
        </form>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {devices.map((dev) => (
            <div key={dev.id} className="jarvis-surface rounded-2xl p-5 space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-xs text-[#91A5BE] capitalize">
                    {dev.room} · {dev.category}
                  </p>
                  <h3 className="mt-0.5 font-display text-base font-semibold text-[#F3F8FF]">
                    {dev.name}
                  </h3>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onUpdateDevice(dev.id, { isOn: !dev.isOn })}
                    aria-label={dev.isOn ? 'Turn off' : 'Turn on'}
                    className={`p-2 rounded-xl border transition-colors cursor-pointer ${
                      dev.isOn
                        ? 'bg-[#00D9FF]/15 border-[#00D9FF] text-[#75ECFF]'
                        : 'bg-[#080D18] border-[#00D9FF]/15 text-[#91A5BE]'
                    }`}
                  >
                    <Power className="w-4 h-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => onDeleteDevice(dev.id)}
                    aria-label="Remove smart device"
                    className="p-2 text-[#91A5BE] hover:text-[#EF4444] cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-[#91A5BE]">
                    {dev.category === 'climate' ? 'Target Temp' : 'Intensity'}
                  </span>
                  <span className="font-mono-tabular text-[#F3F8FF]">
                    {dev.level}
                    {dev.category === 'climate' ? '°F' : '%'}
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={100}
                  value={dev.level}
                  onChange={(e) =>
                    onUpdateDevice(dev.id, { level: Number(e.target.value) })
                  }
                  className="w-full accent-[#00D9FF] cursor-pointer"
                />
              </div>

              <div className="flex items-center justify-between text-xs pt-1 border-t border-[#00D9FF]/10">
                <span className="text-[#91A5BE]">Mode</span>
                <span className="capitalize text-[#75ECFF]">{dev.mode}</span>
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

interface DeviceManagerProps {
  devices: DeviceNode[];
  onAddDevice: (input: {
    name: string;
    platform: 'desktop' | 'mobile' | 'web';
    os: string;
    localAiReady: boolean;
    capabilities: string[];
  }) => Promise<void>;
  onUpdateStatus: (id: string, status: 'online' | 'standby' | 'offline') => Promise<void>;
  onDeleteDevice: (id: string) => Promise<void>;
}

const COMPANION_SNIPPETS = {
  desktop: `// Tauri 2 Desktop Companion (src/plutoBridge.ts)
// Connects Windows/macOS local automation & "Hey PLUTO" wake-word service to shared Firestore
import { invoke } from '@tauri-apps/api/core';
import { collection, onSnapshot, query, where, updateDoc, doc } from 'firebase/firestore';

export function subscribeDesktopCommands(db, ownerUid: string) {
  const q = query(
    collection(db, 'tasks'),
    where('ownerId', '==', ownerUid),
    where('targetPlatform', '==', 'desktop'),
    where('status', '==', 'in_progress')
  );
  return onSnapshot(q, async (snap) => {
    for (const d of snap.docs) {
      const task = d.data();
      const result = await fetch('http://127.0.0.1:8765/execute', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: task.commandPayload }),
      }).then((r) => r.json());
      await updateDoc(doc(db, 'tasks', d.id), { status: 'completed' });
    }
  });
}`,
  python: `# Local Python Automation Service (local_service.py)
# Run alongside Tauri 2 Desktop App for "Hey PLUTO" wake-word, OS automation & Ollama bridge
from fastapi import FastAPI
from pydantic import BaseModel
import subprocess, httpx

app = FastAPI(title="PLUTO Local Automation Service")

class CommandPayload(BaseModel):
    command: str

@app.get("/health")
def health():
    return {"status": "online", "service": "pluto-local-python"}

@app.post("/execute")
def execute_approved_command(payload: CommandPayload):
    # Only executes commands approved by the user in Firestore
    return {"accepted": True, "command": payload.command}`,
  mobile: `// Expo React Native Companion (App.tsx)
// Connects iOS & Android voice + reminders + remote desktop triggers to shared backend
import React, { useState } from 'react';
import { View, Text, Pressable, TextInput } from 'react-native';

export default function PlutoMobileCompanion({ apiBaseUrl }: { apiBaseUrl: string }) {
  const [prompt, setPrompt] = useState('');
  const [reply, setReply] = useState('');

  const sendCommand = async () => {
    const res = await fetch(\`\${apiBaseUrl}/api/pluto/chat\`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: prompt }),
    });
    const data = await res.json();
    setReply(data.reply);
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#080D18', padding: 24 }}>
      <Text style={{ color: '#00D9FF', fontSize: 22 }}>PLUTO Mobile</Text>
      <TextInput value={prompt} onChangeText={setPrompt} placeholder="Command..." />
      <Pressable onPress={sendCommand}><Text style={{ color: '#75ECFF' }}>Send</Text></Pressable>
      <Text style={{ color: '#F3F8FF', marginTop: 16 }}>{reply}</Text>
    </View>
  );
}`,
};

export const DeviceManagerView: React.FC<DeviceManagerProps> = ({
  devices,
  onAddDevice,
  onUpdateStatus,
  onDeleteDevice,
}) => {
  const [name, setName] = useState('');
  const [platform, setPlatform] = useState<'desktop' | 'mobile' | 'web'>('desktop');
  const [os, setOs] = useState('macOS 15 / Tauri 2');
  const [localAiReady, setLocalAiReady] = useState(true);
  const [snippetTab, setSnippetTab] = useState<'desktop' | 'python' | 'mobile'>('desktop');

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-4xl mx-auto space-y-6">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
            Device Manager
          </h1>
          <p className="mt-1 text-sm text-[#91A5BE]">
            Register and monitor your Web, Desktop (Local Agent / Tauri 2), and Mobile (Expo) nodes.
          </p>
        </div>

        {/* Local Laptop Agent Bridge */}
        <DesktopAgentBridgeCard />

        {/* Register Device */}
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!name.trim()) return;
            await onAddDevice({
              name: name.trim(),
              platform,
              os: os.trim() || platform,
              localAiReady,
              capabilities:
                platform === 'desktop'
                  ? ['local_automation', 'wake_word', 'python_bridge']
                  : platform === 'mobile'
                  ? ['voice', 'notifications', 'remote_trigger']
                  : ['voice', 'vision', 'cloud_ai'],
            });
            setName('');
          }}
          className="jarvis-surface rounded-2xl p-4 grid grid-cols-1 sm:grid-cols-4 gap-2.5 items-center"
        >
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Device name (e.g. Lab MacBook Pro)"
            className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
          />
          <select
            value={platform}
            onChange={(e) => {
              const p = e.target.value as 'desktop' | 'mobile' | 'web';
              setPlatform(p);
              setOs(
                p === 'desktop'
                  ? 'macOS / Windows (Tauri 2)'
                  : p === 'mobile'
                  ? 'iOS / Android (Expo)'
                  : 'Web Browser'
              );
            }}
            className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF]"
          >
            <option value="desktop">Desktop (Tauri 2)</option>
            <option value="mobile">Mobile (Expo)</option>
            <option value="web">Web Command</option>
          </select>
          <input
            type="text"
            value={os}
            onChange={(e) => setOs(e.target.value)}
            placeholder="OS / Runtime"
            className="rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-xs text-[#F3F8FF] focus:outline-none"
          />
          <button
            type="submit"
            disabled={!name.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-50 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            Register Node
          </button>
        </form>

        {/* Registered Devices */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {devices.map((dev) => (
            <div key={dev.id} className="jarvis-surface rounded-2xl p-4 space-y-3">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-9 h-9 rounded-xl bg-[#14243A] border border-[#00D9FF]/25 flex items-center justify-center shrink-0">
                    {dev.platform === 'mobile' ? (
                      <Smartphone className="w-4 h-4 text-[#75ECFF]" />
                    ) : dev.platform === 'desktop' ? (
                      <Laptop className="w-4 h-4 text-[#00D9FF]" />
                    ) : (
                      <Globe className="w-4 h-4 text-[#3478F6]" />
                    )}
                  </div>
                  <div className="min-w-0">
                    <h3 className="text-sm font-semibold text-[#F3F8FF] truncate">
                      {dev.name}
                    </h3>
                    <p className="text-xs text-[#91A5BE] truncate">{dev.os}</p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => onDeleteDevice(dev.id)}
                  aria-label="Remove device"
                  className="p-1.5 text-[#91A5BE] hover:text-[#EF4444] cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>

              <div className="flex items-center justify-between gap-2 pt-2 border-t border-[#00D9FF]/10 text-xs">
                <span className="text-[#91A5BE]">
                  {dev.capabilities.join(' · ')}
                </span>
                <div className="flex items-center gap-1 shrink-0">
                  {(['online', 'standby', 'offline'] as const).map((st) => (
                    <button
                      key={st}
                      type="button"
                      onClick={() => onUpdateStatus(dev.id, st)}
                      className={`px-2 py-1 rounded-md text-[11px] capitalize cursor-pointer ${
                        dev.status === st
                          ? st === 'online'
                            ? 'bg-[#22C55E]/20 text-[#22C55E]'
                            : st === 'standby'
                            ? 'bg-[#F59E0B]/20 text-[#F59E0B]'
                            : 'bg-[#14243A] text-[#F3F8FF]'
                          : 'text-[#91A5BE]'
                      }`}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>

        {/* Multi-Platform Companion Integration Code */}
        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-2">
              <Code2 className="w-4 h-4 text-[#00D9FF]" />
              <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
                Companion Platform Bridges
              </h2>
            </div>
            <div className="flex items-center gap-1 p-1 rounded-xl bg-[#080D18] border border-[#00D9FF]/15">
              {(
                [
                  { id: 'desktop', label: 'Tauri 2 Desktop' },
                  { id: 'python', label: 'Local Python' },
                  { id: 'mobile', label: 'Expo Mobile' },
                ] as const
              ).map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setSnippetTab(t.id)}
                  className={`px-3 py-1 rounded-lg text-xs font-medium cursor-pointer ${
                    snippetTab === t.id
                      ? 'bg-[#14243A] text-[#75ECFF]'
                      : 'text-[#91A5BE] hover:text-[#F3F8FF]'
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <pre className="rounded-xl bg-[#080D18] border border-[#00D9FF]/15 p-4 text-xs text-[#75ECFF] font-mono-tabular overflow-x-auto leading-relaxed">
            {COMPANION_SNIPPETS[snippetTab]}
          </pre>
        </section>
      </div>
    </div>
  );
};

interface SettingsProps {
  displayName: string;
  email?: string;
  settings: JarvisSettings;
  onSave: (patch: Partial<JarvisSettings>, displayName?: string) => Promise<void>;
  voiceProfiles?: VoiceProfile[];
  activeSpeaker?: ActiveSpeakerInfo | null;
  onSaveVoiceProfile?: (input: {
    id?: string;
    speakerId?: string;
    name: string;
    relationship: VoiceRelationship;
    notes: string;
    fingerprintJson: string;
    sampleCount: number;
    isPrimary: boolean;
    consentStatus?: 'granted' | 'pending' | 'revoked';
    enrolledAt?: string;
    lastRecognizedAt?: string;
  }) => Promise<string | undefined>;
  onRenameVoiceProfile?: (
    id: string,
    name: string,
    relationship?: VoiceRelationship,
    notes?: string
  ) => Promise<void>;
  onSetVoiceConsent?: (id: string, consentStatus: 'granted' | 'pending' | 'revoked') => Promise<void>;
  onDeleteVoiceProfile?: (id: string) => Promise<void>;
  onSelectActiveSpeaker?: (speaker: ActiveSpeakerInfo | null) => void;
}

export const SettingsView: React.FC<SettingsProps> = ({
  displayName,
  email,
  settings,
  onSave,
  voiceProfiles = [],
  activeSpeaker = null,
  onSaveVoiceProfile,
  onRenameVoiceProfile,
  onSetVoiceConsent,
  onDeleteVoiceProfile,
  onSelectActiveSpeaker,
}) => {
  const [name, setName] = useState(displayName);
  const [draft, setDraft] = useState(settings);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  useEffect(() => {
    setName(displayName);
  }, [displayName]);

  const handleSave = async () => {
    await onSave(draft, name);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
              Settings & Governance
            </h1>
            <p className="mt-1 text-sm text-[#91A5BE]">
              Identity, wake-word preferences, and automation safety controls.
            </p>
          </div>
          <button
            type="button"
            onClick={handleSave}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] cursor-pointer"
          >
            <Check className="w-4 h-4" />
            {saved ? 'Saved' : 'Save Settings'}
          </button>
        </div>

        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
            Operator Identity
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="block text-xs text-[#91A5BE]">
              Display Name
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="mt-1.5 w-full rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
              />
            </label>
            <div className="text-xs text-[#91A5BE]">
              <span>Synchronized Account</span>
              <p className="mt-2.5 text-sm text-[#F3F8FF] truncate">
                {email || 'Authenticated Google Account'}
              </p>
            </div>
          </div>
        </section>

        <section className="jarvis-surface rounded-2xl p-5 space-y-4">
          <div className="flex items-center gap-2">
            <Shield className="w-4 h-4 text-[#22C55E]" />
            <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
              Automation & Privacy Controls
            </h2>
          </div>

          <div className="divide-y divide-[#00D9FF]/10 text-sm">
            <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="font-medium text-[#F3F8FF]">
                  Require approval before running sensitive computer commands
                </p>
                <p className="text-xs text-[#91A5BE]">
                  Basic browser & web-search actions run automatically. Sensitive or terminal commands ask for your voice or click approval.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.requireCommandApproval}
                onChange={(e) =>
                  setDraft({ ...draft, requireCommandApproval: e.target.checked })
                }
                className="accent-[#00D9FF] w-4 h-4 shrink-0"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="font-medium text-[#F3F8FF]">
                  Enable hands-free "Hey PLUTO" wake-word listener
                </p>
                <p className="text-xs text-[#91A5BE]">
                  Uses browser speech recognition on PLUTO Home when idle.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.wakeWordEnabled}
                onChange={(e) =>
                  setDraft({ ...draft, wakeWordEnabled: e.target.checked })
                }
                className="accent-[#00D9FF] w-4 h-4 shrink-0"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="font-medium text-[#F3F8FF]">
                  Enable long-term personal memory
                </p>
                <p className="text-xs text-[#91A5BE]">
                  Allows PLUTO to recall relevant projects, preferences, and routines across sessions.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.memoryEnabled !== false}
                onChange={(e) =>
                  setDraft({ ...draft, memoryEnabled: e.target.checked })
                }
                className="accent-[#00D9FF] w-4 h-4 shrink-0"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="font-medium text-[#F3F8FF]">
                  Automatic personal memory extraction
                </p>
                <p className="text-xs text-[#91A5BE]">
                  Allows PLUTO to store non-sensitive facts and preferences mentioned naturally in conversation.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.memoryAutoCapture}
                disabled={draft.memoryEnabled === false}
                onChange={(e) =>
                  setDraft({ ...draft, memoryAutoCapture: e.target.checked })
                }
                className="accent-[#00D9FF] w-4 h-4 shrink-0 disabled:opacity-40"
              />
            </label>

            <label className="py-3 flex items-center justify-between gap-4 cursor-pointer">
              <div>
                <p className="font-medium text-[#F3F8FF]">
                  Proactive next-step & task suggestions
                </p>
                <p className="text-xs text-[#91A5BE]">
                  Lets PLUTO offer contextual next steps and remind you about unfinished workflows without interrupting.
                </p>
              </div>
              <input
                type="checkbox"
                checked={draft.proactiveMode !== false}
                onChange={(e) =>
                  setDraft({ ...draft, proactiveMode: e.target.checked })
                }
                className="accent-[#00D9FF] w-4 h-4 shrink-0"
              />
            </label>
          </div>
        </section>

        {onSaveVoiceProfile && onDeleteVoiceProfile && onSelectActiveSpeaker && (
          <VoiceProfilesPanel
            profiles={voiceProfiles}
            activeSpeaker={activeSpeaker}
            highThreshold={draft.voiceHighThreshold}
            mediumThreshold={draft.voiceMediumThreshold}
            onUpdateThresholds={(high, medium) => {
              const patch = { voiceHighThreshold: high, voiceMediumThreshold: medium };
              setDraft((prev) => ({ ...prev, ...patch }));
              void onSave(patch);
            }}
            onSaveProfile={onSaveVoiceProfile}
            onRenameProfile={onRenameVoiceProfile}
            onSetConsent={onSetVoiceConsent}
            onDeleteProfile={onDeleteVoiceProfile}
            onSelectActiveSpeaker={onSelectActiveSpeaker}
          />
        )}

        <DiagnosticsPanel />

        <section className="jarvis-surface rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-xl bg-[#00D9FF]/12 border border-[#00D9FF]/25 flex items-center justify-center shrink-0">
              <Smartphone className="w-4 h-4 text-[#75ECFF]" />
            </div>
            <div>
              <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
                Install PLUTO Mobile &amp; Desktop App
              </h2>
              <p className="text-xs text-[#91A5BE] mt-0.5">
                Install as a standalone app for offline shell caching, 1-tap Phone/WhatsApp/Maps cards, and mobile camera capture.
              </p>
            </div>
          </div>
          <div className="shrink-0">
            <PWAInstallButton />
          </div>
        </section>
      </div>
    </div>
  );
};
