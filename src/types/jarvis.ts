export type NavSection =
  | 'home'
  | 'new_chat'
  | 'history'
  | 'brain'
  | 'memory'
  | 'computer'
  | 'vision'
  | 'tasks'
  | 'smarthome'
  | 'devices'
  | 'settings';

export type CoreState = 'idle' | 'listening' | 'identifying' | 'thinking' | 'speaking' | 'interrupted';

export interface JarvisSettings {
  brainMode: 'hybrid' | 'online' | 'local';
  onlineModel: string;
  localEndpoint: string;
  localModel: string;
  thinkingLevel: 'LOW' | 'MEDIUM' | 'HIGH';
  groundingEnabled: boolean;
  languageMode: 'hinglish_auto' | 'english' | 'hindi';
  voiceName: 'Charon' | 'Fenrir' | 'Puck' | 'Kore' | 'Zephyr';
  voiceStyle: string;
  voiceRate: number;
  autoSpeak: boolean;
  wakeWordEnabled: boolean;
  requireCommandApproval: boolean;
  memoryEnabled: boolean;
  memoryAutoCapture: boolean;
  proactiveMode: boolean;
  voiceHighThreshold?: number;
  voiceMediumThreshold?: number;
}

export const DEFAULT_JARVIS_SETTINGS: JarvisSettings = {
  brainMode: 'hybrid',
  onlineModel: 'smart-auto',
  localEndpoint: 'http://localhost:11434',
  localModel: 'llama3.2:latest',
  thinkingLevel: 'LOW',
  groundingEnabled: false,
  languageMode: 'hinglish_auto',
  voiceName: 'Charon',
  voiceStyle: 'Warm, natural Indian English & Hinglish accent with authentic Hindi pronunciation and conversational rhythm',
  voiceRate: 1.05,
  autoSpeak: true,
  wakeWordEnabled: true,
  requireCommandApproval: true,
  memoryEnabled: true,
  memoryAutoCapture: true,
  proactiveMode: true,
  voiceHighThreshold: 0.7,
  voiceMediumThreshold: 0.48,
};

export interface UserProfile {
  uid: string;
  displayName: string;
  email?: string;
  settings: JarvisSettings;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ConversationThread {
  id: string;
  ownerId: string;
  title: string;
  lastMessagePreview: string;
  platform: 'web' | 'desktop' | 'mobile';
  messageCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExecutedActionRecord {
  tool: string;
  summary: string;
  status: string;
}

export interface GroundingSource {
  title: string;
  uri: string;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  ownerId: string;
  role: 'user' | 'assistant';
  content: string;
  actions?: ExecutedActionRecord[];
  sources?: GroundingSource[];
  hasImage?: boolean;
  createdAt?: unknown;
}

export type MemoryCategory = 'preference' | 'fact' | 'contact' | 'routine' | 'project';

export interface MemoryItem {
  id: string;
  ownerId: string;
  category: MemoryCategory;
  content: string;
  importance: 'normal' | 'high';
  pinned: boolean;
  source: 'manual' | 'auto';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type TaskStatus = 'pending' | 'awaiting_approval' | 'in_progress' | 'completed' | 'rejected';

export interface TaskItem {
  id: string;
  ownerId: string;
  title: string;
  description: string;
  status: TaskStatus;
  priority: 'low' | 'medium' | 'high';
  targetPlatform: 'web' | 'desktop' | 'mobile' | 'smart_home';
  actionType: 'task' | 'reminder' | 'desktop_command' | 'mobile_action';
  commandPayload?: string;
  steps: string[];
  dueAt?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface DeviceNode {
  id: string;
  ownerId: string;
  name: string;
  platform: 'desktop' | 'mobile' | 'web';
  os: string;
  status: 'online' | 'standby' | 'offline';
  localAiReady: boolean;
  capabilities: string[];
  lastSeenAt?: unknown;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface SmartDevice {
  id: string;
  ownerId: string;
  name: string;
  room: string;
  category: 'lighting' | 'climate' | 'security' | 'media' | 'power';
  isOn: boolean;
  level: number;
  mode: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface VisionLog {
  id: string;
  ownerId: string;
  title: string;
  prompt: string;
  analysis: string;
  imageLabel: string;
  createdAt?: unknown;
}

export interface ActivityEvent {
  id: string;
  ownerId: string;
  type: 'automation' | 'memory' | 'vision' | 'device' | 'system';
  title: string;
  detail: string;
  level: 'info' | 'success' | 'warning';
  read: boolean;
  createdAt?: unknown;
}

export interface AppPermission {
  id: string;
  ownerId: string;
  appName: string;
  category: string;
  accessLevel: 'auto' | 'ask' | 'blocked';
  executableHint: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type VoiceRelationship = 'self' | 'wife' | 'husband' | 'family' | 'friend' | 'guest';

export type VoiceConsentStatus = 'granted' | 'pending' | 'revoked';

export interface VoiceProfile {
  id: string;
  ownerId: string;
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
  createdAt?: unknown;
  updatedAt?: unknown;
}

export type VoiceEnrollmentStage =
  | 'ask_other_person'
  | 'ask_other_person_name'
  | 'invite_guest_speak'
  | 'ask_name'
  | 'ask_consent'
  | 'consent_saved'
  | 'consent_declined'
  | 'confirm_identity';

export interface InterruptedContextInfo {
  speakerName?: string;
  topicSummary?: string;
  pausedText?: string;
}

export interface ActiveSpeakerInfo {
  profileId?: string;
  speakerId?: string;
  name: string;
  relationship: VoiceRelationship;
  notes?: string;
  isPrimary: boolean;
  confidence?: number;
  isGuest?: boolean;
  justLearned?: boolean;
  pendingCandidateName?: string;
  enrollmentStage?: VoiceEnrollmentStage;
  interruptedContext?: InterruptedContextInfo;
}

// Validation limits synchronized 1:1 with firebase-blueprint.json & firestore.rules
export const LIMITS = {
  DISPLAY_NAME: 120,
  TITLE: 160,
  TASK_TITLE: 200,
  TASK_DESC: 1200,
  MESSAGE_CONTENT: 16000,
  MEMORY_CONTENT: 1000,
  PREVIEW: 400,
  COMMAND_PAYLOAD: 500,
  ACTIVITY_DETAIL: 500,
  VISION_ANALYSIS: 8000,
  VOICE_SPEAKER_ID: 80,
  VOICE_NAME: 80,
  VOICE_NOTES: 400,
  VOICE_FINGERPRINT: 4000,
  VOICE_DATE: 64,
  MAX_ARRAY_ITEMS: 10,
} as const;
