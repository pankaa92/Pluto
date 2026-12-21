import React from 'react';
import {
  Activity,
  Brain,
  CheckSquare,
  Cpu,
  Eye,
  Lightbulb,
  MessageSquarePlus,
  History,
  Mic,
  MicOff,
  MonitorCog,
  MonitorSmartphone,
  Settings,
  LogOut,
  VolumeX,
  X,
  Zap,
} from 'lucide-react';
import type { CoreState, NavSection } from '../types/jarvis';

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  userName: string;
  onSignOut: () => void;
  pendingTaskCount: number;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  coreState?: CoreState;
  audioLevel?: number;
  onToggleVoice?: () => void;
  onQuickFocus?: () => void;
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'home', label: 'Command Center', icon: Activity },
  { id: 'new_chat', label: 'New Session', icon: MessageSquarePlus },
  { id: 'history', label: 'Conversations', icon: History },
  { id: 'brain', label: 'AI Brain', icon: Cpu },
  { id: 'memory', label: 'Personal Memory', icon: Brain },
  { id: 'computer', label: 'Computer Control', icon: MonitorCog },
  { id: 'vision', label: 'Vision Studio', icon: Eye },
  { id: 'tasks', label: 'Task Manager', icon: CheckSquare },
  { id: 'smarthome', label: 'Smart Home', icon: Lightbulb },
  { id: 'devices', label: 'Device Manager', icon: MonitorSmartphone },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelect,
  userName,
  onSignOut,
  pendingTaskCount,
  mobileOpen,
  onCloseMobile,
  coreState = 'idle',
  audioLevel = 0.1,
  onToggleVoice,
  onQuickFocus,
}) => {
  const boost = Math.min(1, Math.max(0.08, audioLevel));
  const waveBars = Array.from({ length: 18 }, (_, i) => {
    const envelope = Math.sin((i / 17) * Math.PI);
    const val =
      coreState === 'idle'
        ? 0.22 + Math.sin(i * 0.85) * 0.1
        : 0.25 + Math.abs(Math.sin(i * 0.9 + boost * 8)) * (0.45 + boost * 0.55);
    return Math.min(1, Math.max(0.14, val * (0.5 + envelope * 0.5)));
  });

  const voiceToneColor =
    coreState === 'listening'
      ? '#22C55E'
      : coreState === 'identifying'
      ? '#F59E0B'
      : coreState === 'interrupted'
      ? '#FB7185'
      : coreState === 'speaking'
      ? '#75ECFF'
      : coreState === 'thinking'
      ? '#3B82F6'
      : '#00D9FF';

  const navContent = (
    <div className="flex flex-col h-full bg-[#070D19]/95 border-r border-[#00D9FF]/14 w-64 select-none">
      {/* Brand Header */}
      <div className="flex items-center justify-between px-4 h-14 border-b border-[#00D9FF]/12 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-8 h-8 rounded-full border border-[#00D9FF]/45 bg-[#050912] flex items-center justify-center shrink-0">
            <svg viewBox="0 0 28 28" className="w-5 h-5" aria-hidden="true">
              <circle cx="14" cy="14" r="10.5" fill="none" stroke="#00D9FF" strokeOpacity="0.45" strokeWidth="1.2" strokeDasharray="4 3" />
              <circle cx="14" cy="14" r="6.5" fill="none" stroke="#75ECFF" strokeOpacity="0.85" strokeWidth="1.4" />
              <circle cx="14" cy="14" r="2.2" fill="#00D9FF" />
            </svg>
          </div>
          <div className="min-w-0">
            <span className="block font-display text-base font-semibold tracking-[0.18em] text-[#F3F8FF] truncate leading-tight">
              PLUTO
            </span>
            <span className="block text-[10px] text-[#91A5BE] truncate">
              Command Core
            </span>
          </div>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation"
          className="lg:hidden p-1.5 rounded-lg text-[#91A5BE] hover:text-[#F3F8FF] hover:bg-[#0F1B30] cursor-pointer"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      {/* Navigation Links */}
      <nav className="flex-1 overflow-y-auto px-2.5 py-3 space-y-0.5" aria-label="Primary navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive =
            activeSection === item.id ||
            (item.id === 'home' && activeSection === 'new_chat');
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              className={`w-full flex items-center justify-between gap-2.5 px-3 py-2 rounded-lg text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                item.id !== 'new_chat' && isActive
                  ? 'bg-[#0F1E36] text-[#75ECFF] border border-[#00D9FF]/30 shadow-[inset_0_1px_0_rgba(117,236,255,0.08)]'
                  : 'text-[#91A5BE] hover:text-[#F3F8FF] hover:bg-[#0D182C]/70 border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    item.id !== 'new_chat' && isActive ? 'text-[#00D9FF]' : ''
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {item.id === 'tasks' && pendingTaskCount > 0 && (
                <span className="font-mono-tabular text-[11px] font-medium text-[#00D9FF] shrink-0">
                  {pendingTaskCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Live Voice Mini-Dock */}
      <div className="px-3 pb-2.5 shrink-0">
        <div className="hud-panel rounded-xl p-3 space-y-2.5">
          <div className="flex items-center justify-between text-[11px]">
            <span className="font-medium text-[#91A5BE] tracking-wide">Voice Link</span>
            <span className="font-mono-tabular font-medium" style={{ color: voiceToneColor }}>
              {coreState === 'listening'
                ? 'Listening'
                : coreState === 'identifying'
                ? 'Identifying'
                : coreState === 'interrupted'
                ? 'Interrupted'
                : coreState === 'speaking'
                ? 'Speaking'
                : coreState === 'thinking'
                ? 'Processing'
                : 'Standby'}
            </span>
          </div>

          <div className="flex items-center justify-center gap-1 h-5" aria-hidden="true">
            {waveBars.map((val, idx) => (
              <span
                key={idx}
                className="w-[2.5px] rounded-full transition-transform duration-75"
                style={{
                  height: '18px',
                  backgroundColor: voiceToneColor,
                  opacity: coreState === 'idle' ? 0.35 : 0.9,
                  transform: `scaleY(${val})`,
                }}
              />
            ))}
          </div>

          <div className="flex items-center gap-2">
            {onToggleVoice && (
              <button
                type="button"
                onClick={() => {
                  onToggleVoice();
                  onCloseMobile();
                }}
                className={`flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  coreState === 'listening'
                    ? 'bg-[#22C55E] text-[#050912]'
                    : coreState === 'speaking'
                    ? 'bg-[#F59E0B] text-[#050912]'
                    : 'bg-[#0E1E35] text-[#75ECFF] border border-[#00D9FF]/30 hover:border-[#00D9FF]'
                }`}
              >
                {coreState === 'listening' ? (
                  <>
                    <MicOff className="w-3.5 h-3.5" />
                    Stop Mic
                  </>
                ) : coreState === 'speaking' ? (
                  <>
                    <VolumeX className="w-3.5 h-3.5" />
                    Mute
                  </>
                ) : (
                  <>
                    <Mic className="w-3.5 h-3.5" />
                    Tap to Speak
                  </>
                )}
              </button>
            )}
            {onQuickFocus && (
              <button
                type="button"
                onClick={() => {
                  onQuickFocus();
                  onCloseMobile();
                }}
                title="Switch to Focus Mode"
                aria-label="Activate Focus Mode"
                className="inline-flex items-center justify-center p-1.5 rounded-lg bg-[#0B1528] border border-[#00D9FF]/20 text-[#91A5BE] hover:text-[#75ECFF] hover:border-[#00D9FF]/45 transition-colors cursor-pointer shrink-0"
              >
                <Zap className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Operator Footer */}
      <div className="px-4 py-2.5 border-t border-[#00D9FF]/12 flex items-center justify-between gap-2 shrink-0">
        <div className="min-w-0">
          <p className="text-xs font-medium text-[#F3F8FF] truncate">{userName}</p>
          <p className="text-[11px] text-[#91A5BE]">Cloud Sync Active</p>
        </div>
        <button
          type="button"
          onClick={onSignOut}
          title="Sign out"
          aria-label="Sign out"
          className="p-2 rounded-lg text-[#91A5BE] hover:text-[#EF4444] hover:bg-[#0F1B30] transition-colors cursor-pointer shrink-0"
        >
          <LogOut className="w-4 h-4" />
        </button>
      </div>
    </div>
  );

  return (
    <>
      <aside className="hidden lg:block shrink-0 h-full">{navContent}</aside>

      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-black/65 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <div className="relative z-10 h-full">{navContent}</div>
        </div>
      )}
    </>
  );
};
