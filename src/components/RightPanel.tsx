import React, { useEffect, useState } from 'react';
import {
  Bell,
  Brain,
  Check,
  CheckCircle2,
  Cpu,
  Globe,
  Laptop,
  Mic,
  Smartphone,
  Sparkles,
  X,
} from 'lucide-react';
import {
  loadDailyQuotaUsage,
  subscribeQuotaUpdates,
  type DailyQuotaUsage,
} from '../lib/quotaTracker';
import {
  getDesktopAgentState,
  subscribeDesktopAgent,
  type DesktopAgentState,
} from '../lib/desktopAgentBridge';
import type {
  ActivityEvent,
  CoreState,
  DeviceNode,
  JarvisSettings,
  TaskItem,
} from '../types/jarvis';

interface RightPanelProps {
  devices: DeviceNode[];
  tasks: TaskItem[];
  activities: ActivityEvent[];
  settings: JarvisSettings;
  coreState: CoreState;
  micStatus: 'ready' | 'active' | 'denied';
  localAiConnected: boolean;
  firebaseOnline: boolean;
  memoriesCount?: number;
  onApproveTask: (id: string) => void;
  onCompleteTask: (id: string) => void;
  onRejectTask: (id: string) => void;
  onMarkActivityRead: (id: string) => void;
  onNavigateTasks: () => void;
}

export const RightPanel: React.FC<RightPanelProps> = ({
  devices,
  tasks,
  activities,
  settings,
  coreState,
  micStatus,
  localAiConnected,
  firebaseOnline,
  memoriesCount = 0,
  onApproveTask,
  onCompleteTask,
  onRejectTask,
  onMarkActivityRead,
  onNavigateTasks,
}) => {
  const [quotaUsage, setQuotaUsage] = useState<DailyQuotaUsage>(() => loadDailyQuotaUsage());
  const [desktopAgent, setDesktopAgent] = useState<DesktopAgentState>(() => getDesktopAgentState());

  useEffect(() => {
    setQuotaUsage(loadDailyQuotaUsage());
    const unsubQuota = subscribeQuotaUpdates(() => setQuotaUsage(loadDailyQuotaUsage()));
    setDesktopAgent(getDesktopAgentState());
    const unsubAgent = subscribeDesktopAgent(() => setDesktopAgent(getDesktopAgentState()));
    return () => {
      unsubQuota();
      unsubAgent();
    };
  }, []);

  const pendingTasks = tasks
    .filter((t) => t.status === 'pending' || t.status === 'awaiting_approval' || t.status === 'in_progress')
    .slice(0, 4);

  const unreadNotifications = activities.filter((a) => !a.read).slice(0, 4);
  const recentActivities = activities.slice(0, 5);
  const onlineDeviceCount = devices.filter((d) => d.status === 'online').length;

  return (
    <aside className="hidden xl:flex flex-col w-80 shrink-0 h-full border-l border-[#00D9FF]/14 bg-[#070D19]/85 overflow-y-auto p-4 space-y-4">
      {/* System Readiness */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-semibold tracking-wide text-[#91A5BE]">
            System Readiness
          </h3>
          <span className="font-mono-tabular text-[11px] text-[#22C55E]">
            {firebaseOnline ? 'Optimal' : 'Syncing'}
          </span>
        </div>
        <div className="hud-panel rounded-xl divide-y divide-[#00D9FF]/10 text-xs">
          <div className="flex items-center justify-between px-3.5 py-2.5">
            <span className="flex items-center gap-2 text-[#F3F8FF]">
              <Globe className="w-3.5 h-3.5 text-[#00D9FF]" />
              Cloud AI
            </span>
            <span className={firebaseOnline ? 'text-[#22C55E] font-medium' : 'text-[#F59E0B] font-medium'}>
              {firebaseOnline ? 'Connected' : 'Reconnecting'}
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5">
            <span className="flex items-center gap-2 text-[#F3F8FF]">
              <Cpu className="w-3.5 h-3.5 text-[#3B82F6]" />
              Brain ({settings.brainMode})
            </span>
            <span className={localAiConnected ? 'text-[#22C55E] font-medium' : 'text-[#91A5BE]'}>
              {localAiConnected ? 'Local + Cloud' : 'Cloud Ready'}
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5">
            <span className="flex items-center gap-2 text-[#F3F8FF]">
              <Mic className="w-3.5 h-3.5 text-[#75ECFF]" />
              Voice Input
            </span>
            <span
              className={
                micStatus === 'denied'
                  ? 'text-[#EF4444] font-medium'
                  : coreState === 'listening'
                  ? 'text-[#22C55E] font-medium'
                  : 'text-[#91A5BE]'
              }
            >
              {micStatus === 'denied'
                ? 'Blocked'
                : coreState === 'listening'
                ? 'Active'
                : 'Ready'}
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5">
            <span className="flex items-center gap-2 text-[#F3F8FF]">
              <Brain className="w-3.5 h-3.5 text-[#00D9FF]" />
              Long-Term Memory
            </span>
            <span className="font-mono-tabular text-[#75ECFF] font-medium">
              {memoriesCount} stored
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5">
            <span className="flex items-center gap-2 text-[#F3F8FF]">
              <Laptop className="w-3.5 h-3.5 text-[#00D9FF]" />
              Laptop Agent
            </span>
            <span
              className={
                desktopAgent.paired
                  ? 'text-[#22C55E] font-medium'
                  : desktopAgent.reachable
                  ? 'text-[#75ECFF] font-medium'
                  : 'text-[#91A5BE]'
              }
            >
              {desktopAgent.paired
                ? `Paired (${desktopAgent.platform || 'desktop'})`
                : desktopAgent.reachable
                ? 'Detected'
                : 'Web Only'}
            </span>
          </div>

          <div className="flex items-center justify-between px-3.5 py-2.5">
            <span className="flex items-center gap-2 text-[#F3F8FF]">
              <Sparkles className="w-3.5 h-3.5 text-[#22C55E]" />
              Tokens Saved Today
            </span>
            <span className="font-mono-tabular text-[#22C55E] font-medium">
              {quotaUsage.estimatedSavedTokens.toLocaleString()}
            </span>
          </div>
        </div>
      </section>

      {/* Connected Devices */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-semibold tracking-wide text-[#91A5BE]">
            Connected Devices
          </h3>
          <span className="font-mono-tabular text-[11px] text-[#91A5BE]">
            {onlineDeviceCount}/{devices.length} online
          </span>
        </div>
        <div className="hud-panel rounded-xl divide-y divide-[#00D9FF]/10">
          {devices.length === 0 ? (
            <p className="p-3.5 text-xs text-[#91A5BE]">No registered devices yet.</p>
          ) : (
            devices.slice(0, 4).map((device) => (
              <div key={device.id} className="flex items-center justify-between px-3.5 py-2.5 gap-2">
                <div className="flex items-center gap-2.5 min-w-0">
                  {device.platform === 'mobile' ? (
                    <Smartphone className="w-3.5 h-3.5 text-[#75ECFF] shrink-0" />
                  ) : device.platform === 'desktop' ? (
                    <Laptop className="w-3.5 h-3.5 text-[#00D9FF] shrink-0" />
                  ) : (
                    <Globe className="w-3.5 h-3.5 text-[#3B82F6] shrink-0" />
                  )}
                  <div className="min-w-0">
                    <p className="text-xs font-medium text-[#F3F8FF] truncate">
                      {device.name}
                    </p>
                    <p className="text-[11px] text-[#91A5BE] truncate">{device.os}</p>
                  </div>
                </div>
                <span
                  className={`text-[11px] font-medium shrink-0 ${
                    device.status === 'online'
                      ? 'text-[#22C55E]'
                      : device.status === 'standby'
                      ? 'text-[#F59E0B]'
                      : 'text-[#91A5BE]'
                  }`}
                >
                  {device.status === 'online'
                    ? 'Online'
                    : device.status === 'standby'
                    ? 'Standby'
                    : 'Offline'}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Pending Tasks & Approvals */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-semibold tracking-wide text-[#91A5BE]">
            Action Queue
          </h3>
          <button
            type="button"
            onClick={onNavigateTasks}
            className="text-[11px] text-[#00D9FF] hover:text-[#75ECFF] cursor-pointer whitespace-nowrap"
          >
            View all
          </button>
        </div>

        <div className="hud-panel rounded-xl divide-y divide-[#00D9FF]/10">
          {pendingTasks.length === 0 ? (
            <p className="p-3.5 text-xs text-[#91A5BE]">All tasks clear.</p>
          ) : (
            pendingTasks.map((task) => (
              <div key={task.id} className="p-3 space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <p className="text-xs font-medium text-[#F3F8FF] leading-snug">
                    {task.title}
                  </p>
                  <span
                    className={`text-[10px] font-medium shrink-0 whitespace-nowrap ${
                      task.status === 'awaiting_approval'
                        ? 'text-[#F59E0B]'
                        : 'text-[#00D9FF]'
                    }`}
                  >
                    {task.status === 'awaiting_approval' ? 'Needs Approval' : task.targetPlatform}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  {task.status === 'awaiting_approval' ? (
                    <>
                      <button
                        type="button"
                        onClick={() => onApproveTask(task.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#22C55E]/15 text-[#22C55E] hover:bg-[#22C55E]/25 text-[11px] font-medium cursor-pointer whitespace-nowrap"
                      >
                        <Check className="w-3 h-3" />
                        Approve
                      </button>
                      <button
                        type="button"
                        onClick={() => onRejectTask(task.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#EF4444]/15 text-[#EF4444] hover:bg-[#EF4444]/25 text-[11px] font-medium cursor-pointer whitespace-nowrap"
                      >
                        <X className="w-3 h-3" />
                        Deny
                      </button>
                    </>
                  ) : (
                    <button
                      type="button"
                      onClick={() => onCompleteTask(task.id)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-[#00D9FF]/12 text-[#75ECFF] hover:bg-[#00D9FF]/20 text-[11px] font-medium cursor-pointer whitespace-nowrap"
                    >
                      <CheckCircle2 className="w-3 h-3" />
                      Mark done
                    </button>
                  )}
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* Live Intelligence Feed */}
      <section className="space-y-2">
        <div className="flex items-center justify-between px-1">
          <h3 className="text-xs font-semibold tracking-wide text-[#91A5BE]">
            Live Intelligence Feed
          </h3>
          {unreadNotifications.length > 0 && (
            <span className="inline-flex items-center gap-1 text-[11px] text-[#00D9FF]">
              <Bell className="w-3 h-3" />
              <span className="font-mono-tabular">{unreadNotifications.length}</span>
            </span>
          )}
        </div>
        <div className="hud-panel rounded-xl divide-y divide-[#00D9FF]/10">
          {recentActivities.length === 0 ? (
            <p className="p-3.5 text-xs text-[#91A5BE]">
              Activity feed updates as PLUTO executes operations.
            </p>
          ) : (
            recentActivities.map((act) => (
              <div key={act.id} className="p-3 flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 text-[11px]">
                    <span
                      className={`font-medium ${
                        act.level === 'success'
                          ? 'text-[#22C55E]'
                          : act.level === 'warning'
                          ? 'text-[#F59E0B]'
                          : 'text-[#00D9FF]'
                      }`}
                    >
                      {act.type}
                    </span>
                    <span className="text-[#91A5BE]" aria-hidden="true">
                      ·
                    </span>
                    <span className="text-[#F3F8FF] font-medium truncate">
                      {act.title}
                    </span>
                  </div>
                  {act.detail && (
                    <p className="mt-0.5 text-[11px] text-[#91A5BE] line-clamp-2">
                      {act.detail}
                    </p>
                  )}
                </div>
                {!act.read && (
                  <button
                    type="button"
                    onClick={() => onMarkActivityRead(act.id)}
                    title="Dismiss notification"
                    aria-label="Mark notification read"
                    className="p-1 text-[#91A5BE] hover:text-[#00D9FF] cursor-pointer shrink-0"
                  >
                    <Check className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))
          )}
        </div>
      </section>
    </aside>
  );
};
