import { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  db,
  handleFirestoreError,
  OperationType,
  testConnection,
} from '../lib/firebase';
import {
  getQuotaPressureRatio,
  loadQuotaPrefs,
  recordQuotaUsage,
} from '../lib/quotaTracker';
import {
  extractAutoLearnMemories,
  isCacheableFactualTurn,
  saveLearnedKnowledgeEntry,
  tryZeroTokenMemoryOrCacheRecall,
} from '../lib/plutoMemoryEngine';
import {
  encodeGuiTaskPayload,
  extractBrowserLaunchLink,
  hasExplicitDeviceActionIntent,
  isBasicSafeCommand,
  parseGuiTaskPayload,
  parseVoiceApprovalIntent,
  type ParsedGuiTaskPayload,
} from '../lib/commandPolicy';
import {
  detectUserEmotion,
  inferEmotionFromReply,
  isPlutoEmotion,
  mapUserEmotionToPlutoMood,
  type PlutoEmotion,
} from '../lib/emotionEngine';
import {
  executeOnDesktopAgent,
  getDesktopAgentState,
  showDesktopOverlay,
} from '../lib/desktopAgentBridge';
import {
  formatRelationshipLabel,
  generateSpeakerId,
  isLikelyValidPersonName,
  loadVoiceProfilesCache,
  saveVoiceProfilesCache,
} from '../lib/voiceIdentity';
import { decryptFingerprint, encryptFingerprint } from '../lib/voiceCrypto';
import {
  DEFAULT_JARVIS_SETTINGS,
  LIMITS,
  type ActiveSpeakerInfo,
  type ActivityEvent,
  type AppPermission,
  type ChatMessage,
  type ConversationThread,
  type DeviceNode,
  type ExecutedActionRecord,
  type GroundingSource,
  type JarvisSettings,
  type MemoryCategory,
  type MemoryItem,
  type SmartDevice,
  type TaskItem,
  type TaskStatus,
  type UserProfile,
  type VisionLog,
  type VoiceConsentStatus,
  type VoiceProfile,
  type VoiceRelationship,
} from '../types/jarvis';

function clamp(text: string, max: number): string {
  return text.trim().slice(0, max);
}

function containsSensitiveCredential(text: string): boolean {
  const s = text.trim();
  if (!s) return false;
  return (
    /\b(password|passcode|pin code|secret key|private key|api[_ ]?key|access[_ ]?token|refresh[_ ]?token|bearer\s+[a-z0-9._-]+|cvv|credit card|debit card)\b/i.test(
      s
    ) ||
    /\b(sk-[a-zA-Z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[0-9A-Za-z]{20,}|xox[baprs]-[0-9A-Za-z-]{10,})\b/.test(
      s
    )
  );
}

export function useJarvisStore() {
  const [authReady, setAuthReady] = useState(false);
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [firebaseOnline, setFirebaseOnline] = useState(true);

  const [conversations, setConversations] = useState<ConversationThread[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [tasks, setTasks] = useState<TaskItem[]>([]);
  const [devices, setDevices] = useState<DeviceNode[]>([]);
  const [smartDevices, setSmartDevices] = useState<SmartDevice[]>([]);
  const [visionLogs, setVisionLogs] = useState<VisionLog[]>([]);
  const [activities, setActivities] = useState<ActivityEvent[]>([]);
  const [appPermissions, setAppPermissions] = useState<AppPermission[]>([]);
  const [voiceProfiles, setVoiceProfiles] = useState<VoiceProfile[]>(() =>
    loadVoiceProfilesCache()
  );
  const [activeSpeaker, setActiveSpeaker] = useState<ActiveSpeakerInfo | null>(null);

  useEffect(() => {
    testConnection().then(setFirebaseOnline);
    const unsubscribe = onAuthStateChanged(auth, (firebaseUser) => {
      setUser(firebaseUser);
      setAuthReady(true);
    });
    return unsubscribe;
  }, []);

  // Bootstrap user profile and initial workspace nodes once for a brand-new user
  useEffect(() => {
    if (!authReady || !user) {
      setProfile(null);
      return;
    }

    const uid = user.uid;
    let cancelled = false;

    const ensureProfile = async () => {
      const userRef = doc(db, 'users', uid);
      try {
        const snap = await getDoc(userRef);
        if (cancelled) return;
        if (!snap.exists()) {
          const displayName = clamp(
            user.displayName || user.email?.split('@')[0] || 'Operator',
            LIMITS.DISPLAY_NAME
          );
          const batch = writeBatch(db);
          batch.set(userRef, {
            uid,
            displayName,
            ...(user.email ? { email: user.email.slice(0, 200) } : {}),
            settings: DEFAULT_JARVIS_SETTINGS,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const webDeviceRef = doc(collection(db, 'devices'));
          batch.set(webDeviceRef, {
            ownerId: uid,
            name: 'Web Command Center',
            platform: 'web',
            os: typeof navigator !== 'undefined' ? navigator.platform.slice(0, 80) || 'Browser' : 'Browser',
            status: 'online',
            localAiReady: false,
            capabilities: ['voice', 'vision', 'cloud_ai', 'sync'],
            lastSeenAt: serverTimestamp(),
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const lightRef = doc(collection(db, 'smartDevices'));
          batch.set(lightRef, {
            ownerId: uid,
            name: 'Workshop Main Array',
            room: 'Workshop',
            category: 'lighting',
            isOn: true,
            level: 75,
            mode: 'cool',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const climateRef = doc(collection(db, 'smartDevices'));
          batch.set(climateRef, {
            ownerId: uid,
            name: 'Lab Climate Control',
            room: 'Workshop',
            category: 'climate',
            isOn: true,
            level: 68,
            mode: 'eco',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const permRef = doc(collection(db, 'appPermissions'));
          batch.set(permRef, {
            ownerId: uid,
            appName: 'Visual Studio Code',
            category: 'Development',
            accessLevel: 'auto',
            executableHint: 'code',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const permTermRef = doc(collection(db, 'appPermissions'));
          batch.set(permTermRef, {
            ownerId: uid,
            appName: 'System Terminal',
            category: 'Shell',
            accessLevel: 'ask',
            executableHint: 'terminal',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          const permBrowserRef = doc(collection(db, 'appPermissions'));
          batch.set(permBrowserRef, {
            ownerId: uid,
            appName: 'Web Browser',
            category: 'Browser',
            accessLevel: 'auto',
            executableHint: 'browser',
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

          await batch.commit();
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.WRITE, `users/${uid}`);
      }
    };

    ensureProfile();

    const unsubProfile = onSnapshot(
      doc(db, 'users', uid),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data() as UserProfile;
          setProfile({
            ...data,
            settings: { ...DEFAULT_JARVIS_SETTINGS, ...(data.settings || {}) },
          });
        }
      },
      (err) => handleFirestoreError(err, OperationType.GET, `users/${uid}`)
    );

    return () => {
      cancelled = true;
      unsubProfile();
    };
  }, [authReady, user]);

  // Synchronized collections listeners (all gated, scoped by ownerId, and bounded)
  useEffect(() => {
    if (!authReady || !user) {
      setConversations([]);
      setMemories([]);
      setTasks([]);
      setDevices([]);
      setSmartDevices([]);
      setVisionLogs([]);
      setActivities([]);
      setAppPermissions([]);
      return;
    }

    const uid = user.uid;

    const unsubConversations = onSnapshot(
      query(
        collection(db, 'conversations'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(30)
      ),
      (snap) => {
        const items = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ConversationThread, 'id'>),
        }));
        setConversations(items);
        setActiveConversationId((prev) => {
          if (prev && items.some((i) => i.id === prev)) return prev;
          return items[0]?.id ?? null;
        });
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'conversations')
    );

    const unsubMemories = onSnapshot(
      query(
        collection(db, 'memories'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(60)
      ),
      (snap) => {
        setMemories(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<MemoryItem, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'memories')
    );

    const unsubTasks = onSnapshot(
      query(
        collection(db, 'tasks'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(50)
      ),
      (snap) => {
        setTasks(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<TaskItem, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'tasks')
    );

    const unsubDevices = onSnapshot(
      query(
        collection(db, 'devices'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(20)
      ),
      (snap) => {
        setDevices(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<DeviceNode, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'devices')
    );

    const unsubSmart = onSnapshot(
      query(
        collection(db, 'smartDevices'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(30)
      ),
      (snap) => {
        setSmartDevices(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<SmartDevice, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'smartDevices')
    );

    const unsubVision = onSnapshot(
      query(
        collection(db, 'visionLogs'),
        where('ownerId', '==', uid),
        orderBy('createdAt', 'desc'),
        limit(25)
      ),
      (snap) => {
        setVisionLogs(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<VisionLog, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'visionLogs')
    );

    const unsubActivities = onSnapshot(
      query(
        collection(db, 'activities'),
        where('ownerId', '==', uid),
        orderBy('createdAt', 'desc'),
        limit(25)
      ),
      (snap) => {
        setActivities(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ActivityEvent, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'activities')
    );

    const unsubPerms = onSnapshot(
      query(
        collection(db, 'appPermissions'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(30)
      ),
      (snap) => {
        setAppPermissions(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<AppPermission, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'appPermissions')
    );

    let voiceSnapshotActive = true;
    const unsubVoiceProfiles = onSnapshot(
      query(
        collection(db, 'voiceProfiles'),
        where('ownerId', '==', uid),
        orderBy('updatedAt', 'desc'),
        limit(20)
      ),
      async (snap) => {
        const rawItems = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<VoiceProfile, 'id'>),
        }));
        // Keep localStorage cache encrypted (raw envelopes from Firestore)
        saveVoiceProfilesCache(rawItems);
        // Decrypt voice embeddings in memory for low-latency local matching
        const decryptedItems = await Promise.all(
          rawItems.map(async (item) => {
            const plain = await decryptFingerprint(item.fingerprintJson, uid);
            return {
              ...item,
              consentStatus: item.consentStatus ?? 'granted',
              fingerprintJson: plain || item.fingerprintJson,
            };
          })
        );
        // Filter out any corrupted non-name guest profiles (e.g. "Chahta", "Le Rahe") while keeping primary owner profiles intact
        const cleanItems = decryptedItems.filter(
          (item) => item.isPrimary || isLikelyValidPersonName(item.name)
        );
        if (voiceSnapshotActive) {
          setVoiceProfiles(cleanItems);
        }
      },
      (err) => handleFirestoreError(err, OperationType.LIST, 'voiceProfiles')
    );

    return () => {
      voiceSnapshotActive = false;
      unsubConversations();
      unsubMemories();
      unsubTasks();
      unsubDevices();
      unsubSmart();
      unsubVision();
      unsubActivities();
      unsubPerms();
      unsubVoiceProfiles();
    };
  }, [authReady, user]);

  // Active conversation messages listener
  useEffect(() => {
    if (!authReady || !user || !activeConversationId) {
      setMessages([]);
      return;
    }

    const path = `conversations/${activeConversationId}/messages`;
    const unsubMessages = onSnapshot(
      query(collection(db, path), orderBy('createdAt', 'asc'), limit(100)),
      (snap) => {
        setMessages(
          snap.docs.map((d) => ({
            id: d.id,
            ...(d.data() as Omit<ChatMessage, 'id'>),
          }))
        );
      },
      (err) => handleFirestoreError(err, OperationType.LIST, path)
    );

    return unsubMessages;
  }, [authReady, user, activeConversationId]);

  const settings = profile?.settings ?? DEFAULT_JARVIS_SETTINGS;

  const logActivity = useCallback(
    async (
      type: ActivityEvent['type'],
      title: string,
      detail: string,
      level: ActivityEvent['level'] = 'info'
    ) => {
      if (!user) return;
      try {
        await addDoc(collection(db, 'activities'), {
          ownerId: user.uid,
          type,
          title: clamp(title, LIMITS.TITLE) || 'Activity',
          detail: clamp(detail, LIMITS.ACTIVITY_DETAIL),
          level,
          read: false,
          createdAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'activities');
      }
    },
    [user]
  );

  const createConversation = useCallback(
    async (initialTitle = 'New Command Session') => {
      if (!user) return null;
      try {
        const ref = await addDoc(collection(db, 'conversations'), {
          ownerId: user.uid,
          title: clamp(initialTitle, LIMITS.TITLE) || 'New Command Session',
          lastMessagePreview: 'Ready for directives.',
          platform: 'web',
          messageCount: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setActiveConversationId(ref.id);
        return ref.id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'conversations');
      }
    },
    [user]
  );

  const deleteConversation = useCallback(
    async (conversationId: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'conversations', conversationId));
        if (activeConversationId === conversationId) {
          setActiveConversationId(null);
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `conversations/${conversationId}`);
      }
    },
    [user, activeConversationId]
  );

  const saveMemory = useCallback(
    async (
      category: MemoryCategory,
      content: string,
      importance: 'normal' | 'high' = 'normal',
      source: 'manual' | 'auto' = 'manual',
      pinned = false
    ) => {
      if (!user || !content.trim()) return;
      try {
        await addDoc(collection(db, 'memories'), {
          ownerId: user.uid,
          category,
          content: clamp(content, LIMITS.MEMORY_CONTENT),
          importance,
          pinned,
          source,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'memories');
      }
    },
    [user]
  );

  const updateMemory = useCallback(
    async (
      id: string,
      patch: Partial<Pick<MemoryItem, 'category' | 'content' | 'importance' | 'pinned'>>
    ) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'memories', id), {
          ...(patch.category ? { category: patch.category } : {}),
          ...(patch.content !== undefined
            ? { content: clamp(patch.content, LIMITS.MEMORY_CONTENT) }
            : {}),
          ...(patch.importance ? { importance: patch.importance } : {}),
          ...(patch.pinned !== undefined ? { pinned: patch.pinned } : {}),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `memories/${id}`);
      }
    },
    [user]
  );

  const deleteMemory = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'memories', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `memories/${id}`);
      }
    },
    [user]
  );

  const createTask = useCallback(
    async (input: {
      title: string;
      description?: string;
      status?: TaskStatus;
      priority?: 'low' | 'medium' | 'high';
      targetPlatform?: 'web' | 'desktop' | 'mobile' | 'smart_home';
      actionType?: 'task' | 'reminder' | 'desktop_command' | 'mobile_action';
      commandPayload?: string;
      steps?: string[];
      dueAt?: string;
    }): Promise<string | null> => {
      if (!user || !input.title.trim()) return null;
      const cleanSteps = (input.steps || [])
        .filter((s) => typeof s === 'string' && s.trim().length > 0)
        .slice(0, LIMITS.MAX_ARRAY_ITEMS)
        .map((s) => s.trim().slice(0, 240));
      try {
        const ref = await addDoc(collection(db, 'tasks'), {
          ownerId: user.uid,
          title: clamp(input.title, LIMITS.TASK_TITLE),
          description: clamp(input.description || '', LIMITS.TASK_DESC),
          status: input.status || 'pending',
          priority: input.priority || 'medium',
          targetPlatform: input.targetPlatform || 'web',
          actionType: input.actionType || 'task',
          ...(input.commandPayload
            ? { commandPayload: clamp(input.commandPayload, LIMITS.COMMAND_PAYLOAD) }
            : {}),
          steps: cleanSteps,
          ...(input.dueAt ? { dueAt: input.dueAt.slice(0, 64) } : {}),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        return ref.id;
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'tasks');
        return null;
      }
    },
    [user]
  );

  const updateTaskStatus = useCallback(
    async (id: string, status: TaskStatus) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'tasks', id), {
          status,
          updatedAt: serverTimestamp(),
        });
        if (status === 'in_progress' && getDesktopAgentState().paired) {
          const target = tasks.find((t) => t.id === id);
          if (target && target.actionType === 'desktop_command' && target.commandPayload) {
            const guiSpec = parseGuiTaskPayload(target.commandPayload);
            if (guiSpec) {
              const execRes = await executeOnDesktopAgent({
                appName: 'Desktop GUI',
                command: target.title,
                actionKind: guiSpec.actionKind,
                gui: guiSpec.gui,
                approved: true,
              });
              if (execRes.executed) {
                await updateDoc(doc(db, 'tasks', id), {
                  status: 'completed',
                  updatedAt: serverTimestamp(),
                });
                await logActivity(
                  'automation',
                  'Executed GUI Control on Laptop',
                  execRes.detail || target.title,
                  'success'
                );
              } else {
                await updateDoc(doc(db, 'tasks', id), {
                  status: execRes.takeover || execRes.killed ? 'awaiting_approval' : 'rejected',
                  updatedAt: serverTimestamp(),
                });
                await logActivity(
                  'automation',
                  execRes.takeover
                    ? 'Paused — Mouse Takeover'
                    : execRes.killed
                    ? 'Paused — Kill Switch Active'
                    : 'GUI Control Failed',
                  execRes.error || target.title,
                  'warning'
                );
              }
            } else {
              const appNameFromTitle = target.title.includes(':')
                ? target.title.split(':')[0].trim()
                : 'Desktop Utility';
              const link = extractBrowserLaunchLink(appNameFromTitle, target.commandPayload);
              const execRes = await executeOnDesktopAgent({
                appName: appNameFromTitle,
                command: target.commandPayload,
                launchUrl: link?.uri,
              });
              if (execRes.executed) {
                await updateDoc(doc(db, 'tasks', id), {
                  status: 'completed',
                  updatedAt: serverTimestamp(),
                });
                await logActivity(
                  'automation',
                  'Executed on Laptop Agent',
                  execRes.detail || target.title,
                  'success'
                );
              }
            }
          }
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `tasks/${id}`);
      }
    },
    [user, tasks, logActivity]
  );

  const deleteTask = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'tasks', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `tasks/${id}`);
      }
    },
    [user]
  );

  const addDevice = useCallback(
    async (input: {
      name: string;
      platform: 'desktop' | 'mobile' | 'web';
      os: string;
      localAiReady: boolean;
      capabilities: string[];
    }) => {
      if (!user || !input.name.trim()) return;
      try {
        await addDoc(collection(db, 'devices'), {
          ownerId: user.uid,
          name: clamp(input.name, 120),
          platform: input.platform,
          os: clamp(input.os, 80),
          status: 'online',
          localAiReady: input.localAiReady,
          capabilities: input.capabilities.slice(0, LIMITS.MAX_ARRAY_ITEMS).map((c) => c.slice(0, 60)),
          lastSeenAt: serverTimestamp(),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'devices');
      }
    },
    [user]
  );

  const updateDeviceStatus = useCallback(
    async (id: string, status: 'online' | 'standby' | 'offline', localAiReady?: boolean) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'devices', id), {
          status,
          ...(localAiReady !== undefined ? { localAiReady } : {}),
          lastSeenAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `devices/${id}`);
      }
    },
    [user]
  );

  const deleteDevice = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'devices', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `devices/${id}`);
      }
    },
    [user]
  );

  const addSmartDevice = useCallback(
    async (input: {
      name: string;
      room: string;
      category: SmartDevice['category'];
      level?: number;
      mode?: string;
    }) => {
      if (!user || !input.name.trim()) return;
      try {
        await addDoc(collection(db, 'smartDevices'), {
          ownerId: user.uid,
          name: clamp(input.name, 120),
          room: clamp(input.room || 'Living Area', 80),
          category: input.category,
          isOn: true,
          level: Math.min(100, Math.max(0, Math.round(input.level ?? 75))),
          mode: clamp(input.mode || 'standard', 60),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'smartDevices');
      }
    },
    [user]
  );

  const updateSmartDevice = useCallback(
    async (
      id: string,
      patch: Partial<Pick<SmartDevice, 'isOn' | 'level' | 'mode' | 'name' | 'room'>>
    ) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'smartDevices', id), {
          ...(patch.isOn !== undefined ? { isOn: patch.isOn } : {}),
          ...(patch.level !== undefined
            ? { level: Math.min(100, Math.max(0, Math.round(patch.level))) }
            : {}),
          ...(patch.mode !== undefined ? { mode: clamp(patch.mode, 60) } : {}),
          ...(patch.name !== undefined ? { name: clamp(patch.name, 120) } : {}),
          ...(patch.room !== undefined ? { room: clamp(patch.room, 80) } : {}),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `smartDevices/${id}`);
      }
    },
    [user]
  );

  const deleteSmartDevice = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'smartDevices', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `smartDevices/${id}`);
      }
    },
    [user]
  );

  const saveVisionLog = useCallback(
    async (input: {
      title: string;
      prompt: string;
      analysis: string;
      imageLabel: string;
    }) => {
      if (!user) return;
      try {
        await addDoc(collection(db, 'visionLogs'), {
          ownerId: user.uid,
          title: clamp(input.title, 160),
          prompt: clamp(input.prompt, 1000),
          analysis: clamp(input.analysis, LIMITS.VISION_ANALYSIS),
          imageLabel: clamp(input.imageLabel, 120),
          createdAt: serverTimestamp(),
        });
        await logActivity('vision', 'Visual Inspection Complete', input.title, 'success');
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'visionLogs');
      }
    },
    [user, logActivity]
  );

  const deleteVisionLog = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'visionLogs', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `visionLogs/${id}`);
      }
    },
    [user]
  );

  const addAppPermission = useCallback(
    async (input: {
      appName: string;
      category: string;
      accessLevel: AppPermission['accessLevel'];
      executableHint: string;
    }) => {
      if (!user || !input.appName.trim()) return;
      try {
        await addDoc(collection(db, 'appPermissions'), {
          ownerId: user.uid,
          appName: clamp(input.appName, 120),
          category: clamp(input.category || 'Utility', 60),
          accessLevel: input.accessLevel,
          executableHint: clamp(input.executableHint || input.appName.toLowerCase(), 160),
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.CREATE, 'appPermissions');
      }
    },
    [user]
  );

  const updateAppPermission = useCallback(
    async (id: string, accessLevel: AppPermission['accessLevel']) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'appPermissions', id), {
          accessLevel,
          updatedAt: serverTimestamp(),
        });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `appPermissions/${id}`);
      }
    },
    [user]
  );

  const deleteAppPermission = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'appPermissions', id));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `appPermissions/${id}`);
      }
    },
    [user]
  );

  const saveVoiceProfile = useCallback(
    async (input: {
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
    }): Promise<string | undefined> => {
      if (!user) return undefined;
      const safeName = clamp(input.name, LIMITS.VOICE_NAME);
      const safeNotes = clamp(input.notes || '', LIMITS.VOICE_NOTES);
      const rawFp = (input.fingerprintJson || '').trim();
      if (!safeName || rawFp.length < 10) return undefined;
      if (!input.isPrimary && !isLikelyValidPersonName(safeName)) {
        return undefined;
      }
      // Encrypt acoustic embedding before persisting to Firestore
      const encryptedFp = (await encryptFingerprint(rawFp, user.uid)).slice(
        0,
        LIMITS.VOICE_FINGERPRINT
      );
      const sampleCount = Math.max(1, Math.min(50, Math.round(input.sampleCount || 1)));
      const nowIso = new Date().toISOString().slice(0, LIMITS.VOICE_DATE);
      const existing = input.id ? voiceProfiles.find((p) => p.id === input.id) : undefined;
      const speakerId = clamp(
        input.speakerId || existing?.speakerId || generateSpeakerId(safeName),
        LIMITS.VOICE_SPEAKER_ID
      );
      const consentStatus: VoiceConsentStatus = input.consentStatus ?? existing?.consentStatus ?? 'granted';
      const enrolledAt = (input.enrolledAt || existing?.enrolledAt || nowIso).slice(0, LIMITS.VOICE_DATE);
      const lastRecognizedAt = (input.lastRecognizedAt || nowIso).slice(0, LIMITS.VOICE_DATE);
      const payload = {
        speakerId,
        name: safeName,
        relationship: input.relationship,
        notes: safeNotes,
        fingerprintJson: encryptedFp,
        sampleCount,
        isPrimary: Boolean(input.isPrimary),
        consentStatus,
        enrolledAt,
        lastRecognizedAt,
        updatedAt: serverTimestamp(),
      };
      try {
        if (input.id) {
          await updateDoc(doc(db, 'voiceProfiles', input.id), payload);
          return input.id;
        } else {
          const ref = await addDoc(collection(db, 'voiceProfiles'), {
            ownerId: user.uid,
            ...payload,
            createdAt: serverTimestamp(),
          });
          return ref.id;
        }
      } catch (err) {
        handleFirestoreError(
          err,
          input.id ? OperationType.UPDATE : OperationType.CREATE,
          input.id ? `voiceProfiles/${input.id}` : 'voiceProfiles'
        );
        return undefined;
      }
    },
    [user, voiceProfiles]
  );

  const renameVoiceProfile = useCallback(
    async (id: string, name: string, relationship?: VoiceRelationship, notes?: string) => {
      if (!user) return;
      const safeName = clamp(name, LIMITS.VOICE_NAME);
      if (!safeName) return;
      const patch: Record<string, unknown> = {
        name: safeName,
        updatedAt: serverTimestamp(),
      };
      if (relationship) patch.relationship = relationship;
      if (typeof notes === 'string') patch.notes = clamp(notes, LIMITS.VOICE_NOTES);
      try {
        await updateDoc(doc(db, 'voiceProfiles', id), patch);
        setActiveSpeaker((prev) =>
          prev?.profileId === id
            ? {
                ...prev,
                name: safeName,
                relationship: relationship || prev.relationship,
                notes: typeof notes === 'string' ? clamp(notes, LIMITS.VOICE_NOTES) : prev.notes,
              }
            : prev
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `voiceProfiles/${id}`);
      }
    },
    [user]
  );

  const setVoiceConsent = useCallback(
    async (id: string, consentStatus: VoiceConsentStatus) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'voiceProfiles', id), {
          consentStatus,
          updatedAt: serverTimestamp(),
        });
        if (consentStatus === 'revoked') {
          setActiveSpeaker((prev) => (prev?.profileId === id ? null : prev));
        }
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `voiceProfiles/${id}`);
      }
    },
    [user]
  );

  const touchVoiceLastRecognized = useCallback(
    async (id: string) => {
      if (!user) return;
      const nowIso = new Date().toISOString().slice(0, LIMITS.VOICE_DATE);
      try {
        await updateDoc(doc(db, 'voiceProfiles', id), {
          lastRecognizedAt: nowIso,
          updatedAt: serverTimestamp(),
        });
      } catch {
        // Best-effort metadata update; never block voice interaction
      }
    },
    [user]
  );

  const deleteVoiceProfile = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await deleteDoc(doc(db, 'voiceProfiles', id));
        setActiveSpeaker((prev) => (prev?.profileId === id ? null : prev));
      } catch (err) {
        handleFirestoreError(err, OperationType.DELETE, `voiceProfiles/${id}`);
      }
    },
    [user]
  );

  const markActivityRead = useCallback(
    async (id: string) => {
      if (!user) return;
      try {
        await updateDoc(doc(db, 'activities', id), { read: true });
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `activities/${id}`);
      }
    },
    [user]
  );

  const updateSettings = useCallback(
    async (patch: Partial<JarvisSettings>, displayName?: string) => {
      if (!user) return;
      const merged: JarvisSettings = { ...settings, ...patch };
      try {
        await setDoc(
          doc(db, 'users', user.uid),
          {
            uid: user.uid,
            displayName: clamp(
              displayName || profile?.displayName || user.displayName || 'Operator',
              LIMITS.DISPLAY_NAME
            ),
            ...(user.email ? { email: user.email.slice(0, 200) } : {}),
            settings: merged,
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      } catch (err) {
        handleFirestoreError(err, OperationType.UPDATE, `users/${user.uid}`);
      }
    },
    [user, settings, profile]
  );

  // Execute tool actions returned by Gemini 4 Hydrogen
  const executeJarvisActions = useCallback(
    async (
      rawActions: Array<{ tool: string; args: Record<string, unknown> }>,
      userText?: string
    ): Promise<ExecutedActionRecord[]> => {
      if (!user || !Array.isArray(rawActions)) return [];
      const results: ExecutedActionRecord[] = [];

      for (const act of rawActions.slice(0, LIMITS.MAX_ARRAY_ITEMS)) {
        const args = act.args || {};

        if (act.tool === 'save_memory') {
          if (settings.memoryEnabled === false) continue;
          const validCats: MemoryCategory[] = [
            'preference',
            'fact',
            'contact',
            'routine',
            'project',
          ];
          const category = validCats.includes(args.category as MemoryCategory)
            ? (args.category as MemoryCategory)
            : 'fact';
          const content = String(args.content || '').trim();
          const importance = args.importance === 'high' ? 'high' : 'normal';
          if (content && !containsSensitiveCredential(content)) {
            const normalized = content.toLowerCase();
            const isDuplicate = memories.some(
              (m) => m.content.trim().toLowerCase() === normalized
            );
            if (!isDuplicate) {
              await saveMemory(
                category,
                content,
                importance,
                'auto',
                importance === 'high' || category === 'preference'
              );
              await logActivity('memory', 'Memory Stored', content, 'info');
            }
            results.push({
              tool: 'save_memory',
              summary: isDuplicate ? `Already remembered: ${content}` : `Saved ${category}: ${content}`,
              status: 'completed',
            });
          }
        } else if (act.tool === 'create_task') {
          const title = String(args.title || 'Untitled Task').trim();
          const priority =
            args.priority === 'high' || args.priority === 'low' ? args.priority : 'medium';
          const targetPlatform =
            args.targetPlatform === 'desktop' ||
            args.targetPlatform === 'mobile' ||
            args.targetPlatform === 'smart_home'
              ? args.targetPlatform
              : 'web';
          const actionType =
            args.actionType === 'reminder' ||
            args.actionType === 'desktop_command' ||
            args.actionType === 'mobile_action'
              ? args.actionType
              : 'task';
          const steps = Array.isArray(args.steps)
            ? args.steps.map((s) => String(s))
            : [];

          await createTask({
            title,
            description: String(args.description || ''),
            status: 'pending',
            priority,
            targetPlatform,
            actionType,
            steps,
            dueAt: args.dueAt ? String(args.dueAt) : undefined,
          });
          await logActivity('automation', 'Task Created', title, 'success');
          results.push({
            tool: 'create_task',
            summary: `Created task: ${title}`,
            status: 'pending',
          });
        } else if (act.tool === 'dispatch_computer_command') {
          const command = String(args.command || args.summary || '').trim();
          const summaryHint = String(args.reason || args.summary || '').trim();
          const rawAppName = String(args.appName || '').trim();
          const inferredAppName =
            rawAppName ||
            (/\b(?:whatsapp|whats\s*app|wa\.me)\b/i.test(`${command} ${summaryHint}`)
              ? 'WhatsApp'
              : /\btel:|\bcall\b|\bdial\b/i.test(`${command} ${summaryHint}`)
              ? 'Phone'
              : /\bsms:\b|\bsend\s+(?:an?\s+)?sms\b/i.test(`${command} ${summaryHint}`)
              ? 'SMS'
              : /\bmailto:|\bemail\b|\bgmail\b/i.test(`${command} ${summaryHint}`)
              ? 'Email'
              : /\bmaps\.google\.com|\bdirections?\b|\bnavigate\b/i.test(`${command} ${summaryHint}`)
              ? 'Maps'
              : /\bhttps?:\/\/|\bbrowser\b|\bchrome\b|\byoutube\b|\bgoogle\b/i.test(`${command} ${summaryHint}`)
              ? 'Browser'
              : 'Desktop Utility');
          const appName = inferredAppName;
          if (
            typeof userText === 'string' &&
            !hasExplicitDeviceActionIntent(userText, appName, command, summaryHint)
          ) {
            console.warn('Ignored unrequested device/app command:', { appName, command, userText });
            continue;
          }
          const targetPlatform = args.targetPlatform === 'mobile' ? 'mobile' : 'desktop';
          const steps = Array.isArray(args.steps)
            ? args.steps.map((s) => String(s))
            : [`Target: ${appName}`, `Command: ${command}`];

          const perm = appPermissions.find((p) =>
            p.appName.toLowerCase().includes(appName.toLowerCase())
          );

          const basicSafe = isBasicSafeCommand(appName, command);
          const launchLink = extractBrowserLaunchLink(
            appName,
            command,
            String(args.reason || '')
          );
          const agentPaired = getDesktopAgentState().paired && targetPlatform === 'desktop';

          let status: TaskStatus = 'awaiting_approval';
          if (perm?.accessLevel === 'blocked') {
            status = 'rejected';
          } else if (
            basicSafe ||
            (perm?.accessLevel === 'auto' && !settings.requireCommandApproval)
          ) {
            status = launchLink && !agentPaired ? 'completed' : 'in_progress';
          }

          let executedOnLaptopDetail: string | null = null;
          if (agentPaired && status !== 'rejected' && status !== 'awaiting_approval') {
            const execRes = await executeOnDesktopAgent({
              appName,
              command,
              launchUrl: launchLink?.uri,
            });
            if (execRes.executed) {
              status = 'completed';
              executedOnLaptopDetail = execRes.detail || `${appName}: ${command}`;
            } else if (launchLink) {
              status = 'completed';
            }
          }

          await createTask({
            title: `${appName}: ${command}`.slice(0, LIMITS.TASK_TITLE),
            description:
              executedOnLaptopDetail ||
              String(args.reason || `Remote ${targetPlatform} execution`),
            status,
            priority: basicSafe ? 'medium' : 'high',
            targetPlatform: launchLink && !executedOnLaptopDetail ? 'web' : targetPlatform,
            actionType: targetPlatform === 'mobile' ? 'mobile_action' : 'desktop_command',
            commandPayload: command,
            steps,
          });

          await logActivity(
            'automation',
            status === 'rejected'
              ? 'Command Blocked by Policy'
              : status === 'awaiting_approval'
              ? 'Command Awaiting Approval'
              : executedOnLaptopDetail
              ? 'Executed on Laptop Agent'
              : launchLink
              ? 'Browser Link Ready in Chat'
              : basicSafe
              ? 'Safe Command Auto-Approved'
              : 'Command Dispatched',
            executedOnLaptopDetail || `${appName} — ${command}`,
            status === 'rejected' ? 'warning' : status === 'awaiting_approval' ? 'info' : 'success'
          );

          results.push({
            tool: 'dispatch_computer_command',
            summary: executedOnLaptopDetail || `${appName}: ${command}`,
            status: executedOnLaptopDetail
              ? 'executed_on_laptop'
              : launchLink && status === 'completed'
              ? 'link_ready'
              : status,
          });
        } else if (act.tool === 'desktop_gui_action') {
          const validActions = [
            'gui_move',
            'gui_click',
            'gui_type',
            'gui_hotkey',
            'gui_scroll',
          ] as const;
          const rawAction = String(args.action || 'gui_click');
          const actionKind = (
            validActions.includes(rawAction as (typeof validActions)[number])
              ? rawAction
              : 'gui_click'
          ) as ParsedGuiTaskPayload['actionKind'];
          const gui: ParsedGuiTaskPayload['gui'] = {
            ...(typeof args.x === 'number' ? { x: Math.round(args.x) } : {}),
            ...(typeof args.y === 'number' ? { y: Math.round(args.y) } : {}),
            ...(args.button === 'right' || args.button === 'middle' || args.button === 'left'
              ? { button: args.button }
              : {}),
            ...(args.doubleClick ? { doubleClick: true } : {}),
            ...(typeof args.text === 'string' ? { text: args.text.slice(0, 500) } : {}),
            ...(Array.isArray(args.keys)
              ? { keys: args.keys.map((k) => String(k).trim()).filter(Boolean).slice(0, 4) }
              : {}),
            ...(typeof args.deltaX === 'number' ? { deltaX: Math.round(args.deltaX) } : {}),
            ...(typeof args.deltaY === 'number' ? { deltaY: Math.round(args.deltaY) } : {}),
          };
          const summary =
            actionKind === 'gui_click'
              ? `Click (${gui.button || 'left'}) at (${gui.x ?? 0}, ${gui.y ?? 0})`
              : actionKind === 'gui_move'
              ? `Move cursor to (${gui.x ?? 0}, ${gui.y ?? 0})`
              : actionKind === 'gui_type'
              ? `Type "${(gui.text || '').slice(0, 40)}"`
              : actionKind === 'gui_hotkey'
              ? `Press hotkey ${(gui.keys || []).join('+')}`
              : `Scroll (${gui.deltaX ?? 0}, ${gui.deltaY ?? 0})`;

          // ALWAYS gate GUI input actions behind awaiting_approval
          await createTask({
            title: `Desktop GUI: ${summary}`.slice(0, LIMITS.TASK_TITLE),
            description: String(
              args.reason ||
                'Approval required before PLUTO moves your cursor or sends keyboard input.'
            ),
            status: 'awaiting_approval',
            priority: 'high',
            targetPlatform: 'desktop',
            actionType: 'desktop_command',
            commandPayload: encodeGuiTaskPayload({ actionKind, gui }),
            steps: [
              `Action: ${summary}`,
              'Safety: Press Esc twice or move your mouse anytime to take over.',
            ],
          });

          await logActivity(
            'automation',
            'GUI Control Awaiting Approval',
            summary,
            'info'
          );

          results.push({
            tool: 'desktop_gui_action',
            summary,
            status: 'awaiting_approval',
          });
        } else if (act.tool === 'highlight_screen_region') {
          const x = typeof args.x === 'number' ? Math.round(args.x) : 120;
          const y = typeof args.y === 'number' ? Math.round(args.y) : 120;
          const width = typeof args.width === 'number' ? Math.round(args.width) : 180;
          const height = typeof args.height === 'number' ? Math.round(args.height) : 56;
          const label = String(args.label || 'Look here').slice(0, 120);
          const color = typeof args.color === 'string' ? args.color : '#00D9FF';
          const durationMs = typeof args.durationMs === 'number' ? Math.round(args.durationMs) : 5000;

          const overlayRes = await showDesktopOverlay({
            x,
            y,
            width,
            height,
            label,
            color,
            durationMs,
          });
          await logActivity(
            'automation',
            'Screen Highlight Shown',
            `${label} (${x}, ${y})`,
            'success'
          );
          results.push({
            tool: 'highlight_screen_region',
            summary: `Highlighted "${label}" at (${x}, ${y})`,
            status: overlayRes.ok ? overlayRes.mode || 'overlay_shown' : 'web_overlay_only',
          });
        } else if (act.tool === 'approve_pending_command') {
          const awaiting = tasks.filter((t) => t.status === 'awaiting_approval');
          const taskQuery = String(args.taskQuery || '').trim().toLowerCase();
          const decision =
            String(args.decision || '').toLowerCase() === 'deny' ? 'deny' : 'approve';
          const nextStatus: TaskStatus = decision === 'approve' ? 'in_progress' : 'rejected';
          const targetTask =
            (taskQuery
              ? awaiting.find(
                  (t) =>
                    t.title.toLowerCase().includes(taskQuery) ||
                    (t.commandPayload || '').toLowerCase().includes(taskQuery)
                )
              : undefined) || awaiting[0];
          if (targetTask) {
            await updateTaskStatus(targetTask.id, nextStatus);
            await logActivity(
              'automation',
              decision === 'approve' ? 'Command Approved by Voice' : 'Command Denied by Voice',
              targetTask.title,
              decision === 'approve' ? 'success' : 'warning'
            );
            results.push({
              tool: 'approve_pending_command',
              summary: `${decision === 'approve' ? 'Approved' : 'Denied'}: ${targetTask.title}`,
              status: nextStatus,
            });
          }
        } else if (act.tool === 'control_smart_device') {
          const qText = String(args.deviceQuery || '').toLowerCase();
          const matches = smartDevices.filter(
            (d) =>
              d.name.toLowerCase().includes(qText) ||
              d.room.toLowerCase().includes(qText) ||
              d.category.toLowerCase().includes(qText)
          );
          const targets = matches.length > 0 ? matches : smartDevices.slice(0, 1);

          for (const target of targets) {
            await updateSmartDevice(target.id, {
              ...(typeof args.isOn === 'boolean' ? { isOn: args.isOn } : {}),
              ...(typeof args.level === 'number' ? { level: args.level } : {}),
              ...(typeof args.mode === 'string' ? { mode: args.mode } : {}),
            });
            results.push({
              tool: 'control_smart_device',
              summary: `Updated ${target.name} (${target.room})`,
              status: 'completed',
            });
          }
          if (targets.length > 0) {
            await logActivity(
              'system',
              'Smart Home Updated',
              targets.map((t) => t.name).join(', '),
              'success'
            );
          }
        } else if (act.tool === 'complete_task') {
          const queryText = String(args.taskQuery || '').trim().toLowerCase();
          const nextStatus: TaskStatus =
            args.status === 'in_progress' ? 'in_progress' : 'completed';
          const openPool = tasks.filter(
            (t) => t.status !== 'completed' && t.status !== 'rejected'
          );
          const queryWords = queryText.split(/\s+/).filter((w) => w.length >= 3);
          const exactMatch = openPool.find((t) =>
            t.title.toLowerCase().includes(queryText)
          );
          const fuzzyMatch =
            exactMatch ||
            openPool
              .map((t) => {
                const tl = t.title.toLowerCase();
                const hits = queryWords.filter((w) => tl.includes(w)).length;
                return { t, hits };
              })
              .sort((a, b) => b.hits - a.hits)
              .find((item) => item.hits > 0)?.t;

          if (fuzzyMatch) {
            await updateTaskStatus(fuzzyMatch.id, nextStatus);
            await logActivity(
              'automation',
              nextStatus === 'completed' ? 'Task Completed' : 'Task In Progress',
              fuzzyMatch.title,
              'success'
            );
            results.push({
              tool: 'complete_task',
              summary: `${
                nextStatus === 'completed' ? 'Completed' : 'Started'
              }: ${fuzzyMatch.title}`,
              status: nextStatus,
            });
          }
        } else if (act.tool === 'update_memory') {
          if (settings.memoryEnabled === false) continue;
          const matchQuery = String(args.matchQuery || '').trim().toLowerCase();
          const actionKind =
            String(args.action || '').toLowerCase() === 'delete' ? 'delete' : 'update';
          const matchWords = matchQuery.split(/\s+/).filter((w) => w.length >= 3);
          const exactMem = memories.find((m) =>
            m.content.toLowerCase().includes(matchQuery)
          );
          const targetMem =
            exactMem ||
            memories
              .map((m) => {
                const cl = m.content.toLowerCase();
                const hits = matchWords.filter((w) => cl.includes(w)).length;
                return { m, hits };
              })
              .sort((a, b) => b.hits - a.hits)
              .find((item) => item.hits > 0)?.m;

          if (targetMem) {
            if (actionKind === 'delete') {
              await deleteMemory(targetMem.id);
              await logActivity('memory', 'Memory Removed', targetMem.content, 'info');
              results.push({
                tool: 'update_memory',
                summary: `Forgot: ${targetMem.content}`,
                status: 'completed',
              });
            } else {
              const newContent = String(args.newContent || '').trim();
              if (newContent && !containsSensitiveCredential(newContent)) {
                const validCats: MemoryCategory[] = [
                  'preference',
                  'fact',
                  'contact',
                  'routine',
                  'project',
                ];
                const nextCategory = validCats.includes(args.category as MemoryCategory)
                  ? (args.category as MemoryCategory)
                  : undefined;
                const nextImportance =
                  args.importance === 'high' || args.importance === 'normal'
                    ? args.importance
                    : undefined;
                await updateMemory(targetMem.id, {
                  content: newContent,
                  ...(nextCategory ? { category: nextCategory } : {}),
                  ...(nextImportance ? { importance: nextImportance } : {}),
                });
                await logActivity('memory', 'Memory Updated', newContent, 'info');
                results.push({
                  tool: 'update_memory',
                  summary: `Updated memory: ${newContent}`,
                  status: 'completed',
                });
              }
            }
          }
        } else if (act.tool === 'run_smart_scene') {
          const rawScene = String(args.scene || 'focus').toLowerCase();
          const scene =
            rawScene === 'morning' ||
            rawScene === 'chill' ||
            rawScene === 'night' ||
            rawScene === 'away'
              ? rawScene
              : 'focus';

          for (const target of smartDevices) {
            let patch: { isOn?: boolean; level?: number; mode?: string } = {};
            if (scene === 'morning') {
              if (target.category === 'lighting') patch = { isOn: true, level: 85, mode: 'warm' };
              else if (target.category === 'climate') patch = { isOn: true, level: 70, mode: 'eco' };
              else if (target.category === 'media') patch = { isOn: true, level: 40, mode: 'morning' };
              else if (target.category === 'security') patch = { isOn: false, mode: 'disarmed' };
              else patch = { isOn: true };
            } else if (scene === 'focus') {
              if (target.category === 'lighting') patch = { isOn: true, level: 90, mode: 'cool' };
              else if (target.category === 'climate') patch = { isOn: true, level: 68, mode: 'focus' };
              else if (target.category === 'media') patch = { isOn: false, level: 0, mode: 'muted' };
              else if (target.category === 'security') patch = { isOn: true, mode: 'armed' };
              else patch = { isOn: true };
            } else if (scene === 'chill') {
              if (target.category === 'lighting') patch = { isOn: true, level: 35, mode: 'warm' };
              else if (target.category === 'climate') patch = { isOn: true, level: 72, mode: 'comfort' };
              else if (target.category === 'media') patch = { isOn: true, level: 60, mode: 'cinema' };
              else if (target.category === 'security') patch = { isOn: true, mode: 'armed' };
            } else if (scene === 'night') {
              if (target.category === 'lighting') patch = { isOn: false, level: 0, mode: 'night' };
              else if (target.category === 'climate') patch = { isOn: true, level: 67, mode: 'sleep' };
              else if (target.category === 'media') patch = { isOn: false, level: 0, mode: 'standby' };
              else if (target.category === 'security') patch = { isOn: true, mode: 'armed' };
              else if (target.category === 'power') patch = { isOn: false };
            } else if (scene === 'away') {
              if (target.category === 'security') patch = { isOn: true, mode: 'armed' };
              else if (target.category === 'climate') patch = { isOn: true, level: 78, mode: 'eco' };
              else patch = { isOn: false, level: 0, mode: 'away' };
            }
            if (Object.keys(patch).length > 0) {
              await updateSmartDevice(target.id, patch);
            }
          }
          await logActivity(
            'system',
            'Smart Scene Activated',
            `${scene.toUpperCase()} preset applied (${smartDevices.length} devices)`,
            'success'
          );
          results.push({
            tool: 'run_smart_scene',
            summary: `Activated ${scene} scene (${smartDevices.length} devices)`,
            status: 'completed',
          });
        } else if (act.tool === 'set_timer') {
          const durationSeconds = Math.min(
            43200,
            Math.max(5, Math.round(Number(args.durationSeconds) || 60))
          );
          const label = String(args.label || 'PLUTO Timer').trim().slice(0, 60) || 'PLUTO Timer';
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('pluto:start-timer', {
                detail: { durationSeconds, label },
              })
            );
          }
          const mins = Math.floor(durationSeconds / 60);
          const secs = durationSeconds % 60;
          const timeText =
            mins > 0 ? `${mins}m${secs > 0 ? ` ${secs}s` : ''}` : `${secs}s`;
          await logActivity('automation', 'Timer Started', `${label} (${timeText})`, 'info');
          results.push({
            tool: 'set_timer',
            summary: `Started ${timeText} timer: ${label}`,
            status: 'completed',
          });
        }
      }

      return results;
    },
    [
      user,
      appPermissions,
      settings.requireCommandApproval,
      settings.memoryEnabled,
      memories,
      tasks,
      smartDevices,
      saveMemory,
      updateMemory,
      deleteMemory,
      createTask,
      updateTaskStatus,
      updateSmartDevice,
      logActivity,
    ]
  );

  // Send message to JARVIS streaming backend & persist turns in Firestore
  const sendJarvisMessage = useCallback(
    async (
      text: string,
      options?: {
        imageBase64?: string;
        imageMimeType?: string;
        audioBase64?: string;
        audioMimeType?: string;
        conversationIdOverride?: string;
        fromVoice?: boolean;
        speakerProfile?: ActiveSpeakerInfo | null;
        onToken?: (partialText: string) => void;
        onTranscript?: (transcript: string) => void;
        onEmotion?: (emotion: PlutoEmotion) => void;
        signal?: AbortSignal;
      }
    ): Promise<{
      reply: string;
      emotion?: PlutoEmotion;
      silent?: boolean;
      stopRequested?: boolean;
      actions: ExecutedActionRecord[];
      sources: GroundingSource[];
      latencyMs: number;
      ttftMs?: number;
    }> => {
      if (!user) throw new Error('Please sign in first.');
      const trimmed = clamp(text, LIMITS.MESSAGE_CONTENT);
      const hasAudio = Boolean(options?.audioBase64);
      if (!trimmed && !hasAudio) throw new Error('Message cannot be empty.');

      const reqStartedAt = performance.now();
      let convId = options?.conversationIdOverride || activeConversationId;
      if (!convId) {
        const titleSource = trimmed || 'Voice Conversation';
        const title = titleSource.slice(0, 56) + (titleSource.length > 56 ? '…' : '');
        convId = await createConversation(title);
      }
      if (!convId) throw new Error('Unable to create conversation thread.');

      const msgCol = collection(db, `conversations/${convId}/messages`);

      let resolvedUserText = trimmed;
      let userSynced = false;
      const syncUserMessage = (contentText: string) => {
        if (userSynced) return Promise.resolve();
        userSynced = true;
        resolvedUserText = clamp(contentText || 'Voice command', LIMITS.MESSAGE_CONTENT);
        return addDoc(msgCol, {
          conversationId: convId,
          ownerId: user.uid,
          role: 'user',
          content: resolvedUserText,
          hasImage: Boolean(options?.imageBase64),
          createdAt: serverTimestamp(),
        }).catch((err) => {
          console.warn('Background user message sync failed:', err);
        });
      };

      // Persist user text message in parallel so Firestore never delays AI; for raw audio, sync as soon as transcript arrives
      const userWritePromise: Promise<unknown> = trimmed
        ? syncUserMessage(trimmed)
        : Promise.resolve();

      const mentionsAppOrApproval =
        /\b(whatsapp|whats\s*app|watsapp|wa\.me|approv|permission|pending|deny|cancel|manzoor)\b/i.test(
          trimmed
        );
      const historyPayload = messages
        .filter((m) => {
          if (mentionsAppOrApproval || m.role !== 'assistant') return true;
          const isOldWhatsAppApproval =
            /\b(?:whatsapp|whats\s*app|wa\.me)\b/i.test(m.content || '') &&
            /\b(?:approv|permission|manzoori|open|khol|tap|button|card|deny|cancel|awaiting)\b/i.test(
              m.content || ''
            );
          return !isOldWhatsAppApproval;
        })
        .slice(-12)
        .map((m) => ({
          role: m.role,
          content: m.content,
        }));

      const operatorName =
        profile?.displayName ||
        user.displayName ||
        user.email?.split('@')[0] ||
        'Operator';

      // Zero-token Voice/Text Approval Interceptor when a sensitive command is awaiting approval
      if (trimmed && !options?.imageBase64 && !hasAudio) {
        const lastAssistantMsg = [...messages]
          .reverse()
          .find((m) => m.role === 'assistant')?.content;
        const approvalMatch = parseVoiceApprovalIntent({
          query: trimmed,
          pendingTasks: tasks,
          lastAssistantMessage: lastAssistantMsg,
        });
        if (approvalMatch) {
          const isApprove = approvalMatch.decision === 'approve';
          const nextStatus: TaskStatus = isApprove ? 'in_progress' : 'rejected';
          await updateTaskStatus(approvalMatch.targetTask.id, nextStatus);
          const useHindi =
            settings.languageMode === 'hindi' ||
            (settings.languageMode !== 'english' &&
              /\b(haan|hanji|ji|kar|karo|kardo|kariye|nahi|mat|rehne|chalao)\b/i.test(trimmed));
          const replyText = useHindi
            ? isApprove
              ? `Ji, approve ho gaya — ab ${approvalMatch.targetTask.title} run kar raha hoon.`
              : `Theek hai, ${approvalMatch.targetTask.title} cancel kar diya gaya hai.`
            : isApprove
            ? `Approved — executing ${approvalMatch.targetTask.title} now.`
            : `Understood — ${approvalMatch.targetTask.title} has been cancelled.`;
          options?.onToken?.(replyText);
          recordQuotaUsage({ localCalls: 1, estimatedSavedTokens: 850 });
          const latencyMs = Math.round(performance.now() - reqStartedAt);
          const executedRecord: ExecutedActionRecord = {
            tool: 'approve_pending_command',
            summary: `${isApprove ? 'Approved' : 'Denied'}: ${approvalMatch.targetTask.title}`,
            status: nextStatus,
          };
          void (async () => {
            await userWritePromise;
            try {
              await logActivity(
                'automation',
                isApprove ? 'Command Approved by Voice' : 'Command Denied by Voice',
                approvalMatch.targetTask.title,
                isApprove ? 'success' : 'warning'
              );
              await addDoc(msgCol, {
                conversationId: convId,
                ownerId: user.uid,
                role: 'assistant',
                content: replyText,
                actions: [executedRecord],
                createdAt: serverTimestamp(),
              });
              const existingConv = conversations.find((c) => c.id === convId);
              await updateDoc(doc(db, 'conversations', convId), {
                lastMessagePreview: clamp(replyText, LIMITS.PREVIEW),
                messageCount: Math.min(5000, (existingConv?.messageCount ?? messages.length) + 2),
                updatedAt: serverTimestamp(),
              });
            } catch (err) {
              console.warn('Background voice-approval sync failed:', err);
            }
          })();
          return {
            reply: replyText,
            actions: [executedRecord],
            sources: [],
            latencyMs,
          };
        }
      }

      // Zero-token instant check: personal Firestore memory recall, tasks recall, offline references, & persistent knowledge cache
      if (trimmed && !options?.imageBase64 && !hasAudio) {
        const zeroTokenHit = tryZeroTokenMemoryOrCacheRecall({
          uid: user.uid,
          query: trimmed,
          memories,
          tasks,
          settings,
        });
        if (zeroTokenHit) {
          options?.onToken?.(zeroTokenHit.reply);
          recordQuotaUsage({
            localCalls: 1,
            cacheHits: zeroTokenHit.hitKind === 'knowledge-cache' ? 1 : 0,
            estimatedSavedTokens: zeroTokenHit.estimatedSavedTokens,
          });
          const replyText = clamp(zeroTokenHit.reply, LIMITS.MESSAGE_CONTENT);
          const latencyMs = Math.round(performance.now() - reqStartedAt);
          void (async () => {
            await userWritePromise;
            try {
              await addDoc(msgCol, {
                conversationId: convId,
                ownerId: user.uid,
                role: 'assistant',
                content: replyText,
                ...(zeroTokenHit.sources.length > 0 ? { sources: zeroTokenHit.sources } : {}),
                createdAt: serverTimestamp(),
              });
              const existingConv = conversations.find((c) => c.id === convId);
              const titleBase = resolvedUserText || 'Chat';
              const nextTitle =
                !existingConv || existingConv.title === 'New Command Session'
                  ? titleBase.slice(0, 64)
                  : existingConv.title;
              await updateDoc(doc(db, 'conversations', convId), {
                title: clamp(nextTitle, LIMITS.TITLE),
                lastMessagePreview: clamp(replyText, LIMITS.PREVIEW),
                messageCount: Math.min(5000, (existingConv?.messageCount ?? messages.length) + 2),
                updatedAt: serverTimestamp(),
              });
            } catch (err) {
              console.warn('Background zero-token assistant message sync failed:', err);
            }
          })();
          return {
            reply: replyText,
            actions: [],
            sources: zeroTokenHit.sources,
            latencyMs,
          };
        }
      }

      const quotaPrefs = loadQuotaPrefs();
      const pressureRatio = getQuotaPressureRatio();
      const cleanedLocalEndpoint = (settings.localEndpoint || '').replace(/\/+$/, '');
      const isLocalLoopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?/i.test(
        cleanedLocalEndpoint
      );
      const isSimpleTextForLocal =
        Boolean(trimmed) &&
        !options?.imageBase64 &&
        !hasAudio &&
        !settings.groundingEnabled &&
        trimmed.length <= 240 &&
        !/\b(light|lights|ac|fan|thermostat|lock|room|task|tasks|remind|reminder|remember|forget|open|launch|run|command|terminal|latest|news|weather|price|stock|search|google)\b/i.test(
          trimmed
        );

      const shouldTryLocal =
        isLocalLoopback &&
        isSimpleTextForLocal &&
        (settings.brainMode === 'local' ||
          (settings.brainMode === 'hybrid' &&
            quotaPrefs.localOffloadEnabled &&
            pressureRatio >= 0.75));

      let localStreamedReply = '';
      if (shouldTryLocal && !options?.signal?.aborted) {
        const localCtrl = new AbortController();
        const localConnectTimer = setTimeout(() => localCtrl.abort(), 1800);
        const onLocalAbort = () => localCtrl.abort();
        options?.signal?.addEventListener('abort', onLocalAbort, { once: true });
        try {
          const localResp = await fetch(`${cleanedLocalEndpoint}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: localCtrl.signal,
            body: JSON.stringify({
              model: settings.localModel || 'llama3.2:latest',
              stream: true,
              messages: [
                {
                  role: 'system',
                  content: `You are PLUTO, ${operatorName}'s warm, smart close friend. Reply naturally and concisely. In Hindi/Hinglish use respectful "aap"/"tum", never "tu".`,
                },
                ...historyPayload.slice(-6),
                { role: 'user', content: trimmed },
              ],
            }),
          });
          clearTimeout(localConnectTimer);
          if (localResp.ok && localResp.body) {
            const reader = localResp.body.getReader();
            const decoder = new TextDecoder();
            let buf = '';
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              buf += decoder.decode(value, { stream: true });
              const lines = buf.split('\n');
              buf = lines.pop() || '';
              for (const l of lines) {
                const lineStr = l.trim();
                if (!lineStr) continue;
                try {
                  const chunk = JSON.parse(lineStr) as {
                    message?: { content?: string };
                  };
                  if (chunk.message?.content) {
                    localStreamedReply += chunk.message.content;
                    options?.onToken?.(localStreamedReply);
                  }
                } catch {
                  // ignore malformed ndjson line
                }
              }
            }
          }
        } catch {
          clearTimeout(localConnectTimer);
          localStreamedReply = '';
        } finally {
          options?.signal?.removeEventListener('abort', onLocalAbort);
        }
      }

      if (localStreamedReply.trim()) {
        recordQuotaUsage({ localCalls: 1, estimatedSavedTokens: 650 });
        const replyText = clamp(localStreamedReply.trim(), LIMITS.MESSAGE_CONTENT);
        const latencyMs = Math.round(performance.now() - reqStartedAt);
        void (async () => {
          await userWritePromise;
          try {
            await addDoc(msgCol, {
              conversationId: convId,
              ownerId: user.uid,
              role: 'assistant',
              content: replyText,
              createdAt: serverTimestamp(),
            });
            const existingConv = conversations.find((c) => c.id === convId);
            const titleBase = resolvedUserText || 'Chat';
            const nextTitle =
              !existingConv || existingConv.title === 'New Command Session'
                ? titleBase.slice(0, 64)
                : existingConv.title;
            await updateDoc(doc(db, 'conversations', convId), {
              title: clamp(nextTitle, LIMITS.TITLE),
              lastMessagePreview: clamp(replyText, LIMITS.PREVIEW),
              messageCount: Math.min(5000, (existingConv?.messageCount ?? messages.length) + 2),
              updatedAt: serverTimestamp(),
            });
          } catch (err) {
            console.warn('Background local assistant message sync failed:', err);
          }
        })();
        return { reply: replyText, actions: [], sources: [], latencyMs };
      }

      let streamed = '';
      let finalReply = '';
      let isSilentTurn = false;
      let isStopRequested = false;
      let isDegradedReply = false;
      let sources: GroundingSource[] = [];
      let rawActions: Array<{ tool: string; args: Record<string, unknown> }> = [];
      let serverTtftMs: number | undefined;
      let detectedEmotion: PlutoEmotion = mapUserEmotionToPlutoMood(detectUserEmotion(trimmed));
      if (detectedEmotion !== 'neutral') {
        options?.onEmotion?.(detectedEmotion);
      }
      let audioUserWrite: Promise<unknown> = userWritePromise;

      const effectiveSpeaker =
        options?.speakerProfile !== undefined ? options.speakerProfile : activeSpeaker;

      const desktopAgentSnap = getDesktopAgentState();
      const requestBodyJson = JSON.stringify({
        message: trimmed,
        history: historyPayload,
        imageBase64: options?.imageBase64,
        imageMimeType: options?.imageMimeType,
        audioBase64: options?.audioBase64,
        audioMimeType: options?.audioMimeType,
        userName: operatorName,
        speakerProfile: effectiveSpeaker
          ? {
              speakerId: effectiveSpeaker.speakerId,
              name: effectiveSpeaker.name,
              relationship: effectiveSpeaker.relationship,
              notes: effectiveSpeaker.notes || '',
              isPrimary: Boolean(effectiveSpeaker.isPrimary),
              confidence: effectiveSpeaker.confidence ?? null,
              isGuest: Boolean(effectiveSpeaker.isGuest),
              justLearned: Boolean(effectiveSpeaker.justLearned),
              pendingCandidateName: effectiveSpeaker.pendingCandidateName,
              enrollmentStage: effectiveSpeaker.enrollmentStage,
              interruptedContext: effectiveSpeaker.interruptedContext,
            }
          : null,
        desktopAgentOnline: desktopAgentSnap.paired,
        desktopAgentOs: desktopAgentSnap.platform || '',
        memories:
          settings.memoryEnabled === false
            ? []
            : memories.map((m) => ({
                category: m.category,
                content: m.content,
                importance: m.importance,
                pinned: m.pinned,
              })),
        devices: devices.map((d) => ({
          name: d.name,
          platform: d.platform,
          os: d.os,
          status: d.status,
        })),
        smartDevices: smartDevices.map((s) => ({
          name: s.name,
          room: s.room,
          category: s.category,
          isOn: s.isOn,
          level: s.level,
          mode: s.mode,
        })),
        tasks: tasks
          .filter((t) =>
            mentionsAppOrApproval ? true : t.status !== 'awaiting_approval'
          )
          .slice(0, 12)
          .map((t) => ({
            title: t.title,
            status: t.status,
            priority: t.priority,
          })),
        appPermissions: appPermissions.map((p) => ({
          appName: p.appName,
          accessLevel: p.accessLevel,
        })),
        settings,
        quotaHints: {
          quotaSaverEnabled: quotaPrefs.quotaSaverEnabled,
          contextCompaction: quotaPrefs.contextCompaction,
          pressureRatio,
        },
        fromVoice: Boolean(options?.fromVoice) || hasAudio,
        recentThreads: conversations
          .filter((c) => {
            if (c.id === convId) return false;
            if (mentionsAppOrApproval) return true;
            const hay = `${c.title || ''} ${c.lastMessagePreview || ''}`;
            return !(
              /\b(?:whatsapp|whats\s*app|wa\.me)\b/i.test(hay) &&
              /\b(?:approv|permission|manzoori|open|khol|awaiting)\b/i.test(hay)
            );
          })
          .slice(0, 4)
          .map((c) => ({
            title: c.title,
            preview: c.lastMessagePreview,
          })),
        currentTime: new Date().toLocaleString(),
      });

      const MAX_STREAM_ATTEMPTS = 2;
      let forceFastModelOnRetry = false;
      try {
        for (let attempt = 0; attempt < MAX_STREAM_ATTEMPTS; attempt++) {
          if (options?.signal?.aborted) {
            throw new DOMException('Aborted', 'AbortError');
          }

          const attemptCtrl = new AbortController();
          let attemptTimedOut = false;
          const attemptTimer = setTimeout(() => {
            attemptTimedOut = true;
            attemptCtrl.abort();
          }, 36000);
          const onExternalAbort = () => attemptCtrl.abort();
          if (options?.signal) {
            options.signal.addEventListener('abort', onExternalAbort, { once: true });
          }

          const effectiveBodyJson = forceFastModelOnRetry
            ? JSON.stringify({
                ...JSON.parse(requestBodyJson),
                settings: { ...settings, onlineModel: 'gemini-3.5-flash-lite' },
              })
            : requestBodyJson;

          let resp: Response;
          try {
            resp = await fetch('/api/pluto/chat-stream', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              signal: attemptCtrl.signal,
              body: effectiveBodyJson,
            });
          } catch (fetchErr) {
            clearTimeout(attemptTimer);
            options?.signal?.removeEventListener('abort', onExternalAbort);
            const isExternalCancel = Boolean(options?.signal?.aborted);
            if (!isExternalCancel && attempt < MAX_STREAM_ATTEMPTS - 1) {
              await new Promise((r) => setTimeout(r, 500));
              continue;
            }
            if (attemptTimedOut && !isExternalCancel) {
              throw new Error('PLUTO connection timed out. Please try again.');
            }
            throw fetchErr;
          }

          if (!resp.ok || !resp.body) {
            clearTimeout(attemptTimer);
            options?.signal?.removeEventListener('abort', onExternalAbort);
            let errMessage = 'Failed to get response from PLUTO.';
            try {
              const errJson = await resp.json();
              if (errJson?.error) errMessage = errJson.error;
            } catch {
              // ignore
            }
            if (
              (resp.status === 503 || resp.status === 502 || resp.status === 504 || errMessage.includes('temporary high demand')) &&
              attempt < MAX_STREAM_ATTEMPTS - 1 &&
              !options?.signal?.aborted
            ) {
              await new Promise((r) => setTimeout(r, 550));
              continue;
            }
            throw new Error(errMessage);
          }

          let retryAttempt = false;
          let streamStalled = false;
          const reader = resp.body.getReader();
          const decoder = new TextDecoder();
          let sseBuffer = '';

          const readChunkWithWatchdog = async () => {
            let readTimer: ReturnType<typeof setTimeout> | null = null;
            try {
              return await Promise.race([
                reader.read(),
                new Promise<never>((_, reject) => {
                  readTimer = setTimeout(() => {
                    streamStalled = true;
                    reject(new Error('PLUTO took too long to respond on this connection. Please try again.'));
                  }, 20000);
                }),
              ]);
            } finally {
              if (readTimer) clearTimeout(readTimer);
            }
          };

          try {
            while (true) {
              const { done, value } = await readChunkWithWatchdog();
              if (done) break;
              sseBuffer += decoder.decode(value, { stream: true });
              const events = sseBuffer.split('\n\n');
              sseBuffer = events.pop() || '';

              for (const ev of events) {
                const line = ev.split('\n').find((l) => l.startsWith('data:'));
                if (!line) continue;
                const rawJson = line.slice(5).trim();
                if (!rawJson) continue;
                const parsed = JSON.parse(rawJson) as {
                  delta?: string;
                  transcript?: string;
                  emotion?: string;
                  done?: boolean;
                  silent?: boolean;
                  stopRequested?: boolean;
                  degraded?: boolean;
                  reply?: string;
                  actions?: Array<{ tool: string; args: Record<string, unknown> }>;
                  sources?: GroundingSource[];
                  modelUsed?: string;
                  ttftMs?: number;
                  tokenUsage?: {
                    promptTokens?: number;
                    outputTokens?: number;
                    thinkingTokens?: number;
                    totalTokens?: number;
                    estimatedSavedTokens?: number;
                  };
                  error?: string;
                  status?: number;
                };

                if (parsed.error) {
                  const isRetryable503 =
                    (parsed.status === 503 ||
                      parsed.status === 504 ||
                      parsed.error.toLowerCase().includes('temporary high demand') ||
                      parsed.error.toLowerCase().includes('timed out')) &&
                    !streamed &&
                    attempt < MAX_STREAM_ATTEMPTS - 1 &&
                    !options?.signal?.aborted;
                  if (isRetryable503) {
                    retryAttempt = true;
                    break;
                  }
                  throw new Error(parsed.error);
                }
                if (parsed.silent) {
                  isSilentTurn = true;
                }
                if (parsed.stopRequested) {
                  isStopRequested = true;
                }
                const isValidTranscript = (t?: string) =>
                  Boolean(
                    t &&
                      t.trim() &&
                      !/^(?:\[|\()?\s*\d{1,2}:\d{2}(?::\d{2})?\s*(?:\]|\))?[.!?।]*$/.test(
                        t.trim()
                      )
                  );
                if (isValidTranscript(parsed.transcript) && !userSynced && !parsed.silent) {
                  options?.onTranscript?.(parsed.transcript!);
                  audioUserWrite = syncUserMessage(parsed.transcript!);
                }
                if (isPlutoEmotion(parsed.emotion)) {
                  detectedEmotion = parsed.emotion;
                  options?.onEmotion?.(parsed.emotion);
                }
                if (parsed.delta) {
                  streamed += parsed.delta;
                  options?.onToken?.(streamed);
                }
                if (parsed.done) {
                  if (parsed.silent) {
                    isSilentTurn = true;
                  }
                  if (parsed.stopRequested) {
                    isStopRequested = true;
                  }
                  if (parsed.degraded) {
                    isDegradedReply = true;
                  }
                  if (isValidTranscript(parsed.transcript) && !userSynced && !parsed.silent) {
                    options?.onTranscript?.(parsed.transcript!);
                    audioUserWrite = syncUserMessage(parsed.transcript!);
                  }
                  finalReply = parsed.reply || streamed;
                  rawActions = Array.isArray(parsed.actions) ? parsed.actions : [];
                  sources = Array.isArray(parsed.sources)
                    ? parsed.sources.slice(0, LIMITS.MAX_ARRAY_ITEMS)
                    : [];
                  serverTtftMs = parsed.ttftMs;
                  if (parsed.tokenUsage || parsed.modelUsed) {
                    recordQuotaUsage({
                      ...parsed.tokenUsage,
                      modelUsed: parsed.modelUsed,
                    });
                  }
                }
              }
              if (retryAttempt) break;
            }
          } catch (readErr) {
            if (streamStalled && !streamed && attempt < MAX_STREAM_ATTEMPTS - 1 && !options?.signal?.aborted) {
              forceFastModelOnRetry = true;
              retryAttempt = true;
            } else if (streamStalled && streamed) {
              finalReply = streamed;
            } else {
              clearTimeout(attemptTimer);
              options?.signal?.removeEventListener('abort', onExternalAbort);
              await reader.cancel().catch(() => {});
              throw readErr;
            }
          }

          clearTimeout(attemptTimer);
          options?.signal?.removeEventListener('abort', onExternalAbort);

          if (retryAttempt) {
            await reader.cancel().catch(() => {});
            await new Promise((r) => setTimeout(r, 550));
            continue;
          }
          break;
        }
      } catch (err) {
        await audioUserWrite;
        if (err instanceof Error && err.name === 'AbortError') {
          throw new Error('PLUTO response cancelled or timed out.');
        }
        throw err;
      }

      if (!finalReply && streamed.trim() && !isSilentTurn) {
        finalReply = streamed.trim();
      }

      const latencyMs = Math.round(performance.now() - reqStartedAt);
      if (isSilentTurn) {
        return {
          reply: '',
          silent: true,
          ...(isStopRequested ? { stopRequested: true } : {}),
          actions: [],
          sources: [],
          latencyMs,
          ttftMs: serverTtftMs,
        };
      }

      if (!userSynced && hasAudio) {
        audioUserWrite = syncUserMessage('Voice message');
      }

      const replyText = clamp(finalReply || streamed || 'Command acknowledged.', LIMITS.MESSAGE_CONTENT);

      // Persist knowledge cache locally if factual & cacheable so future repeats cost 0 tokens
      const spokenQuestion = resolvedUserText || trimmed;
      if (
        !isDegradedReply &&
        spokenQuestion &&
        rawActions.length === 0 &&
        isCacheableFactualTurn(spokenQuestion, replyText)
      ) {
        saveLearnedKnowledgeEntry({
          uid: user.uid,
          question: spokenQuestion,
          answer: replyText,
          sourceLabel: sources[0]?.title || 'PLUTO Learned Knowledge',
          sourceUri: sources[0]?.uri,
        });
      }

      // Execute tool actions immediately when present so caller knows if approval is required
      let executedActions: ExecutedActionRecord[] = [];
      if (rawActions.length > 0) {
        try {
          executedActions = await executeJarvisActions(rawActions, spokenQuestion);
        } catch (err) {
          console.warn('Tool execution failed:', err);
        }
        // Attach clickable browser launch links for verified safe browser/site commands if not already in sources
        for (const act of rawActions) {
          if (act.tool === 'dispatch_computer_command') {
            const actApp = String(act.args?.appName || '');
            const actCmd = String(act.args?.command || act.args?.summary || '');
            const actHint = String(act.args?.reason || act.args?.summary || '');
            if (!hasExplicitDeviceActionIntent(spokenQuestion, actApp, actCmd, actHint)) {
              continue;
            }
            const link = extractBrowserLaunchLink(actApp, actCmd, actHint);
            if (link && !sources.some((s) => s.uri === link.uri)) {
              sources = [...sources, link].slice(0, LIMITS.MAX_ARRAY_ITEMS);
            }
          }
        }
      }

      // Persist auto-learned memories & assistant message in background so voice synthesis starts cleanly
      void (async () => {
        await audioUserWrite;

        // Deterministic zero-token conversation memory extractor (runs if auto-capture enabled & LLM didn't already save it)
        if (
          settings.memoryEnabled !== false &&
          settings.memoryAutoCapture !== false &&
          spokenQuestion &&
          !rawActions.some((a) => a.tool === 'save_memory' || a.tool === 'update_memory')
        ) {
          const speakerLabel =
            effectiveSpeaker && !effectiveSpeaker.isPrimary
              ? `${effectiveSpeaker.name} (${formatRelationshipLabel(effectiveSpeaker.relationship)})`
              : undefined;
          const autoLearned = extractAutoLearnMemories(spokenQuestion, memories, speakerLabel);
          for (const candidate of autoLearned.slice(0, 2)) {
            try {
              await saveMemory(
                candidate.category,
                candidate.content,
                candidate.importance,
                'auto',
                Boolean(candidate.pinned) || candidate.importance === 'high' || candidate.category === 'preference'
              );
              await logActivity('memory', 'Auto-Learned Memory', candidate.content, 'info');
            } catch (err) {
              console.warn('Background auto-memory sync failed:', err);
            }
          }
        }

        try {
          await addDoc(msgCol, {
            conversationId: convId,
            ownerId: user.uid,
            role: 'assistant',
            content: replyText,
            ...(executedActions.length > 0 ? { actions: executedActions } : {}),
            ...(sources.length > 0 ? { sources } : {}),
            createdAt: serverTimestamp(),
          });

          const existingConv = conversations.find((c) => c.id === convId);
          const titleBase = resolvedUserText || 'Voice Conversation';
          const nextTitle =
            !existingConv || existingConv.title === 'New Command Session' || existingConv.title === 'Voice Conversation'
              ? titleBase.slice(0, 64)
              : existingConv.title;

          await updateDoc(doc(db, 'conversations', convId), {
            title: clamp(nextTitle, LIMITS.TITLE),
            lastMessagePreview: clamp(replyText, LIMITS.PREVIEW),
            messageCount: Math.min(5000, (existingConv?.messageCount ?? messages.length) + 2),
            updatedAt: serverTimestamp(),
          });
        } catch (err) {
          console.warn('Background assistant message sync failed:', err);
        }
      })();

      const finalEmotion: PlutoEmotion =
        detectedEmotion !== 'neutral'
          ? detectedEmotion
          : (() => {
              const fromText = mapUserEmotionToPlutoMood(detectUserEmotion(spokenQuestion));
              return fromText !== 'neutral' ? fromText : inferEmotionFromReply(replyText);
            })();
      return {
        reply: replyText,
        emotion: finalEmotion,
        actions: executedActions,
        sources,
        latencyMs,
        ttftMs: serverTtftMs,
      };
    },
    [
      user,
      profile,
      activeConversationId,
      createConversation,
      messages,
      memories,
      devices,
      smartDevices,
      tasks,
      appPermissions,
      settings,
      executeJarvisActions,
      conversations,
      activeSpeaker,
      saveMemory,
      logActivity,
    ]
  );

  return {
    authReady,
    user,
    profile,
    settings,
    firebaseOnline,
    conversations,
    activeConversationId,
    setActiveConversationId,
    messages,
    memories,
    tasks,
    devices,
    smartDevices,
    visionLogs,
    activities,
    appPermissions,
    voiceProfiles,
    activeSpeaker,
    setActiveSpeaker,
    createConversation,
    deleteConversation,
    sendJarvisMessage,
    executeJarvisActions,
    saveMemory,
    updateMemory,
    deleteMemory,
    createTask,
    updateTaskStatus,
    deleteTask,
    addDevice,
    updateDeviceStatus,
    deleteDevice,
    addSmartDevice,
    updateSmartDevice,
    deleteSmartDevice,
    saveVisionLog,
    deleteVisionLog,
    addAppPermission,
    updateAppPermission,
    deleteAppPermission,
    saveVoiceProfile,
    renameVoiceProfile,
    setVoiceConsent,
    touchVoiceLastRecognized,
    deleteVoiceProfile,
    logActivity,
    markActivityRead,
    updateSettings,
  };
}
