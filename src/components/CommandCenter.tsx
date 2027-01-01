import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  Brain,
  Camera,
  Check,
  CheckSquare,
  Cpu,
  ExternalLink,
  ImagePlus,
  Lightbulb,
  Mail,
  MapPin,
  MessageCircle,
  MessageSquare,
  Mic,
  MicOff,
  Monitor,
  Pause,
  Phone,
  Play,
  Radio,
  Send,
  Share2,
  Shield,
  Timer,
  Users,
  Volume2,
  VolumeX,
  X,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { JarvisCore } from './JarvisCore';
import { isHindiOrHinglishText, pickIndianBrowserVoice } from '../lib/voiceUtils';
import {
  detectUserEmotion,
  mapUserEmotionToPlutoMood,
  type PlutoEmotion,
} from '../lib/emotionEngine';
import {
  compareVoiceprints,
  DEFAULT_VOICE_THRESHOLDS,
  extractIntroducedSpeaker,
  extractNamedGuestFromReply,
  findProfileByName,
  formatRelationshipLabel,
  identifySpeakerFromBlob,
  isCleanVoiceSample,
  isConfirmationNo,
  isConfirmationYes,
  isLikelyValidPersonName,
  isPhantomAudioTranscript,
  isWakeCallPluto,
  mergeVoiceprints,
  normalizeVoiceThresholds,
  parseFingerprint,
  type VoiceFingerprint,
} from '../lib/voiceIdentity';
import { extractBrowserLaunchLink, isStopVoiceIntent } from '../lib/commandPolicy';
import { isWakeOnlyUtterance, matchWakePhrase } from '../lib/wakeWord';
import { RichMessageContent } from './RichMessageContent';
import {
  isDiagnosticQuestion,
  recordDiagnostic,
  requestSmartDiagnosis,
} from '../lib/diagnostics';
import {
  getQuotaPressureRatio,
  loadDailyQuotaUsage,
  loadQuotaPrefs,
  recordQuotaUsage,
  subscribeQuotaUpdates,
  type DailyQuotaUsage,
} from '../lib/quotaTracker';
import {
  captureDesktopScreenViaAgent,
  getDesktopAgentState,
  subscribeDesktopAgent,
  type DesktopAgentState,
} from '../lib/desktopAgentBridge';
import type {
  ActiveSpeakerInfo,
  ChatMessage,
  CoreState,
  ExecutedActionRecord,
  InterruptedContextInfo,
  JarvisSettings,
  MemoryItem,
  NavSection,
  SmartDevice,
  TaskItem,
  VoiceConsentStatus,
  VoiceProfile,
  VoiceRelationship,
} from '../types/jarvis';

interface CommandCenterProps {
  userName: string;
  messages: ChatMessage[];
  settings: JarvisSettings;
  smartDevices?: SmartDevice[];
  tasks?: TaskItem[];
  memories?: MemoryItem[];
  conversationsCount?: number;
  coreState: CoreState;
  setCoreState: (state: CoreState) => void;
  audioLevel: number;
  setAudioLevel: (lvl: number) => void;
  setMicStatus: (status: 'ready' | 'active' | 'denied') => void;
  onToggleWakeWord: () => void;
  onSendMessage: (
    text: string,
    opts?: {
      imageBase64?: string;
      imageMimeType?: string;
      audioBase64?: string;
      audioMimeType?: string;
      fromVoice?: boolean;
      speakerProfile?: ActiveSpeakerInfo | null;
      onToken?: (partialText: string) => void;
      onTranscript?: (transcript: string) => void;
      onEmotion?: (emotion: PlutoEmotion) => void;
      signal?: AbortSignal;
    }
  ) => Promise<{
    reply: string;
    emotion?: PlutoEmotion;
    silent?: boolean;
    stopRequested?: boolean;
    actions?: ExecutedActionRecord[];
    sources?: Array<{ title: string; uri: string }>;
  }>;
  onExecuteActions?: (
    rawActions: Array<{ tool: string; args: Record<string, unknown> }>
  ) => Promise<ExecutedActionRecord[]>;
  onApproveTask?: (id: string) => Promise<void>;
  onRejectTask?: (id: string) => Promise<void>;
  onToggleSmartDevice?: (id: string, isOn: boolean) => Promise<void>;
  onNavigateSection?: (section: NavSection) => void;
  voiceProfiles?: VoiceProfile[];
  activeSpeaker?: ActiveSpeakerInfo | null;
  onSelectActiveSpeaker?: (speaker: ActiveSpeakerInfo | null) => void;
  onSaveVoiceProfile?: (input: {
    id?: string;
    speakerId?: string;
    name: string;
    relationship: VoiceRelationship;
    notes: string;
    fingerprintJson: string;
    sampleCount: number;
    isPrimary: boolean;
    consentStatus?: VoiceConsentStatus;
    enrolledAt?: string;
    lastRecognizedAt?: string;
  }) => Promise<string | undefined>;
  onTouchVoiceLastRecognized?: (id: string) => Promise<void>;
}

interface ActiveTimer {
  id: string;
  label: string;
  remainingSec: number;
  totalSec: number;
  paused: boolean;
  completed?: boolean;
}

const STARTER_PROMPTS = [
  'Teach me async/await & event loop with examples',
  'Open YouTube and search relaxing lo-fi beats',
  'Plan my top priorities for today',
  'Start a 25 minute focus timer',
];

function getGreeting(): string {
  const hour = new Date().getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 18) return 'Good afternoon';
  return 'Good evening';
}

function formatTextForSpeech(raw: string): string {
  const cleaned = raw
    .replace(/\[SILENT\]/gi, '')
    .replace(/\[HEARD:\s*[^\]]*\]/gi, '')
    .replace(/```[\s\S]*?```/g, ' I have shared the code in the chat. ')
    .replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ')
    .replace(/\$([^$\n]+)\$/g, ' $1 ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    .replace(/https?:\/\/\S+/g, '')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[\s]*[-*+]\s+/gm, '')
    .replace(/[*_~]/g, '')
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (/^(?:silent|silence)(?:[\s.,!?;।-]+(?:silent|silence))*[\s.,!?;।-]*$/i.test(cleaned)) {
    return '';
  }
  return cleaned;
}

function splitSpeechSentences(cleanText: string): string[] {
  const parts = cleanText
    .split(/(?<=[.!?।])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (parts.length <= 1) return parts;
  // Group very short fragments (< 35 chars) so speech flows naturally without micro-pauses
  const grouped: string[] = [];
  for (const part of parts) {
    if (grouped.length > 0 && grouped[grouped.length - 1].length < 35) {
      grouped[grouped.length - 1] = `${grouped[grouped.length - 1]} ${part}`;
    } else {
      grouped.push(part);
    }
  }
  return grouped;
}

function splitSpeechBatches(cleanText: string, maxChars = 240): string[] {
  const sentences = splitSpeechSentences(cleanText);
  if (sentences.length === 0) return [];
  const batches: string[] = [];
  let current = '';

  const pushOversized = (text: string) => {
    let remaining = text.trim();
    while (remaining.length > maxChars) {
      const slice = remaining.slice(0, maxChars);
      let breakAt = Math.max(slice.lastIndexOf(', '), slice.lastIndexOf('; '), slice.lastIndexOf(': '));
      if (breakAt < Math.floor(maxChars * 0.45)) {
        breakAt = slice.lastIndexOf(' ');
      }
      if (breakAt < Math.floor(maxChars * 0.35)) {
        breakAt = maxChars;
      }
      batches.push(remaining.slice(0, breakAt + 1).trim());
      remaining = remaining.slice(breakAt + 1).trim();
    }
    if (remaining) batches.push(remaining);
  };

  for (const s of sentences) {
    if (s.length > maxChars) {
      if (current) {
        batches.push(current);
        current = '';
      }
      pushOversized(s);
      continue;
    }
    if (!current) {
      current = s;
    } else if (current.length + 1 + s.length <= maxChars) {
      current = `${current} ${s}`;
    } else {
      batches.push(current);
      current = s;
    }
  }
  if (current) batches.push(current);
  return batches;
}

function downsampleFloat32ToInt16Base64(
  input: Float32Array,
  inputRate: number,
  targetRate = 16000
): string {
  let samples: Float32Array;
  if (inputRate === targetRate) {
    samples = input;
  } else {
    const ratio = inputRate / targetRate;
    const outLen = Math.max(1, Math.floor(input.length / ratio));
    samples = new Float32Array(outLen);
    for (let i = 0; i < outLen; i++) {
      const idx = i * ratio;
      const i0 = Math.floor(idx);
      const i1 = Math.min(input.length - 1, i0 + 1);
      const frac = idx - i0;
      samples[i] = input[i0] * (1 - frac) + input[i1] * frac;
    }
  }
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

function playTimerChime() {
  try {
    const ctx = new AudioContext();
    const notes = [587.33, 880, 1174.66];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.14;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.18, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.36);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.38);
    });
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 1200);
  } catch {
    // ignore audio chime errors
  }
}

function isMobileBrowser(): boolean {
  return (
    typeof navigator !== 'undefined' &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')
  );
}

/**
 * Resume an AudioContext with a strict timeout.
 * Outside a direct user gesture (such as Turn 2 auto-listen inside setTimeout or iframes),
 * native ctx.resume() can stay pending forever instead of rejecting.
 */
async function resumeAudioCtxSafe(ctx: AudioContext, timeoutMs = 450): Promise<boolean> {
  if (ctx.state === 'running') return true;
  if (ctx.state === 'closed') return false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      ctx.resume().catch(() => {}),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
  return (ctx.state as AudioContextState) === 'running';
}

function playTurnHandoffChime() {
  try {
    const ctx = new AudioContext();
    const notes = [523.25, 659.25];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = ctx.currentTime + idx * 0.045;
      gain.gain.setValueAtTime(0.001, start);
      gain.gain.exponentialRampToValueAtTime(0.045, start + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.09);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.095);
    });
    setTimeout(() => {
      ctx.close().catch(() => {});
    }, 260);
  } catch {
    // ignore audio chime errors
  }
}

function formatTimerClock(totalSeconds: number): string {
  const s = Math.max(0, Math.floor(totalSeconds));
  const hrs = Math.floor(s / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const CommandCenter: React.FC<CommandCenterProps> = ({
  userName,
  messages,
  settings,
  smartDevices = [],
  tasks = [],
  memories = [],
  conversationsCount = 0,
  coreState,
  setCoreState,
  audioLevel,
  setAudioLevel,
  setMicStatus,
  onToggleWakeWord,
  onSendMessage,
  onExecuteActions,
  onApproveTask,
  onRejectTask,
  onToggleSmartDevice,
  onNavigateSection,
  voiceProfiles = [],
  activeSpeaker = null,
  onSelectActiveSpeaker,
  onSaveVoiceProfile,
  onTouchVoiceLastRecognized,
}) => {
  const [input, setInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [attachedImage, setAttachedImage] = useState<{
    base64: string;
    mimeType: string;
    previewUrl: string;
    name: string;
  } | null>(null);

  const [wakeWordActive, setWakeWordActive] = useState(false);
  const [liveDialogue, setLiveDialogue] = useState(true);
  const [liveStreamStatus, setLiveStreamStatus] = useState<'off' | 'connecting' | 'ready'>('off');
  const [liveScreenActive, setLiveScreenActive] = useState(false);
  const [spokenStatus, setSpokenStatus] = useState<string | null>(null);
  const [liveTranscript, setLiveTranscript] = useState<string>('');
  const [streamingReply, setStreamingReply] = useState<string | null>(null);
  const [plutoEmotion, setPlutoEmotion] = useState<PlutoEmotion>('neutral');
  const plutoEmotionRef = useRef<PlutoEmotion>('neutral');
  const moodDecayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const applyPlutoEmotion = (next: PlutoEmotion) => {
    plutoEmotionRef.current = next;
    setPlutoEmotion(next);
    if (moodDecayTimerRef.current) {
      clearTimeout(moodDecayTimerRef.current);
      moodDecayTimerRef.current = null;
    }
    if (next !== 'neutral') {
      moodDecayTimerRef.current = setTimeout(() => {
        plutoEmotionRef.current = 'neutral';
        setPlutoEmotion('neutral');
      }, 45000);
    }
  };
  const [activeTimers, setActiveTimers] = useState<ActiveTimer[]>([]);
  const [showChatInterface, setShowChatInterface] = useState(false);
  const [pendingQuickAction, setPendingQuickAction] = useState<{
    id: number;
    summary: string;
    links: Array<{ title: string; uri: string }>;
  } | null>(null);
  const [quotaUsage, setQuotaUsage] = useState<DailyQuotaUsage>(() => loadDailyQuotaUsage());
  const [desktopAgent, setDesktopAgent] = useState<DesktopAgentState>(() => getDesktopAgentState());
  const voiceProfilesRef = useRef<VoiceProfile[]>(voiceProfiles);
  const activeSpeakerRef = useRef<ActiveSpeakerInfo | null>(activeSpeaker);

  type EnrollmentFlowState =
    | { stage: 'idle' }
    | {
        stage: 'awaiting_other_person_confirm';
        candidateName?: string;
        fingerprintJson?: string;
        capturedAt: number;
      }
    | {
        stage: 'awaiting_other_person_name';
        fingerprintJson?: string;
        capturedAt: number;
      }
    | {
        stage: 'awaiting_guest_greeting';
        name: string;
        relationship: VoiceRelationship;
        existingId?: string;
        existingSpeakerId?: string;
        existingNotes?: string;
        existingSamples?: number;
        existingIsPrimary?: boolean;
        capturedAt: number;
      }
    | {
        stage: 'awaiting_name';
        fingerprintJson?: string;
        capturedAt: number;
      }
    | {
        stage: 'awaiting_consent';
        name: string;
        relationship: VoiceRelationship;
        existingId?: string;
        existingSpeakerId?: string;
        existingNotes?: string;
        existingSamples?: number;
        existingIsPrimary?: boolean;
        fingerprintJson: string;
        capturedAt: number;
      }
    | {
        stage: 'awaiting_identity_confirm';
        candidateProfileId: string;
        candidateSpeakerId?: string;
        candidateName: string;
        candidateRel: VoiceRelationship;
        candidateNotes?: string;
        candidateIsPrimary: boolean;
        confidence: number;
        latestFpJson?: string;
        capturedAt: number;
      };

  const enrollmentFlowRef = useRef<EnrollmentFlowState>({ stage: 'idle' });
  const interruptedContextRef = useRef<(InterruptedContextInfo & { capturedAt: number }) | null>(
    null
  );
  const lastAudioFingerprintRef = useRef<VoiceFingerprint | null>(null);
  voiceProfilesRef.current = voiceProfiles;
  activeSpeakerRef.current = activeSpeaker;

  const getPrimaryOwnerInfo = (): { profileId?: string; speakerId?: string; name: string; notes: string } => {
    const primaryProfile = voiceProfilesRef.current.find((p) => p.isPrimary);
    const fallbackName = (userName || '').trim() || 'there';
    return {
      profileId: primaryProfile?.id,
      speakerId: primaryProfile?.speakerId,
      name: primaryProfile?.name || fallbackName,
      notes: primaryProfile?.notes || '',
    };
  };

  const isDismissOtherPersonText = (text: string): boolean => {
    const t = text.trim();
    if (!t) return false;
    return (
      isConfirmationNo(t) ||
      /\b(?:just\s+me|only\s+me|no\s*one|nobody|background|tv|television|video|movie|phone|speaker|never\s*mind|cancel|koi\s+nahi|sirf\s+main|akela|akeli|nahi|nope|chhodo|rehne\s+do|bas\s+main)\b/i.test(
        t
      )
    );
  };

  const getFreshInterruptedContext = (consume = false): InterruptedContextInfo | undefined => {
    const ctx = interruptedContextRef.current;
    if (!ctx || Date.now() - ctx.capturedAt > 180_000) {
      interruptedContextRef.current = null;
      return undefined;
    }
    if (consume) interruptedContextRef.current = null;
    return {
      speakerName: ctx.speakerName,
      topicSummary: ctx.topicSummary,
      pausedText: ctx.pausedText,
    };
  };

  const tryEnrollPendingVoiceFromText = (
    utteranceText: string,
    latestFp?: VoiceFingerprint | null
  ): ActiveSpeakerInfo | null => {
    const flow = enrollmentFlowRef.current;
    const isFreshFlow = flow.stage !== 'idle' && Date.now() - flow.capturedAt < 180_000;
    if (flow.stage !== 'idle' && !isFreshFlow) {
      enrollmentFlowRef.current = { stage: 'idle' };
    }

    const ownerInfo = getPrimaryOwnerInfo();
    const ownerFirst = (ownerInfo.name || '').trim().split(/\s+/)[0]?.toLowerCase() || '';

    // 0a. Primary user answers whether anyone else is with them and wants to talk to PLUTO
    if (isFreshFlow && flow.stage === 'awaiting_other_person_confirm') {
      if (isDismissOtherPersonText(utteranceText)) {
        enrollmentFlowRef.current = { stage: 'idle' };
        const resumeCtx = getFreshInterruptedContext(true);
        const ownerActive: ActiveSpeakerInfo = {
          profileId: ownerInfo.profileId,
          speakerId: ownerInfo.speakerId,
          name: ownerInfo.name,
          relationship: 'self',
          notes: ownerInfo.notes,
          isPrimary: true,
          confidence: 1,
          isGuest: false,
          interruptedContext: resumeCtx,
        };
        activeSpeakerRef.current = ownerActive;
        onSelectActiveSpeaker?.(ownerActive);
        setSpokenStatus(`Speaking with: ${ownerInfo.name}`);
        return ownerActive;
      }

      const namedGuest = extractNamedGuestFromReply(utteranceText, false);
      if (namedGuest && isLikelyValidPersonName(namedGuest.name)) {
        if (ownerFirst && namedGuest.name.trim().toLowerCase() === ownerFirst) {
          enrollmentFlowRef.current = { stage: 'idle' };
          const ownerActive: ActiveSpeakerInfo = {
            profileId: ownerInfo.profileId,
            speakerId: ownerInfo.speakerId,
            name: ownerInfo.name,
            relationship: 'self',
            notes: ownerInfo.notes,
            isPrimary: true,
            confidence: 1,
            isGuest: false,
            interruptedContext: getFreshInterruptedContext(true),
          };
          activeSpeakerRef.current = ownerActive;
          onSelectActiveSpeaker?.(ownerActive);
          return ownerActive;
        }
        const existingGuest = findProfileByName(voiceProfilesRef.current, namedGuest.name);
        enrollmentFlowRef.current = {
          stage: 'awaiting_guest_greeting',
          name: existingGuest?.name || namedGuest.name,
          relationship: existingGuest?.relationship || namedGuest.relationship || 'guest',
          existingId: existingGuest?.id,
          existingSpeakerId: existingGuest?.speakerId,
          existingNotes: existingGuest?.notes,
          existingSamples: existingGuest?.sampleCount,
          existingIsPrimary: existingGuest?.isPrimary,
          capturedAt: Date.now(),
        };
        const inviteInfo: ActiveSpeakerInfo = {
          profileId: existingGuest?.id,
          speakerId: existingGuest?.speakerId,
          name: existingGuest?.name || namedGuest.name,
          relationship: existingGuest?.relationship || namedGuest.relationship || 'guest',
          notes: existingGuest?.notes || '',
          isPrimary: false,
          isGuest: false,
          enrollmentStage: 'invite_guest_speak',
          interruptedContext: getFreshInterruptedContext(false),
        };
        activeSpeakerRef.current = inviteInfo;
        onSelectActiveSpeaker?.(inviteInfo);
        setSpokenStatus(`Inviting ${inviteInfo.name} to speak…`);
        return inviteInfo;
      }

      if (isConfirmationYes(utteranceText)) {
        enrollmentFlowRef.current = {
          stage: 'awaiting_other_person_name',
          fingerprintJson: flow.fingerprintJson,
          capturedAt: Date.now(),
        };
        const askNameInfo: ActiveSpeakerInfo = {
          profileId: ownerInfo.profileId,
          speakerId: ownerInfo.speakerId,
          name: ownerInfo.name,
          relationship: 'self',
          notes: ownerInfo.notes,
          isPrimary: true,
          isGuest: false,
          enrollmentStage: 'ask_other_person_name',
          interruptedContext: getFreshInterruptedContext(false),
        };
        activeSpeakerRef.current = askNameInfo;
        onSelectActiveSpeaker?.(askNameInfo);
        setSpokenStatus('Asking who wants to speak…');
        return askNameInfo;
      }
    }

    // 0b. Primary user gives the other person's name on the follow-up turn
    if (isFreshFlow && flow.stage === 'awaiting_other_person_name') {
      if (isDismissOtherPersonText(utteranceText)) {
        enrollmentFlowRef.current = { stage: 'idle' };
        const ownerActive: ActiveSpeakerInfo = {
          profileId: ownerInfo.profileId,
          speakerId: ownerInfo.speakerId,
          name: ownerInfo.name,
          relationship: 'self',
          notes: ownerInfo.notes,
          isPrimary: true,
          confidence: 1,
          isGuest: false,
          interruptedContext: getFreshInterruptedContext(true),
        };
        activeSpeakerRef.current = ownerActive;
        onSelectActiveSpeaker?.(ownerActive);
        setSpokenStatus(`Speaking with: ${ownerInfo.name}`);
        return ownerActive;
      }

      const namedGuest = extractNamedGuestFromReply(utteranceText, true);
      if (namedGuest && isLikelyValidPersonName(namedGuest.name)) {
        if (ownerFirst && namedGuest.name.trim().toLowerCase() === ownerFirst) {
          enrollmentFlowRef.current = { stage: 'idle' };
          const ownerActive: ActiveSpeakerInfo = {
            profileId: ownerInfo.profileId,
            speakerId: ownerInfo.speakerId,
            name: ownerInfo.name,
            relationship: 'self',
            notes: ownerInfo.notes,
            isPrimary: true,
            confidence: 1,
            isGuest: false,
            interruptedContext: getFreshInterruptedContext(true),
          };
          activeSpeakerRef.current = ownerActive;
          onSelectActiveSpeaker?.(ownerActive);
          return ownerActive;
        }
        const existingGuest = findProfileByName(voiceProfilesRef.current, namedGuest.name);
        enrollmentFlowRef.current = {
          stage: 'awaiting_guest_greeting',
          name: existingGuest?.name || namedGuest.name,
          relationship: existingGuest?.relationship || namedGuest.relationship || 'guest',
          existingId: existingGuest?.id,
          existingSpeakerId: existingGuest?.speakerId,
          existingNotes: existingGuest?.notes,
          existingSamples: existingGuest?.sampleCount,
          existingIsPrimary: existingGuest?.isPrimary,
          capturedAt: Date.now(),
        };
        const inviteInfo: ActiveSpeakerInfo = {
          profileId: existingGuest?.id,
          speakerId: existingGuest?.speakerId,
          name: existingGuest?.name || namedGuest.name,
          relationship: existingGuest?.relationship || namedGuest.relationship || 'guest',
          notes: existingGuest?.notes || '',
          isPrimary: false,
          isGuest: false,
          enrollmentStage: 'invite_guest_speak',
          interruptedContext: getFreshInterruptedContext(false),
        };
        activeSpeakerRef.current = inviteInfo;
        onSelectActiveSpeaker?.(inviteInfo);
        setSpokenStatus(`Inviting ${inviteInfo.name} to speak…`);
        return inviteInfo;
      }
    }

    // 0c. Invited guest takes the mic — greet them by name, capture clean voice sample, ask consent if new
    if (isFreshFlow && flow.stage === 'awaiting_guest_greeting') {
      if (isDismissOtherPersonText(utteranceText)) {
        enrollmentFlowRef.current = { stage: 'idle' };
        const ownerActive: ActiveSpeakerInfo = {
          profileId: ownerInfo.profileId,
          speakerId: ownerInfo.speakerId,
          name: ownerInfo.name,
          relationship: 'self',
          notes: ownerInfo.notes,
          isPrimary: true,
          confidence: 1,
          isGuest: false,
          interruptedContext: getFreshInterruptedContext(true),
        };
        activeSpeakerRef.current = ownerActive;
        onSelectActiveSpeaker?.(ownerActive);
        return ownerActive;
      }

      const existingGuest =
        (flow.existingId
          ? voiceProfilesRef.current.find((p) => p.id === flow.existingId)
          : undefined) || findProfileByName(voiceProfilesRef.current, flow.name);

      if (existingGuest && existingGuest.consentStatus !== 'revoked') {
        const existingFp = parseFingerprint(existingGuest.fingerprintJson);
        const voiceMatches =
          !latestFp || !existingFp || compareVoiceprints(existingFp, latestFp) >= 0.4;
        if (voiceMatches) {
          enrollmentFlowRef.current = { stage: 'idle' };
          void onTouchVoiceLastRecognized?.(existingGuest.id);
          const returningGuest: ActiveSpeakerInfo = {
            profileId: existingGuest.id,
            speakerId: existingGuest.speakerId,
            name: existingGuest.name,
            relationship: existingGuest.relationship,
            notes: existingGuest.notes || '',
            isPrimary: Boolean(existingGuest.isPrimary),
            confidence: 0.95,
            isGuest: false,
            interruptedContext: getFreshInterruptedContext(true),
          };
          activeSpeakerRef.current = returningGuest;
          onSelectActiveSpeaker?.(returningGuest);
          setSpokenStatus(
            `Speaking with: ${returningGuest.name} (${formatRelationshipLabel(returningGuest.relationship)})`
          );
          return returningGuest;
        }
      }

      if (latestFp && isCleanVoiceSample(latestFp, 8) && onSaveVoiceProfile) {
        enrollmentFlowRef.current = {
          stage: 'awaiting_consent',
          name: flow.name,
          relationship: flow.relationship,
          existingId: existingGuest?.id,
          existingSpeakerId: existingGuest?.speakerId,
          existingNotes: existingGuest?.notes,
          existingSamples: existingGuest?.sampleCount,
          existingIsPrimary: existingGuest?.isPrimary,
          fingerprintJson: JSON.stringify(latestFp),
          capturedAt: Date.now(),
        };
        const askConsentInfo: ActiveSpeakerInfo = {
          name: flow.name,
          relationship: flow.relationship,
          notes: existingGuest?.notes || '',
          isPrimary: false,
          isGuest: false,
          enrollmentStage: 'ask_consent',
          interruptedContext: getFreshInterruptedContext(false),
        };
        activeSpeakerRef.current = askConsentInfo;
        onSelectActiveSpeaker?.(askConsentInfo);
        setSpokenStatus(`Nice to meet you, ${flow.name} — awaiting consent`);
        return askConsentInfo;
      }

      // Even if the sample was too short for embedding, still address them by their real name (never Pankaj)
      enrollmentFlowRef.current = { stage: 'idle' };
      const guestSession: ActiveSpeakerInfo = {
        profileId: existingGuest?.id,
        speakerId: existingGuest?.speakerId,
        name: flow.name,
        relationship: flow.relationship,
        notes: existingGuest?.notes || '',
        isPrimary: false,
        isGuest: false,
        interruptedContext: getFreshInterruptedContext(true),
      };
      activeSpeakerRef.current = guestSession;
      onSelectActiveSpeaker?.(guestSession);
      setSpokenStatus(`Speaking with: ${guestSession.name} (${formatRelationshipLabel(flow.relationship)})`);
      return guestSession;
    }

    // 1. Handle explicit YES / NO response to voice-enrollment consent question
    if (isFreshFlow && flow.stage === 'awaiting_consent') {
      if (isConfirmationYes(utteranceText)) {
        const pendingFp = parseFingerprint(flow.fingerprintJson);
        const usableFp =
          (latestFp && isCleanVoiceSample(latestFp, 8) ? latestFp : null) || pendingFp;
        let savedSamples = Math.min(50, (flow.existingSamples || 0) + 1);
        if (onSaveVoiceProfile && usableFp && isLikelyValidPersonName(flow.name)) {
          let combinedFp: VoiceFingerprint = usableFp;
          if (pendingFp && latestFp && isCleanVoiceSample(latestFp, 8) && compareVoiceprints(pendingFp, latestFp) >= 0.4) {
            combinedFp = mergeVoiceprints(pendingFp, 1, latestFp);
            savedSamples = Math.min(50, (flow.existingSamples || 0) + 2);
          }
          void onSaveVoiceProfile({
            id: flow.existingId,
            speakerId: flow.existingSpeakerId,
            name: flow.name,
            relationship: flow.relationship,
            notes: flow.existingNotes || '',
            fingerprintJson: JSON.stringify(combinedFp),
            sampleCount: savedSamples,
            isPrimary: Boolean(flow.existingIsPrimary),
            consentStatus: 'granted',
          });
        }
        enrollmentFlowRef.current = { stage: 'idle' };
        const resumeCtx = getFreshInterruptedContext(true);
        const savedInfo: ActiveSpeakerInfo = {
          profileId: flow.existingId,
          speakerId: flow.existingSpeakerId,
          name: flow.name,
          relationship: flow.relationship,
          notes: flow.existingNotes || '',
          isPrimary: Boolean(flow.existingIsPrimary),
          confidence: 1,
          isGuest: false,
          justLearned: true,
          enrollmentStage: 'consent_saved',
          interruptedContext: resumeCtx,
        };
        activeSpeakerRef.current = savedInfo;
        onSelectActiveSpeaker?.(savedInfo);
        setSpokenStatus(`Voice saved: ${savedInfo.name} (encrypted)`);
        return savedInfo;
      }

      if (isConfirmationNo(utteranceText)) {
        enrollmentFlowRef.current = { stage: 'idle' };
        const resumeCtx = getFreshInterruptedContext(true);
        const declinedInfo: ActiveSpeakerInfo = {
          name: flow.name,
          relationship: flow.relationship,
          notes: '',
          isPrimary: false,
          isGuest: false,
          enrollmentStage: 'consent_declined',
          interruptedContext: resumeCtx,
        };
        activeSpeakerRef.current = declinedInfo;
        onSelectActiveSpeaker?.(declinedInfo);
        setSpokenStatus(`Okay — won’t save ${flow.name}’s voice`);
        return declinedInfo;
      }
    }

    // 2. Handle explicit YES / NO response to medium-confidence identity confirmation
    if (isFreshFlow && flow.stage === 'awaiting_identity_confirm') {
      if (isConfirmationYes(utteranceText)) {
        const confirmedId = flow.candidateProfileId;
        void onTouchVoiceLastRecognized?.(confirmedId);
        // Optional safe enrichment only if existing profile has granted consent
        const existingProfile = voiceProfilesRef.current.find((p) => p.id === confirmedId);
        const newFp = latestFp || (flow.latestFpJson ? parseFingerprint(flow.latestFpJson) : null);
        if (
          existingProfile &&
          existingProfile.consentStatus !== 'revoked' &&
          onSaveVoiceProfile &&
          newFp &&
          isCleanVoiceSample(newFp, 6)
        ) {
          const oldFp = parseFingerprint(existingProfile.fingerprintJson);
          if (oldFp && compareVoiceprints(oldFp, newFp) >= 0.42) {
            const merged = mergeVoiceprints(oldFp, existingProfile.sampleCount || 1, newFp);
            void onSaveVoiceProfile({
              id: existingProfile.id,
              speakerId: existingProfile.speakerId,
              name: existingProfile.name,
              relationship: existingProfile.relationship,
              notes: existingProfile.notes,
              fingerprintJson: JSON.stringify(merged),
              sampleCount: Math.min(50, (existingProfile.sampleCount || 1) + 1),
              isPrimary: existingProfile.isPrimary,
              consentStatus: 'granted',
              enrolledAt: existingProfile.enrolledAt,
            });
          }
        }
        enrollmentFlowRef.current = { stage: 'idle' };
        const resumeCtx = getFreshInterruptedContext(true);
        const confirmedInfo: ActiveSpeakerInfo = {
          profileId: flow.candidateProfileId,
          speakerId: flow.candidateSpeakerId,
          name: flow.candidateName,
          relationship: flow.candidateRel,
          notes: flow.candidateNotes || '',
          isPrimary: flow.candidateIsPrimary,
          confidence: flow.confidence,
          isGuest: false,
          interruptedContext: resumeCtx,
        };
        activeSpeakerRef.current = confirmedInfo;
        onSelectActiveSpeaker?.(confirmedInfo);
        setSpokenStatus(`Confirmed: ${confirmedInfo.name}`);
        return confirmedInfo;
      }

      if (isConfirmationNo(utteranceText)) {
        // Never assign wrong identity — ask their actual name instead
        enrollmentFlowRef.current = {
          stage: 'awaiting_name',
          fingerprintJson: flow.latestFpJson,
          capturedAt: Date.now(),
        };
        const askInfo: ActiveSpeakerInfo = {
          name: 'Guest',
          relationship: 'guest',
          notes: '',
          isPrimary: false,
          isGuest: true,
          enrollmentStage: 'ask_name',
          interruptedContext: getFreshInterruptedContext(false),
        };
        activeSpeakerRef.current = askInfo;
        onSelectActiveSpeaker?.(askInfo);
        setSpokenStatus('Asking speaker’s name…');
        return askInfo;
      }
    }

    // 3. Detect explicit self-introduction (e.g. "I'm Rahul" or bare "Rahul" when awaiting name)
    const awaitingName = isFreshFlow && flow.stage === 'awaiting_name';
    const intro = extractIntroducedSpeaker(utteranceText, awaitingName);
    if (!intro || !isLikelyValidPersonName(intro.name)) return null;

    const isOwnerSelfIntro = Boolean(ownerFirst && intro.name.trim().toLowerCase() === ownerFirst);

    const pendingFp =
      isFreshFlow && flow.stage === 'awaiting_name' && flow.fingerprintJson
        ? parseFingerprint(flow.fingerprintJson)
        : null;
    const activeFp = latestFp || pendingFp;
    const existing = findProfileByName(voiceProfilesRef.current, intro.name);
    const finalRel: VoiceRelationship =
      existing?.relationship || intro.relationship || (isOwnerSelfIntro ? 'self' : 'guest');
    const finalIsPrimary = existing ? existing.isPrimary : isOwnerSelfIntro;

    // If person is already enrolled with consent and their voice is present, switch directly without duplicate prompt
    if (existing && existing.consentStatus !== 'revoked') {
      const existingFp = parseFingerprint(existing.fingerprintJson);
      const voiceMatches =
        !activeFp || !existingFp || compareVoiceprints(existingFp, activeFp) >= 0.4;
      if (voiceMatches || isOwnerSelfIntro) {
        enrollmentFlowRef.current = { stage: 'idle' };
        void onTouchVoiceLastRecognized?.(existing.id);
        const returningInfo: ActiveSpeakerInfo = {
          profileId: existing.id,
          speakerId: existing.speakerId,
          name: existing.name,
          relationship: finalRel,
          notes: existing.notes || '',
          isPrimary: finalIsPrimary,
          confidence: 0.95,
          isGuest: false,
          interruptedContext: getFreshInterruptedContext(true),
        };
        activeSpeakerRef.current = returningInfo;
        onSelectActiveSpeaker?.(returningInfo);
        setSpokenStatus(`Speaking with: ${returningInfo.name} (${formatRelationshipLabel(finalRel)})`);
        return returningInfo;
      }
    }

    // For a new speaker (or unenrolled voice sample), ask explicit consent before saving voiceprint
    if (activeFp && isCleanVoiceSample(activeFp, 8) && onSaveVoiceProfile && !isOwnerSelfIntro) {
      let mergedCandidate: VoiceFingerprint = activeFp;
      if (pendingFp && latestFp && isCleanVoiceSample(latestFp, 8) && compareVoiceprints(pendingFp, latestFp) >= 0.38) {
        mergedCandidate = mergeVoiceprints(pendingFp, 1, latestFp);
      }
      enrollmentFlowRef.current = {
        stage: 'awaiting_consent',
        name: existing?.name || intro.name,
        relationship: finalRel,
        existingId: existing?.id,
        existingSpeakerId: existing?.speakerId,
        existingNotes: existing?.notes,
        existingSamples: existing?.sampleCount,
        existingIsPrimary: existing?.isPrimary,
        fingerprintJson: JSON.stringify(mergedCandidate),
        capturedAt: Date.now(),
      };
      const consentPromptInfo: ActiveSpeakerInfo = {
        name: existing?.name || intro.name,
        relationship: finalRel,
        notes: existing?.notes || '',
        isPrimary: false,
        isGuest: false,
        enrollmentStage: 'ask_consent',
        interruptedContext: getFreshInterruptedContext(false),
      };
      activeSpeakerRef.current = consentPromptInfo;
      onSelectActiveSpeaker?.(consentPromptInfo);
      setSpokenStatus(`Nice to meet you, ${consentPromptInfo.name} — awaiting consent`);
      return consentPromptInfo;
    }

    // If owner introduces themselves with a clean sample and no profile yet, remember directly or keep session identity
    enrollmentFlowRef.current = { stage: 'idle' };
    const sessionInfo: ActiveSpeakerInfo = {
      profileId: existing?.id,
      speakerId: existing?.speakerId,
      name: existing?.name || intro.name,
      relationship: finalRel,
      notes: existing?.notes || '',
      isPrimary: finalIsPrimary,
      confidence: 1,
      isGuest: false,
      interruptedContext: getFreshInterruptedContext(true),
    };
    activeSpeakerRef.current = sessionInfo;
    onSelectActiveSpeaker?.(sessionInfo);
    setSpokenStatus(`Speaking with: ${sessionInfo.name} (${formatRelationshipLabel(finalRel)})`);
    return sessionInfo;
  };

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

  useEffect(() => {
    if (messages.length === 0 && !streamingReply) {
      setShowChatInterface(false);
    }
  }, [messages.length, streamingReply]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const cameraInputRef = useRef<HTMLInputElement | null>(null);
  const messageScrollContainerRef = useRef<HTMLDivElement | null>(null);
  const messagesEndRef = useRef<HTMLDivElement | null>(null);
  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const streamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const vadNodesRef = useRef<AudioNode[]>([]);
  const rafRef = useRef<number>(0);
  const activeAudioRef = useRef<HTMLAudioElement | null>(null);
  const playAudioCtxRef = useRef<AudioContext | null>(null);
  const activePlaySourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const ttsAbortRef = useRef<AbortController | null>(null);
  const chatAbortRef = useRef<AbortController | null>(null);
  const ttsCooldownUntilRef = useRef<number>(0);
  const activeSpeechRecRef = useRef<{ stop: () => void } | null>(null);
  const wakeRecRef = useRef<{ stop: () => void } | null>(null);
  const liveTranscriptRef = useRef<string>('');
  const isSubmittingRef = useRef(false);
  const activeUtteranceRef = useRef<SpeechSynthesisUtterance | null>(null);
  const activeUtterancesRef = useRef<SpeechSynthesisUtterance[]>([]);
  const speechFallbackTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wakeAckIndexRef = useRef(0);
  const cancelStreamSpeechRef = useRef<(() => void) | null>(null);
  const ttsPcmCacheRef = useRef<Map<string, string[]>>(new Map());
  const userStoppedCaptureRef = useRef(false);
  const silentRetryCountRef = useRef(0);
  const announcedApprovalIdsRef = useRef<Set<string>>(new Set());
  const initializedApprovalWatchRef = useRef(false);
  const suppressApprovalWatcherUntilRef = useRef(0);
  const lastAudioStoppedAtRef = useRef(0);
  const warmMicStreamRef = useRef<MediaStream | null>(null);
  const bargeInActiveRef = useRef(false);
  const bargeInRafRef = useRef<number>(0);
  const bargeInCtxRef = useRef<AudioContext | null>(null);
  const bargeInRecRef = useRef<{ stop: () => void; abort?: () => void } | null>(null);
  const bargeInTextRef = useRef('');
  const pendingSeedTranscriptRef = useRef('');
  const captureSeqRef = useRef(0);
  const captureStartedAtRef = useRef(0);
  const maxCaptureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleCaptureTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const liveWsRef = useRef<WebSocket | null>(null);
  const liveMicStreamRef = useRef<MediaStream | null>(null);
  const liveMicCtxRef = useRef<AudioContext | null>(null);
  const liveProcRef = useRef<ScriptProcessorNode | null>(null);
  const livePlayCtxRef = useRef<AudioContext | null>(null);
  const livePlaySourcesRef = useRef<AudioBufferSourceNode[]>([]);
  const livePlayNextTimeRef = useRef<number>(0);
  const liveCarryByteRef = useRef<number | null>(null);
  const liveLastAudioEndedAtRef = useRef<number>(0);
  const livePlayChainRef = useRef<Promise<void>>(Promise.resolve());
  const liveScreenStreamRef = useRef<MediaStream | null>(null);
  const liveScreenIntervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const liveScreenVideoRef = useRef<HTMLVideoElement | null>(null);
  const userStoppedLiveRef = useRef(false);
  const liveReconnectCountRef = useRef(0);
  const submitStartedAtRef = useRef(0);
  const cancelVoiceDiscardRef = useRef(false);
  const liveOutputTranscriptRef = useRef('');
  const liveInputTranscriptRef = useRef('');
  const liveStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onExecuteActionsRef = useRef(onExecuteActions);
  onExecuteActionsRef.current = onExecuteActions;
  const speakTextRef = useRef<
    ((text: string, opts?: { autoListenAfter?: boolean; allowBrowserFallback?: boolean }) => Promise<void>) | null
  >(null);

  const pendingApprovals = tasks.filter((t) => t.status === 'awaiting_approval');

  useEffect(() => {
    const container = messageScrollContainerRef.current;
    if (container) {
      container.scrollTo({ top: container.scrollHeight, behavior: 'smooth' });
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages.length, coreState, streamingReply]);

  useEffect(() => {
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.getVoices();
    }
  }, []);

  // Announce newly created approval-gated commands in voice (even if queued outside chat) and invite voice confirmation
  useEffect(() => {
    if (!initializedApprovalWatchRef.current) {
      for (const t of pendingApprovals) {
        announcedApprovalIdsRef.current.add(t.id);
      }
      initializedApprovalWatchRef.current = true;
      return;
    }

    const unannounced = pendingApprovals.filter(
      (t) => !announcedApprovalIdsRef.current.has(t.id)
    );
    if (unannounced.length === 0) return;

    if (isSubmittingRef.current || Date.now() < suppressApprovalWatcherUntilRef.current) {
      return;
    }

    for (const t of unannounced) {
      announcedApprovalIdsRef.current.add(t.id);
    }

    const latest = unannounced[0];
    const prompt =
      settings.languageMode === 'hindi'
        ? `Aapki manzoori zaroori hai: ${latest.title}. Aage badhne ke liye approve ya cancel karne ke liye deny boliye.`
        : `Your approval is needed for ${latest.title}. Say approve to proceed or deny to cancel.`;
    void speakTextRef.current?.(prompt, {
      autoListenAfter: !userStoppedCaptureRef.current,
      allowBrowserFallback: true,
    });
  }, [pendingApprovals, settings.languageMode]);

  // Listen for timer events from local zero-token skills, Gemini tools, or Live Voice
  useEffect(() => {
    const onStartTimer = (ev: Event) => {
      const detail = (ev as CustomEvent<{ durationSeconds?: number; label?: string }>).detail;
      if (!detail || typeof detail.durationSeconds !== 'number') return;
      const secs = Math.min(43200, Math.max(5, Math.round(detail.durationSeconds)));
      const label = String(detail.label || 'PLUTO Timer').slice(0, 60);
      setActiveTimers((prev) => [
        ...prev.slice(-3),
        {
          id: `${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          label,
          remainingSec: secs,
          totalSec: secs,
          paused: false,
        },
      ]);
    };
    window.addEventListener('pluto:start-timer', onStartTimer);
    return () => window.removeEventListener('pluto:start-timer', onStartTimer);
  }, []);

  useEffect(() => {
    if (!activeTimers.some((t) => !t.paused && !t.completed)) return;
    const interval = setInterval(() => {
      setActiveTimers((prev) =>
        prev.map((t) => {
          if (t.paused || t.completed) return t;
          if (t.remainingSec <= 1) {
            playTimerChime();
            return { ...t, remainingSec: 0, completed: true };
          }
          return { ...t, remainingSec: t.remainingSec - 1 };
        })
      );
    }, 1000);
    return () => clearInterval(interval);
  }, [activeTimers]);

  const isCapturingRef = useRef(false);
  const liveDialogueRef = useRef(liveDialogue);
  liveDialogueRef.current = liveDialogue;
  const startVoiceCaptureRef = useRef<() => Promise<void>>(async () => {});
  const toggleVoiceRef = useRef<(fromCore?: boolean) => void>(() => {});
  const handleSubmitTextRef = useRef<
    (text: string, fromVoice?: boolean, speakerOverride?: ActiveSpeakerInfo | null) => Promise<void>
  >(async () => {});
  const handleSubmitAudioRef = useRef<
    (audioBase64: string, mimeType: string, speakerOverride?: ActiveSpeakerInfo | null) => Promise<void>
  >(async () => {});
  const acknowledgeWakeRef = useRef<(isHinglish: boolean) => Promise<void>>(async () => {});

  useEffect(() => {
    const onExternalToggleVoice = () => toggleVoiceRef.current(false);
    const onExternalQuickCommand = (ev: Event) => {
      const cmd = (ev as CustomEvent<{ command?: string }>).detail?.command;
      if (cmd && cmd.trim()) {
        void handleSubmitTextRef.current(cmd.trim(), false);
      }
    };
    window.addEventListener('pluto:toggle-voice', onExternalToggleVoice);
    window.addEventListener('pluto:quick-command', onExternalQuickCommand);

    // Keep unlocking persistent playback & VAD AudioContexts on user gestures whenever suspended
    // (mobile iOS Safari & Android Chrome re-suspend AudioContexts after route changes or backgrounding).
    let lastSilentUnlockAt = 0;
    const unlockAudioContexts = () => {
      try {
        if (!playAudioCtxRef.current || playAudioCtxRef.current.state === 'closed') {
          try {
            playAudioCtxRef.current = new AudioContext({ sampleRate: 24000 });
          } catch {
            playAudioCtxRef.current = new AudioContext();
          }
        }
        const pCtx = playAudioCtxRef.current;
        const wasSuspended = pCtx.state === 'suspended';
        if (wasSuspended) {
          void pCtx.resume().catch(() => {});
        }
        // Emit a 1-sample silent buffer on iOS Safari to fully activate the audio hardware route
        if (wasSuspended || Date.now() - lastSilentUnlockAt > 15000) {
          lastSilentUnlockAt = Date.now();
          const buf = pCtx.createBuffer(1, 1, pCtx.sampleRate);
          const src = pCtx.createBufferSource();
          src.buffer = buf;
          src.connect(pCtx.destination);
          src.start(0);
        }
      } catch {
        // ignore if blocked
      }
      try {
        if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
          audioCtxRef.current = new AudioContext();
        }
        if (audioCtxRef.current.state === 'suspended') {
          void audioCtxRef.current.resume().catch(() => {});
        }
      } catch {
        // ignore if blocked
      }
    };
    window.addEventListener('pointerdown', unlockAudioContexts, { passive: true });
    window.addEventListener('touchstart', unlockAudioContexts, { passive: true });
    window.addEventListener('keydown', unlockAudioContexts, { passive: true });

    return () => {
      window.removeEventListener('pluto:toggle-voice', onExternalToggleVoice);
      window.removeEventListener('pluto:quick-command', onExternalQuickCommand);
      window.removeEventListener('pointerdown', unlockAudioContexts);
      window.removeEventListener('touchstart', unlockAudioContexts);
      window.removeEventListener('keydown', unlockAudioContexts);
    };
  }, []);

  const stopScheduledPlaySources = () => {
    activePlaySourcesRef.current.forEach((src) => {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch {
        // ignore
      }
    });
    activePlaySourcesRef.current.clear();
  };

  const trackPlaySource = (src: AudioBufferSourceNode) => {
    activePlaySourcesRef.current.add(src);
    src.addEventListener('ended', () => {
      activePlaySourcesRef.current.delete(src);
    });
  };

  const getOrCreatePlayAudioCtx = async (): Promise<AudioContext> => {
    if (!playAudioCtxRef.current || playAudioCtxRef.current.state === 'closed') {
      try {
        playAudioCtxRef.current = new AudioContext({ sampleRate: 24000 });
      } catch {
        playAudioCtxRef.current = new AudioContext();
      }
    }
    const ctx = playAudioCtxRef.current;
    if (ctx.state === 'suspended') {
      await resumeAudioCtxSafe(ctx, 550);
    }
    return ctx;
  };

  const disconnectVadNodes = () => {
    for (const node of vadNodesRef.current) {
      try {
        node.disconnect();
      } catch {
        // ignore
      }
    }
    vadNodesRef.current = [];
  };

  const releaseWarmMicStream = () => {
    if (warmMicStreamRef.current) {
      warmMicStreamRef.current.getTracks().forEach((t) => t.stop());
      warmMicStreamRef.current = null;
    }
  };

  const stopBargeInListener = () => {
    bargeInActiveRef.current = false;
    cancelAnimationFrame(bargeInRafRef.current);
    bargeInRafRef.current = 0;
    if (bargeInRecRef.current) {
      try {
        bargeInRecRef.current.abort?.();
        bargeInRecRef.current.stop();
      } catch {
        // ignore
      }
      bargeInRecRef.current = null;
    }
    if (bargeInCtxRef.current) {
      bargeInCtxRef.current.close().catch(() => {});
      bargeInCtxRef.current = null;
    }
  };

  const getOrOpenMicStream = async (): Promise<MediaStream> => {
    // Always acquire a fresh mic track for each capture turn.
    // Reusing a warm MediaStream across MediaRecorder instances can silently yield muted/empty
    // audio buffers on Chrome, mobile WebViews, and sandboxed preview iframes after Turn 1.
    if (warmMicStreamRef.current) {
      warmMicStreamRef.current.getTracks().forEach((t) => t.stop());
      warmMicStreamRef.current = null;
    }
    return navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  };

  const isLikelySelfEcho = (heard: string, spoken: string): boolean => {
    const hWords = heard
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length >= 3);
    if (hWords.length === 0) return true;
    if (!spoken) return false;
    const sLower = spoken.toLowerCase();
    let matched = 0;
    for (const w of hWords) {
      if (sLower.includes(w)) matched += 1;
    }
    return matched / hWords.length >= 0.6;
  };

  const stopAudioPlayback = (skipIdleReset = false) => {
    lastAudioStoppedAtRef.current = Date.now();
    stopBargeInListener();
    if (cancelStreamSpeechRef.current) {
      cancelStreamSpeechRef.current();
      cancelStreamSpeechRef.current = null;
    }
    if (speechFallbackTimerRef.current) {
      clearTimeout(speechFallbackTimerRef.current);
      speechFallbackTimerRef.current = null;
    }
    if (ttsAbortRef.current) {
      ttsAbortRef.current.abort();
      ttsAbortRef.current = null;
    }
    stopScheduledPlaySources();
    if (activeAudioRef.current) {
      activeAudioRef.current.pause();
      activeAudioRef.current = null;
    }
    activeUtteranceRef.current = null;
    activeUtterancesRef.current = [];
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
    if (!skipIdleReset && coreState === 'speaking') {
      setCoreState('idle');
      setAudioLevel(0.1);
    }
  };

  const startBargeInListener = (spokenHint = '') => {
    // On mobile Android/iOS, opening SpeechRecognition + getUserMedia simultaneously during TTS
    // locks or silently mutes the hardware audio route for turn 2. Users can tap the orb to interrupt.
    if (
      isMobileBrowser() ||
      bargeInActiveRef.current ||
      !liveDialogueRef.current ||
      userStoppedCaptureRef.current ||
      liveStreamStatus !== 'off' ||
      isCapturingRef.current
    ) {
      return;
    }
    bargeInActiveRef.current = true;
    bargeInTextRef.current = spokenHint;
    const startedAt = Date.now();
    // Longer onset guard prevents PLUTO's own opening syllables from self-interrupting via speaker echo
    const ONSET_GUARD_MS = 850;

    const triggerInterruptToListen = (seed = '') => {
      if (!bargeInActiveRef.current) return;
      const pausedText = (bargeInTextRef.current || '').trim().slice(0, 220);
      if (pausedText) {
        interruptedContextRef.current = {
          speakerName: activeSpeakerRef.current?.name || userName,
          topicSummary: pausedText.slice(0, 120),
          pausedText,
          capturedAt: Date.now(),
        };
      }
      stopBargeInListener();
      if (cancelStreamSpeechRef.current) {
        cancelStreamSpeechRef.current();
        cancelStreamSpeechRef.current = null;
      }
      stopAudioPlayback();
      pendingSeedTranscriptRef.current = seed;
      setCoreState('interrupted');
      setSpokenStatus('Interrupted — listening & checking speaker…');
      setTimeout(() => {
        if (!isCapturingRef.current && !userStoppedCaptureRef.current) {
          void startVoiceCaptureRef.current();
        }
      }, 15);
    };

    // 1. SpeechRecognition barge-in (detects "stop" instantly + filters PLUTO's own echo)
    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown }).webkitSpeechRecognition;

    if (SpeechRec) {
      try {
        type RecItem = { transcript: string; confidence?: number };
        type RecRes = { isFinal?: boolean; 0?: RecItem };
        type RecObj = {
          continuous: boolean;
          interimResults: boolean;
          lang: string;
          onresult: ((ev: { results: ArrayLike<RecRes> }) => void) | null;
          onerror: (() => void) | null;
          onend: (() => void) | null;
          start: () => void;
          stop: () => void;
          abort?: () => void;
        };
        const rec = new SpeechRec() as RecObj;
        rec.continuous = true;
        rec.interimResults = true;
        rec.lang = settings.languageMode === 'english' ? 'en-US' : 'en-IN';
        bargeInRecRef.current = rec;

        rec.onresult = (ev) => {
          if (!bargeInActiveRef.current || Date.now() - startedAt < ONSET_GUARD_MS) return;
          let full = '';
          for (let i = 0; i < ev.results.length; i++) {
            const t = String(ev.results[i]?.[0]?.transcript || '').trim();
            if (t) full += (full ? ' ' : '') + t;
          }
          const cleaned = full.trim();
          if (!cleaned || cleaned.length < 3) return;
          if (isStopVoiceIntent(cleaned)) {
            stopBargeInListener();
            cancelAndStopVoiceImmediately('Stopped. Ready whenever you are.');
            return;
          }
          const words = cleaned.split(/\s+/).filter(Boolean);
          const calledPluto = isWakeCallPluto(cleaned);
          // Interrupt only on explicit "Pluto!" call (non-echo) or 5+ distinct non-echo words so speaker bleed never cuts PLUTO off
          if (
            (calledPluto && !isLikelySelfEcho(cleaned, bargeInTextRef.current)) ||
            (words.length >= 5 && !isLikelySelfEcho(cleaned, bargeInTextRef.current))
          ) {
            triggerInterruptToListen(cleaned);
          }
        };
        rec.onerror = () => {
          // Acoustic RMS fallback below handles barge-in smoothly
        };
        rec.onend = () => {
          if (bargeInRecRef.current === rec) bargeInRecRef.current = null;
        };
        rec.start();
      } catch {
        bargeInRecRef.current = null;
      }
    }

    // 2. Echo-aware acoustic RMS barge-in (works even on browsers without SpeechRecognition)
    void (async () => {
      try {
        const stream = await getOrOpenMicStream();
        if (!bargeInActiveRef.current) return;
        const ctx = new AudioContext();
        if (ctx.state === 'suspended') {
          await resumeAudioCtxSafe(ctx, 450);
        }
        if (!bargeInActiveRef.current) {
          ctx.close().catch(() => {});
          return;
        }
        bargeInCtxRef.current = ctx;
        const src = ctx.createMediaStreamSource(stream);
        const hp = ctx.createBiquadFilter();
        hp.type = 'highpass';
        hp.frequency.value = 180;
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(hp);
        hp.connect(analyser);
        const timeBuf = new Float32Array(analyser.fftSize);
        let noiseFloor = 0.012;
        let loudFrames = 0;

        const poll = () => {
          if (!bargeInActiveRef.current) return;
          analyser.getFloatTimeDomainData(timeBuf);
          let sumSq = 0;
          for (let i = 0; i < timeBuf.length; i++) sumSq += timeBuf[i] * timeBuf[i];
          const rms = Math.sqrt(sumSq / Math.max(1, timeBuf.length));

          const elapsed = Date.now() - startedAt;
          if (elapsed < ONSET_GUARD_MS) {
            noiseFloor = Math.min(0.04, Math.max(0.008, noiseFloor * 0.8 + rms * 0.2));
            bargeInRafRef.current = requestAnimationFrame(poll);
            return;
          }

          // Echo-safe RMS threshold so phone/laptop speaker output never cuts PLUTO off mid-sentence
          const threshold = Math.max(0.19, noiseFloor * 8.5);
          if (rms > threshold) {
            loudFrames += 1;
            if (loudFrames >= 32) {
              triggerInterruptToListen('');
              return;
            }
          } else {
            loudFrames = Math.max(0, loudFrames - 1);
            noiseFloor = Math.min(0.035, Math.max(0.008, noiseFloor * 0.96 + rms * 0.04));
          }
          bargeInRafRef.current = requestAnimationFrame(poll);
        };
        bargeInRafRef.current = requestAnimationFrame(poll);
      } catch {
        // Ignore if mic unavailable during playback
      }
    })();
  };

  const playBase64Wav = (base64Wav: string, onDone: () => void) => {
    const audio = new Audio(`data:audio/wav;base64,${base64Wav}`);
    audio.playbackRate = Math.min(1.5, Math.max(0.75, settings.voiceRate || 1.05));
    activeAudioRef.current = audio;

    let pulseId = 0;
    const pulse = () => {
      if (!activeAudioRef.current || activeAudioRef.current.paused) return;
      setAudioLevel(0.35 + Math.random() * 0.55);
      pulseId = requestAnimationFrame(pulse);
    };

    audio.onplay = () => pulse();
    audio.onended = () => {
      cancelAnimationFrame(pulseId);
      activeAudioRef.current = null;
      onDone();
    };
    audio.onerror = () => {
      cancelAnimationFrame(pulseId);
      activeAudioRef.current = null;
      onDone();
    };
    return audio.play();
  };

  const speakWithBrowserFallback = (
    text: string,
    onDone: () => void,
    maxStartWaitMs = 4500
  ) => {
    const cleanText = formatTextForSpeech(text);
    if (!cleanText) {
      onDone();
      return true;
    }
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const wasActiveSpeech = window.speechSynthesis.speaking || window.speechSynthesis.pending;
      if (wasActiveSpeech) {
        try {
          window.speechSynthesis.cancel();
        } catch {
          // ignore
        }
      }
      // Keep each browser utterance <= 210 chars to avoid Chrome/Android's ~15s silent utterance cutoff
      const chunks = splitSpeechBatches(cleanText, 210);
      const safeChunks = chunks.length > 0 ? chunks : [cleanText];
      let finished = false;
      let hasStarted = false;
      let resumePoll: ReturnType<typeof setInterval> | null = null;
      let speechPulsePoll: ReturnType<typeof setInterval> | null = null;
      let startWatchdog: ReturnType<typeof setTimeout> | null = null;
      let queueDelayTimer: ReturnType<typeof setTimeout> | null = null;

      const doneOnce = () => {
        if (finished) return;
        finished = true;
        if (queueDelayTimer) {
          clearTimeout(queueDelayTimer);
          queueDelayTimer = null;
        }
        if (startWatchdog) {
          clearTimeout(startWatchdog);
          startWatchdog = null;
        }
        if (resumePoll) {
          clearInterval(resumePoll);
          resumePoll = null;
        }
        if (speechPulsePoll) {
          clearInterval(speechPulsePoll);
          speechPulsePoll = null;
        }
        if (speechFallbackTimerRef.current) {
          clearTimeout(speechFallbackTimerRef.current);
          speechFallbackTimerRef.current = null;
        }
        activeUtteranceRef.current = null;
        activeUtterancesRef.current = [];
        onDone();
      };

      const rate = Math.min(1.5, Math.max(0.75, settings.voiceRate || 1.05));
      const preferHindi =
        settings.languageMode === 'hindi' ||
        (settings.languageMode !== 'english' && isHindiOrHinglishText(cleanText));
      const indianVoice = pickIndianBrowserVoice(preferHindi);
      const lang = indianVoice?.lang || (preferHindi ? 'hi-IN' : 'en-IN');

      // Keep PLUTO's holographic orb & spectrum bars smoothly animated during browser TTS playback
      speechPulsePoll = setInterval(() => {
        if (finished) return;
        const t = Date.now() * 0.0085;
        const amp = 0.34 + Math.abs(Math.sin(t)) * 0.38 + Math.abs(Math.cos(t * 1.7)) * 0.16;
        setAudioLevel(Math.min(0.95, amp));
      }, 85);

      // Chrome/Android speechSynthesis sometimes silently pauses long utterances; nudge resume cleanly
      resumePoll = setInterval(() => {
        if (finished) return;
        try {
          if (window.speechSynthesis.paused) {
            window.speechSynthesis.resume();
          }
        } catch {
          // ignore
        }
      }, 1200);

      // Guard against macOS/mobile browsers silently dropping utterances while giving Indian voices time to load
      startWatchdog = setTimeout(() => {
        if (!finished && !hasStarted && !window.speechSynthesis.speaking) {
          doneOnce();
        }
      }, maxStartWaitMs);

      // Activity-based stall watchdog: refreshed on every chunk start/boundary/end and re-armed while speaking is active
      let watchdogRearms = 0;
      const armStallWatchdog = (sentenceLen: number) => {
        if (speechFallbackTimerRef.current) {
          clearTimeout(speechFallbackTimerRef.current);
        }
        const chunkBudgetMs = Math.max(10500, Math.round((sentenceLen * 170) / rate) + 5500);
        const onWatchdog = () => {
          if (finished) return;
          if (!window.speechSynthesis.speaking) {
            doneOnce();
          } else if (watchdogRearms < 3) {
            watchdogRearms += 1;
            speechFallbackTimerRef.current = setTimeout(onWatchdog, 9000);
          } else {
            doneOnce();
          }
        };
        speechFallbackTimerRef.current = setTimeout(onWatchdog, chunkBudgetMs);
      };

      const speakChunkAt = (idx: number) => {
        if (finished) return;
        if (idx >= safeChunks.length) {
          doneOnce();
          return;
        }
        const sentence = safeChunks[idx];
        const utter = new SpeechSynthesisUtterance(sentence);
        if (indianVoice) utter.voice = indianVoice;
        utter.lang = lang;
        utter.rate = rate;
        // Retain strong references to current & previous utterances so Chrome/Safari GC never drops playback mid-sentence
        activeUtteranceRef.current = utter;
        activeUtterancesRef.current = [...activeUtterancesRef.current.slice(-1), utter];
        armStallWatchdog(sentence.length);

        utter.onstart = () => {
          hasStarted = true;
          if (startWatchdog) {
            clearTimeout(startWatchdog);
            startWatchdog = null;
          }
          armStallWatchdog(sentence.length);
          setAudioLevel(0.62);
        };
        utter.onboundary = () => {
          if (!finished) {
            armStallWatchdog(sentence.length);
            setAudioLevel(0.58 + Math.random() * 0.36);
          }
        };
        utter.onend = () => {
          if (!finished) {
            // Brief drain delay prevents the final syllable of each sentence from clipping
            setTimeout(() => {
              if (!finished) speakChunkAt(idx + 1);
            }, 45);
          }
        };
        utter.onerror = (ev) => {
          if (finished) return;
          const errType = (ev as SpeechSynthesisErrorEvent | undefined)?.error;
          if (errType === 'canceled' || errType === 'interrupted') {
            doneOnce();
          } else {
            speakChunkAt(idx + 1);
          }
        };
        window.speechSynthesis.speak(utter);
      };

      if (wasActiveSpeech) {
        queueDelayTimer = setTimeout(() => speakChunkAt(0), 65);
      } else {
        speakChunkAt(0);
      }
      return true;
    }
    return false;
  };

  const speakText = async (
    text: string,
    opts?: { autoListenAfter?: boolean; allowBrowserFallback?: boolean; cachedWav?: string }
  ) => {
    const cleanText = formatTextForSpeech(text);
    const finishSpeaking = () => {
      stopBargeInListener();
      lastAudioStoppedAtRef.current = Date.now();
      setAudioLevel(0.1);
      if (opts?.autoListenAfter) {
        const mobile = isMobileBrowser();
        if (!mobile) {
          playTurnHandoffChime();
        }
        setSpokenStatus('Done — your turn, speak now.');
        setTimeout(() => {
          if (!userStoppedCaptureRef.current && !isSubmittingRef.current) {
            void startVoiceCaptureRef.current();
          }
        }, mobile ? 580 : 220);
      } else {
        setCoreState('idle');
      }
    };

    if (!cleanText) {
      finishSpeaking();
      return;
    }

    stopAudioPlayback();
    setCoreState('speaking');
    if (opts?.autoListenAfter && liveDialogueRef.current) {
      startBargeInListener(cleanText);
    }

    if (opts?.cachedWav) {
      try {
        await playBase64Wav(opts.cachedWav, finishSpeaking);
        return;
      } catch {
        // Fall through to streaming or browser fallback
      }
    }

    const quotaPrefs = loadQuotaPrefs();
    const pressureRatio = getQuotaPressureRatio();
    const allowFallback = opts?.allowBrowserFallback !== false;
    const shouldUseBrowserVoice =
      quotaPrefs.voiceQuotaMode === 'device_only' ||
      (quotaPrefs.voiceQuotaMode === 'smart' &&
        (cleanText.length <= 42 || pressureRatio >= 0.85));

    if ((Date.now() < ttsCooldownUntilRef.current || shouldUseBrowserVoice) && allowFallback) {
      if (shouldUseBrowserVoice) {
        recordQuotaUsage({ ttsCallsSaved: 1 });
      }
      if (speakWithBrowserFallback(cleanText, finishSpeaking)) {
        return;
      }
    }

    const activeEmotion = plutoEmotionRef.current;
    const cacheKey = `${settings.voiceName}|${activeEmotion}|${cleanText}`;
    const cachedPcmChunks = ttsPcmCacheRef.current.get(cacheKey);
    const controller = new AbortController();
    ttsAbortRef.current = controller;
    const ttsTimeout = setTimeout(() => {
      controller.abort();
    }, 12000);
    const voiceRate = Math.min(1.5, Math.max(0.75, settings.voiceRate || 1.05));
    let playCtx: AudioContext | null = null;
    let pulseTimer: ReturnType<typeof setInterval> | null = null;
    let userAbortedTts = false;
    const origAbort = controller.abort.bind(controller);
    controller.abort = () => {
      origAbort();
    };

    try {
      let resp: Response | null = null;
      if (!cachedPcmChunks) {
        resp = await fetch('/api/pluto/tts-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: cleanText,
            voiceName: settings.voiceName,
            voiceStyle: settings.voiceStyle,
            voiceRate,
            emotion: activeEmotion,
          }),
          signal: controller.signal,
        });

        if (resp.status === 429) {
          ttsCooldownUntilRef.current = Date.now() + 60_000;
          throw new Error('TTS rate limited');
        }
        if (!resp.ok || !resp.body) {
          throw new Error('TTS stream unavailable');
        }
        recordQuotaUsage({ ttsCalls: 1 });
      } else {
        recordQuotaUsage({ ttsCallsSaved: 1, cacheHits: 1 });
      }

      playCtx = await getOrCreatePlayAudioCtx();
      if ((playCtx.state as AudioContextState) !== 'running') {
        throw new Error('AudioContext suspended by browser autoplay policy');
      }

      let carryByte: number | null = null;
      let nextTime = playCtx.currentTime + 0.02;
      let lastSource: AudioBufferSourceNode | null = null;
      let scheduledChunks = 0;

      pulseTimer = setInterval(() => {
        setAudioLevel(0.32 + Math.random() * 0.55);
      }, 90);

      const enqueuePcmBase64 = (b64: string) => {
        if (!playCtx || controller.signal.aborted) return;
        const bin = atob(b64);
        const rawLen = bin.length + (carryByte !== null ? 1 : 0);
        const bytes = new Uint8Array(rawLen);
        let offset = 0;
        if (carryByte !== null) {
          bytes[0] = carryByte;
          offset = 1;
          carryByte = null;
        }
        for (let i = 0; i < bin.length; i++) {
          bytes[offset + i] = bin.charCodeAt(i);
        }

        const usableLen = bytes.length - (bytes.length % 2);
        if (bytes.length % 2 === 1) {
          carryByte = bytes[bytes.length - 1];
        }
        if (usableLen === 0) return;

        const sampleCount = usableLen / 2;
        const float32 = new Float32Array(sampleCount);
        const view = new DataView(bytes.buffer, bytes.byteOffset, usableLen);
        for (let i = 0; i < sampleCount; i++) {
          float32[i] = view.getInt16(i * 2, true) / 32768;
        }

        const audioBuffer = playCtx.createBuffer(1, sampleCount, 24000);
        audioBuffer.copyToChannel(float32, 0);

        const source = playCtx.createBufferSource();
        source.buffer = audioBuffer;
        source.playbackRate.value = voiceRate;
        source.connect(playCtx.destination);
        const startAt = Math.max(playCtx.currentTime + 0.015, nextTime);
        trackPlaySource(source);
        source.start(startAt);
        nextTime = startAt + audioBuffer.duration / voiceRate;
        lastSource = source;
        scheduledChunks += 1;
      };

      if (cachedPcmChunks) {
        clearTimeout(ttsTimeout);
        for (const pcmB64 of cachedPcmChunks) {
          if (controller.signal.aborted) break;
          enqueuePcmBase64(pcmB64);
        }
      } else if (resp?.body) {
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let sseBuffer = '';
        let receivedCompleteDone = false;
        const collectedChunks: string[] = [];

        const handleSseEvents = (events: string[]) => {
          for (const ev of events) {
            const line = ev
              .split('\n')
              .find((l) => l.startsWith('data:'));
            if (!line) continue;
            const payloadStr = line.slice(5).trim();
            if (!payloadStr) continue;
            const parsed = JSON.parse(payloadStr) as {
              pcm?: string;
              done?: boolean;
              fallback?: string;
              error?: string;
            };
            if (parsed.fallback === 'browser') {
              ttsCooldownUntilRef.current = Date.now() + 60_000;
              throw new Error('TTS fallback to browser speech');
            }
            if (parsed.error) {
              if (parsed.error.includes('429') || parsed.error.toLowerCase().includes('quota')) {
                ttsCooldownUntilRef.current = Date.now() + 60_000;
              }
              throw new Error(parsed.error);
            }
            if (parsed.done) {
              receivedCompleteDone = true;
            }
            if (parsed.pcm) {
              clearTimeout(ttsTimeout);
              collectedChunks.push(parsed.pcm);
              enqueuePcmBase64(parsed.pcm);
            }
          }
        };

        while (true) {
          const { done, value } = await reader.read();
          if (done) {
            // Flush decoder tail & any final SSE event lacking a trailing \n\n so the last syllable never drops
            sseBuffer += decoder.decode();
            if (sseBuffer.trim()) {
              handleSseEvents(sseBuffer.split('\n\n'));
              sseBuffer = '';
            }
            break;
          }
          sseBuffer += decoder.decode(value, { stream: true });
          const events = sseBuffer.split('\n\n');
          sseBuffer = events.pop() || '';
          handleSseEvents(events);
        }

        if (receivedCompleteDone && collectedChunks.length > 0 && !controller.signal.aborted) {
          if (ttsPcmCacheRef.current.size >= 25) {
            const oldestKey = ttsPcmCacheRef.current.keys().next().value;
            if (oldestKey) ttsPcmCacheRef.current.delete(oldestKey);
          }
          ttsPcmCacheRef.current.set(cacheKey, collectedChunks);
        }
      }

      clearTimeout(ttsTimeout);
      if (controller.signal.aborted) {
        userAbortedTts = ttsAbortRef.current !== controller;
        if (userAbortedTts) return;
        throw new Error('TTS stream timed out');
      }

      let finalizeTimer: ReturnType<typeof setTimeout> | null = null;
      const finalize = () => {
        if (finalizeTimer) {
          clearTimeout(finalizeTimer);
          finalizeTimer = null;
        }
        if (pulseTimer) clearInterval(pulseTimer);
        finishSpeaking();
      };

      if (scheduledChunks === 0 || !lastSource) {
        throw new Error('No audio chunks received');
      }

      if (playCtx.currentTime >= nextTime - 0.015) {
        finalize();
      } else {
        const remainingMs = Math.max(80, (nextTime - playCtx.currentTime) * 1000 + 80);
        finalizeTimer = setTimeout(finalize, remainingMs);
        (lastSource as AudioBufferSourceNode).onended = finalize;
      }
    } catch {
      clearTimeout(ttsTimeout);
      if (pulseTimer) clearInterval(pulseTimer);
      stopScheduledPlaySources();
      const cancelledExternally = controller.signal.aborted && ttsAbortRef.current !== controller;
      if (cancelledExternally) return;
      if (allowFallback && speakWithBrowserFallback(cleanText, finishSpeaking)) {
        return;
      }
      finishSpeaking();
    }
  };

  speakTextRef.current = speakText;

  const acknowledgeWakeAndListen = async (isHinglish: boolean) => {
    const firstName = userName.split(' ')[0];
    const englishReplies = [
      `Hey ${firstName}, I'm right here — what's up?`,
      `Yeah ${firstName}, listening — what's on your mind?`,
      `Hey, what are we working on?`,
      `I'm here ${firstName}, go ahead.`,
    ];
    const hinglishReplies = [
      `Haan ji ${firstName}, bataiye kya scene hai?`,
      `Boliye ${firstName}, main sun raha hoon.`,
      `Haan batao ${firstName}, kya madad karoon?`,
      `Ji ${firstName}, boliye kya karna hai?`,
    ];
    const idx = wakeAckIndexRef.current;
    wakeAckIndexRef.current = (idx + 1) % 4;

    const useHindi =
      settings.languageMode !== 'english' && (isHinglish || settings.languageMode === 'hindi');
    const ackText = useHindi ? hinglishReplies[idx] : englishReplies[idx];
    setSpokenStatus(ackText);
    setShowChatInterface(false);

    // Speak wake acknowledgement instantaneously via browser speech so cloud TTS quota is preserved for full replies
    const isMobileDevice =
      typeof navigator !== 'undefined' &&
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');
    stopAudioPlayback();
    setCoreState('speaking');
    let ackDone = false;
    const finishInstantAck = () => {
      if (ackDone) return;
      ackDone = true;
      setAudioLevel(0.1);
      // Allow brief speaker-tail settle on both mobile and desktop so wake acknowledgement never leaks into calibration
      setTimeout(() => {
        if (!userStoppedCaptureRef.current && !isSubmittingRef.current) {
          void startVoiceCaptureRef.current();
        }
      }, isMobileDevice ? 300 : 140);
    };
    if (!speakWithBrowserFallback(ackText, finishInstantAck, isMobileDevice ? 1600 : 4500)) {
      finishInstantAck();
    }
  };

  acknowledgeWakeRef.current = acknowledgeWakeAndListen;

  const submitCommandWithStreamingSpeech = async (params: {
    text: string;
    audioBase64?: string;
    audioMimeType?: string;
    fromVoice: boolean;
    speakerOverride?: ActiveSpeakerInfo | null;
  }) => {
    const { text, audioBase64, audioMimeType, fromVoice, speakerOverride } = params;
    if (isSubmittingRef.current) return;

    if (fromVoice) {
      setShowChatInterface(false);
    }
    isSubmittingRef.current = true;
    submitStartedAtRef.current = Date.now();
    clearLiveOutputAudio();
    setSpokenStatus(null);
    setLiveTranscript('');
    setStreamingReply(null);
    setError(null);
    setInput('');
    const liveScreenSnap =
      !attachedImage && liveScreenStreamRef.current ? captureLiveScreenSnapshotData() : null;
    const imagePayload = attachedImage
      ? { imageBase64: attachedImage.base64, imageMimeType: attachedImage.mimeType }
      : liveScreenSnap
      ? { imageBase64: liveScreenSnap.base64, imageMimeType: 'image/jpeg' }
      : undefined;
    setAttachedImage(null);
    setCoreState('thinking');

    const chatAbort = new AbortController();
    chatAbortRef.current = chatAbort;

    // Incremental sentence-by-sentence speech queue for voice turns so PLUTO starts speaking immediately while streaming
    const streamSpeakEnabled = Boolean(settings.autoSpeak && fromVoice);
    let speechCancelled = false;
    let streamComplete = false;
    let spokenCursor = 0;
    let playbackStarted = false;
    const speechQueue: string[] = [];
    let workerRunning = false;
    let workerDoneResolve: (() => void) | null = null;
    const workerDonePromise = new Promise<void>((res) => {
      workerDoneResolve = res;
    });

    let sharedCtx: AudioContext | null = null;
    let sharedNextTime = 0;
    let sharedLastSource: AudioBufferSourceNode | null = null;
    let sharedPulseTimer: ReturnType<typeof setInterval> | null = null;
    const activeTtsAbort = new AbortController();

    const cleanupSpeechSession = () => {
      lastAudioStoppedAtRef.current = Date.now();
      speechCancelled = true;
      speechQueue.length = 0;
      activeTtsAbort.abort();
      if (sharedPulseTimer) {
        clearInterval(sharedPulseTimer);
        sharedPulseTimer = null;
      }
      stopScheduledPlaySources();
      sharedCtx = null;
      workerDoneResolve?.();
    };

    if (streamSpeakEnabled) {
      stopAudioPlayback();
      cancelStreamSpeechRef.current = cleanupSpeechSession;
    }

    let usedCloudInSession = false;

    const speakChunkViaCloudPcm = async (chunkText: string): Promise<{ scheduled: boolean; complete: boolean }> => {
      if (speechCancelled) return { scheduled: false, complete: false };
      const quotaPrefs = loadQuotaPrefs();
      const pressureRatio = getQuotaPressureRatio();
      if (
        quotaPrefs.voiceQuotaMode === 'device_only' ||
        (quotaPrefs.voiceQuotaMode === 'smart' &&
          ((chunkText.length <= 36 && !usedCloudInSession) || pressureRatio >= 0.85))
      ) {
        recordQuotaUsage({ ttsCallsSaved: 1 });
        return { scheduled: false, complete: false };
      }
      if (Date.now() < ttsCooldownUntilRef.current) return { scheduled: false, complete: false };

      const chunkEmotion = plutoEmotionRef.current;
      const cacheKey = `${settings.voiceName}|${chunkEmotion}|${chunkText}`;
      const cachedPcmChunks = ttsPcmCacheRef.current.get(cacheKey);
      const voiceRate = Math.min(1.5, Math.max(0.75, settings.voiceRate || 1.05));

      const ensureSharedAudioCtx = async () => {
        if (!sharedCtx || sharedCtx.state === 'closed') {
          sharedCtx = await getOrCreatePlayAudioCtx();
          if ((sharedCtx.state as AudioContextState) !== 'running') {
            sharedCtx = null;
            throw new Error('AudioContext suspended');
          }
          sharedNextTime = sharedCtx.currentTime + 0.015;
          sharedPulseTimer = setInterval(() => {
            setAudioLevel(0.32 + Math.random() * 0.55);
          }, 90);
        }
      };

      let carryByte: number | null = null;
      let scheduledAny = false;
      const schedulePcm = (pcmB64: string) => {
        if (!sharedCtx || speechCancelled) return;
        const bin = atob(pcmB64);
        const rawLen: number = bin.length + (carryByte !== null ? 1 : 0);
        const bytes: Uint8Array = new Uint8Array(rawLen);
        let offset = 0;
        if (carryByte !== null) {
          bytes[0] = carryByte;
          offset = 1;
          carryByte = null;
        }
        for (let i = 0; i < bin.length; i++) {
          bytes[offset + i] = bin.charCodeAt(i);
        }
        const usableLen = bytes.length - (bytes.length % 2);
        if (bytes.length % 2 === 1) carryByte = bytes[bytes.length - 1];
        if (usableLen > 0) {
          const sampleCount = usableLen / 2;
          const float32 = new Float32Array(sampleCount);
          const view = new DataView(bytes.buffer, bytes.byteOffset, usableLen);
          for (let i = 0; i < sampleCount; i++) {
            float32[i] = view.getInt16(i * 2, true) / 32768;
          }
          const audioBuffer = sharedCtx.createBuffer(1, sampleCount, 24000);
          audioBuffer.copyToChannel(float32, 0);
          const source = sharedCtx.createBufferSource();
          source.buffer = audioBuffer;
          source.playbackRate.value = voiceRate;
          source.connect(sharedCtx.destination);
          const startAt = Math.max(sharedCtx.currentTime + 0.015, sharedNextTime);
          trackPlaySource(source);
          source.start(startAt);
          sharedNextTime = startAt + audioBuffer.duration / voiceRate;
          sharedLastSource = source;
          scheduledAny = true;
        }
      };

      const chunkAbort = new AbortController();
      const onSessionAbort = () => chunkAbort.abort();
      activeTtsAbort.signal.addEventListener('abort', onSessionAbort, { once: true });
      let chunkTimer: ReturnType<typeof setTimeout> | null = null;
      const resetChunkTimer = (ms: number) => {
        if (chunkTimer) clearTimeout(chunkTimer);
        chunkTimer = setTimeout(() => chunkAbort.abort(), ms);
      };
      resetChunkTimer(20000);

      try {
        if (cachedPcmChunks) {
          if (chunkTimer) clearTimeout(chunkTimer);
          await ensureSharedAudioCtx();
          recordQuotaUsage({ ttsCallsSaved: 1, cacheHits: 1 });
          for (const pcmB64 of cachedPcmChunks) {
            if (speechCancelled) break;
            schedulePcm(pcmB64);
          }
          if (scheduledAny) usedCloudInSession = true;
          return { scheduled: scheduledAny, complete: scheduledAny };
        }

        const resp = await fetch('/api/pluto/tts-stream', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            text: chunkText,
            voiceName: settings.voiceName,
            voiceStyle: settings.voiceStyle,
            voiceRate,
            emotion: chunkEmotion,
          }),
          signal: chunkAbort.signal,
        });
        if (resp.status === 429) {
          ttsCooldownUntilRef.current = Date.now() + 60_000;
          return { scheduled: false, complete: false };
        }
        if (!resp.ok || !resp.body) return { scheduled: false, complete: false };
        recordQuotaUsage({ ttsCalls: 1 });

        await ensureSharedAudioCtx();
        const reader = resp.body.getReader();
        const decoder = new TextDecoder();
        let sseBuffer = '';
        let receivedCompleteDone = false;
        let receivedIncomplete = false;
        const collectedChunks: string[] = [];

        const handleChunkSse = (events: string[]): boolean => {
          for (const ev of events) {
            const line = ev.split('\n').find((l) => l.startsWith('data:'));
            if (!line) continue;
            const payloadStr = line.slice(5).trim();
            if (!payloadStr) continue;
            const parsed = JSON.parse(payloadStr) as {
              pcm?: string;
              done?: boolean;
              incomplete?: boolean;
              fallback?: string;
              error?: string;
            };
            if (parsed.fallback === 'browser') {
              ttsCooldownUntilRef.current = Date.now() + 60_000;
              return false;
            }
            if (parsed.incomplete) {
              receivedIncomplete = true;
              return false;
            }
            if (parsed.error) {
              if (parsed.error.includes('429') || parsed.error.toLowerCase().includes('quota')) {
                ttsCooldownUntilRef.current = Date.now() + 60_000;
              }
              return false;
            }
            if (parsed.done) {
              receivedCompleteDone = true;
            }
            if (parsed.pcm && sharedCtx && !speechCancelled) {
              // Re-arm idle stall timer on every chunk so long sentences never hang or abort prematurely
              resetChunkTimer(15000);
              collectedChunks.push(parsed.pcm);
              schedulePcm(parsed.pcm);
              usedCloudInSession = true;
            }
          }
          return true;
        };

        while (true) {
          const { done, value } = await reader.read();
          if (speechCancelled) break;
          if (done) {
            sseBuffer += decoder.decode();
            if (sseBuffer.trim()) {
              handleChunkSse(sseBuffer.split('\n\n'));
              sseBuffer = '';
            }
            break;
          }
          sseBuffer += decoder.decode(value, { stream: true });
          const events = sseBuffer.split('\n\n');
          sseBuffer = events.pop() || '';
          if (!handleChunkSse(events)) {
            return { scheduled: scheduledAny, complete: false };
          }
        }

        if (receivedCompleteDone && !receivedIncomplete && collectedChunks.length > 0 && !speechCancelled) {
          if (ttsPcmCacheRef.current.size >= 25) {
            const oldestKey = ttsPcmCacheRef.current.keys().next().value;
            if (oldestKey) ttsPcmCacheRef.current.delete(oldestKey);
          }
          ttsPcmCacheRef.current.set(cacheKey, collectedChunks);
        }
        return { scheduled: scheduledAny, complete: receivedCompleteDone && !receivedIncomplete };
      } catch {
        return { scheduled: scheduledAny, complete: false };
      } finally {
        if (chunkTimer) clearTimeout(chunkTimer);
        activeTtsAbort.signal.removeEventListener('abort', onSessionAbort);
      }
    };

    // Prefetched cloud TTS chunk pipeline for gapless, continuous speech with zero pauses between sentences
    const prefetchedPcmMap = new Map<string, Promise<string[] | null>>();
    const fetchCloudPcmChunks = (chunkText: string): Promise<string[] | null> => {
      const existing = prefetchedPcmMap.get(chunkText);
      if (existing) return existing;

      const promise = (async (): Promise<string[] | null> => {
        if (speechCancelled) return null;
        const quotaPrefs = loadQuotaPrefs();
        const pressureRatio = getQuotaPressureRatio();
        if (
          quotaPrefs.voiceQuotaMode === 'device_only' ||
          (quotaPrefs.voiceQuotaMode === 'smart' &&
            ((chunkText.length <= 36 && !usedCloudInSession) || pressureRatio >= 0.85))
        ) {
          recordQuotaUsage({ ttsCallsSaved: 1 });
          return null;
        }
        if (Date.now() < ttsCooldownUntilRef.current) return null;
        const prefetchEmotion = plutoEmotionRef.current;
        const cacheKey = `${settings.voiceName}|${prefetchEmotion}|${chunkText}`;
        const cached = ttsPcmCacheRef.current.get(cacheKey);
        if (cached) {
          recordQuotaUsage({ ttsCallsSaved: 1, cacheHits: 1 });
          return cached;
        }
        const voiceRate = Math.min(1.5, Math.max(0.75, settings.voiceRate || 1.05));
        const chunkAbort = new AbortController();
        const onSessionAbort = () => chunkAbort.abort();
        activeTtsAbort.signal.addEventListener('abort', onSessionAbort, { once: true });
        let chunkTimer: ReturnType<typeof setTimeout> | null = null;
        const resetChunkTimer = (ms: number) => {
          if (chunkTimer) clearTimeout(chunkTimer);
          chunkTimer = setTimeout(() => chunkAbort.abort(), ms);
        };
        resetChunkTimer(20000);
        try {
          const resp = await fetch('/api/pluto/tts-stream', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              text: chunkText,
              voiceName: settings.voiceName,
              voiceStyle: settings.voiceStyle,
              voiceRate,
              emotion: prefetchEmotion,
            }),
            signal: chunkAbort.signal,
          });
          if (resp.status === 429) {
            ttsCooldownUntilRef.current = Date.now() + 60_000;
            return null;
          }
          if (!resp.ok || !resp.body) return null;
          recordQuotaUsage({ ttsCalls: 1 });
          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          let sseBuffer = '';
          let receivedCompleteDone = false;
          let receivedIncomplete = false;
          const collected: string[] = [];

          const handlePrefetchSse = (events: string[]): boolean => {
            for (const ev of events) {
              const line = ev.split('\n').find((l) => l.startsWith('data:'));
              if (!line) continue;
              const payloadStr = line.slice(5).trim();
              if (!payloadStr) continue;
              const parsed = JSON.parse(payloadStr) as {
                pcm?: string;
                done?: boolean;
                incomplete?: boolean;
                fallback?: string;
                error?: string;
              };
              if (parsed.fallback === 'browser') {
                ttsCooldownUntilRef.current = Date.now() + 60_000;
                return false;
              }
              if (parsed.incomplete) {
                receivedIncomplete = true;
                return false;
              }
              if (parsed.error) {
                if (parsed.error.includes('429') || parsed.error.toLowerCase().includes('quota')) {
                  ttsCooldownUntilRef.current = Date.now() + 60_000;
                }
                return false;
              }
              if (parsed.done) {
                receivedCompleteDone = true;
              }
              if (parsed.pcm) {
                resetChunkTimer(15000);
                collected.push(parsed.pcm);
              }
            }
            return true;
          };

          while (true) {
            const { done, value } = await reader.read();
            if (speechCancelled) break;
            if (done) {
              sseBuffer += decoder.decode();
              if (sseBuffer.trim()) {
                handlePrefetchSse(sseBuffer.split('\n\n'));
                sseBuffer = '';
              }
              break;
            }
            sseBuffer += decoder.decode(value, { stream: true });
            const events = sseBuffer.split('\n\n');
            sseBuffer = events.pop() || '';
            if (!handlePrefetchSse(events)) {
              return null;
            }
          }
          if (receivedCompleteDone && !receivedIncomplete && collected.length > 0 && !speechCancelled) {
            if (ttsPcmCacheRef.current.size >= 25) {
              const oldestKey = ttsPcmCacheRef.current.keys().next().value;
              if (oldestKey) ttsPcmCacheRef.current.delete(oldestKey);
            }
            ttsPcmCacheRef.current.set(cacheKey, collected);
            return collected;
          }
          return null;
        } catch {
          return null;
        } finally {
          if (chunkTimer) clearTimeout(chunkTimer);
          activeTtsAbort.signal.removeEventListener('abort', onSessionAbort);
        }
      })();
      prefetchedPcmMap.set(chunkText, promise);
      return promise;
    };

    const runQueueWorker = async () => {
      if (workerRunning) return;
      workerRunning = true;
      try {
        while (!speechCancelled && (speechQueue.length > 0 || !streamComplete)) {
          if (speechQueue.length === 0) {
            await new Promise((r) => setTimeout(r, 25));
            continue;
          }
          const nextChunk = speechQueue.shift()!;
          if (!nextChunk || speechCancelled) continue;
          setCoreState('speaking');
          bargeInTextRef.current = `${bargeInTextRef.current} ${nextChunk}`.trim();
          if (liveDialogueRef.current && !bargeInActiveRef.current) {
            startBargeInListener(bargeInTextRef.current);
          }

          // Prefetch the chunk AFTER next in parallel so playback never pauses between sentences
          if (speechQueue.length > 0) {
            void fetchCloudPcmChunks(speechQueue[0]);
          }

          let usedCloud = false;
          const prefetched = prefetchedPcmMap.get(nextChunk);
          if (prefetched) {
            const pcmList = await prefetched;
            prefetchedPcmMap.delete(nextChunk);
            if (pcmList && pcmList.length > 0 && !speechCancelled) {
              try {
                const voiceRate = Math.min(1.5, Math.max(0.75, settings.voiceRate || 1.05));
                if (!sharedCtx || sharedCtx.state === 'closed') {
                  sharedCtx = await getOrCreatePlayAudioCtx();
                  if ((sharedCtx.state as AudioContextState) !== 'running') {
                    sharedCtx = null;
                    throw new Error('AudioContext suspended');
                  }
                  sharedNextTime = sharedCtx.currentTime + 0.015;
                  sharedPulseTimer = setInterval(() => {
                    setAudioLevel(0.32 + Math.random() * 0.55);
                  }, 90);
                }
                let carry: number | null = null;
                for (const pcmB64 of pcmList) {
                  if (speechCancelled || !sharedCtx) break;
                  const bin = atob(pcmB64);
                  const rawLen: number = bin.length + (carry !== null ? 1 : 0);
                  const bytes: Uint8Array = new Uint8Array(rawLen);
                  let off = 0;
                  if (carry !== null) {
                    bytes[0] = carry;
                    off = 1;
                    carry = null;
                  }
                  for (let i = 0; i < bin.length; i++) bytes[off + i] = bin.charCodeAt(i);
                  const usableLen = bytes.length - (bytes.length % 2);
                  if (bytes.length % 2 === 1) carry = bytes[bytes.length - 1];
                  if (usableLen > 0) {
                    const count = usableLen / 2;
                    const f32 = new Float32Array(count);
                    const dv = new DataView(bytes.buffer, bytes.byteOffset, usableLen);
                    for (let i = 0; i < count; i++) f32[i] = dv.getInt16(i * 2, true) / 32768;
                    const buf = sharedCtx.createBuffer(1, count, 24000);
                    buf.copyToChannel(f32, 0);
                    const src = sharedCtx.createBufferSource();
                    src.buffer = buf;
                    src.playbackRate.value = voiceRate;
                    src.connect(sharedCtx.destination);
                    const startAt = Math.max(sharedCtx.currentTime + 0.01, sharedNextTime);
                    trackPlaySource(src);
                    src.start(startAt);
                    sharedNextTime = startAt + buf.duration / voiceRate;
                    sharedLastSource = src;
                    usedCloud = true;
                    usedCloudInSession = true;
                  }
                }
              } catch {
                usedCloud = false;
              }
            }
          } else {
            const cloudRes = await speakChunkViaCloudPcm(nextChunk);
            usedCloud = cloudRes.scheduled;
          }

          if (!usedCloud && !speechCancelled) {
            if (sharedCtx && sharedCtx.currentTime < sharedNextTime - 0.015) {
              const waitMs = Math.max(0, (sharedNextTime - sharedCtx.currentTime) * 1000);
              await new Promise((r) => setTimeout(r, waitMs));
            }
            if (!speechCancelled) {
              await new Promise<void>((res) => {
                if (!speakWithBrowserFallback(nextChunk, res)) res();
              });
            }
          }
        }

        // Wait cleanly for ALL scheduled PCM audio + hardware output latency to drain so final syllables NEVER clip
        if (!speechCancelled && sharedCtx && sharedLastSource && sharedCtx.currentTime < sharedNextTime + 0.06) {
          const hwLatencyMs = Math.min(
            500,
            Math.max(
              0,
              (((sharedCtx as AudioContext & { outputLatency?: number }).outputLatency || 0) +
                (sharedCtx.baseLatency || 0)) *
                1000
            )
          );
          const drainMarginMs = Math.max(220, Math.round(hwLatencyMs + 180));
          await new Promise<void>((res) => {
            if (!sharedLastSource || !sharedCtx || sharedCtx.currentTime >= sharedNextTime + 0.06) {
              setTimeout(res, drainMarginMs);
              return;
            }
            const timer = setTimeout(
              res,
              Math.max(drainMarginMs, (sharedNextTime - sharedCtx.currentTime) * 1000 + drainMarginMs + 120)
            );
            sharedLastSource.onended = () => {
              clearTimeout(timer);
              setTimeout(res, drainMarginMs);
            };
          });
        }
      } finally {
        stopBargeInListener();
        if (sharedPulseTimer) {
          clearInterval(sharedPulseTimer);
          sharedPulseTimer = null;
        }
        sharedCtx = null;
        workerRunning = false;
        workerDoneResolve?.();
      }
    };

    const enqueueSpeechChunk = (rawChunk: string) => {
      if (!streamSpeakEnabled || speechCancelled) return;
      const clean = formatTextForSpeech(rawChunk);
      if (!clean) return;
      // 380-char cohesive chunks return fast from cloud TTS & prefetch seamlessly with zero cut-offs
      const batches = splitSpeechBatches(clean, 380);
      if (batches.length === 0) return;
      const wasPlaying = playbackStarted;
      playbackStarted = true;
      speechQueue.push(...batches);
      // Kick off prefetch immediately for queued chunks so they are ready before playback reaches them
      if (wasPlaying && batches[0]) {
        void fetchCloudPcmChunks(batches[0]);
      }
      setCoreState('speaking');
      void runQueueWorker();
    };

    const findSafeSentenceEnd = (text: string, minLen = 8): number => {
      const abbrevRe = /(?:^|\s)(?:mr|mrs|ms|dr|prof|sr|jr|st|vs|e\.g|i\.e|etc|rs|no|a\.m|p\.m|\d+)\.$/i;
      const re = /[.!?।](?:\s+|$)/g;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text)) !== null) {
        const endIdx = m.index + m[0].length;
        const candidate = text.slice(0, m.index + 1);
        if (candidate.trim().length < minLen) continue;
        // Skip abbreviations, decimals (7.30), and numbered list markers (1.)
        if (abbrevRe.test(candidate.trim())) continue;
        if (m[0].startsWith('.') && /\d$/.test(text.slice(Math.max(0, m.index - 1), m.index))) continue;
        return endIdx;
      }
      return -1;
    };

    const flushCompletedSentences = (partial: string) => {
      if (!streamSpeakEnabled || speechCancelled) return;
      // Hold inside unclosed fenced code block
      if (partial.split('```').length % 2 === 0) return;

      const unspoken = partial.slice(spokenCursor);
      if (!unspoken) return;

      if (!playbackStarted) {
        // Speak the opening complete sentence immediately (abbreviation-safe)
        const endIdx = findSafeSentenceEnd(unspoken, 10);
        if (endIdx > 0) {
          const sent = unspoken.slice(0, endIdx).trim();
          if (sent) {
            spokenCursor += endIdx;
            enqueueSpeechChunk(sent);
          }
          return;
        }
        // Only split early clause if opening sentence is very long
        if (unspoken.length >= 135) {
          const clauseMatch = unspoken.match(/^([\s\S]{55,}?[,;:])\s+/);
          if (clauseMatch) {
            spokenCursor += clauseMatch[0].length;
            enqueueSpeechChunk(clauseMatch[1]);
          }
        }
        return;
      }

      // After playback starts, batch remaining sentences generously (up to ~480 chars)
      // and prefetch them while chunk 1 is playing for truly continuous, pause-free speech
      if (unspoken.length >= 480) {
        const endIdx = findSafeSentenceEnd(unspoken, 260);
        if (endIdx > 0) {
          const batch = unspoken.slice(0, endIdx).trim();
          if (batch) {
            spokenCursor += endIdx;
            enqueueSpeechChunk(batch);
          }
        }
      }
    };

    let latestStreamed = '';

    try {
      const resolvedSpeaker =
        speakerOverride !== undefined ? speakerOverride : activeSpeakerRef.current;
      const initialTypedMood = text.trim()
        ? mapUserEmotionToPlutoMood(detectUserEmotion(text))
        : 'neutral';
      applyPlutoEmotion(initialTypedMood);
      const result = await onSendMessage(text, {
        ...imagePayload,
        ...(audioBase64 ? { audioBase64, audioMimeType } : {}),
        fromVoice,
        speakerProfile: resolvedSpeaker,
        signal: chatAbort.signal,
        onEmotion: (mood) => {
          applyPlutoEmotion(mood);
        },
        onTranscript: (heard) => {
          setLiveTranscript(heard);
          tryEnrollPendingVoiceFromText(heard, lastAudioFingerprintRef.current);
          if (plutoEmotionRef.current === 'neutral') {
            const heardMood = mapUserEmotionToPlutoMood(detectUserEmotion(heard));
            if (heardMood !== 'neutral') applyPlutoEmotion(heardMood);
          }
        },
        onToken: (partial) => {
          latestStreamed = partial;
          setStreamingReply(partial);
          flushCompletedSentences(partial);
        },
      });
      if (result.emotion) {
        applyPlutoEmotion(result.emotion);
      }
      chatAbortRef.current = null;
      isSubmittingRef.current = false;
      setStreamingReply(null);
      setLiveTranscript('');
      if (
        activeSpeakerRef.current?.justLearned ||
        activeSpeakerRef.current?.enrollmentStage === 'consent_saved' ||
        activeSpeakerRef.current?.enrollmentStage === 'consent_declined'
      ) {
        const settled: ActiveSpeakerInfo = {
          ...activeSpeakerRef.current,
          justLearned: false,
          enrollmentStage: undefined,
          interruptedContext: undefined,
        };
        activeSpeakerRef.current = settled;
        onSelectActiveSpeaker?.(settled);
      }

      const awaitingAction = result.actions?.find((a) => a.status === 'awaiting_approval');
      const hasPendingApprovalAction = Boolean(awaitingAction);
      if (hasPendingApprovalAction) {
        suppressApprovalWatcherUntilRef.current = Date.now() + 3000;
        for (const t of tasks) {
          if (t.status === 'awaiting_approval') {
            announcedApprovalIdsRef.current.add(t.id);
          }
        }
      }

      // Surface an unmistakable 1-tap action banner whenever PLUTO prepares a mobile/web launch command
      const hasDispatchAction = Boolean(
        result.actions?.some((a) => a.tool === 'dispatch_computer_command')
      );
      const actionLinkMap = new Map<string, { title: string; uri: string }>();
      for (const src of result.sources || []) {
        if (!src?.uri) continue;
        const isNativeOrAppLink = /^(tel:|sms:|mailto:|shortcuts:|https:\/\/wa\.me\/|https:\/\/(?:www\.)?google\.com\/maps|https:\/\/maps\.google\.com)/i.test(
          src.uri
        );
        if (isNativeOrAppLink || (hasDispatchAction && /^https?:\/\//i.test(src.uri))) {
          actionLinkMap.set(src.uri, { title: src.title || 'Open Link', uri: src.uri });
        }
      }
      for (const act of result.actions || []) {
        if (act.tool === 'dispatch_computer_command' && act.summary) {
          const fallbackLink = extractBrowserLaunchLink('', act.summary);
          if (fallbackLink && !actionLinkMap.has(fallbackLink.uri)) {
            actionLinkMap.set(fallbackLink.uri, fallbackLink);
          }
        }
      }
      if (actionLinkMap.size > 0) {
        const dispatchSummary =
          result.actions?.find((a) => a.tool === 'dispatch_computer_command')?.summary ||
          Array.from(actionLinkMap.values())[0].title;
        setPendingQuickAction({
          id: Date.now(),
          summary: dispatchSummary,
          links: Array.from(actionLinkMap.values()).slice(0, 3),
        });
      }

      const curStage = activeSpeakerRef.current?.enrollmentStage;
      const isVoiceHandoffStage =
        curStage === 'ask_other_person' ||
        curStage === 'ask_other_person_name' ||
        curStage === 'invite_guest_speak' ||
        curStage === 'ask_consent' ||
        curStage === 'ask_name' ||
        curStage === 'confirm_identity';

      const continueDialogue =
        (fromVoice && liveDialogueRef.current && !userStoppedCaptureRef.current) ||
        (hasPendingApprovalAction && !userStoppedCaptureRef.current) ||
        (isVoiceHandoffStage && liveDialogueRef.current && !userStoppedCaptureRef.current);

      const replyMentionsApproval =
        Boolean(result.reply) &&
        /\b(approv|confirm|permission|allow|manzoor|deny|cancel)\b/i.test(result.reply);

      const approvalSuffix =
        hasPendingApprovalAction && !replyMentionsApproval
          ? settings.languageMode === 'hindi'
            ? ` Iske liye aapki manzoori zaroori hai: ${awaitingAction?.summary || 'command'}. Approve ya deny boliye.`
            : ` Your approval is needed for ${awaitingAction?.summary || 'this command'}. Say approve or deny.`
          : '';

      if (result.stopRequested) {
        cleanupSpeechSession();
        if (cancelStreamSpeechRef.current === cleanupSpeechSession) {
          cancelStreamSpeechRef.current = null;
        }
        userStoppedCaptureRef.current = true;
        silentRetryCountRef.current = 0;
        setSpokenStatus('Stopped. Ready whenever you are.');
        setCoreState('idle');
        return;
      }

      if (result.silent || (!result.reply && streamSpeakEnabled)) {
        cleanupSpeechSession();
        if (cancelStreamSpeechRef.current === cleanupSpeechSession) {
          cancelStreamSpeechRef.current = null;
        }
        silentRetryCountRef.current = 0;
        recordDiagnostic({
          category: 'voice',
          severity: 'warning',
          code: 'TurnReturnedSilent',
          message: `Server returned silent turn (fromVoice=${fromVoice}, hasAudio=${Boolean(audioBase64)}, replyLen=${result.reply?.length || 0}).`,
          source: 'CommandCenter.tsx:submitCommandWithStreamingSpeech',
        });
        setSpokenStatus(
          fromVoice && messages.length > 0
            ? "Didn't catch that clearly — tap Talk to PLUTO or speak again."
            : settings.wakeWordEnabled
            ? 'Ready — say "Hey PLUTO" or tap Talk to PLUTO anytime.'
            : 'Listening paused — tap Talk to PLUTO when ready.'
        );
        setCoreState('idle');
      } else if (streamSpeakEnabled && result.reply) {
        silentRetryCountRef.current = 0;
        const streamedText = latestStreamed;
        const finalText = result.reply;
        let unspokenRaw = '';
        if (!playbackStarted) {
          unspokenRaw = finalText.trim();
        } else if (finalText.trimStart().startsWith(streamedText.trimStart())) {
          unspokenRaw = finalText.trimStart().slice(Math.min(spokenCursor, finalText.trimStart().length)).trim();
        } else {
          // If server sanitized/normalized text slightly, compare normalized sentences so the final sentence is NEVER dropped
          const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
          const spokenNorm = norm(bargeInTextRef.current);
          const finalSents = finalText
            .trim()
            .split(/(?<=[.!?।])\s+/)
            .map((s) => s.trim())
            .filter(Boolean);
          const missingTail: string[] = [];
          for (let i = finalSents.length - 1; i >= 0; i--) {
            const sn = norm(finalSents[i]);
            if (!sn) continue;
            if (!spokenNorm.includes(sn.slice(0, Math.min(28, sn.length)))) {
              missingTail.unshift(finalSents[i]);
            } else {
              break;
            }
          }
          unspokenRaw =
            missingTail.length > 0
              ? missingTail.join(' ')
              : streamedText && spokenCursor < streamedText.length
              ? streamedText.slice(spokenCursor).trim()
              : '';
        }
        const tail = `${unspokenRaw}${approvalSuffix}`.trim();
        if (tail) {
          enqueueSpeechChunk(tail);
        }
        streamComplete = true;
        if (playbackStarted) {
          await workerDonePromise;
          if (cancelStreamSpeechRef.current === cleanupSpeechSession) {
            cancelStreamSpeechRef.current = null;
          }
          if (!speechCancelled) {
            setAudioLevel(0.1);
            if (continueDialogue) {
              const mobile = isMobileBrowser();
              if (!mobile) playTurnHandoffChime();
              setSpokenStatus('Done — your turn, speak now.');
              setTimeout(() => {
                if (
                  (liveDialogueRef.current || hasPendingApprovalAction) &&
                  !isSubmittingRef.current &&
                  !userStoppedCaptureRef.current
                ) {
                  void startVoiceCaptureRef.current();
                }
              }, mobile ? 580 : 220);
            } else {
              setSpokenStatus('Done speaking.');
              setCoreState('idle');
            }
          }
        } else {
          if (cancelStreamSpeechRef.current === cleanupSpeechSession) {
            cancelStreamSpeechRef.current = null;
          }
          if (continueDialogue) {
            const mobile = isMobileBrowser();
            if (!mobile) playTurnHandoffChime();
            setSpokenStatus('Done — your turn, speak now.');
            setTimeout(() => {
              if (
                (liveDialogueRef.current || hasPendingApprovalAction) &&
                !isSubmittingRef.current &&
                !userStoppedCaptureRef.current
              ) {
                void startVoiceCaptureRef.current();
              }
            }, mobile ? 580 : 220);
          } else {
            setCoreState('idle');
          }
        }
      } else if ((settings.autoSpeak || hasPendingApprovalAction) && result.reply) {
        silentRetryCountRef.current = 0;
        const speechBody = hasPendingApprovalAction
          ? replyMentionsApproval
            ? result.reply
            : `${result.reply}${approvalSuffix}`
          : result.reply;
        await speakText(speechBody, {
          autoListenAfter: continueDialogue,
          allowBrowserFallback: true,
        });
      } else {
        silentRetryCountRef.current = 0;
        if (continueDialogue) {
          setTimeout(() => {
            if (
              (liveDialogueRef.current || hasPendingApprovalAction) &&
              !isSubmittingRef.current &&
              !userStoppedCaptureRef.current
            ) {
              void startVoiceCaptureRef.current();
            }
          }, isMobileBrowser() ? 580 : 140);
        } else {
          setCoreState('idle');
        }
      }
    } catch (err) {
      cleanupSpeechSession();
      if (cancelStreamSpeechRef.current === cleanupSpeechSession) {
        cancelStreamSpeechRef.current = null;
      }
      chatAbortRef.current = null;
      isSubmittingRef.current = false;
      setStreamingReply(null);
      setLiveTranscript('');
      const isCancelled = chatAbort.signal.aborted;
      if (!isCancelled) {
        const msg = err instanceof Error ? err.message : 'Unable to reach PLUTO.';
        recordDiagnostic({
          category: 'api',
          severity: /api.?key|401|403|500/i.test(msg) ? 'critical' : 'warning',
          message: msg,
          source: 'CommandCenter.tsx:submitCommandWithStreamingSpeech',
        });
        setError(msg);
      }
      setCoreState('idle');
    }
  };

  const cancelAndStopVoiceImmediately = (statusMsg = 'Stopped. Ready whenever you are.') => {
    userStoppedCaptureRef.current = true;
    silentRetryCountRef.current = 0;
    pendingSeedTranscriptRef.current = '';
    stopBargeInListener();
    chatAbortRef.current?.abort();
    chatAbortRef.current = null;
    isSubmittingRef.current = false;
    cancelStreamSpeechRef.current?.();
    cancelStreamSpeechRef.current = null;
    stopAudioPlayback();
    if (isCapturingRef.current) {
      stopVoiceCapture(true, false);
    }
    releaseWarmMicStream();
    if (liveWsRef.current || liveMicStreamRef.current) {
      stopLiveStreamVoice(true);
    }
    setStreamingReply(null);
    setLiveTranscript('');
    setInput('');
    setCoreState('idle');
    setSpokenStatus(statusMsg);
  };

  const handleSubmitText = async (
    textToSend: string,
    fromVoice = false,
    speakerOverride?: ActiveSpeakerInfo | null
  ) => {
    const rawTrimmed = textToSend.trim();
    const trimmed =
      rawTrimmed ||
      (attachedImage
        ? attachedImage.name === 'Screen Snapshot'
          ? 'Please inspect this screen snapshot and summarize what you see.'
          : 'Please look at this image and help me with it.'
        : '');
    if (!trimmed) return;

    const explicitConversationalStop =
      isStopVoiceIntent(trimmed) &&
      (pendingApprovals.length === 0 ||
        /\b(?:talking|speaking|listening|pluto|jarvis|chup|ruko|band\s+karo|quiet|shut\s*up)\b/i.test(
          trimmed
        ));
    if (explicitConversationalStop) {
      cancelAndStopVoiceImmediately('Stopped. Ready whenever you are.');
      return;
    }

    if (isSubmittingRef.current) {
      // Allow explicit text commands, or fresh voice turns > 1.2s after prior start, to interrupt cleanly
      if (fromVoice && Date.now() - submitStartedAtRef.current < 1200) return;
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
      cancelStreamSpeechRef.current?.();
      cancelStreamSpeechRef.current = null;
      isSubmittingRef.current = false;
    }

    // If the user just called PLUTO's name and stopped, respond immediately like a human and listen for their command
    if (isWakeOnlyUtterance(trimmed)) {
      setInput('');
      await acknowledgeWakeAndListen(isHindiOrHinglishText(trimmed));
      return;
    }

    // If the user asks PLUTO what went wrong or where the fix is needed, diagnose directly using local logs + AI
    if (isDiagnosticQuestion(trimmed)) {
      setInput('');
      setCoreState('thinking');
      setSpokenStatus('Checking diagnostics…');
      try {
        const diag = await requestSmartDiagnosis(trimmed);
        const topFix = diag.whereToFix[0];
        const spokenSummary = topFix
          ? `${diag.summary} Fix is likely needed in ${topFix.file}${topFix.area ? ` (${topFix.area})` : ''}. ${topFix.suggestedCheck}`
          : `${diag.summary} ${diag.rootCause}`;
        setSpokenStatus(spokenSummary);
        setCoreState('idle');
        await speakTextRef.current?.(spokenSummary, { autoListenAfter: fromVoice && liveDialogueRef.current });
      } catch {
        setSpokenStatus('Check Settings → Self-Diagnostics for full details.');
        setCoreState('idle');
      }
      return;
    }

    if (fromVoice) {
      setShowChatInterface(false);
    } else if (liveStreamStatus === 'off') {
      setShowChatInterface(true);
    }

    const introOverride = tryEnrollPendingVoiceFromText(trimmed);
    const pendingVoiceSpeaker =
      introOverride !== null
        ? introOverride
        : speakerOverride !== undefined
        ? speakerOverride
        : undefined;

    await submitCommandWithStreamingSpeech({
      text: trimmed,
      fromVoice,
      speakerOverride: pendingVoiceSpeaker,
    });
  };

  const handleSubmitAudio = async (
    audioBase64: string,
    audioMimeType: string,
    speakerOverride?: ActiveSpeakerInfo | null
  ) => {
    if (!audioBase64) return;
    if (isSubmittingRef.current) {
      if (Date.now() - submitStartedAtRef.current < 1200) return;
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
      cancelStreamSpeechRef.current?.();
      cancelStreamSpeechRef.current = null;
      isSubmittingRef.current = false;
    }
    setShowChatInterface(false);
    await submitCommandWithStreamingSpeech({
      text: '',
      audioBase64,
      audioMimeType,
      fromVoice: true,
      speakerOverride,
    });
  };

  const cleanupMicStream = (releaseWarm = false) => {
    cancelAnimationFrame(rafRef.current);
    if (maxCaptureTimerRef.current) {
      clearTimeout(maxCaptureTimerRef.current);
      maxCaptureTimerRef.current = null;
    }
    if (idleCaptureTimerRef.current) {
      clearTimeout(idleCaptureTimerRef.current);
      idleCaptureTimerRef.current = null;
    }
    isCapturingRef.current = false;
    captureStartedAtRef.current = 0;
    mediaRecorderRef.current = null;
    if (activeSpeechRecRef.current) {
      try {
        (activeSpeechRecRef.current as { abort?: () => void }).abort?.();
        activeSpeechRecRef.current.stop();
      } catch {
        // ignore
      }
      activeSpeechRecRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      if (warmMicStreamRef.current === streamRef.current) {
        warmMicStreamRef.current = null;
      }
      streamRef.current = null;
    }
    if (releaseWarm && warmMicStreamRef.current) {
      warmMicStreamRef.current.getTracks().forEach((t) => t.stop());
      warmMicStreamRef.current = null;
    }
    // Disconnect VAD graph nodes to release mic cleanly while keeping the unlocked AudioContext alive for Turn 2+
    disconnectVadNodes();
    setAudioLevel(0.1);
  };

  const stopVoiceCapture = (manual = false, submitIfSpoken = true) => {
    if (manual) {
      userStoppedCaptureRef.current = true;
      cancelVoiceDiscardRef.current = !submitIfSpoken;
      releaseWarmMicStream();
    } else {
      cancelVoiceDiscardRef.current = false;
    }
    const rec = mediaRecorderRef.current;
    if (rec && rec.state === 'recording') {
      try {
        // Avoid requestData() immediately before stop() on mobile — it can corrupt MP4/WebM tails or stall onstop
        if (!isMobileBrowser() && typeof rec.requestData === 'function') {
          try {
            rec.requestData();
          } catch {
            // ignore
          }
        }
        rec.stop();
      } catch {
        cleanupMicStream(manual);
        if (submitIfSpoken || !manual) {
          setCoreState('idle');
        }
      }
    } else {
      cleanupMicStream(manual);
      if (submitIfSpoken || !manual) {
        setCoreState('idle');
      }
    }
  };

  const startVoiceCapture = async () => {
    if (isCapturingRef.current) {
      const rec = mediaRecorderRef.current;
      const ageMs = captureStartedAtRef.current ? Date.now() - captureStartedAtRef.current : 0;
      // Auto-recover if a previous capture flag stayed stuck without an actively recording MediaRecorder
      if ((!rec || rec.state !== 'recording') && ageMs > 4000) {
        recordDiagnostic({
          category: 'voice',
          severity: 'warning',
          code: 'CaptureStuckRecovered',
          message: `Recovered stuck capture state after ${ageMs}ms (recorder=${rec?.state || 'none'}).`,
          source: 'CommandCenter.tsx:startVoiceCapture',
        });
        cleanupMicStream(true);
      } else {
        recordDiagnostic({
          category: 'voice',
          severity: 'info',
          code: 'CaptureBusySkipped',
          message: `Skipped overlapping startVoiceCapture (recorder=${rec?.state || 'starting'}, ageMs=${ageMs}).`,
          source: 'CommandCenter.tsx:startVoiceCapture',
        });
        return;
      }
    }

    const myCaptureSeq = ++captureSeqRef.current;
    isCapturingRef.current = true;
    captureStartedAtRef.current = Date.now();
    stopBargeInListener();
    setShowChatInterface(false);
    userStoppedCaptureRef.current = false;
    cancelVoiceDiscardRef.current = false;
    const seededText = pendingSeedTranscriptRef.current.trim();
    pendingSeedTranscriptRef.current = '';
    liveTranscriptRef.current = seededText;
    setLiveTranscript(seededText);
    setError(null);
    // Keep coreState out of 'idle' during handoff so wake-word SpeechRecognition never collides with mic open
    stopAudioPlayback(true);
    setSpokenStatus('Listening… speak now.');
    setCoreState('listening');

    const isMobileDevice =
      typeof navigator !== 'undefined' &&
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

    // Release any running wake-word SpeechRecognition immediately so command capture never collides on mobile
    if (wakeRecRef.current) {
      try {
        (wakeRecRef.current as { abort?: () => void }).abort?.();
        wakeRecRef.current.stop();
      } catch {
        // ignore
      }
      wakeRecRef.current = null;
      await new Promise((r) => setTimeout(r, isMobileDevice ? 260 : 80));
      if (captureSeqRef.current !== myCaptureSeq) return;
    }

    let hasSpokenEnergy = Boolean(seededText);
    let vadSuspended = false;
    let peakVoiceAvg = 0;
    let peakRms = 0;
    let calibratedFloor = 10;
    let rmsFloor = 0.005;

    const endsWithConnector = (text: string) =>
      /\b(and|or|but|so|because|then|to|for|with|about|like|ki|ke|ka|aur|ya|par|mein|se|toh|matlab|phir)\s*$/i.test(
        text.trim()
      );

    try {
      const reusedWarm = false;
      let stream: MediaStream;
      try {
        stream = await getOrOpenMicStream();
      } catch (micErr) {
        const errName = (micErr as { name?: string } | undefined)?.name || '';
        // On Android/iOS or right after wake SpeechRecognition stops, the mic may briefly report busy — retry once
        if (
          errName === 'NotReadableError' ||
          errName === 'AbortError' ||
          errName === 'TrackStartError'
        ) {
          await new Promise((r) => setTimeout(r, 380));
          if (captureSeqRef.current !== myCaptureSeq) return;
          stream = await getOrOpenMicStream();
        } else {
          throw micErr;
        }
      }
      if (captureSeqRef.current !== myCaptureSeq) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }
      let track = stream.getAudioTracks()[0];
      // On mobile Android/iOS, opening getUserMedia right after TTS can briefly return a muted track
      // while the audio HAL switches routes — wait briefly and retry once if muted.
      if (isMobileDevice && track && track.muted) {
        await new Promise((r) => setTimeout(r, 320));
        if (captureSeqRef.current !== myCaptureSeq) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        if (track.muted) {
          stream.getTracks().forEach((t) => t.stop());
          stream = await getOrOpenMicStream();
          if (captureSeqRef.current !== myCaptureSeq) {
            stream.getTracks().forEach((t) => t.stop());
            return;
          }
          track = stream.getAudioTracks()[0];
        }
      }
      if (track && (track.muted || track.readyState !== 'live')) {
        recordDiagnostic({
          category: 'voice',
          severity: 'warning',
          code: 'MicTrackNotLive',
          message: `Audio track opened in state=${track.readyState}, muted=${track.muted}, label=${track.label || 'default'}.`,
          source: 'CommandCenter.tsx:startVoiceCapture',
        });
      }
      streamRef.current = stream;
      setMicStatus('active');
      setSpokenStatus('Listening… speak now.');
      setCoreState('listening');

      // Run browser live SpeechRecognition in parallel on desktop only — on mobile Android/iOS, running
      // SpeechRecognition concurrently with MediaRecorder often starves or mutes the microphone completely.
      const SpeechRec =
        (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
          .SpeechRecognition ||
        (window as unknown as { webkitSpeechRecognition?: new () => unknown })
          .webkitSpeechRecognition;

      let finalFinishTimer: ReturnType<typeof setTimeout> | null = null;
      let lastRecConfidence = 0;

      if (SpeechRec && !isMobileDevice) {
        type RecItem = { transcript: string; confidence?: number };
        type RecRes = { isFinal?: boolean; 0?: RecItem };
        type RecObj = {
          continuous: boolean;
          interimResults: boolean;
          lang: string;
          onresult: ((ev: { results: ArrayLike<RecRes> }) => void) | null;
          onerror: ((ev?: unknown) => void) | null;
          start: () => void;
          stop: () => void;
        };

        try {
          const rec = new SpeechRec() as RecObj;
          rec.continuous = true;
          rec.interimResults = true;
          rec.lang = settings.languageMode === 'english' ? 'en-US' : 'en-IN';
          activeSpeechRecRef.current = rec;

          rec.onresult = (ev) => {
            if (captureSeqRef.current !== myCaptureSeq) return;
            let full = '';
            let lastFinal = false;
            let lastConfidence: number | undefined;
            for (let i = 0; i < ev.results.length; i++) {
              const r = ev.results[i];
              const t = String(r?.[0]?.transcript || '');
              if (t) full += (full ? ' ' : '') + t.trim();
              if (i === ev.results.length - 1) {
                lastFinal = Boolean(r?.isFinal);
                lastConfidence = r?.[0]?.confidence;
                if (typeof lastConfidence === 'number' && lastConfidence > 0) {
                  lastRecConfidence = lastConfidence;
                }
              }
            }
            const cleaned = full.trim();
            const isTimestampOrNoise =
              /^(?:\[|\()?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:\]|\))?[.!?।]*$/.test(cleaned) ||
              /^(?:[[(<]?\s*(?:silent|silence|inaudible|unintelligible|no\s+speech|no\s+audio)\s*[\])>]?[.!?\s]*)+$/i.test(
                cleaned
              );
            const alphaLen = cleaned.replace(/[^\p{L}\p{N}]/gu, '').length;
            const lowConfidenceNoise =
              typeof lastConfidence === 'number' && lastConfidence > 0 && lastConfidence < 0.5;
            if (cleaned && alphaLen >= 3 && !isTimestampOrNoise && !lowConfidenceNoise) {
              const explicitStopInRec =
                isStopVoiceIntent(cleaned) &&
                (pendingApprovals.length === 0 ||
                  /\b(?:talking|speaking|listening|pluto|jarvis|chup|ruko|band\s+karo|quiet|shut\s*up)\b/i.test(
                    cleaned
                  ));
              if (explicitStopInRec && (lastFinal || cleaned.length >= 4)) {
                if (finalFinishTimer) clearTimeout(finalFinishTimer);
                cancelAndStopVoiceImmediately('Stopped. Ready whenever you are.');
                return;
              }
              setSpokenStatus(null);
              liveTranscriptRef.current = cleaned;
              setLiveTranscript(cleaned);
              if (finalFinishTimer) clearTimeout(finalFinishTimer);
              if (lastFinal) {
                const waitMs = endsWithConnector(cleaned) ? 680 : 340;
                finalFinishTimer = setTimeout(() => {
                  if (captureSeqRef.current === myCaptureSeq) {
                    stopVoiceCapture();
                  }
                }, waitMs);
              }
            }
          };

          rec.onerror = (ev: unknown) => {
            const code = (ev as { error?: string } | undefined)?.error || 'unknown';
            if (code !== 'no-speech' && code !== 'aborted') {
              recordDiagnostic({
                category: 'voice',
                severity: 'info',
                code: `SpeechRec_${code}`,
                message: `Desktop SpeechRecognition reported "${code}"; continuing with direct audio capture.`,
                source: 'CommandCenter.tsx:startVoiceCapture',
              });
            }
          };

          rec.start();
        } catch {
          activeSpeechRecRef.current = null;
        }
      }

      const isIosDevice =
        typeof navigator !== 'undefined' && /iPhone|iPad|iPod/i.test(navigator.userAgent || '');
      const mimeCandidates = isIosDevice
        ? ['audio/mp4', 'audio/aac', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus']
        : ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/aac', 'audio/ogg;codecs=opus'];
      let chosenMimeType = '';
      if (typeof MediaRecorder !== 'undefined' && typeof MediaRecorder.isTypeSupported === 'function') {
        chosenMimeType = mimeCandidates.find((m) => {
          try {
            return MediaRecorder.isTypeSupported(m);
          } catch {
            return false;
          }
        }) || '';
      }
      let recorder: MediaRecorder;
      try {
        recorder = chosenMimeType
          ? new MediaRecorder(stream, { mimeType: chosenMimeType })
          : new MediaRecorder(stream);
      } catch {
        recorder = new MediaRecorder(stream);
      }
      const mimeType = recorder.mimeType || chosenMimeType || (isMobileDevice ? 'audio/mp4' : 'audio/webm');
      const localChunks: Blob[] = [];
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = localChunks;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) localChunks.push(e.data);
      };

      recorder.onerror = (ev) => {
        if (finalFinishTimer) clearTimeout(finalFinishTimer);
        if (captureSeqRef.current !== myCaptureSeq) return;
        recordDiagnostic({
          category: 'voice',
          severity: 'warning',
          code: 'MediaRecorderError',
          message: `MediaRecorder error during capture: ${(ev as { error?: { name?: string; message?: string } })?.error?.name || 'unknown'}`,
          source: 'CommandCenter.tsx:recorder.onerror',
        });
        cleanupMicStream();
        setMicStatus('ready');
        setCoreState('idle');
      };

      recorder.onstop = async () => {
        if (finalFinishTimer) clearTimeout(finalFinishTimer);
        if (captureSeqRef.current !== myCaptureSeq) return;
        const instantText = liveTranscriptRef.current.trim();
        cleanupMicStream();
        setMicStatus('ready');

        if (cancelVoiceDiscardRef.current) {
          cancelVoiceDiscardRef.current = false;
          silentRetryCountRef.current = 0;
          return;
        }

        const blob = new Blob(localChunks, { type: mimeType });

        // Identify speaker locally from encrypted acoustic voiceprint using configurable thresholds
        const detectSpeaker = async (spokenTextHint = ''): Promise<ActiveSpeakerInfo | undefined> => {
          const enrolled = voiceProfilesRef.current;
          // Ignore tiny audio blobs / mouse clicks / unvoiced bumps — NEVER treat them as another human voice!
          if (!enrolled || enrolled.length === 0 || blob.size < 6000 || !hasSpokenEnergy) {
            return undefined;
          }
          const thresholds = normalizeVoiceThresholds(
            settings.voiceHighThreshold ?? DEFAULT_VOICE_THRESHOLDS.highThreshold,
            settings.voiceMediumThreshold ?? DEFAULT_VOICE_THRESHOLDS.mediumThreshold
          );
          try {
            setCoreState('identifying');
            setSpokenStatus('Identifying speaker…');
            const match = await identifySpeakerFromBlob(blob, enrolled, thresholds);
            if (!match || match.status === 'no_speech') {
              lastAudioFingerprintRef.current = null;
              return undefined;
            }
            lastAudioFingerprintRef.current = match.fingerprint ?? null;
            const resumeCtx = getFreshInterruptedContext(false);

            // High confidence: recognize confidently and update lastRecognizedAt
            if (match.status === 'matched' && match.profile) {
              const curStage = enrollmentFlowRef.current.stage;
              // Keep active handoff/confirmation flows intact so Pankaj can answer "Yes, Priya" or "No"
              if (curStage === 'awaiting_name') {
                enrollmentFlowRef.current = { stage: 'idle' };
              }
              void onTouchVoiceLastRecognized?.(match.profile.id);
              const info: ActiveSpeakerInfo = {
                profileId: match.profile.id,
                speakerId: match.profile.speakerId,
                name: match.profile.name,
                relationship: match.profile.relationship,
                notes: match.profile.notes,
                isPrimary: match.profile.isPrimary,
                confidence: match.confidence,
                isGuest: false,
                interruptedContext: resumeCtx,
              };
              activeSpeakerRef.current = info;
              onSelectActiveSpeaker?.(info);
              return info;
            }

            // Require a genuinely clean, sustained human speech sample before asking "who is next to you?"
            const fp = match.fingerprint;
            const alphaHintLen = spokenTextHint.replace(/[^\p{L}\p{N}]/gu, '').length;
            const isVerifiedHumanVoice =
              Boolean(fp && isCleanVoiceSample(fp, 10)) &&
              blob.size >= 7000 &&
              (alphaHintLen === 0 || alphaHintLen >= 4);
            if (!isVerifiedHumanVoice) {
              return undefined;
            }

            // Extra guard: if the speaker's median pitch is very close to the primary owner's pitch and clip is brief,
            // do not interrupt the owner with a false "another voice detected" prompt.
            const ownerProfile = enrolled.find((p) => p.isPrimary && p.consentStatus !== 'revoked');
            const ownerFp = ownerProfile ? parseFingerprint(ownerProfile.fingerprintJson) : null;
            if (ownerFp && fp && ownerFp.pitchHz > 0) {
              const pitchRatioDiff = Math.abs(Math.log2(fp.pitchHz / ownerFp.pitchHz));
              if (pitchRatioDiff < 0.14 && fp.voicedFrames < 18) {
                return undefined;
              }
            }

            // Different or uncertain human voice detected: ask the PRIMARY USER (Pankaj) if anyone else is with them!
            const curStage = enrollmentFlowRef.current.stage;
            const keepCurrentFlow =
              curStage === 'awaiting_consent' ||
              curStage === 'awaiting_guest_greeting' ||
              curStage === 'awaiting_other_person_confirm' ||
              curStage === 'awaiting_other_person_name';

            const ownerInfo = getPrimaryOwnerInfo();
            if (!keepCurrentFlow) {
              enrollmentFlowRef.current = {
                stage: 'awaiting_other_person_confirm',
                candidateName:
                  match.status === 'uncertain' && match.profile && isLikelyValidPersonName(match.profile.name)
                    ? match.profile.name
                    : undefined,
                fingerprintJson:
                  match.fingerprint && isCleanVoiceSample(match.fingerprint, 8)
                    ? JSON.stringify(match.fingerprint)
                    : undefined,
                capturedAt: Date.now(),
              };
              const askOwnerInfo: ActiveSpeakerInfo = {
                profileId: ownerInfo.profileId,
                speakerId: ownerInfo.speakerId,
                name: ownerInfo.name,
                relationship: 'self',
                notes: ownerInfo.notes,
                isPrimary: true,
                confidence: match.confidence,
                isGuest: false,
                pendingCandidateName:
                  match.status === 'uncertain' && match.profile && isLikelyValidPersonName(match.profile.name)
                    ? match.profile.name
                    : undefined,
                enrollmentStage: 'ask_other_person',
                interruptedContext: resumeCtx,
              };
              activeSpeakerRef.current = askOwnerInfo;
              onSelectActiveSpeaker?.(askOwnerInfo);
              setSpokenStatus('Detected another voice — checking with you…');
              return askOwnerInfo;
            }

            // Already in an active handoff/enrollment flow — preserve current context cleanly
            if (curStage === 'awaiting_other_person_confirm' || curStage === 'awaiting_other_person_name') {
              return activeSpeakerRef.current ?? {
                profileId: ownerInfo.profileId,
                speakerId: ownerInfo.speakerId,
                name: ownerInfo.name,
                relationship: 'self',
                notes: ownerInfo.notes,
                isPrimary: true,
                isGuest: false,
              };
            }
            return activeSpeakerRef.current ?? undefined;
          } catch {
            return undefined;
          }
        };

        const instantIsTimestamp =
          /^(?:\[|\()?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:\]|\))?[.!?।]*$/.test(instantText);
        const instantAlphaLen = instantText.replace(/[^\p{L}\p{N}]/gu, '').length;
        const instantWordCount = instantText.split(/\s+/).filter(Boolean).length;
        const isEchoOfPluto =
          Date.now() - lastAudioStoppedAtRef.current < 1400 &&
          instantWordCount >= 2 &&
          Boolean(bargeInTextRef.current) &&
          isLikelySelfEcho(instantText, bargeInTextRef.current);
        const isPhantomInstant =
          Boolean(instantText) &&
          isPhantomAudioTranscript(instantText) &&
          (!hasSpokenEnergy || peakRms < 0.02 || lastRecConfidence < 0.78);
        if (instantText && instantAlphaLen >= 3 && !instantIsTimestamp && !isEchoOfPluto && !isPhantomInstant) {
          const detectedSpeaker = await detectSpeaker(instantText);
          // Extract voiceprint even if no profiles exist yet when the speaker introduces themselves
          if (!lastAudioFingerprintRef.current && blob.size >= 6000 && extractIntroducedSpeaker(instantText, false)) {
            try {
              const fpResult = await identifySpeakerFromBlob(blob, []);
              lastAudioFingerprintRef.current = fpResult.fingerprint ?? null;
            } catch {
              // ignore
            }
          }
          // Explicit spoken self-introduction always overrides guessed voice match (e.g., wife introducing herself by name)
          const learnedSpeaker = tryEnrollPendingVoiceFromText(
            instantText,
            lastAudioFingerprintRef.current
          );
          await handleSubmitTextRef.current(
            instantText,
            true,
            learnedSpeaker ?? detectedSpeaker
          );
          return;
        }
        if (isEchoOfPluto || isPhantomInstant) {
          silentRetryCountRef.current = 0;
          setSpokenStatus(
            settings.wakeWordEnabled
              ? 'No speech heard — click Talk to PLUTO or say "Hey PLUTO" anytime.'
              : 'No speech heard — click Talk to PLUTO or type below.'
          );
          setCoreState('idle');
          return;
        }

        const requiredPeak = Math.max(7, calibratedFloor * 1.2);
        const requiredRms = Math.max(0.005, rmsFloor * 1.3);
        const detectedAnySignal =
          hasSpokenEnergy || peakVoiceAvg >= requiredPeak || peakRms >= requiredRms;
        // Let any real captured audio reach the server, especially on mobile where WebAudio VAD
        // can occasionally read zeros after a Turn-1 TTS hardware route switch.
        const rejectAsSilence = isMobileDevice
          ? blob.size < 4500 && !detectedAnySignal
          : vadSuspended
          ? blob.size < 3500
          : blob.size < 3500 || !detectedAnySignal;
        if (rejectAsSilence) {
          recordDiagnostic({
            category: 'voice',
            severity: 'warning',
            code: vadSuspended ? 'VadSuspendedSmallBlob' : 'TurnSilenceRejected',
            message: `Rejected turn as silence (size=${blob.size}, peak=${peakVoiceAvg.toFixed(1)}/${requiredPeak.toFixed(1)}, rms=${peakRms.toFixed(4)}/${requiredRms.toFixed(4)}, energy=${hasSpokenEnergy}, vadSuspended=${vadSuspended})`,
            source: 'CommandCenter.tsx:recorder.onstop',
          });
          silentRetryCountRef.current = 0;
          setSpokenStatus(
            settings.wakeWordEnabled
              ? `Didn't catch any audio (mic level ${peakVoiceAvg.toFixed(0)}). Speak closer or tap Talk to PLUTO.`
              : `Didn't catch any audio (mic level ${peakVoiceAvg.toFixed(0)}). Tap Talk to PLUTO or type below.`
          );
          setCoreState('idle');
          return;
        }

        // Send captured voice directly into streaming chat in ONE request instead of waiting for /transcribe first
        recordDiagnostic({
          category: 'voice',
          severity: 'info',
          code: 'TurnAudioSent',
          message: `Sending audio turn (size=${blob.size}, mime=${mimeType}, peak=${peakVoiceAvg.toFixed(1)}, rms=${peakRms.toFixed(4)}, energy=${hasSpokenEnergy}, vadSuspended=${vadSuspended})`,
          source: 'CommandCenter.tsx:recorder.onstop',
        });
        setSpokenStatus('Understanding what you said…');
        setCoreState('thinking');
        try {
          const [base64, detectedSpeaker] = await Promise.all([
            new Promise<string>((resolve, reject) => {
              const reader = new FileReader();
              reader.onloadend = () => {
                const str = String(reader.result || '');
                resolve(str.split(',')[1] || '');
              };
              reader.onerror = reject;
              reader.readAsDataURL(blob);
            }),
            detectSpeaker(),
          ]);
          await handleSubmitAudioRef.current(base64, mimeType, detectedSpeaker);
        } catch (err) {
          setError(err instanceof Error ? err.message : 'Unable to send voice audio.');
          setCoreState('idle');
        }
      };

      // On mobile (especially iOS audio/mp4), omit timeslice so MediaRecorder writes one valid container
      if (isMobileDevice) {
        recorder.start();
      } else {
        recorder.start(140);
      }

      // Hard safety watchdog guarantees recording can never wedge forever even if rAF is throttled in an iframe
      if (maxCaptureTimerRef.current) clearTimeout(maxCaptureTimerRef.current);
      maxCaptureTimerRef.current = setTimeout(() => {
        if (mediaRecorderRef.current === recorder && recorder.state === 'recording') {
          recordDiagnostic({
            category: 'voice',
            severity: 'info',
            code: 'MaxCaptureWatchdog',
            message: 'Auto-stopped voice capture after 20s safety cap.',
            source: 'CommandCenter.tsx:startVoiceCapture',
          });
          stopVoiceCapture();
        }
      }, 20000);

      // Dual-band speech-vs-click acoustic VAD reusing the persistent unlocked AudioContext
      if (!audioCtxRef.current || audioCtxRef.current.state === 'closed') {
        audioCtxRef.current = new AudioContext();
      }
      const audioCtx = audioCtxRef.current;
      let isAudioCtxRunning = audioCtx.state === 'running';
      if (!isAudioCtxRunning && audioCtx.state === 'suspended') {
        isAudioCtxRunning = await resumeAudioCtxSafe(audioCtx, 450);
      }
      if (captureSeqRef.current !== myCaptureSeq || recorder.state !== 'recording') {
        return;
      }
      vadSuspended = !isAudioCtxRunning;
      if (vadSuspended) {
        recordDiagnostic({
          category: 'voice',
          severity: 'info',
          code: 'VadAudioCtxSuspended',
          message: `AudioContext stayed ${audioCtx.state} on capture; using timed recording fallback.`,
          source: 'CommandCenter.tsx:startVoiceCapture',
        });
        setSpokenStatus('Listening… speak now (tap orb when done).');
        if (idleCaptureTimerRef.current) clearTimeout(idleCaptureTimerRef.current);
        idleCaptureTimerRef.current = setTimeout(() => {
          if (mediaRecorderRef.current === recorder && recorder.state === 'recording') {
            stopVoiceCapture();
          }
        }, isMobileDevice ? 7500 : 6000);
        return;
      }
      // Backup timer in case requestAnimationFrame is throttled while browser/iframe is unfocused
      if (idleCaptureTimerRef.current) clearTimeout(idleCaptureTimerRef.current);
      idleCaptureTimerRef.current = setTimeout(() => {
        if (
          mediaRecorderRef.current === recorder &&
          recorder.state === 'recording' &&
          !hasSpokenEnergy &&
          liveTranscriptRef.current.trim().length < 2
        ) {
          stopVoiceCapture();
        }
      }, 11500);
      disconnectVadNodes();
      const source = audioCtx.createMediaStreamSource(stream);
      const highpass = audioCtx.createBiquadFilter();
      highpass.type = 'highpass';
      highpass.frequency.value = 120;
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(highpass);
      highpass.connect(analyser);
      vadNodesRef.current = [source, highpass, analyser];
      const buffer = new Uint8Array(analyser.frequencyBinCount);
      const timeDomainBuf = new Float32Array(analyser.fftSize);

      const minVoiceBin = Math.max(1, Math.floor((300 * analyser.fftSize) / audioCtx.sampleRate));
      const maxVoiceBin = Math.min(
        buffer.length - 1,
        Math.ceil((2800 * analyser.fftSize) / audioCtx.sampleRate)
      );
      const voiceBinSpan = Math.max(1, maxVoiceBin - minVoiceBin + 1);

      const minClickBin = Math.min(
        buffer.length - 1,
        Math.ceil((4200 * analyser.fftSize) / audioCtx.sampleRate)
      );
      const maxClickBin = Math.min(
        buffer.length - 1,
        Math.ceil((9000 * analyser.fftSize) / audioCtx.sampleRate)
      );
      const clickBinSpan = Math.max(1, maxClickBin - minClickBin + 1);

      const startedAt = Date.now();
      let floorSum = 0;
      let rmsSum = 0;
      let floorSamples = 0;
      let speechStreakStartAt: number | null = null;
      let totalSustainedVoiceMs = 0;
      let lastSoundAt = startedAt;
      const CALIBRATION_MS = reusedWarm ? 110 : 200;
      const MIN_SUSTAINED_STREAK_MS = 220;
      const SILENCE_AFTER_SPEECH_MS = 850;
      const MAX_IDLE_LISTEN_MS = 10000;

      const updateMeter = () => {
        if (captureSeqRef.current !== myCaptureSeq || recorder.state !== 'recording') return;
        analyser.getByteFrequencyData(buffer);
        analyser.getFloatTimeDomainData(timeDomainBuf);

        let sumSq = 0;
        let peakAmp = 0;
        let zcrCrossings = 0;
        for (let i = 0; i < timeDomainBuf.length; i++) {
          const v = timeDomainBuf[i];
          const a = Math.abs(v);
          if (a > peakAmp) peakAmp = a;
          sumSq += v * v;
          if (i > 0 && ((timeDomainBuf[i - 1] >= 0 && v < 0) || (timeDomainBuf[i - 1] < 0 && v >= 0))) {
            zcrCrossings += 1;
          }
        }
        const rms = Math.sqrt(sumSq / Math.max(1, timeDomainBuf.length));
        const zcr = zcrCrossings / Math.max(1, timeDomainBuf.length);
        const crestFactor = rms > 1e-6 ? peakAmp / rms : 99;

        let voiceSum = 0;
        for (let i = minVoiceBin; i <= maxVoiceBin; i++) {
          voiceSum += buffer[i];
        }
        const voiceAvg = voiceSum / voiceBinSpan;

        let clickSum = 0;
        for (let i = minClickBin; i <= maxClickBin; i++) {
          clickSum += buffer[i];
        }
        const clickAvg = clickSum / clickBinSpan;
        setAudioLevel(Math.min(1, Math.max(voiceAvg / 65, rms * 5.5)));

        const now = Date.now();
        const CALIBRATION_MS_CHECK = reusedWarm ? 110 : 180;
        if (now - startedAt < CALIBRATION_MS_CHECK) {
          floorSum += voiceAvg;
          rmsSum += rms;
          floorSamples += 1;
          // Cap noise-floor calibration so Turn-1 TTS echo tail or chime never locks out normal Turn-2 speech
          calibratedFloor = Math.min(10, Math.max(3, floorSum / floorSamples));
          rmsFloor = Math.min(0.007, Math.max(0.002, rmsSum / floorSamples));
          rafRef.current = requestAnimationFrame(updateMeter);
          return;
        }

        // Always track peak raw acoustic levels so normal/soft speech is never discarded by strict click checks
        if (voiceAvg > peakVoiceAvg) peakVoiceAvg = voiceAvg;
        if (rms > peakRms) peakRms = rms;

        const activeThreshold = Math.max(8, calibratedFloor * 1.35);
        const rmsThreshold = Math.max(0.006, rmsFloor * 1.45);
        // Reject only sharp impulsive mouse clicks/keystrokes while allowing consonants & Hinglish sibilants
        const isImpulsiveClick = crestFactor > 8.5 || zcr > 0.36 || clickAvg > voiceAvg * 1.35;
        const isSpeechLikeFrame =
          !isImpulsiveClick &&
          (rms > rmsThreshold || voiceAvg > activeThreshold) &&
          voiceAvg > Math.max(5, clickAvg * 0.85);

        if (isSpeechLikeFrame) {
          if (speechStreakStartAt === null) {
            speechStreakStartAt = now;
          }
          if (now - speechStreakStartAt >= 110) {
            hasSpokenEnergy = true;
          }
          lastSoundAt = now;
        } else {
          if (speechStreakStartAt !== null) {
            const streakLen = now - speechStreakStartAt;
            if (streakLen >= 70) {
              totalSustainedVoiceMs += streakLen;
              if (totalSustainedVoiceMs >= 140) {
                hasSpokenEnergy = true;
              }
            }
            speechStreakStartAt = null;
          }
          // Adapt ambient noise floor steadily without letting it drift out of human speech range
          calibratedFloor = Math.min(12, Math.max(3, calibratedFloor * 0.94 + voiceAvg * 0.06));
          rmsFloor = Math.min(0.009, Math.max(0.002, rmsFloor * 0.94 + rms * 0.06));

          const dynamicSilenceMs = endsWithConnector(liveTranscriptRef.current)
            ? 1300
            : SILENCE_AFTER_SPEECH_MS;

          if (
            (hasSpokenEnergy || liveTranscriptRef.current.trim().length >= 2) &&
            now - lastSoundAt > dynamicSilenceMs
          ) {
            stopVoiceCapture();
            return;
          }
          if (!hasSpokenEnergy && liveTranscriptRef.current.trim().length < 2 && now - startedAt > MAX_IDLE_LISTEN_MS) {
            stopVoiceCapture();
            return;
          }
        }

        rafRef.current = requestAnimationFrame(updateMeter);
      };
      updateMeter();
    } catch (capErr) {
      cleanupMicStream(true);
      const errName = (capErr as { name?: string } | undefined)?.name || '';
      const isPermDenied = errName === 'NotAllowedError' || errName === 'PermissionDeniedError';
      recordDiagnostic({
        category: 'voice',
        severity: isPermDenied ? 'critical' : 'warning',
        code: errName || 'MicCaptureError',
        message:
          (capErr as { message?: string } | undefined)?.message ||
          (isPermDenied ? 'Microphone permission denied' : 'Could not open microphone after wake/tap'),
        source: 'CommandCenter.tsx:startVoiceCapture',
      });
      setMicStatus(isPermDenied ? 'denied' : 'ready');
      setError(
        isPermDenied
          ? 'Microphone permission is unavailable. You can continue using text commands.'
          : 'Could not open the microphone just now — tap Talk to PLUTO to try again.'
      );
      setCoreState('idle');
    }
  };

  startVoiceCaptureRef.current = startVoiceCapture;
  handleSubmitTextRef.current = handleSubmitText;
  handleSubmitAudioRef.current = handleSubmitAudio;

  const clearLiveOutputAudio = () => {
    for (const src of livePlaySourcesRef.current) {
      try {
        src.stop();
      } catch {
        // ignore
      }
    }
    livePlaySourcesRef.current = [];
    liveCarryByteRef.current = null;
    liveLastAudioEndedAtRef.current = 0;
    if (livePlayCtxRef.current) {
      livePlayNextTimeRef.current = livePlayCtxRef.current.currentTime + 0.015;
    } else {
      livePlayNextTimeRef.current = 0;
    }
  };

  const stopLiveScreenFeed = () => {
    if (liveScreenIntervalRef.current) {
      clearInterval(liveScreenIntervalRef.current);
      liveScreenIntervalRef.current = null;
    }
    if (liveScreenStreamRef.current) {
      liveScreenStreamRef.current.getTracks().forEach((t) => t.stop());
      liveScreenStreamRef.current = null;
    }
    if (liveScreenVideoRef.current) {
      liveScreenVideoRef.current.srcObject = null;
    }
    setLiveScreenActive(false);
  };

  const captureLiveScreenSnapshotData = (): { dataUrl: string; base64: string } | null => {
    const video = liveScreenVideoRef.current;
    if (!video || !video.videoWidth || !video.videoHeight) return null;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const maxEdge = 896;
    const scale = Math.min(1, maxEdge / Math.max(vw, vh));
    const w = Math.max(1, Math.round(vw * scale));
    const h = Math.max(1, Math.round(vh * scale));
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.68);
    const base64 = dataUrl.split(',')[1] || '';
    if (!base64) return null;
    return { dataUrl, base64 };
  };

  const beginScreenFrameLoop = (ws: WebSocket) => {
    if (liveScreenIntervalRef.current) {
      clearInterval(liveScreenIntervalRef.current);
      liveScreenIntervalRef.current = null;
    }
    const pushFrame = () => {
      if (ws.readyState !== WebSocket.OPEN || !liveScreenStreamRef.current) return;
      const snap = captureLiveScreenSnapshotData();
      if (!snap) return;
      ws.send(
        JSON.stringify({
          type: 'video',
          data: snap.base64,
          mimeType: 'image/jpeg',
        })
      );
    };
    setTimeout(pushFrame, 220);
    // Stay strictly under 1 FPS per Gemini Live API guidelines so the session stays responsive
    liveScreenIntervalRef.current = setInterval(pushFrame, 1450);
  };

  useEffect(() => {
    if (liveScreenActive && liveScreenVideoRef.current && liveScreenStreamRef.current) {
      const video = liveScreenVideoRef.current;
      if (video.srcObject !== liveScreenStreamRef.current) {
        video.srcObject = liveScreenStreamRef.current;
        void video.play().catch(() => {});
      }
    }
  }, [liveScreenActive]);

  const stopLiveStreamVoice = (preserveStatus = false) => {
    userStoppedLiveRef.current = true;
    liveReconnectCountRef.current = 0;
    if (liveStopTimerRef.current) {
      clearTimeout(liveStopTimerRef.current);
      liveStopTimerRef.current = null;
    }
    liveInputTranscriptRef.current = '';
    stopLiveScreenFeed();
    if (liveProcRef.current) {
      try {
        liveProcRef.current.disconnect();
      } catch {
        // ignore
      }
      liveProcRef.current = null;
    }
    if (liveMicCtxRef.current) {
      liveMicCtxRef.current.close().catch(() => {});
      liveMicCtxRef.current = null;
    }
    if (liveMicStreamRef.current) {
      liveMicStreamRef.current.getTracks().forEach((t) => t.stop());
      liveMicStreamRef.current = null;
    }
    clearLiveOutputAudio();
    if (livePlayCtxRef.current) {
      livePlayCtxRef.current.close().catch(() => {});
      livePlayCtxRef.current = null;
    }
    if (liveWsRef.current) {
      try {
        if (liveWsRef.current.readyState === WebSocket.OPEN) {
          liveWsRef.current.send(JSON.stringify({ type: 'close' }));
        }
        liveWsRef.current.close();
      } catch {
        // ignore
      }
      liveWsRef.current = null;
    }
    setLiveStreamStatus('off');
    if (!preserveStatus) {
      setSpokenStatus(null);
    }
    setLiveTranscript('');
    setMicStatus('ready');
    setAudioLevel(0.1);
    setCoreState('idle');
  };

  const scheduleLivePcm24kOnCtx = (ctx: AudioContext, b64: string) => {
    const bin = atob(b64);
    const rawLen = bin.length + (liveCarryByteRef.current !== null ? 1 : 0);
    const bytes = new Uint8Array(rawLen);
    let offset = 0;
    if (liveCarryByteRef.current !== null) {
      bytes[0] = liveCarryByteRef.current;
      offset = 1;
      liveCarryByteRef.current = null;
    }
    for (let i = 0; i < bin.length; i++) {
      bytes[offset + i] = bin.charCodeAt(i);
    }
    const usableLen = bytes.length - (bytes.length % 2);
    if (bytes.length % 2 === 1) {
      liveCarryByteRef.current = bytes[bytes.length - 1];
    }
    if (usableLen <= 0) return;

    const sampleCount = usableLen / 2;
    const float32 = new Float32Array(sampleCount);
    const view = new DataView(bytes.buffer, bytes.byteOffset, usableLen);
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = view.getInt16(i * 2, true) / 32768;
    }
    const audioBuffer = ctx.createBuffer(1, sampleCount, 24000);
    audioBuffer.copyToChannel(float32, 0);
    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(ctx.destination);
    const startAt = Math.max(ctx.currentTime + 0.015, livePlayNextTimeRef.current);
    source.start(startAt);
    livePlayNextTimeRef.current = startAt + audioBuffer.duration;
    livePlaySourcesRef.current.push(source);
    source.onended = () => {
      livePlaySourcesRef.current = livePlaySourcesRef.current.filter((s) => s !== source);
      if (livePlaySourcesRef.current.length === 0) {
        liveLastAudioEndedAtRef.current = Date.now();
        if (liveWsRef.current?.readyState === WebSocket.OPEN) {
          setCoreState('listening');
        }
      }
    };
    setCoreState('speaking');
    setAudioLevel(0.45 + Math.random() * 0.4);
  };

  const enqueueLivePcm24k = (b64: string) => {
    if (!livePlayCtxRef.current || livePlayCtxRef.current.state === 'closed') {
      livePlayCtxRef.current = new AudioContext({ sampleRate: 24000 });
      livePlayNextTimeRef.current = livePlayCtxRef.current.currentTime + 0.02;
    }
    const ctx = livePlayCtxRef.current;
    if (ctx.state === 'running') {
      scheduleLivePcm24kOnCtx(ctx, b64);
      return;
    }
    livePlayChainRef.current = livePlayChainRef.current
      .then(async () => {
        if (livePlayCtxRef.current !== ctx || (ctx.state as AudioContextState) === 'closed') return;
        if (ctx.state === 'suspended') {
          await resumeAudioCtxSafe(ctx, 500);
        }
        if (livePlayCtxRef.current === ctx && (ctx.state as AudioContextState) !== 'closed') {
          scheduleLivePcm24kOnCtx(ctx, b64);
        }
      })
      .catch(() => {});
  };

  const attachScreenToLiveSession = async (ws: WebSocket): Promise<boolean> => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError('Screen sharing is not supported in this browser.');
      return false;
    }
    try {
      const screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 2, max: 5 } },
        audio: false,
      });
      liveScreenStreamRef.current = screenStream;
      const track = screenStream.getVideoTracks()[0];
      if (track) {
        track.onended = () => {
          stopLiveScreenFeed();
          if (liveWsRef.current?.readyState === WebSocket.OPEN) {
            setSpokenStatus('Screen sharing stopped — voice call still active.');
          }
        };
      }
      setLiveScreenActive(true);
      if (ws.readyState === WebSocket.OPEN) {
        beginScreenFrameLoop(ws);
        setSpokenStatus('Live Screen active — PLUTO sees your screen and hears you live.');
      }
      return true;
    } catch (err) {
      if (err instanceof Error && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        setError('Unable to start Live Screen sharing.');
      }
      return false;
    }
  };

  const startLiveStreamVoice = async (opts?: { withScreen?: boolean }) => {
    const wantScreen = Boolean(opts?.withScreen);

    // If audio-only live stream is already running and user clicked Live Screen, toggle screen on seamlessly
    if (liveStreamStatus === 'ready' && wantScreen && liveWsRef.current) {
      if (liveScreenActive) {
        stopLiveScreenFeed();
        setSpokenStatus('Screen sharing stopped — voice call still active.');
      } else {
        await attachScreenToLiveSession(liveWsRef.current);
      }
      return;
    }

    if (liveStreamStatus !== 'off') {
      stopLiveStreamVoice();
      return;
    }

    userStoppedLiveRef.current = false;
    liveReconnectCountRef.current = 0;
    liveOutputTranscriptRef.current = '';
    setShowChatInterface(false);
    setError(null);
    stopAudioPlayback();
    if (isCapturingRef.current) stopVoiceCapture(true, false);
    if (wakeRecRef.current) {
      try {
        (wakeRecRef.current as { abort?: () => void }).abort?.();
        wakeRecRef.current.stop();
      } catch {
        // ignore
      }
      wakeRecRef.current = null;
    }

    // Pre-create and unlock 24kHz playback AudioContext inside user gesture so browser autoplay never mutes Live Voice
    try {
      if (!livePlayCtxRef.current || livePlayCtxRef.current.state === 'closed') {
        livePlayCtxRef.current = new AudioContext({ sampleRate: 24000 });
      }
      if (livePlayCtxRef.current.state === 'suspended') {
        void livePlayCtxRef.current.resume().catch(() => {});
      }
      livePlayNextTimeRef.current = livePlayCtxRef.current.currentTime + 0.02;
    } catch {
      // ignore if AudioContext creation deferred
    }

    // Request display media first on user gesture when starting Live Screen mode
    if (wantScreen) {
      if (!navigator.mediaDevices?.getDisplayMedia) {
        setError('Live Screen sharing is not supported in this browser.');
        return;
      }
      try {
        const screenStream = await navigator.mediaDevices.getDisplayMedia({
          video: { frameRate: { ideal: 2, max: 5 } },
          audio: false,
        });
        liveScreenStreamRef.current = screenStream;
        const track = screenStream.getVideoTracks()[0];
        if (track) {
          track.onended = () => {
            stopLiveScreenFeed();
            if (liveWsRef.current?.readyState === WebSocket.OPEN) {
              setSpokenStatus('Screen sharing stopped — voice call still active.');
            }
          };
        }
        setLiveScreenActive(true);
      } catch (err) {
        if (err instanceof Error && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
          setError('Unable to start Live Screen sharing.');
        }
        return;
      }
    }

    setLiveStreamStatus('connecting');
    setCoreState('thinking');
    setSpokenStatus(
      wantScreen ? 'Connecting Live Screen & Voice…' : 'Connecting Live Voice Call…'
    );

    try {
      const micStream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      liveMicStreamRef.current = micStream;
      setMicStatus('active');

      const micCtx = new AudioContext();
      if (micCtx.state === 'suspended') {
        await resumeAudioCtxSafe(micCtx, 500);
      }
      liveMicCtxRef.current = micCtx;
      const source = micCtx.createMediaStreamSource(micStream);
      const liveHighpass = micCtx.createBiquadFilter();
      liveHighpass.type = 'highpass';
      liveHighpass.frequency.value = 100;
      const processor = micCtx.createScriptProcessor(2048, 1, 1);
      liveProcRef.current = processor;

      let liveNoiseFloor = 0.0025;
      let liveGateOpenUntil = 0;
      let prevFrameCopy: Float32Array | null = null;
      let prevFrameSent = false;
      let speechBurstActive = false;
      let lastSpeechBurstAt = 0;
      let audioEndFlushed = true;
      let bargeInFrames = 0;
      let awaitingReplyTimer: ReturnType<typeof setTimeout> | null = null;
      const attenuatedFrame = new Float32Array(2048);

      const armAwaitingReplyWatchdog = (wsTarget: WebSocket) => {
        if (awaitingReplyTimer) clearTimeout(awaitingReplyTimer);
        awaitingReplyTimer = setTimeout(() => {
          if (
            liveWsRef.current === wsTarget &&
            wsTarget.readyState === WebSocket.OPEN &&
            livePlaySourcesRef.current.length === 0
          ) {
            try {
              wsTarget.send(JSON.stringify({ type: 'audioStreamEnd' }));
            } catch {
              // ignore
            }
          }
        }, 2800);
      };

      const clearAwaitingReplyWatchdog = () => {
        if (awaitingReplyTimer) {
          clearTimeout(awaitingReplyTimer);
          awaitingReplyTimer = null;
        }
      };

      processor.onaudioprocess = (ev) => {
        const activeWs = liveWsRef.current;
        if (!activeWs || activeWs.readyState !== WebSocket.OPEN || !liveWsReadyRef.current) return;
        const input = ev.inputBuffer.getChannelData(0);
        let sumSq = 0;
        let peakAmp = 0;
        for (let i = 0; i < input.length; i++) {
          const a = Math.abs(input[i]);
          if (a > peakAmp) peakAmp = a;
          sumSq += input[i] * input[i];
        }
        const rms = Math.sqrt(sumSq / Math.max(1, input.length));
        const crestFactor = rms > 1e-6 ? peakAmp / rms : 99;
        const isSharpClick = crestFactor > 5.8;
        const now = Date.now();
        const isPlutoSpeaking = livePlaySourcesRef.current.length > 0;
        const inEchoTail = !isPlutoSpeaking && now - liveLastAudioEndedAtRef.current < 320;
        const gateThreshold = Math.max(0.0045, liveNoiseFloor * 1.8);
        const bargeInThreshold = Math.max(0.04, liveNoiseFloor * 4.8);

        if (isPlutoSpeaking || inEchoTail) {
          // Suppress laptop speaker echo & mouse clicks so PLUTO never interrupts itself mid-sentence
          if (!isSharpClick && rms > bargeInThreshold) {
            bargeInFrames += 1;
          } else {
            bargeInFrames = 0;
          }
          const realBargeIn = bargeInFrames >= 3;
          if (!realBargeIn) {
            speechBurstActive = false;
            audioEndFlushed = true;
            prevFrameSent = false;
            const len = Math.min(input.length, attenuatedFrame.length);
            for (let i = 0; i < len; i++) {
              attenuatedFrame[i] = input[i] * 0.04;
            }
            const suppressedB64 = downsampleFloat32ToInt16Base64(
              len === attenuatedFrame.length ? attenuatedFrame : attenuatedFrame.subarray(0, len),
              micCtx.sampleRate,
              16000
            );
            activeWs.send(JSON.stringify({ type: 'audio', data: suppressedB64 }));
            return;
          }
          liveGateOpenUntil = now + 520;
          speechBurstActive = true;
          lastSpeechBurstAt = now;
          audioEndFlushed = false;
        } else {
          bargeInFrames = 0;
          if (!isSharpClick && rms > gateThreshold) {
            // Include 1-frame pre-roll so the first syllable of speech is never clipped
            if (!prevFrameSent && prevFrameCopy && now >= liveGateOpenUntil) {
              const preB64 = downsampleFloat32ToInt16Base64(prevFrameCopy, micCtx.sampleRate, 16000);
              activeWs.send(JSON.stringify({ type: 'audio', data: preB64 }));
            }
            liveGateOpenUntil = now + 520;
            speechBurstActive = true;
            lastSpeechBurstAt = now;
            audioEndFlushed = false;
          } else {
            liveNoiseFloor = Math.min(0.012, Math.max(0.0015, liveNoiseFloor * 0.94 + rms * 0.06));
          }
        }

        const gateOpen = now < liveGateOpenUntil;
        if (!isPlutoSpeaking) {
          setAudioLevel(gateOpen ? Math.min(1, Math.max(0.16, rms * 5.2)) : 0.1);
        }

        // Send full speech when active, or true digital silence when the gate is closed so room hum/TV bleed
        // never triggers phantom "Thank you" / filler hallucinations inside Gemini Live
        let frameToSend: Float32Array = input;
        if (!gateOpen) {
          const len = Math.min(input.length, attenuatedFrame.length);
          attenuatedFrame.fill(0, 0, len);
          frameToSend = len === attenuatedFrame.length ? attenuatedFrame : attenuatedFrame.subarray(0, len);
        }
        const b64 = downsampleFloat32ToInt16Base64(frameToSend, micCtx.sampleRate, 16000);
        activeWs.send(JSON.stringify({ type: 'audio', data: b64 }));
        prevFrameSent = gateOpen;
        if (!prevFrameCopy || prevFrameCopy.length !== input.length) {
          prevFrameCopy = new Float32Array(input.length);
        }
        prevFrameCopy.set(input);

        // Flush Gemini Live end-of-turn cleanly ~1050ms after user finishes speaking (never while PLUTO is actively speaking)
        if (
          !isPlutoSpeaking &&
          speechBurstActive &&
          !audioEndFlushed &&
          now >= liveGateOpenUntil &&
          now - lastSpeechBurstAt >= 1050
        ) {
          audioEndFlushed = true;
          speechBurstActive = false;
          activeWs.send(JSON.stringify({ type: 'audioStreamEnd' }));
          armAwaitingReplyWatchdog(activeWs);
        }
      };

      const silentGain = micCtx.createGain();
      silentGain.gain.value = 0.0001;
      source.connect(liveHighpass);
      liveHighpass.connect(processor);
      processor.connect(silentGain);
      silentGain.connect(micCtx.destination);

      const liveWsReadyRef = { current: false };

      const openLiveSocket = (isReconnect = false) => {
        if (userStoppedLiveRef.current || !liveMicStreamRef.current) return;
        liveWsReadyRef.current = false;
        const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
        const ws = new WebSocket(`${wsProto}//${window.location.host}/api/pluto/live`);
        liveWsRef.current = ws;

        let wsReady = false;
        let handledCloseOrError = false;
        const wsConnectTimer = setTimeout(() => {
          if (!wsReady && liveWsRef.current === ws && !handledCloseOrError) {
            handledCloseOrError = true;
            const snap = wantScreen || Boolean(liveScreenStreamRef.current)
              ? captureLiveScreenSnapshotData()
              : null;
            stopLiveStreamVoice(true);
            if (snap) {
              setAttachedImage({
                base64: snap.base64,
                mimeType: 'image/jpeg',
                previewUrl: snap.dataUrl,
                name: 'Live Screen Snapshot',
              });
              setSpokenStatus('Live Screen timed out — captured a screen snapshot to ask about.');
            } else {
              setSpokenStatus('Live Call timed out — switched to Voice Dialogue.');
              if (liveDialogueRef.current) {
                setTimeout(() => void startVoiceCaptureRef.current(), 120);
              }
            }
          }
        }, 8500);

        const handleDisconnect = (reason?: string) => {
          if (handledCloseOrError) return;
          handledCloseOrError = true;
          clearTimeout(wsConnectTimer);
          clearAwaitingReplyWatchdog();
          liveWsReadyRef.current = false;

          if (userStoppedLiveRef.current) return;

          // Automatically reconnect up to 2 times if active session dropped mid-call without user stopping
          if (wsReady && liveReconnectCountRef.current < 2 && liveMicStreamRef.current) {
            liveReconnectCountRef.current += 1;
            setLiveStreamStatus('connecting');
            setCoreState('thinking');
            setSpokenStatus('Reconnecting Live session…');
            setTimeout(() => {
              if (!userStoppedLiveRef.current) {
                openLiveSocket(true);
              }
            }, 350);
            return;
          }

          const snap = !wsReady && (wantScreen || Boolean(liveScreenStreamRef.current))
            ? captureLiveScreenSnapshotData()
            : null;
          stopLiveStreamVoice(true);
          setError(null);
          if (snap) {
            setAttachedImage({
              base64: snap.base64,
              mimeType: 'image/jpeg',
              previewUrl: snap.dataUrl,
              name: 'Live Screen Snapshot',
            });
            setSpokenStatus('Live Screen switched to Voice Dialogue — your screen snapshot is attached.');
          } else {
            setSpokenStatus(
              reason || 'Live Call switched to Hands-Free Voice Dialogue so you can keep talking.'
            );
          }
          if (!wsReady || liveDialogueRef.current) {
            setTimeout(() => void startVoiceCaptureRef.current(), 150);
          }
        };

        ws.onopen = () => {
          ws.send(
            JSON.stringify({
              type: 'init',
              userName,
              speakerProfile: activeSpeakerRef.current
                ? {
                    name: activeSpeakerRef.current.name,
                    relationship: activeSpeakerRef.current.relationship,
                    notes: activeSpeakerRef.current.notes || '',
                    isPrimary: Boolean(activeSpeakerRef.current.isPrimary),
                    confidence: activeSpeakerRef.current.confidence ?? null,
                    isGuest: Boolean(activeSpeakerRef.current.isGuest),
                  }
                : null,
              languageMode: settings.languageMode,
              voiceName: settings.voiceName,
              smartDevices: smartDevices.map((s) => ({
                name: s.name,
                room: s.room,
                isOn: s.isOn,
                level: s.level,
              })),
              tasks: tasks.slice(0, 8).map((t) => ({
                title: t.title,
                status: t.status,
                priority: t.priority,
              })),
              memories: [...memories]
                .sort((a, b) => {
                  const score = (m: typeof a) =>
                    (m.pinned ? 4 : 0) + (m.category === 'preference' ? 3 : 0) + (m.importance === 'high' ? 2 : 0);
                  return score(b) - score(a);
                })
                .slice(0, 16)
                .map((m) => ({
                  category: m.category,
                  content: m.content,
                  importance: m.importance,
                  pinned: m.pinned,
                })),
              settings: {
                ...settings,
                liveScreenActive: Boolean(liveScreenStreamRef.current),
              },
            })
          );
        };

        ws.onmessage = (ev) => {
          let msg: {
            type?: string;
            data?: string;
            text?: string;
            message?: string;
            actions?: Array<{ tool: string; args: Record<string, unknown> }>;
          };
          try {
            msg = JSON.parse(String(ev.data));
          } catch {
            return;
          }
          if (msg.type === 'ready') {
            wsReady = true;
            liveWsReadyRef.current = true;
            liveReconnectCountRef.current = 0;
            clearTimeout(wsConnectTimer);
            setLiveStreamStatus('ready');
            setCoreState('listening');
            if (liveScreenStreamRef.current) {
              beginScreenFrameLoop(ws);
              setSpokenStatus(
                isReconnect
                  ? 'Live Screen reconnected — speak anytime.'
                  : 'Live Screen active — PLUTO sees your screen and hears you live.'
              );
            } else {
              setSpokenStatus(
                isReconnect
                  ? 'Live Call reconnected — speak anytime.'
                  : 'Live Call active — speak anytime or interrupt freely.'
              );
            }
          } else if (msg.type === 'audio' && msg.data) {
            clearAwaitingReplyWatchdog();
            void enqueueLivePcm24k(msg.data);
          } else if (msg.type === 'interrupted') {
            clearAwaitingReplyWatchdog();
            clearLiveOutputAudio();
            liveOutputTranscriptRef.current = '';
            liveInputTranscriptRef.current = '';
            if (liveStopTimerRef.current) {
              clearTimeout(liveStopTimerRef.current);
              liveStopTimerRef.current = null;
            }
            setCoreState('listening');
            setSpokenStatus('Listening…');
          } else if (msg.type === 'inputTranscript' && msg.text) {
            const nextCombined = `${liveInputTranscriptRef.current} ${msg.text}`.trim();
            if (isPhantomAudioTranscript(nextCombined) && livePlaySourcesRef.current.length === 0) {
              // Ignore silent-room phantom captions like "Thank you" / "Thanks for watching"
              return;
            }
            liveOutputTranscriptRef.current = '';
            liveInputTranscriptRef.current = nextCombined;
            setLiveTranscript(liveInputTranscriptRef.current);
            if (liveStopTimerRef.current) {
              clearTimeout(liveStopTimerRef.current);
              liveStopTimerRef.current = null;
            }
            if (isStopVoiceIntent(liveInputTranscriptRef.current)) {
              liveStopTimerRef.current = setTimeout(() => {
                stopLiveStreamVoice(true);
                setSpokenStatus('Live call stopped. Tap Voice Call or Talk to PLUTO anytime.');
              }, 420);
            } else {
              armAwaitingReplyWatchdog(ws);
            }
          } else if (msg.type === 'outputTranscript' && msg.text) {
            clearAwaitingReplyWatchdog();
            liveOutputTranscriptRef.current = `${liveOutputTranscriptRef.current}${msg.text}`;
            setSpokenStatus(liveOutputTranscriptRef.current.trim());
          } else if (msg.type === 'turnComplete') {
            clearAwaitingReplyWatchdog();
            liveOutputTranscriptRef.current = '';
            liveInputTranscriptRef.current = '';
            if (livePlaySourcesRef.current.length === 0) {
              setCoreState('listening');
            }
          } else if (msg.type === 'action' && Array.isArray(msg.actions) && msg.actions.length > 0) {
            const liveLinks: Array<{ title: string; uri: string }> = [];
            let liveSummary = '';
            for (const act of msg.actions) {
              if (act?.tool === 'dispatch_computer_command') {
                const args = (act.args || {}) as Record<string, unknown>;
                const link = extractBrowserLaunchLink(
                  String(args.appName || ''),
                  String(args.command || ''),
                  String(args.reason || '')
                );
                if (link && !liveLinks.some((l) => l.uri === link.uri)) {
                  liveLinks.push(link);
                  if (!liveSummary) liveSummary = String(args.appName || args.command || link.title);
                }
              }
            }
            if (liveLinks.length > 0) {
              setPendingQuickAction({
                id: Date.now(),
                summary: liveSummary || liveLinks[0].title,
                links: liveLinks.slice(0, 3),
              });
            }
            void onExecuteActionsRef.current?.(msg.actions);
          } else if (msg.type === 'error') {
            handleDisconnect(msg.message || 'Live voice busy — switched to Voice Dialogue.');
          } else if (msg.type === 'closed') {
            handleDisconnect();
          }
        };

        ws.onerror = () => {
          handleDisconnect('Live voice busy — switched to Voice Dialogue.');
        };
        ws.onclose = () => {
          if (liveWsRef.current === ws) {
            handleDisconnect();
          }
        };
      };

      openLiveSocket(false);
    } catch (liveErr) {
      recordDiagnostic({
        category: 'live_call',
        severity: 'warning',
        code: (liveErr as { name?: string } | undefined)?.name || 'LiveMicError',
        message:
          (liveErr as { message?: string } | undefined)?.message ||
          'Microphone permission is unavailable for Live Voice.',
        source: 'CommandCenter.tsx:startLiveStreamVoice',
      });
      setError('Microphone permission is unavailable for Live Voice.');
      stopLiveStreamVoice();
    }
  };

  useEffect(() => {
    return () => {
      stopBargeInListener();
      releaseWarmMicStream();
      stopLiveStreamVoice();
      stopScheduledPlaySources();
      disconnectVadNodes();
      if (playAudioCtxRef.current) {
        playAudioCtxRef.current.close().catch(() => {});
        playAudioCtxRef.current = null;
      }
      if (audioCtxRef.current) {
        audioCtxRef.current.close().catch(() => {});
        audioCtxRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const toggleVoice = (fromCore = false) => {
    if (liveStreamStatus !== 'off') {
      stopLiveStreamVoice();
      return;
    }
    if (coreState === 'listening') {
      stopVoiceCapture(true);
    } else if (coreState === 'speaking') {
      stopAudioPlayback();
      if (fromCore && liveDialogueRef.current) {
        setTimeout(() => void startVoiceCaptureRef.current(), 25);
      } else {
        releaseWarmMicStream();
      }
    } else if (coreState === 'thinking') {
      chatAbortRef.current?.abort();
      chatAbortRef.current = null;
      isSubmittingRef.current = false;
      setStreamingReply(null);
      setCoreState('idle');
    } else if (coreState === 'idle') {
      void startVoiceCapture();
    }
  };

  // Hands-free wake-word detection ("pluto", "hey pluto", "suno pluto") with resilient backoff restart
  useEffect(() => {
    if (!settings.wakeWordEnabled || coreState !== 'idle' || liveStreamStatus !== 'off') {
      setWakeWordActive(false);
      return;
    }

    const SpeechRec =
      (window as unknown as { SpeechRecognition?: new () => unknown; webkitSpeechRecognition?: new () => unknown })
        .SpeechRecognition ||
      (window as unknown as { webkitSpeechRecognition?: new () => unknown })
        .webkitSpeechRecognition;

    if (!SpeechRec) return;

    type RecognitionResultItem = { transcript: string; confidence?: number };
    type RecognitionResult = { isFinal?: boolean; 0?: RecognitionResultItem };
    type RecognitionLike = {
      continuous: boolean;
      interimResults: boolean;
      lang: string;
      onresult: ((ev: { results: ArrayLike<RecognitionResult> }) => void) | null;
      onerror: ((ev: { error?: string }) => void) | null;
      onend: (() => void) | null;
      start: () => void;
      stop: () => void;
    };

    let disposed = false;
    let wakeTriggered = false;
    let blockedByError = false;
    let restartDelayMs = 300;
    let handoffTimer: ReturnType<typeof setTimeout> | null = null;
    let interimWakeTimer: ReturnType<typeof setTimeout> | null = null;
    let restartTimer: ReturnType<typeof setTimeout> | null = null;
    let lastInterimWakeNorm = '';

    const isMobileWake =
      typeof navigator !== 'undefined' &&
      /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '');

    const triggerWakeAck = (rawText: string) => {
      if (wakeTriggered || disposed) return;
      wakeTriggered = true;
      if (interimWakeTimer) clearTimeout(interimWakeTimer);
      try {
        (rec as { abort?: () => void }).abort?.();
        rec.stop();
      } catch {
        // ignore
      }
      const isHinglishWake = isHindiOrHinglishText(rawText);
      handoffTimer = setTimeout(() => {
        if (!disposed) acknowledgeWakeRef.current(isHinglishWake);
      }, isMobileWake ? 220 : 60);
    };

    const rec = new SpeechRec() as RecognitionLike;
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = settings.languageMode === 'english' ? 'en-US' : 'en-IN';
    wakeRecRef.current = rec;

    rec.onresult = (event) => {
      if (wakeTriggered || disposed) return;
      // Ignore residual speaker echo immediately after PLUTO stops speaking
      if (Date.now() - lastAudioStoppedAtRef.current < 900) return;

      restartDelayMs = 300;
      const last = event.results[event.results.length - 1];
      const raw = String(last?.[0]?.transcript || '').trim();
      const confidence = last?.[0]?.confidence;
      const isFinal = Boolean(last?.isFinal);

      const wakeResult = matchWakePhrase(raw, { isFinal, confidence });
      if (!wakeResult.matched) {
        lastInterimWakeNorm = '';
        if (interimWakeTimer) {
          clearTimeout(interimWakeTimer);
          interimWakeTimer = null;
        }
        return;
      }

      const trailingCommand = wakeResult.trailingCommand;
      if (isStopVoiceIntent(trailingCommand) || isStopVoiceIntent(raw)) {
        lastInterimWakeNorm = '';
        if (interimWakeTimer) {
          clearTimeout(interimWakeTimer);
          interimWakeTimer = null;
        }
        cancelAndStopVoiceImmediately('Stopped. Ready whenever you are.');
        return;
      }
      if (isFinal && trailingCommand.split(/\s+/).filter(Boolean).length >= 2) {
        wakeTriggered = true;
        if (interimWakeTimer) clearTimeout(interimWakeTimer);
        try {
          (rec as { abort?: () => void }).abort?.();
          rec.stop();
        } catch {
          // ignore
        }
        handleSubmitTextRef.current(trailingCommand, true);
      } else if (isFinal) {
        triggerWakeAck(raw);
      } else if (wakeResult.wakeOnly && wakeResult.exactToken) {
        // Require exact "pluto" token to persist steadily for 620ms before waking on interim noise guesses
        const normKey = raw.toLowerCase().trim();
        if (normKey !== lastInterimWakeNorm) {
          lastInterimWakeNorm = normKey;
          if (interimWakeTimer) clearTimeout(interimWakeTimer);
          interimWakeTimer = setTimeout(() => {
            triggerWakeAck(raw);
          }, 620);
        }
      } else if (interimWakeTimer) {
        lastInterimWakeNorm = '';
        clearTimeout(interimWakeTimer);
        interimWakeTimer = null;
      }
    };

    rec.onerror = (ev) => {
      if (disposed) return;
      if (ev?.error === 'not-allowed' || ev?.error === 'service-not-allowed') {
        blockedByError = true;
        setWakeWordActive(false);
      }
    };

    rec.onend = () => {
      if (
        disposed ||
        wakeTriggered ||
        blockedByError ||
        isCapturingRef.current ||
        !settings.wakeWordEnabled ||
        coreState !== 'idle' ||
        liveStreamStatus !== 'off'
      ) {
        return;
      }
      if (restartTimer) clearTimeout(restartTimer);
      const delay = restartDelayMs;
      restartDelayMs = Math.min(1800, Math.round(restartDelayMs * 1.5));
      restartTimer = setTimeout(() => {
        if (
          disposed ||
          wakeTriggered ||
          blockedByError ||
          isCapturingRef.current ||
          !settings.wakeWordEnabled ||
          coreState !== 'idle' ||
          liveStreamStatus !== 'off'
        ) {
          return;
        }
        try {
          rec.start();
          setWakeWordActive(true);
        } catch {
          // Try once more after backoff before giving up
          restartTimer = setTimeout(() => {
            if (disposed || wakeTriggered || blockedByError || isCapturingRef.current) return;
            try {
              rec.start();
              setWakeWordActive(true);
            } catch {
              setWakeWordActive(false);
            }
          }, 900);
        }
      }, delay);
    };

    try {
      rec.start();
      setWakeWordActive(true);
    } catch {
      setWakeWordActive(false);
    }

    return () => {
      disposed = true;
      if (wakeRecRef.current === rec) wakeRecRef.current = null;
      if (handoffTimer) clearTimeout(handoffTimer);
      if (interimWakeTimer) clearTimeout(interimWakeTimer);
      if (restartTimer) clearTimeout(restartTimer);
      try {
        rec.stop();
      } catch {
        // Ignore cleanup errors
      }
      setWakeWordActive(false);
    };
  }, [settings.wakeWordEnabled, settings.languageMode, coreState, liveStreamStatus]);

  const handleScreenSnapshot = async () => {
    if (!navigator.mediaDevices?.getDisplayMedia) {
      setError('Screen capture is not supported in this browser.');
      return;
    }
    let screenStream: MediaStream | null = null;
    try {
      screenStream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
      });
      const video = document.createElement('video');
      video.srcObject = screenStream;
      video.muted = true;
      await video.play();
      await new Promise((r) => setTimeout(r, 120));

      const vw = video.videoWidth || 1280;
      const vh = video.videoHeight || 720;
      const maxEdge = 1280;
      const scale = Math.min(1, maxEdge / Math.max(vw, vh));
      const w = Math.max(1, Math.round(vw * scale));
      const h = Math.max(1, Math.round(vh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.drawImage(video, 0, 0, w, h);
        const compressed = canvas.toDataURL('image/jpeg', 0.85);
        const base64 = compressed.split(',')[1] || '';

        if (liveStreamStatus === 'ready' && liveWsRef.current?.readyState === WebSocket.OPEN && base64) {
          liveWsRef.current.send(
            JSON.stringify({
              type: 'video',
              data: base64,
              mimeType: 'image/jpeg',
            })
          );
          setSpokenStatus('Screen snapshot shared with Live Voice — ask PLUTO about it!');
        } else {
          setAttachedImage({
            base64,
            mimeType: 'image/jpeg',
            previewUrl: compressed,
            name: 'Screen Snapshot',
          });
        }
      }
    } catch (err) {
      if (err instanceof Error && err.name !== 'AbortError' && err.name !== 'NotAllowedError') {
        setError('Unable to capture screen snapshot.');
      }
    } finally {
      screenStream?.getTracks().forEach((t) => t.stop());
    }
  };

  const handleLaptopAgentScreenshot = async () => {
    const snap = await captureDesktopScreenViaAgent();
    if (!snap.ok || !snap.base64) {
      setError(snap.error || 'Unable to capture laptop screen via agent.');
      return;
    }
    if (liveStreamStatus === 'ready' && liveWsRef.current?.readyState === WebSocket.OPEN) {
      liveWsRef.current.send(
        JSON.stringify({
          type: 'video',
          data: snap.base64,
          mimeType: snap.mimeType || 'image/jpeg',
        })
      );
      setSpokenStatus('Laptop screen sent to Live Voice — ask PLUTO about it!');
    } else {
      setAttachedImage({
        base64: snap.base64,
        mimeType: snap.mimeType || 'image/jpeg',
        previewUrl: `data:${snap.mimeType || 'image/jpeg'};base64,${snap.base64}`,
        name: 'Laptop Screen',
      });
    }
  };

  const handleImageAttach = (e: React.ChangeEvent<HTMLInputElement>) => {
    const inputEl = e.target;
    const file = inputEl.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onloadend = () => {
      const dataUrl = String(reader.result || '');
      const img = new Image();
      img.onload = () => {
        const maxEdge = 1280;
        const scale = Math.min(1, maxEdge / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (ctx) {
          ctx.drawImage(img, 0, 0, w, h);
          const compressed = canvas.toDataURL('image/jpeg', 0.85);
          setAttachedImage({
            base64: compressed.split(',')[1] || '',
            mimeType: 'image/jpeg',
            previewUrl: compressed,
            name: file.name,
          });
          return;
        }
        setAttachedImage({
          base64: dataUrl.split(',')[1] || '',
          mimeType: file.type || 'image/jpeg',
          previewUrl: dataUrl,
          name: file.name,
        });
      };
      img.onerror = () => {
        setAttachedImage({
          base64: dataUrl.split(',')[1] || '',
          mimeType: file.type || 'image/jpeg',
          previewUrl: dataUrl,
          name: file.name,
        });
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
    inputEl.value = '';
  };

  const canWebShare = typeof navigator !== 'undefined' && typeof navigator.share === 'function';

  const handleShareText = async (text: string) => {
    if (!canWebShare || !text.trim()) return;
    try {
      await navigator.share({
        title: 'PLUTO Personal AI',
        text: text.trim(),
      });
    } catch {
      // ignore user-cancelled share sheets
    }
  };

  const isDeviceSchemeUri = (uri: string) => /^(tel:|sms:|mailto:|shortcuts:)/i.test(uri);

  const renderSourceIcon = (uri: string) => {
    if (/^tel:/i.test(uri)) return <Phone className="w-3.5 h-3.5 shrink-0" />;
    if (/^(sms:|https:\/\/wa\.me\/)/i.test(uri)) return <MessageCircle className="w-3.5 h-3.5 shrink-0" />;
    if (/^mailto:/i.test(uri)) return <Mail className="w-3.5 h-3.5 shrink-0" />;
    if (/maps\.google\.com/i.test(uri)) return <MapPin className="w-3.5 h-3.5 shrink-0" />;
    return <ExternalLink className="w-3.5 h-3.5 shrink-0" />;
  };

  toggleVoiceRef.current = toggleVoice;

  const pinnedMemoriesCount = memories.filter((m) => m.pinned).length;
  const openTasks = tasks.filter(
    (t) => t.status === 'pending' || t.status === 'awaiting_approval' || t.status === 'in_progress'
  );
  const activeSmartDevices = smartDevices.filter((d) => d.isOn);

  // Constellation node coordinates generated deterministically from real stored memories
  const constellationPoints = Array.from(
    { length: Math.min(10, Math.max(4, memories.length || 4)) },
    (_, idx) => {
      const total = Math.min(10, Math.max(4, memories.length || 4));
      const x = 18 + (idx / Math.max(1, total - 1)) * 204;
      const y = 34 + Math.sin(idx * 1.45) * 18 + (idx % 2 === 0 ? -4 : 6);
      const active = idx < memories.length;
      return { x, y, active };
    }
  );

  const isVoiceSessionLive =
    liveStreamStatus !== 'off' ||
    coreState === 'listening' ||
    coreState === 'speaking' ||
    isCapturingRef.current;
  const showChatView =
    showChatInterface &&
    !isVoiceSessionLive &&
    (messages.length > 0 || Boolean(streamingReply));
  const showCockpitOverview = !showChatView && messages.length === 0 && !streamingReply;
  const showVoiceStage = !showChatView && (messages.length > 0 || Boolean(streamingReply));
  const latestAssistantMsg = [...messages].reverse().find((m) => m.role === 'assistant');

  const renderCommandAlerts = () => (
    <>
      {pendingQuickAction && pendingQuickAction.links.length > 0 && (
        <div
          role="region"
          aria-label="Prepared mobile action"
          className="flex flex-col gap-2.5 rounded-xl bg-[#00D9FF]/12 border border-[#00D9FF]/50 shadow-[0_0_24px_rgba(0,217,255,0.12)] px-3.5 py-3 text-left"
        >
          <div className="flex items-start justify-between gap-2.5">
            <div className="flex items-start gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-lg bg-[#00D9FF]/20 border border-[#00D9FF]/40 flex items-center justify-center text-[#75ECFF] shrink-0 mt-0.5">
                {renderSourceIcon(pendingQuickAction.links[0].uri)}
              </div>
              <div className="min-w-0">
                <p className="text-xs sm:text-sm font-semibold text-[#F3F8FF] truncate">
                  Action Ready: {pendingQuickAction.summary}
                </p>
                <p className="text-[11px] text-[#75ECFF]/85">
                  Tap once to open — mobile browsers require a tap to launch apps.
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setPendingQuickAction(null)}
              aria-label="Dismiss action"
              className="p-1 rounded-lg text-[#91A5BE] hover:text-white hover:bg-[#0F1E36] cursor-pointer shrink-0"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {pendingQuickAction.links.map((link, idx) => {
              const deviceUri = isDeviceSchemeUri(link.uri);
              return (
                <a
                  key={`${pendingQuickAction.id}-${idx}`}
                  href={link.uri}
                  {...(deviceUri ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                  onClick={() => {
                    setTimeout(() => setPendingQuickAction(null), 250);
                  }}
                  className="inline-flex items-center justify-center gap-2 min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-xl bg-[#00D9FF] text-[#050912] hover:bg-[#75ECFF] text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap"
                >
                  {renderSourceIcon(link.uri)}
                  <span>{link.title}</span>
                </a>
              );
            })}
          </div>
        </div>
      )}

      {pendingApprovals.length > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 rounded-xl bg-[#F59E0B]/10 border border-[#F59E0B]/35 px-3.5 py-2.5 text-xs text-left">
          <div className="flex items-start gap-2.5 min-w-0">
            <Shield className="w-4 h-4 text-[#F59E0B] shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-medium text-[#F3F8FF] truncate">
                Approval Needed: {pendingApprovals[0].title}
                {pendingApprovals.length > 1 ? ` (+${pendingApprovals.length - 1} more)` : ''}
              </p>
              <p className="text-[11px] text-[#FDE68A]/85">
                Say &ldquo;Approve&rdquo; or &ldquo;Deny&rdquo; in voice, or choose below.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onApproveTask && (
              <button
                type="button"
                onClick={() => void onApproveTask(pendingApprovals[0].id)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#22C55E]/20 text-[#22C55E] hover:bg-[#22C55E]/30 font-medium cursor-pointer whitespace-nowrap"
              >
                <Check className="w-3.5 h-3.5" />
                Approve
              </button>
            )}
            {onRejectTask && (
              <button
                type="button"
                onClick={() => void onRejectTask(pendingApprovals[0].id)}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#EF4444]/15 text-[#FCA5A5] hover:bg-[#EF4444]/25 font-medium cursor-pointer whitespace-nowrap"
              >
                <X className="w-3.5 h-3.5" />
                Deny
              </button>
            )}
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-[#EF4444]/12 border border-[#EF4444]/35 px-3 py-2 text-xs text-[#FCA5A5] text-left">
          <span className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            {error}
          </span>
          <button
            type="button"
            onClick={() => setError(null)}
            aria-label="Dismiss error"
            className="p-0.5 hover:text-white cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {attachedImage && (
        <div className="inline-flex items-center gap-2.5 rounded-xl jarvis-surface px-3 py-2">
          <img
            src={attachedImage.previewUrl}
            alt={attachedImage.name}
            className="w-9 h-9 rounded-lg object-cover"
          />
          <span className="text-xs text-[#F3F8FF] max-w-[180px] truncate">
            {attachedImage.name}
          </span>
          <button
            type="button"
            onClick={() => setAttachedImage(null)}
            aria-label="Remove attached image"
            className="p-1 text-[#91A5BE] hover:text-[#EF4444] cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );

  const renderCommandForm = (elevated = false) => (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        handleSubmitText(input);
      }}
      className={`flex items-center gap-1.5 sm:gap-2 rounded-2xl p-1.5 sm:p-2 ${
        elevated
          ? 'bg-[#070E1C]/95 border border-[#00D9FF]/35 shadow-[0_0_28px_rgba(0,217,255,0.08)]'
          : 'hud-panel'
      }`}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        onChange={handleImageAttach}
        className="hidden"
      />
      <input
        ref={cameraInputRef}
        type="file"
        accept="image/*"
        capture="environment"
        onChange={handleImageAttach}
        className="hidden"
      />
      <button
        type="button"
        onClick={() => cameraInputRef.current?.click()}
        title="Take photo with camera"
        aria-label="Take photo with camera"
        className="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-xl text-[#91A5BE] hover:text-[#75ECFF] hover:bg-[#0F1E36] transition-colors cursor-pointer shrink-0"
      >
        <Camera className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        title="Attach image"
        aria-label="Attach image"
        className="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] flex items-center justify-center rounded-xl text-[#91A5BE] hover:text-[#75ECFF] hover:bg-[#0F1E36] transition-colors cursor-pointer shrink-0"
      >
        <ImagePlus className="w-4 h-4" />
      </button>

      <button
        type="button"
        onClick={() => void handleScreenSnapshot()}
        title="Capture one screen snapshot"
        aria-label="Capture screen snapshot"
        className="hidden sm:flex min-h-[36px] min-w-[36px] items-center justify-center rounded-xl text-[#91A5BE] hover:text-[#75ECFF] hover:bg-[#0F1E36] transition-colors cursor-pointer shrink-0"
      >
        <Monitor className="w-4 h-4" />
      </button>

      <input
        type="text"
        value={input}
        onChange={(e) => setInput(e.target.value)}
        placeholder="Ask PLUTO, call, WhatsApp, or navigate…"
        className="flex-1 bg-transparent text-sm text-[#F3F8FF] placeholder-[#91A5BE]/75 focus:outline-none px-1.5 sm:px-2 py-2 min-w-0"
      />

      <button
        type="submit"
        disabled={!input.trim() && !attachedImage}
        aria-label="Send command"
        className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] px-3.5 sm:px-4 py-2 rounded-xl bg-[#00D9FF] text-[#050912] text-xs font-semibold hover:bg-[#75ECFF] transition-colors disabled:opacity-40 cursor-pointer shrink-0 whitespace-nowrap"
      >
        <Send className="w-3.5 h-3.5" />
        <span className="hidden sm:inline">Ask PLUTO</span>
        <span className="sm:hidden">Ask</span>
      </button>
    </form>
  );

  const statusHeadline =
    coreState === 'listening' && liveTranscript
      ? `“${liveTranscript}”`
      : spokenStatus &&
        (coreState === 'speaking' ||
          coreState === 'listening' ||
          coreState === 'identifying' ||
          coreState === 'interrupted' ||
          coreState === 'thinking' ||
          liveStreamStatus !== 'off' ||
          /didn't catch|no speech|could not|unavailable|stopped|timed out|denied/i.test(spokenStatus))
      ? spokenStatus
      : coreState === 'listening'
      ? 'Listening… speak naturally in Hinglish or English.'
      : coreState === 'identifying'
      ? 'Identifying speaker voice…'
      : coreState === 'interrupted'
      ? 'Interrupted — listening to the new speaker…'
      : coreState === 'thinking'
      ? 'Processing…'
      : coreState === 'speaking'
      ? 'Speaking — say “Pluto” or “Stop” anytime to interrupt.'
      : wakeWordActive
      ? 'Say "Hey PLUTO", click Live Screen to share & talk, or type below.'
      : 'Type a command below, talk to PLUTO, or click Live Screen — zero setup needed.';

  const renderPrimaryVoiceControls = (compactLayout = false) => (
    <div className={`flex flex-wrap items-center ${compactLayout ? 'justify-start' : 'justify-center'} gap-2`}>
      <button
        type="button"
        onClick={() => toggleVoice(false)}
        className={`inline-flex items-center gap-2 ${
          compactLayout ? 'min-h-[40px] px-3.5 py-1.5' : 'min-h-[44px] sm:min-h-[38px] px-4 py-2'
        } rounded-xl text-xs font-semibold transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          liveStreamStatus !== 'off'
            ? 'bg-[#EF4444]/20 text-[#FCA5A5] border border-[#EF4444]/40 hover:bg-[#EF4444]/30'
            : coreState === 'listening'
            ? 'bg-[#22C55E] text-[#050912] hover:bg-[#22C55E]/90'
            : coreState === 'speaking'
            ? 'bg-[#F59E0B] text-[#050912] hover:bg-[#F59E0B]/90'
            : coreState === 'thinking'
            ? 'bg-[#EF4444]/20 text-[#FCA5A5] border border-[#EF4444]/40 hover:bg-[#EF4444]/30'
            : 'bg-[#0F1E36] text-[#75ECFF] border border-[#00D9FF]/40 hover:border-[#00D9FF]'
        }`}
      >
        {liveStreamStatus !== 'off' ? (
          <>
            <MicOff className="w-3.5 h-3.5" />
            End Live Session
          </>
        ) : coreState === 'listening' ? (
          <>
            <MicOff className="w-3.5 h-3.5" />
            Stop Listening
          </>
        ) : coreState === 'speaking' ? (
          <>
            <VolumeX className="w-3.5 h-3.5" />
            Stop Speaking
          </>
        ) : coreState === 'thinking' ? (
          <>
            <X className="w-3.5 h-3.5" />
            Interrupt
          </>
        ) : (
          <>
            <Mic className="w-3.5 h-3.5" />
            Talk to PLUTO
          </>
        )}
      </button>

      <button
        type="button"
        onClick={() => void startLiveStreamVoice({ withScreen: true })}
        className={`inline-flex items-center gap-1.5 ${
          compactLayout ? 'px-3 py-1.5' : 'px-4 py-2'
        } rounded-xl text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          liveScreenActive
            ? 'bg-[#22C55E]/20 border-[#22C55E] text-[#22C55E]'
            : 'bg-[#00D9FF]/14 border-[#00D9FF]/45 text-[#75ECFF] hover:bg-[#00D9FF]/24 hover:border-[#00D9FF]'
        }`}
      >
        <Monitor className="w-3.5 h-3.5" />
        {liveScreenActive ? 'Live Screen: On' : compactLayout ? 'Live Screen' : 'Live Screen (Voice + Screen)'}
      </button>

      <button
        type="button"
        onClick={() => void startLiveStreamVoice({ withScreen: false })}
        className={`inline-flex items-center gap-1.5 ${
          compactLayout ? 'px-3 py-1.5' : 'px-3.5 py-2'
        } rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          liveStreamStatus !== 'off' && !liveScreenActive
            ? 'bg-[#22C55E]/20 border-[#22C55E] text-[#22C55E]'
            : 'bg-[#08101F]/80 border-[#00D9FF]/22 text-[#91A5BE] hover:text-[#75ECFF] hover:border-[#00D9FF]'
        }`}
      >
        <Radio className="w-3.5 h-3.5" />
        {liveStreamStatus === 'ready' && !liveScreenActive
          ? 'Voice Call: On'
          : liveStreamStatus === 'connecting' && !liveScreenActive
          ? 'Connecting…'
          : 'Voice Call'}
      </button>

      <button
        type="button"
        onClick={() => setLiveDialogue((v) => !v)}
        className={`${
          compactLayout ? 'px-2.5 py-1.5' : 'px-3 py-2'
        } rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          liveDialogue
            ? 'bg-[#0F1E36]/90 border-[#00D9FF]/30 text-[#75ECFF]'
            : 'bg-[#08101F]/80 border-[#00D9FF]/14 text-[#91A5BE] hover:text-[#F3F8FF]'
        }`}
      >
        {liveDialogue ? 'Hands-Free: On' : 'Hands-Free: Off'}
      </button>

      <button
        type="button"
        onClick={onToggleWakeWord}
        className={`${
          compactLayout ? 'px-2.5 py-1.5' : 'px-3 py-2'
        } rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          settings.wakeWordEnabled
            ? 'bg-[#0F1E36]/90 border-[#22C55E]/40 text-[#22C55E]'
            : 'bg-[#08101F]/80 border-[#00D9FF]/14 text-[#91A5BE] hover:text-[#F3F8FF]'
        }`}
      >
        {settings.wakeWordEnabled ? 'Wake Word: On' : 'Wake Word: Off'}
      </button>

      {(messages.length > 0 || Boolean(streamingReply)) && (
        <button
          type="button"
          onClick={() => setShowChatInterface((prev) => !prev)}
          className={`inline-flex items-center gap-1.5 ${
            compactLayout ? 'px-2.5 py-1.5' : 'px-3 py-2'
          } rounded-xl text-xs font-medium border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
            showChatView
              ? 'bg-[#00D9FF]/15 border-[#00D9FF]/45 text-[#75ECFF]'
              : 'bg-[#08101F]/80 border-[#00D9FF]/18 text-[#91A5BE] hover:text-[#75ECFF] hover:border-[#00D9FF]/45'
          }`}
        >
          <MessageSquare className="w-3.5 h-3.5" />
          {showChatView ? 'Hologram Stage' : `Show Chat (${messages.length})`}
        </button>
      )}
    </div>
  );

  const renderActiveTimers = (compactAlign = false) =>
    activeTimers.length > 0 ? (
      <div className={`flex flex-wrap items-center ${compactAlign ? 'justify-start' : 'justify-center mt-3.5'} gap-2`}>
        {activeTimers.map((tm) => (
          <div
            key={tm.id}
            className={`inline-flex items-center gap-2 px-3 py-1 rounded-xl border text-xs ${
              tm.completed
                ? 'bg-[#22C55E]/15 border-[#22C55E] text-[#22C55E]'
                : 'jarvis-surface border-[#00D9FF]/30 text-[#F3F8FF]'
            }`}
          >
            <Timer className="w-3.5 h-3.5 text-[#00D9FF]" />
            <span className="font-medium truncate max-w-[130px]">{tm.label}</span>
            <span className="font-mono-tabular text-[#75ECFF]">
              {tm.completed ? 'Done!' : formatTimerClock(tm.remainingSec)}
            </span>
            {!tm.completed && (
              <button
                type="button"
                onClick={() =>
                  setActiveTimers((prev) =>
                    prev.map((item) =>
                      item.id === tm.id ? { ...item, paused: !item.paused } : item
                    )
                  )
                }
                aria-label={tm.paused ? 'Resume timer' : 'Pause timer'}
                className="p-0.5 text-[#91A5BE] hover:text-[#F3F8FF] cursor-pointer"
              >
                {tm.paused ? <Play className="w-3 h-3" /> : <Pause className="w-3 h-3" />}
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                setActiveTimers((prev) => prev.filter((item) => item.id !== tm.id))
              }
              aria-label="Dismiss timer"
              className="p-0.5 text-[#91A5BE] hover:text-[#EF4444] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </div>
        ))}
      </div>
    ) : null;

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Pinned Compact PLUTO Bar ONLY when user explicitly opens the Chat Interface */}
      {showChatView && (
        <div className="shrink-0 border-b border-[#00D9FF]/16 bg-[#060C18]/92 backdrop-blur-md px-4 sm:px-8 py-3">
          <div className="max-w-3xl mx-auto flex items-center gap-4 sm:gap-6">
            <JarvisCore
              state={coreState}
              audioLevel={audioLevel}
              emotion={plutoEmotion}
              onCoreClick={() => toggleVoice(true)}
              compact
            />

            <div className="flex-1 min-w-0 space-y-2.5 text-left">
              <div>
                <p className="text-sm sm:text-base font-medium text-[#F3F8FF] line-clamp-2">
                  {statusHeadline}
                </p>
              </div>

              {renderPrimaryVoiceControls(true)}

              {liveScreenActive && (
                <div className="flex items-center justify-between gap-2.5 rounded-xl bg-[#071324] border border-[#00D9FF]/35 px-3 py-1.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <video
                      ref={liveScreenVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="w-16 h-10 rounded-md object-cover border border-[#00D9FF]/25 bg-[#050912] shrink-0"
                    />
                    <span className="text-xs font-medium text-[#75ECFF] truncate">
                      Live Screen active — PLUTO sees your screen
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => stopLiveStreamVoice()}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#EF4444]/18 text-[#FCA5A5] hover:bg-[#EF4444]/28 text-xs font-medium cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    Stop Screen
                  </button>
                </div>
              )}

              {renderActiveTimers(true)}
            </div>
          </div>
        </div>
      )}

      {/* Main scrollable command & holographic voice stage / chat area */}
      <div
        ref={messageScrollContainerRef}
        className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-4 sm:py-5"
      >
        <div
          className={`${
            showCockpitOverview ? 'max-w-5xl' : showVoiceStage ? 'max-w-4xl min-h-full flex flex-col justify-center' : 'max-w-3xl'
          } mx-auto space-y-5`}
        >
          {/* Dedicated Holographic Voice & Visual Identity Stage (displayed whenever talking to PLUTO) */}
          {(showCockpitOverview || showVoiceStage) && (
            <div
              className={`hud-panel rounded-2xl px-4 ${
                showVoiceStage ? 'py-7 sm:px-10 sm:py-9' : 'py-5 sm:px-8 sm:py-6'
              } flex flex-col items-center text-center`}
            >
              <JarvisCore
                state={coreState}
                audioLevel={audioLevel}
                emotion={plutoEmotion}
                onCoreClick={() => toggleVoice(true)}
                compact={false}
              />

              <div className="mt-2 max-w-xl">
                {showCockpitOverview && (
                  <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-[#F3F8FF] text-balance">
                    {getGreeting()}, {userName.split(' ')[0]}.
                  </h1>
                )}
                <p
                  className={`${
                    showCockpitOverview
                      ? 'mt-1 text-sm text-[#91A5BE]'
                      : 'mt-1 text-sm sm:text-base font-medium text-[#F3F8FF] line-clamp-3'
                  }`}
                >
                  {statusHeadline}
                </p>
                {(activeSpeaker || voiceProfiles.length > 0) && (
                  <button
                    type="button"
                    onClick={() => onNavigateSection?.('settings')}
                    className="mt-2 inline-flex items-center gap-1.5 text-[11px] text-[#75ECFF]/85 hover:text-[#75ECFF] transition-colors cursor-pointer"
                    title="Manage enrolled voice profiles in Settings"
                  >
                    <Users className="w-3 h-3" />
                    <span>
                      {activeSpeaker
                        ? activeSpeaker.enrollmentStage === 'ask_other_person'
                          ? 'Checking: Anyone else with you?'
                          : activeSpeaker.enrollmentStage === 'ask_other_person_name'
                          ? 'Asking who wants to talk…'
                          : activeSpeaker.enrollmentStage === 'invite_guest_speak'
                          ? `Listening for ${activeSpeaker.name}…`
                          : activeSpeaker.enrollmentStage === 'confirm_identity' &&
                            activeSpeaker.pendingCandidateName
                          ? `Confirming: Is that ${activeSpeaker.pendingCandidateName}?`
                          : activeSpeaker.isGuest
                          ? 'Speaker: Unknown guest — tap to manage'
                          : `Speaking with: ${activeSpeaker.name} (${formatRelationshipLabel(activeSpeaker.relationship)})${
                              activeSpeaker.confidence
                                ? ` · ${Math.round(activeSpeaker.confidence * 100)}%`
                                : ''
                            }`
                        : `Voice ID ready (${voiceProfiles.length} enrolled)`}
                    </span>
                  </button>
                )}
              </div>

              {liveScreenActive && (
                <div className="mt-3.5 w-full max-w-xl flex items-center justify-between gap-3 rounded-xl bg-[#071324] border border-[#00D9FF]/35 px-3.5 py-2.5 text-left">
                  <div className="flex items-center gap-3 min-w-0">
                    <video
                      ref={liveScreenVideoRef}
                      autoPlay
                      muted
                      playsInline
                      className="w-24 h-14 rounded-lg object-cover border border-[#00D9FF]/25 bg-[#050912] shrink-0"
                    />
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#75ECFF] truncate">
                        Live Screen Sharing Active
                      </p>
                      <p className="text-[11px] text-[#91A5BE] truncate">
                        {desktopAgent.activeOverlay &&
                        (!desktopAgent.activeOverlay.expiresAt ||
                          desktopAgent.activeOverlay.expiresAt > Date.now())
                          ? `Highlighting: ${desktopAgent.activeOverlay.label || 'Selected region'} (${desktopAgent.activeOverlay.x}, ${desktopAgent.activeOverlay.y})`
                          : 'PLUTO can see your screen and highlight buttons live.'}
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => stopLiveStreamVoice()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#EF4444]/18 border border-[#EF4444]/40 text-[#FCA5A5] hover:bg-[#EF4444]/28 text-xs font-medium cursor-pointer shrink-0 whitespace-nowrap"
                  >
                    <X className="w-3.5 h-3.5" />
                    Stop Screen
                  </button>
                </div>
              )}

              <div className="mt-4">{renderPrimaryVoiceControls(false)}</div>

              {/* Surface clickable 1-tap mobile & web quick links + Share from the latest voice reply */}
              {showVoiceStage &&
                latestAssistantMsg &&
                ((latestAssistantMsg.sources && latestAssistantMsg.sources.length > 0) ||
                  canWebShare) && (
                  <div className="mt-3.5 w-full max-w-xl flex flex-wrap items-center justify-center gap-2">
                    {latestAssistantMsg.sources?.map((src, idx) => {
                      const deviceUri = isDeviceSchemeUri(src.uri);
                      return (
                        <a
                          key={idx}
                          href={src.uri}
                          {...(deviceUri ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                          className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] px-3.5 py-2 rounded-xl bg-[#0A1324] border border-[#00D9FF]/35 text-xs font-medium text-[#75ECFF] hover:border-[#00D9FF] transition-colors max-w-xs truncate"
                        >
                          {renderSourceIcon(src.uri)}
                          <span className="truncate">{src.title}</span>
                        </a>
                      );
                    })}
                    {canWebShare && latestAssistantMsg.content && (
                      <button
                        type="button"
                        onClick={() => void handleShareText(latestAssistantMsg.content)}
                        className="inline-flex items-center gap-1.5 min-h-[44px] sm:min-h-[36px] px-3 py-2 rounded-xl bg-[#0A1324] border border-[#00D9FF]/22 text-xs text-[#91A5BE] hover:text-[#75ECFF] hover:border-[#00D9FF]/45 transition-colors cursor-pointer whitespace-nowrap shrink-0"
                      >
                        <Share2 className="w-3.5 h-3.5 shrink-0" />
                        <span>Share Reply</span>
                      </button>
                    )}
                  </div>
                )}

              {/* Direct Command Box right below PLUTO's Hologram & Waveform */}
              <div className="mt-4 w-full max-w-2xl space-y-2.5">
                {renderCommandAlerts()}
                {renderCommandForm(true)}
                {showCockpitOverview && (
                  <div className="flex flex-wrap items-center justify-center gap-2 pt-0.5 text-[11px] text-[#91A5BE]">
                    <span className="text-[#91A5BE]/70">Try:</span>
                    {[
                      { label: 'Open YouTube', cmd: 'Open YouTube' },
                      { label: 'Daily Briefing', cmd: 'Aaj ka daily briefing aur pending tasks bataiye' },
                      { label: '25m Focus Timer', cmd: 'Start 25 min pomodoro timer' },
                    ].map((q) => (
                      <button
                        key={q.label}
                        type="button"
                        onClick={() => void handleSubmitText(q.cmd)}
                        className="px-2.5 py-1 rounded-lg bg-[#0A1324] border border-[#00D9FF]/18 text-[#91A5BE] hover:text-[#75ECFF] hover:border-[#00D9FF]/45 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        {q.label}
                      </button>
                    ))}
                    {desktopAgent.paired && (
                      <button
                        type="button"
                        onClick={() => void handleLaptopAgentScreenshot()}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#22C55E]/12 border border-[#22C55E]/35 text-[#22C55E] hover:bg-[#22C55E]/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                      >
                        <Monitor className="w-3 h-3" />
                        Laptop Screen
                      </button>
                    )}
                  </div>
                )}
              </div>

              {renderActiveTimers(false)}
            </div>
          )}

          {/* Interactive Cockpit Bento Grid (Standby Mode before conversation starts) */}
          {showCockpitOverview && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {/* 1. AI Core & Zero-Token Efficiency */}
                <section className="hud-panel rounded-xl p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Cpu className="w-4 h-4 text-[#00D9FF]" />
                      <h2 className="font-display text-sm font-semibold text-[#F3F8FF]">
                        AI Core Overview
                      </h2>
                    </div>
                    {onNavigateSection && (
                      <button
                        type="button"
                        onClick={() => onNavigateSection('brain')}
                        className="inline-flex items-center gap-1 text-xs text-[#00D9FF] hover:text-[#75ECFF] cursor-pointer whitespace-nowrap"
                      >
                        Configure
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-1 border-t border-[#00D9FF]/10 text-xs">
                    <div>
                      <p className="text-[11px] text-[#91A5BE]">Brain Mode</p>
                      <p className="mt-0.5 font-medium text-[#F3F8FF] capitalize">
                        {settings.brainMode}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#91A5BE]">Mode</p>
                      {onNavigateSection ? (
                        <button
                          type="button"
                          onClick={() => onNavigateSection('computer')}
                          className={`mt-0.5 font-medium truncate cursor-pointer hover:underline ${
                            desktopAgent.paired
                              ? 'text-[#22C55E]'
                              : desktopAgent.reachable
                              ? 'text-[#75ECFF]'
                              : 'text-[#F3F8FF]'
                          }`}
                        >
                          {desktopAgent.paired
                            ? 'Laptop Paired'
                            : desktopAgent.reachable
                            ? 'Agent Detected'
                            : 'Browser Direct'}
                        </button>
                      ) : (
                        <p className="mt-0.5 font-medium text-[#F3F8FF]">
                          {desktopAgent.paired ? 'Laptop Paired' : 'Browser Direct'}
                        </p>
                      )}
                    </div>
                    <div>
                      <p className="text-[11px] text-[#91A5BE]">Tokens Saved</p>
                      <p className="mt-0.5 font-mono-tabular font-semibold text-[#22C55E]">
                        {quotaUsage.estimatedSavedTokens.toLocaleString()}
                      </p>
                    </div>
                    <div>
                      <p className="text-[11px] text-[#91A5BE]">Sessions</p>
                      <p className="mt-0.5 font-mono-tabular font-semibold text-[#75ECFF]">
                        {conversationsCount}
                      </p>
                    </div>
                  </div>
                </section>

                {/* 2. Memory Constellation Insights */}
                <section className="hud-panel rounded-xl p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Brain className="w-4 h-4 text-[#75ECFF]" />
                      <h2 className="font-display text-sm font-semibold text-[#F3F8FF]">
                        Memory Constellation
                      </h2>
                    </div>
                    {onNavigateSection && (
                      <button
                        type="button"
                        onClick={() => onNavigateSection('memory')}
                        className="inline-flex items-center gap-1 text-xs text-[#00D9FF] hover:text-[#75ECFF] cursor-pointer whitespace-nowrap"
                      >
                        Memory Map
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <div className="flex items-center gap-4 pt-1 border-t border-[#00D9FF]/10">
                    <svg
                      viewBox="0 0 240 68"
                      className="w-44 h-14 shrink-0"
                      aria-hidden="true"
                    >
                      {constellationPoints.map((pt, idx) => {
                        if (idx === 0) return null;
                        const prev = constellationPoints[idx - 1];
                        return (
                          <line
                            key={`l-${idx}`}
                            x1={prev.x}
                            y1={prev.y}
                            x2={pt.x}
                            y2={pt.y}
                            stroke={pt.active ? '#00D9FF' : '#91A5BE'}
                            strokeOpacity={pt.active ? 0.42 : 0.16}
                            strokeWidth="1.2"
                          />
                        );
                      })}
                      {constellationPoints.map((pt, idx) => (
                        <circle
                          key={`c-${idx}`}
                          cx={pt.x}
                          cy={pt.y}
                          r={pt.active ? 3.2 : 2.2}
                          fill={pt.active ? '#75ECFF' : '#91A5BE'}
                          fillOpacity={pt.active ? 0.92 : 0.3}
                        />
                      ))}
                    </svg>

                    <div className="min-w-0 flex-1 space-y-1 text-xs">
                      <div className="flex items-baseline gap-2">
                        <span className="font-mono-tabular text-lg font-semibold text-[#F3F8FF]">
                          {memories.length}
                        </span>
                        <span className="text-[11px] text-[#91A5BE]">
                          stored · {pinnedMemoriesCount} pinned
                        </span>
                      </div>
                      <p className="text-[11px] text-[#91A5BE] truncate">
                        {memories[0]?.content || 'Share facts naturally and PLUTO remembers.'}
                      </p>
                    </div>
                  </div>
                </section>

                {/* 3. Mission Queue & Approvals */}
                <section className="hud-panel rounded-xl p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <CheckSquare className="w-4 h-4 text-[#3B82F6]" />
                      <h2 className="font-display text-sm font-semibold text-[#F3F8FF]">
                        Mission Timeline
                      </h2>
                    </div>
                    {onNavigateSection && (
                      <button
                        type="button"
                        onClick={() => onNavigateSection('tasks')}
                        className="inline-flex items-center gap-1 text-xs text-[#00D9FF] hover:text-[#75ECFF] cursor-pointer whitespace-nowrap"
                      >
                        Full Queue
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  <div className="divide-y divide-[#00D9FF]/10 border-t border-[#00D9FF]/10 text-xs">
                    {openTasks.length === 0 ? (
                      <p className="pt-2.5 text-[#91A5BE]">
                        All clear — ask PLUTO to create a task or reminder anytime.
                      </p>
                    ) : (
                      openTasks.slice(0, 3).map((t) => (
                        <div
                          key={t.id}
                          className="py-2 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <p className="text-[#F3F8FF] font-medium truncate">{t.title}</p>
                            <p className="text-[11px] text-[#91A5BE]">
                              {t.priority} priority · {t.targetPlatform}
                            </p>
                          </div>
                          {t.status === 'awaiting_approval' && onApproveTask ? (
                            <button
                              type="button"
                              onClick={() => void onApproveTask(t.id)}
                              className="px-2.5 py-1 rounded-md bg-[#22C55E]/15 text-[#22C55E] hover:bg-[#22C55E]/25 text-[11px] font-medium cursor-pointer shrink-0 whitespace-nowrap"
                            >
                              Approve
                            </button>
                          ) : (
                            <span className="font-mono-tabular text-[11px] text-[#00D9FF] shrink-0 whitespace-nowrap">
                              {t.status === 'in_progress' ? 'Active' : 'Pending'}
                            </span>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </section>

                {/* 4. Smart Home & Quick Commands */}
                <section className="hud-panel rounded-xl p-4 flex flex-col justify-between gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Lightbulb className="w-4 h-4 text-[#F59E0B]" />
                      <h2 className="font-display text-sm font-semibold text-[#F3F8FF]">
                        Smart Environment
                      </h2>
                    </div>
                    {onNavigateSection && (
                      <button
                        type="button"
                        onClick={() => onNavigateSection('smarthome')}
                        className="inline-flex items-center gap-1 text-xs text-[#00D9FF] hover:text-[#75ECFF] cursor-pointer whitespace-nowrap"
                      >
                        {activeSmartDevices.length}/{smartDevices.length} On
                        <ArrowRight className="w-3 h-3" />
                      </button>
                    )}
                  </div>

                  {smartDevices.length > 0 ? (
                    <div className="grid grid-cols-2 gap-2 pt-1 border-t border-[#00D9FF]/10">
                      {smartDevices.slice(0, 4).map((sd) => (
                        <button
                          key={sd.id}
                          type="button"
                          onClick={() => void onToggleSmartDevice?.(sd.id, !sd.isOn)}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-lg border text-left text-xs transition-colors cursor-pointer ${
                            sd.isOn
                              ? 'bg-[#0F2438] border-[#00D9FF]/35 text-[#F3F8FF]'
                              : 'bg-[#08101F]/70 border-[#00D9FF]/12 text-[#91A5BE] hover:text-[#F3F8FF]'
                          }`}
                        >
                          <span className="truncate font-medium">{sd.name}</span>
                          <span
                            className={`font-mono-tabular text-[11px] shrink-0 ${
                              sd.isOn ? 'text-[#22C55E]' : 'text-[#91A5BE]'
                            }`}
                          >
                            {sd.isOn ? 'ON' : 'OFF'}
                          </span>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="pt-2.5 border-t border-[#00D9FF]/10 text-xs text-[#91A5BE]">
                      No smart devices linked yet — add lights or thermostats in Smart Home.
                    </p>
                  )}
                </section>
              </div>

              {/* Starter Prompts */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {STARTER_PROMPTS.map((prompt) => (
                  <button
                    key={prompt}
                    type="button"
                    onClick={() => handleSubmitText(prompt)}
                    className="group flex items-center justify-between gap-3 text-left px-4 py-3 rounded-xl jarvis-surface hover:border-[#00D9FF]/45 transition-colors text-xs text-[#F3F8FF] leading-relaxed cursor-pointer"
                  >
                    <span className="line-clamp-2">{prompt}</span>
                    <ArrowRight className="w-3.5 h-3.5 text-[#91A5BE] group-hover:text-[#00D9FF] shrink-0 transition-colors" />
                  </button>
                ))}
              </div>
            </>
          )}

          {/* Conversation Messages (ONLY rendered when user opens Chat or submits text) */}
          {showChatView && (
            <div className="space-y-4 pt-1">
              {messages.map((msg) => {
                const isUser = msg.role === 'user';
                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isUser ? 'items-end' : 'items-start'}`}
                  >
                    <div
                      className={`max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed ${
                        isUser
                          ? 'bg-[#3B82F6]/20 border border-[#3B82F6]/38 text-[#F3F8FF]'
                          : 'jarvis-glass text-[#F3F8FF]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-4 mb-1">
                        <span className="text-[11px] font-medium text-[#91A5BE]">
                          {isUser ? userName.split(' ')[0] : 'PLUTO'}
                        </span>
                        {!isUser && (
                          <div className="flex items-center gap-2.5">
                            {canWebShare && msg.content && (
                              <button
                                type="button"
                                onClick={() => void handleShareText(msg.content)}
                                title="Share response"
                                aria-label="Share response"
                                className="text-[#91A5BE] hover:text-[#00D9FF] cursor-pointer"
                              >
                                <Share2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => speakText(msg.content, { allowBrowserFallback: true })}
                              title="Speak response"
                              aria-label="Speak response"
                              className="text-[#91A5BE] hover:text-[#00D9FF] cursor-pointer"
                            >
                              <Volume2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </div>

                      {isUser ? (
                        <div className="whitespace-pre-wrap break-words">{msg.content}</div>
                      ) : (
                        <RichMessageContent content={msg.content} />
                      )}

                      {/* Multi-step Tool Executions */}
                      {msg.actions && msg.actions.length > 0 && (
                        <div className="mt-3 pt-2.5 border-t border-[#00D9FF]/15 space-y-1.5">
                          <p className="text-[11px] font-medium text-[#75ECFF]">
                            Executed Operations
                          </p>
                          {msg.actions.map((act, i) => (
                            <div
                              key={i}
                              className="flex items-center justify-between gap-2 text-xs text-[#91A5BE]"
                            >
                              <span className="flex items-center gap-1.5 min-w-0">
                                <CheckCircle2 className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
                                <span className="truncate text-[#F3F8FF]">{act.summary}</span>
                              </span>
                              <span className="font-mono-tabular text-[11px] text-[#00D9FF] shrink-0">
                                {act.status}
                              </span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Grounded Web Sources & Quick Launch Links */}
                      {msg.sources && msg.sources.length > 0 && (
                        <div className="mt-3 pt-2.5 border-t border-[#00D9FF]/15 space-y-1">
                          <p className="text-[11px] font-medium text-[#91A5BE]">
                            Quick Links &amp; Verified Sources
                          </p>
                          <div className="flex flex-col gap-1.5">
                            {msg.sources.map((src, idx) => {
                              const deviceUri = isDeviceSchemeUri(src.uri);
                              return (
                                <a
                                  key={idx}
                                  href={src.uri}
                                  {...(deviceUri ? {} : { target: '_blank', rel: 'noopener noreferrer' })}
                                  className="inline-flex items-center gap-1.5 min-h-[36px] text-xs text-[#00D9FF] hover:text-[#75ECFF] truncate"
                                >
                                  {renderSourceIcon(src.uri)}
                                  <span className="truncate">{src.title}</span>
                                </a>
                              );
                            })}
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                );
              })}

              {streamingReply && (
                <div className="flex flex-col items-start">
                  <div className="max-w-[88%] rounded-2xl px-4 py-3 text-sm leading-relaxed jarvis-glass text-[#F3F8FF]">
                    <div className="flex items-center justify-between gap-4 mb-1">
                      <span className="text-[11px] font-medium text-[#00D9FF]">PLUTO</span>
                    </div>
                    <RichMessageContent content={streamingReply} isStreaming />
                  </div>
                </div>
              )}

              <div ref={messagesEndRef} />
            </div>
          )}
        </div>
      </div>

      {/* Bottom Command Input Dock (shown only in Chat view) */}
      {showChatView && (
        <div className="shrink-0 border-t border-[#00D9FF]/14 bg-[#060B15]/92 backdrop-blur-md px-4 sm:px-8 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
          <div className="max-w-3xl mx-auto space-y-2.5">
            {renderCommandAlerts()}

            {/* Quick Productivity Actions */}
            <div className="flex items-center gap-2 overflow-x-auto pb-0.5 no-scrollbar">
              {[
                { label: 'Teach Me', cmd: 'Teach me a core coding or tech concept step by step — ask what topic I want to learn and my level' },
                { label: 'Debug Code', cmd: 'Help me debug or review code — tell me to paste my code or error message' },
                { label: 'Quiz Me', cmd: 'Start an interactive coding & technology quiz with one question at a time' },
                { label: 'Daily Briefing', cmd: 'Aaj ka daily briefing aur pending tasks bataiye' },
                { label: 'Focus Mode', cmd: 'Switch smart home to focus mode' },
                { label: '25m Pomodoro', cmd: 'Start 25 min pomodoro timer' },
              ].map((item) => (
                <button
                  key={item.label}
                  type="button"
                  onClick={() => void handleSubmitText(item.cmd)}
                  disabled={coreState === 'thinking'}
                  className="px-2.5 py-1 rounded-lg bg-[#0A1324] border border-[#00D9FF]/18 text-[11px] text-[#91A5BE] hover:text-[#75ECFF] hover:border-[#00D9FF]/45 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40"
                >
                  {item.label}
                </button>
              ))}
              {desktopAgent.paired && (
                <button
                  type="button"
                  onClick={() => void handleLaptopAgentScreenshot()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#22C55E]/12 border border-[#22C55E]/35 text-[11px] text-[#22C55E] hover:bg-[#22C55E]/20 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <Monitor className="w-3 h-3" />
                  Laptop Screen
                </button>
              )}
            </div>

            {renderCommandForm(false)}
          </div>
        </div>
      )}
    </div>
  );
};
