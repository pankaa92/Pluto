import { useCallback, useEffect, useState } from 'react';
import { Menu, PanelRight, Search, Settings as SettingsIcon, X } from 'lucide-react';
import { ErrorBoundary } from './components/ErrorBoundary';
import { AuthGate } from './components/AuthGate';
import { Sidebar } from './components/Sidebar';
import { RightPanel } from './components/RightPanel';
import { CommandCenter } from './components/CommandCenter';
import {
  AIBrainView,
  ConversationHistoryView,
} from './components/HistoryAndBrainViews';
import {
  PersonalMemoryView,
  TaskManagerView,
} from './components/MemoryAndTasksViews';
import { VisionStudioView } from './components/VisionStudioView';
import {
  ComputerControlView,
  DeviceManagerView,
  SettingsView,
  SmartHomeView,
} from './components/ControlAndDeviceViews';
import { useJarvisStore } from './hooks/useJarvisStore';
import { signOutJarvis } from './lib/firebase';
import { probeDesktopAgent } from './lib/desktopAgentBridge';
import { OfflineIndicator, PWAInstallButton } from './components/PWAInstallButton';
import {
  SystemReadinessBadge,
  useSystemReadiness,
} from './components/SystemReadinessBadge';
import type { CoreState, NavSection } from './types/jarvis';

const SECTION_TITLES: Record<NavSection, string> = {
  home: 'Command Center',
  new_chat: 'Command Center',
  history: 'Conversations',
  brain: 'AI Brain',
  memory: 'Personal Memory',
  computer: 'Computer Control',
  vision: 'Vision Studio',
  tasks: 'Task Manager',
  smarthome: 'Smart Home',
  devices: 'Device Manager',
  settings: 'Settings',
};

const QUICK_JUMP_MAP: Array<[RegExp, NavSection]> = [
  [/^(memory|memories|brain memory)$/i, 'memory'],
  [/^(task|tasks|todo|queue)$/i, 'tasks'],
  [/^(brain|ai|model|models|llm)$/i, 'brain'],
  [/^(history|chat|chats|conversations)$/i, 'history'],
  [/^(computer|terminal|apps|permissions)$/i, 'computer'],
  [/^(vision|camera|image|screen)$/i, 'vision'],
  [/^(smart\s*home|lights|devices?\s*home|home)$/i, 'smarthome'],
  [/^(device|devices|nodes)$/i, 'devices'],
  [/^(setting|settings|prefs|preferences)$/i, 'settings'],
];

function JarvisShell() {
  const store = useJarvisStore();
  const [section, setSection] = useState<NavSection>('home');
  const [coreState, setCoreState] = useState<CoreState>('idle');
  const [audioLevel, setAudioLevel] = useState(0.1);
  const [micStatus, setMicStatus] = useState<'ready' | 'active' | 'denied'>('ready');
  const [localAiConnected, setLocalAiConnected] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [mobileStatusOpen, setMobileStatusOpen] = useState(false);
  const [quickQuery, setQuickQuery] = useState('');
  const [clockNow, setClockNow] = useState(() => new Date());
  const readiness = useSystemReadiness(Boolean(store.user), micStatus);

  useEffect(() => {
    const id = setInterval(() => setClockNow(new Date()), 1000);
    void probeDesktopAgent();
    return () => clearInterval(id);
  }, []);

  const testLocalEndpoint = useCallback(async (endpoint: string): Promise<boolean> => {
    try {
      const cleaned = endpoint.replace(/\/+$/, '');
      if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(cleaned)) {
        setLocalAiConnected(false);
        return false;
      }
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 1600);
      const res = await fetch(`${cleaned}/api/tags`, { signal: ctrl.signal });
      clearTimeout(timer);
      const ok = res.ok;
      setLocalAiConnected(ok);
      return ok;
    } catch {
      setLocalAiConnected(false);
      return false;
    }
  }, []);

  useEffect(() => {
    if (store.settings.localEndpoint) {
      testLocalEndpoint(store.settings.localEndpoint);
    }
  }, [store.settings.localEndpoint, testLocalEndpoint]);

  const handleSelectSection = async (next: NavSection) => {
    if (next === 'new_chat') {
      await store.createConversation('New Command Session');
      setSection('home');
      return;
    }
    setSection(next);
  };

  const handleSidebarToggleVoice = () => {
    if (section !== 'home' && section !== 'new_chat') {
      setSection('home');
      setTimeout(() => window.dispatchEvent(new CustomEvent('pluto:toggle-voice')), 80);
    } else {
      window.dispatchEvent(new CustomEvent('pluto:toggle-voice'));
    }
  };

  const handleSidebarQuickFocus = () => {
    if (section !== 'home' && section !== 'new_chat') {
      setSection('home');
      setTimeout(
        () =>
          window.dispatchEvent(
            new CustomEvent('pluto:quick-command', {
              detail: { command: 'Switch smart home to focus mode' },
            })
          ),
        80
      );
    } else {
      window.dispatchEvent(
        new CustomEvent('pluto:quick-command', {
          detail: { command: 'Switch smart home to focus mode' },
        })
      );
    }
  };

  const handleQuickTopSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const q = quickQuery.trim();
    if (!q) return;
    setQuickQuery('');

    for (const [pattern, target] of QUICK_JUMP_MAP) {
      if (pattern.test(q)) {
        setSection(target);
        return;
      }
    }

    if (section !== 'home' && section !== 'new_chat') {
      setSection('home');
      setTimeout(
        () =>
          window.dispatchEvent(
            new CustomEvent('pluto:quick-command', { detail: { command: q } })
          ),
        80
      );
    } else {
      window.dispatchEvent(
        new CustomEvent('pluto:quick-command', { detail: { command: q } })
      );
    }
  };

  if (!store.authReady) {
    return (
      <div className="min-h-screen bg-[#050912] text-[#91A5BE] flex items-center justify-center text-sm">
        Initializing PLUTO Core…
      </div>
    );
  }

  if (!store.user) {
    return <AuthGate />;
  }

  const userName =
    store.profile?.displayName ||
    store.user.displayName ||
    store.user.email?.split('@')[0] ||
    'Operator';

  const pendingTaskCount = store.tasks.filter(
    (t) =>
      t.status === 'pending' ||
      t.status === 'awaiting_approval' ||
      t.status === 'in_progress'
  ).length;

  const headerTime = clockNow.toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  const headerDate = clockNow.toLocaleDateString(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });

  return (
    <div className="h-screen w-full overflow-hidden bg-[#050912] jarvis-grid-backdrop text-[#F3F8FF] flex flex-col lg:flex-row">
      {/* Compact mobile/tablet top bar */}
      <header className="lg:hidden min-h-13 shrink-0 px-3 pt-[env(safe-area-inset-top)] border-b border-[#00D9FF]/15 bg-[#070D19]/95 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setMobileNavOpen(true)}
          aria-label="Open navigation"
          className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#91A5BE] hover:text-[#F3F8FF] hover:bg-[#0F1B30] cursor-pointer shrink-0"
        >
          <Menu className="w-5 h-5" />
        </button>

        <span className="font-display text-sm font-semibold tracking-wide text-[#F3F8FF] truncate">
          {SECTION_TITLES[section]}
        </span>

        <div className="flex items-center gap-1.5 shrink-0">
          <SystemReadinessBadge
            readiness={readiness}
            compact
            onOpenSettings={() => setSection('settings')}
          />
          <PWAInstallButton compact />
          <button
            type="button"
            onClick={() => setMobileStatusOpen((v) => !v)}
            aria-label="Toggle system status panel"
            className="min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg text-[#91A5BE] hover:text-[#00D9FF] hover:bg-[#0F1B30] cursor-pointer shrink-0"
          >
            <PanelRight className="w-5 h-5" />
          </button>
        </div>
      </header>

      {/* Left Sidebar */}
      <Sidebar
        activeSection={section}
        onSelect={handleSelectSection}
        userName={userName}
        onSignOut={() => signOutJarvis()}
        pendingTaskCount={pendingTaskCount}
        mobileOpen={mobileNavOpen}
        onCloseMobile={() => setMobileNavOpen(false)}
        coreState={coreState}
        audioLevel={audioLevel}
        onToggleVoice={handleSidebarToggleVoice}
        onQuickFocus={handleSidebarQuickFocus}
      />

      {/* Right Workspace Column: Sleek 1-Row Top Command Header + Main + Right Intelligence Rail */}
      <div className="flex-1 min-w-0 h-full flex flex-col overflow-hidden">
        {/* Desktop Top Header (Clean 3-Zone Bar) */}
        <header className="hidden lg:flex h-14 shrink-0 items-center justify-between gap-6 px-6 border-b border-[#00D9FF]/14 bg-[#070D19]/80 backdrop-blur-md">
          {/* Zone 1: Clean Section Breadcrumb */}
          <div className="flex items-center gap-2 text-xs whitespace-nowrap shrink-0">
            <span className="font-display font-semibold tracking-wider text-[#75ECFF]">
              PLUTO
            </span>
            <span className="text-[#91A5BE]/60" aria-hidden="true">
              /
            </span>
            <span className="font-medium text-[#F3F8FF]">{SECTION_TITLES[section]}</span>
          </div>

          {/* Zone 2: Live Tabular Clock & Date */}
          <div className="flex items-center gap-2.5 text-xs whitespace-nowrap shrink-0">
            <span className="font-mono-tabular text-sm font-semibold tracking-tight text-[#75ECFF]">
              {headerTime}
            </span>
            <span className="text-[#91A5BE]/50" aria-hidden="true">
              ·
            </span>
            <span className="text-[#91A5BE]">{headerDate}</span>
          </div>

          {/* Zone 3: Working Quick Command / View Jump + Install + Settings */}
          <div className="flex items-center gap-2.5 shrink-0">
            <form onSubmit={handleQuickTopSubmit} className="relative">
              <Search className="w-3.5 h-3.5 text-[#91A5BE] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={quickQuery}
                onChange={(e) => setQuickQuery(e.target.value)}
                placeholder="Ask PLUTO or jump to view…"
                aria-label="Ask PLUTO or jump to view"
                className="w-52 xl:w-60 pl-8 pr-3 py-1.5 rounded-lg bg-[#0A1324] border border-[#00D9FF]/18 text-xs text-[#F3F8FF] placeholder-[#91A5BE]/70 focus:outline-none focus:border-[#00D9FF]/55 transition-colors"
              />
            </form>
            <SystemReadinessBadge
              readiness={readiness}
              onOpenSettings={() => setSection('settings')}
            />
            <PWAInstallButton />
            <button
              type="button"
              onClick={() => setSection('settings')}
              title="Open Settings"
              aria-label="Open Settings"
              className={`p-2 rounded-lg border transition-colors cursor-pointer shrink-0 ${
                section === 'settings'
                  ? 'bg-[#0F1E36] border-[#00D9FF]/45 text-[#75ECFF]'
                  : 'bg-[#0A1324] border-[#00D9FF]/15 text-[#91A5BE] hover:text-[#F3F8FF] hover:border-[#00D9FF]/35'
              }`}
            >
              <SettingsIcon className="w-4 h-4" />
            </button>
          </div>
        </header>

        <div className="flex-1 min-h-0 flex overflow-hidden">
          {/* Center Main Viewport */}
          <main className="flex-1 min-w-0 h-full overflow-hidden">
            {(section === 'home' || section === 'new_chat') && (
              <CommandCenter
                userName={userName}
                messages={store.messages}
                settings={store.settings}
                smartDevices={store.smartDevices}
                tasks={store.tasks}
                memories={store.memories}
                conversationsCount={store.conversations.length}
                coreState={coreState}
                setCoreState={setCoreState}
                audioLevel={audioLevel}
                setAudioLevel={setAudioLevel}
                setMicStatus={setMicStatus}
                onToggleWakeWord={() =>
                  store.updateSettings({ wakeWordEnabled: !store.settings.wakeWordEnabled })
                }
                onSendMessage={(text, opts) => store.sendJarvisMessage(text, opts)}
                onExecuteActions={(actions) => store.executeJarvisActions(actions)}
                onApproveTask={(id) => store.updateTaskStatus(id, 'in_progress')}
                onRejectTask={(id) => store.updateTaskStatus(id, 'rejected')}
                onToggleSmartDevice={(id, isOn) => store.updateSmartDevice(id, { isOn })}
                onNavigateSection={(next) => setSection(next)}
                voiceProfiles={store.voiceProfiles}
                activeSpeaker={store.activeSpeaker}
                onSelectActiveSpeaker={store.setActiveSpeaker}
                onSaveVoiceProfile={store.saveVoiceProfile}
                onTouchVoiceLastRecognized={store.touchVoiceLastRecognized}
              />
            )}

            {section === 'history' && (
              <ConversationHistoryView
                conversations={store.conversations}
                activeId={store.activeConversationId}
                onSelectThread={(id) => {
                  store.setActiveConversationId(id);
                  setSection('home');
                }}
                onNewThread={async () => {
                  await store.createConversation('New Command Session');
                  setSection('home');
                }}
                onDeleteThread={(id) => store.deleteConversation(id)}
              />
            )}

            {section === 'brain' && (
              <AIBrainView
                settings={store.settings}
                onSaveSettings={(patch) => store.updateSettings(patch)}
                localAiConnected={localAiConnected}
                onTestLocalAi={testLocalEndpoint}
              />
            )}

            {section === 'memory' && (
              <PersonalMemoryView
                userId={store.user.uid}
                memories={store.memories}
                memoryEnabled={store.settings.memoryEnabled !== false}
                memoryAutoCapture={store.settings.memoryAutoCapture}
                onToggleMemorySetting={(patch) => store.updateSettings(patch)}
                onAddMemory={(cat, content, imp) =>
                  store.saveMemory(cat, content, imp, 'manual', false)
                }
                onUpdateMemory={(id, patch) => store.updateMemory(id, patch)}
                onDeleteMemory={(id) => store.deleteMemory(id)}
              />
            )}

            {section === 'computer' && (
              <ComputerControlView
                permissions={store.appPermissions}
                tasks={store.tasks}
                onAddPermission={(inp) => store.addAppPermission(inp)}
                onUpdatePermission={(id, lvl) => store.updateAppPermission(id, lvl)}
                onDeletePermission={(id) => store.deleteAppPermission(id)}
                onDispatchCommand={async (inp) => {
                  await store.createTask(inp);
                }}
                onUpdateTaskStatus={(id, st) => store.updateTaskStatus(id, st)}
              />
            )}

            {section === 'vision' && (
              <VisionStudioView
                logs={store.visionLogs}
                onSaveLog={(inp) => store.saveVisionLog(inp)}
                onDeleteLog={(id) => store.deleteVisionLog(id)}
              />
            )}

            {section === 'tasks' && (
              <TaskManagerView
                tasks={store.tasks}
                onCreateTask={async (inp) => {
                  await store.createTask(inp);
                }}
                onUpdateStatus={(id, st) => store.updateTaskStatus(id, st)}
                onDeleteTask={(id) => store.deleteTask(id)}
              />
            )}

            {section === 'smarthome' && (
              <SmartHomeView
                devices={store.smartDevices}
                onAddDevice={(inp) => store.addSmartDevice(inp)}
                onUpdateDevice={(id, patch) => store.updateSmartDevice(id, patch)}
                onDeleteDevice={(id) => store.deleteSmartDevice(id)}
              />
            )}

            {section === 'devices' && (
              <DeviceManagerView
                devices={store.devices}
                onAddDevice={(inp) => store.addDevice(inp)}
                onUpdateStatus={(id, st) => store.updateDeviceStatus(id, st)}
                onDeleteDevice={(id) => store.deleteDevice(id)}
              />
            )}

            {section === 'settings' && (
              <SettingsView
                displayName={userName}
                email={store.user.email ?? undefined}
                settings={store.settings}
                onSave={(patch, nextName) => store.updateSettings(patch, nextName)}
                voiceProfiles={store.voiceProfiles}
                activeSpeaker={store.activeSpeaker}
                onSaveVoiceProfile={store.saveVoiceProfile}
                onRenameVoiceProfile={store.renameVoiceProfile}
                onSetVoiceConsent={store.setVoiceConsent}
                onDeleteVoiceProfile={store.deleteVoiceProfile}
                onSelectActiveSpeaker={store.setActiveSpeaker}
              />
            )}
          </main>

          {/* Right Status Panel (Desktop) */}
          <RightPanel
            devices={store.devices}
            tasks={store.tasks}
            activities={store.activities}
            settings={store.settings}
            coreState={coreState}
            micStatus={micStatus}
            localAiConnected={localAiConnected}
            firebaseOnline={store.firebaseOnline}
            memoriesCount={store.memories.length}
            onApproveTask={(id) => store.updateTaskStatus(id, 'in_progress')}
            onCompleteTask={(id) => store.updateTaskStatus(id, 'completed')}
            onRejectTask={(id) => store.updateTaskStatus(id, 'rejected')}
            onMarkActivityRead={(id) => store.markActivityRead(id)}
            onNavigateTasks={() => setSection('tasks')}
          />
        </div>
      </div>

      {/* Slide-over Status Drawer for Tablet / Mobile */}
      {mobileStatusOpen && (
        <div className="fixed inset-0 z-50 xl:hidden flex justify-end">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
            onClick={() => setMobileStatusOpen(false)}
          />
          <div className="relative z-10 w-80 max-w-[90vw] h-full bg-[#070D19] border-l border-[#00D9FF]/20 flex flex-col">
            <div className="flex items-center justify-between px-4 py-3 border-b border-[#00D9FF]/15">
              <span className="font-display text-sm font-semibold text-[#F3F8FF]">
                System Readiness
              </span>
              <button
                type="button"
                onClick={() => setMobileStatusOpen(false)}
                aria-label="Close status panel"
                className="p-1.5 text-[#91A5BE] hover:text-[#F3F8FF] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto [&>aside]:!flex [&>aside]:!w-full [&>aside]:!border-l-0">
              <RightPanel
                devices={store.devices}
                tasks={store.tasks}
                activities={store.activities}
                settings={store.settings}
                coreState={coreState}
                micStatus={micStatus}
                localAiConnected={localAiConnected}
                firebaseOnline={store.firebaseOnline}
                memoriesCount={store.memories.length}
                onApproveTask={(id) => store.updateTaskStatus(id, 'in_progress')}
                onCompleteTask={(id) => store.updateTaskStatus(id, 'completed')}
                onRejectTask={(id) => store.updateTaskStatus(id, 'rejected')}
                onMarkActivityRead={(id) => store.markActivityRead(id)}
                onNavigateTasks={() => {
                  setMobileStatusOpen(false);
                  setSection('tasks');
                }}
              />
            </div>
          </div>
        </div>
      )}
      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <JarvisShell />
    </ErrorBoundary>
  );
}
