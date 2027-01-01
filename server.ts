import 'dotenv/config';
import http from 'node:http';
import fs from 'node:fs';
import express from 'express';
import path from 'path';
import { fileURLToPath } from 'url';
import { createServer as createViteServer } from 'vite';
import { WebSocketServer, type WebSocket } from 'ws';
import {
  GoogleGenAI,
  Modality,
  ThinkingLevel,
  Type,
  type FunctionDeclaration,
  type Content,
  type GenerateContentConfig,
  type LiveServerMessage,
} from '@google/genai';
import {
  extractBrowserLaunchLink,
  hasExplicitDeviceActionIntent,
  isBasicSafeCommand,
  isStopVoiceIntent,
} from './src/lib/commandPolicy';
import {
  EMOTION_PROFILES,
  buildEmotionVoiceDirection,
  detectUserEmotion,
  getEmotionGuidanceLine,
  inferEmotionFromReply,
  isPlutoEmotion,
  mapUserEmotionToPlutoMood,
  parseMoodTag,
  type PlutoEmotion,
} from './src/lib/emotionEngine';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 3000;

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

const betaAi = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  apiVersion: 'v1beta',
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build',
    },
  },
});

function getErrorStatus(error: unknown): number {
  if (error && typeof error === 'object' && 'status' in error && typeof (error as { status: unknown }).status === 'number') {
    return (error as { status: number }).status;
  }
  const msg = error instanceof Error ? error.message : String(error);
  if (msg.includes('503') || msg.includes('UNAVAILABLE')) return 503;
  if (msg.includes('429') || msg.includes('RESOURCE_EXHAUSTED')) return 429;
  if (msg.includes('403') || msg.includes('PERMISSION_DENIED')) return 403;
  if (msg.includes('400') || msg.includes('API_KEY_INVALID')) return 400;
  if (msg.includes('404') || msg.includes('NOT_FOUND')) return 404;
  return 500;
}

function formatGeminiError(error: unknown, fallbackMessage: string): { status: number; message: string } {
  const status = getErrorStatus(error);
  if (status === 429) {
    return {
      status: 429,
      message:
        'Gemini API quota or rate limit reached. Please wait a moment and try again, or select a billing-enabled API key in Settings > Secrets to increase your quota.',
    };
  }
  if (status === 503) {
    return {
      status: 503,
      message:
        'The AI model is experiencing temporary high demand right now. Please try again in a few seconds.',
    };
  }
  if (status === 403 || status === 400) {
    return {
      status,
      message:
        'Gemini API key was rejected or is missing permissions. Please verify your API key in Settings > Secrets.',
    };
  }
  return {
    status,
    message: error instanceof Error ? error.message : fallbackMessage,
  };
}

async function withBackoff<T>(fn: () => Promise<T>, maxRetries = 2): Promise<T> {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const status = getErrorStatus(err);
      if ((status === 429 || status === 503) && attempt < maxRetries) {
        const delayMs = 350 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, delayMs));
        attempt += 1;
        continue;
      }
      throw err;
    }
  }
}

const modelCooldownUntil = new Map<string, number>();

function markModelCooldown(model: string, status: number): void {
  const now = Date.now();
  if (status === 404) {
    modelCooldownUntil.set(model, now + 180_000);
  } else if (status === 429) {
    modelCooldownUntil.set(model, now + 60_000);
  } else if (status === 503 || status === 504 || status === 408 || status === 500) {
    modelCooldownUntil.set(model, now + 20_000);
  }
}

function isModelCoolingDown(model: string): boolean {
  const until = modelCooldownUntil.get(model);
  if (!until) return false;
  if (Date.now() >= until) {
    modelCooldownUntil.delete(model);
    return false;
  }
  return true;
}

function getModelCascade(
  primary: 'gemini-4-hydrogen' | 'gemini-3.5-flash' | 'gemini-3.5-flash-lite'
): string[] {
  const ordered =
    primary === 'gemini-4-hydrogen'
      ? [
          'gemini-4-hydrogen',
          'gemini-3.5-flash',
          'gemini-3.6-flash',
          'gemini-3.5-flash-lite',
          'gemini-3.1-flash-lite',
          'gemini-3.8-flash',
        ]
      : primary === 'gemini-3.5-flash'
      ? [
          'gemini-3.5-flash',
          'gemini-3.5-flash-lite',
          'gemini-3.6-flash',
          'gemini-3.1-flash-lite',
          'gemini-4-hydrogen',
          'gemini-3.8-flash',
        ]
      : [
          'gemini-3.5-flash-lite',
          'gemini-3.1-flash-lite',
          'gemini-3.5-flash',
          'gemini-3.6-flash',
          'gemini-4-hydrogen',
          'gemini-3.8-flash',
        ];
  const healthy = ordered.filter((m) => !isModelCoolingDown(m));
  const cooling = ordered.filter((m) => isModelCoolingDown(m));
  return [...healthy, ...cooling];
}

function getThinkingLevelForModel(model: string, userLevel?: string, wantsDeep = false): ThinkingLevel {
  if (model.includes('lite')) {
    return ThinkingLevel.MINIMAL;
  }
  if (userLevel === 'HIGH') return ThinkingLevel.HIGH;
  if (userLevel === 'MEDIUM') return ThinkingLevel.MEDIUM;
  if (!wantsDeep && (!userLevel || userLevel === 'LOW')) {
    return ThinkingLevel.MINIMAL;
  }
  if (model === 'gemini-4-hydrogen' && wantsDeep) {
    return ThinkingLevel.MEDIUM;
  }
  return ThinkingLevel.LOW;
}

const jarvisFunctionDeclarations: FunctionDeclaration[] = [
  {
    name: 'save_memory',
    description:
      'Store an important personal fact, user preference, contact, routine, or project detail into PLUTO long-term memory.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        category: {
          type: Type.STRING,
          description: 'One of: preference, fact, contact, routine, project',
        },
        content: {
          type: Type.STRING,
          description: 'Concise, clear statement of what to remember.',
        },
        importance: {
          type: Type.STRING,
          description: 'Either normal or high.',
        },
      },
      required: ['category', 'content'],
    },
  },
  {
    name: 'create_task',
    description:
      'Create a structured task or multi-step plan/reminder in the PLUTO Task Manager.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: {
          type: Type.STRING,
          description: 'Short clear title of the task or reminder.',
        },
        description: {
          type: Type.STRING,
          description: 'Detailed context or goal.',
        },
        priority: {
          type: Type.STRING,
          description: 'One of: low, medium, high',
        },
        targetPlatform: {
          type: Type.STRING,
          description: 'One of: web, desktop, mobile, smart_home',
        },
        actionType: {
          type: Type.STRING,
          description: 'One of: task, reminder, desktop_command, mobile_action',
        },
        steps: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Ordered list of concrete execution steps (up to 6).',
        },
        dueAt: {
          type: Type.STRING,
          description: 'Optional due date/time text.',
        },
      },
      required: ['title', 'priority'],
    },
  },
  {
    name: 'dispatch_computer_command',
    description:
      'ONLY call when the user explicitly requests opening an external app, website, or link, placing a call, sending a message/email, getting directions, or running a device command in their latest message. Never call during casual conversation or learning questions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        appName: {
          type: Type.STRING,
          description: 'Name of the application or system utility.',
        },
        command: {
          type: Type.STRING,
          description: 'Exact command or action to perform.',
        },
        targetPlatform: {
          type: Type.STRING,
          description: 'Either desktop or mobile.',
        },
        reason: {
          type: Type.STRING,
          description: 'Why this command is being run.',
        },
        steps: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Steps in the automation sequence.',
        },
      },
      required: ['appName', 'command', 'targetPlatform'],
    },
  },
  {
    name: 'control_smart_device',
    description:
      'Control a smart home device such as lights, thermostat/climate, security lock/perimeter, media, or power.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        deviceQuery: {
          type: Type.STRING,
          description: 'Device name, room, or category to match.',
        },
        isOn: {
          type: Type.BOOLEAN,
          description: 'Turn device on (true) or off (false).',
        },
        level: {
          type: Type.NUMBER,
          description: 'Numeric level 0-100 (e.g. brightness %, volume %, or target temperature).',
        },
        mode: {
          type: Type.STRING,
          description: 'Optional mode label like warm, cool, eco, armed, focus.',
        },
      },
      required: ['deviceQuery'],
    },
  },
  {
    name: 'complete_task',
    description:
      'Mark an existing open task or reminder in the PLUTO Task Manager as completed or in_progress when the user says they finished it or started working on it.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        taskQuery: {
          type: Type.STRING,
          description: 'Keywords or title fragment matching the task to update.',
        },
        status: {
          type: Type.STRING,
          description: 'Target status: completed or in_progress (defaults to completed).',
        },
      },
      required: ['taskQuery'],
    },
  },
  {
    name: 'update_memory',
    description:
      'Update or delete an existing personal memory when the user corrects a stored preference/fact or asks PLUTO to forget something.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        matchQuery: {
          type: Type.STRING,
          description: 'Keywords from the existing memory to update or forget.',
        },
        action: {
          type: Type.STRING,
          description: 'Either update or delete.',
        },
        newContent: {
          type: Type.STRING,
          description: 'Updated concise statement (required when action is update).',
        },
        category: {
          type: Type.STRING,
          description: 'Optional category: preference, fact, contact, routine, project',
        },
        importance: {
          type: Type.STRING,
          description: 'Optional importance: normal or high',
        },
      },
      required: ['matchQuery', 'action'],
    },
  },
  {
    name: 'run_smart_scene',
    description:
      'Apply a multi-device smart home atmosphere preset (morning, focus, chill, night, or away) across the user smart home devices.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        scene: {
          type: Type.STRING,
          description: 'One of: morning, focus, chill, night, away',
        },
        reason: {
          type: Type.STRING,
          description: 'Optional short note on why the scene is being activated.',
        },
      },
      required: ['scene'],
    },
  },
  {
    name: 'set_timer',
    description:
      'Start a live countdown focus or reminder timer in the PLUTO Command Center (for Pomodoro, cooking, breaks, or quick reminders).',
    parameters: {
      type: Type.OBJECT,
      properties: {
        durationSeconds: {
          type: Type.NUMBER,
          description: 'Duration in seconds (between 5 and 43200).',
        },
        label: {
          type: Type.STRING,
          description: 'Short friendly label for the timer (e.g., Focus Sprint, Chai Break, Call Alex).',
        },
      },
      required: ['durationSeconds', 'label'],
    },
  },
  {
    name: 'approve_pending_command',
    description:
      'Approve or deny a pending desktop/mobile automation command currently awaiting user approval when the user says approve, yes, allow, go ahead, haan kar do, deny, reject, or cancel.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        decision: {
          type: Type.STRING,
          description: 'Either approve or deny.',
        },
        taskQuery: {
          type: Type.STRING,
          description: 'Optional keywords matching the pending command title.',
        },
      },
      required: ['decision'],
    },
  },
  {
    name: 'desktop_gui_action',
    description:
      'Request an approval-gated mouse or keyboard action on the paired local desktop (gui_click, gui_move, gui_type, gui_hotkey, gui_scroll). ALWAYS requires explicit user approval before executing and can be halted instantly via Esc×2 or moving the mouse.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action: {
          type: Type.STRING,
          description: 'One of: gui_click, gui_move, gui_type, gui_hotkey, gui_scroll.',
        },
        x: { type: Type.NUMBER, description: 'Screen X coordinate in pixels (for gui_click / gui_move).' },
        y: { type: Type.NUMBER, description: 'Screen Y coordinate in pixels (for gui_click / gui_move).' },
        button: { type: Type.STRING, description: 'left, right, or middle (for gui_click).' },
        doubleClick: { type: Type.BOOLEAN, description: 'Whether to double-click.' },
        text: { type: Type.STRING, description: 'Text to type (for gui_type, max 500 chars).' },
        keys: {
          type: Type.ARRAY,
          items: { type: Type.STRING },
          description: 'Allowlisted hotkey tokens e.g. ["cmd", "k"] or ["ctrl", "c"].',
        },
        deltaX: { type: Type.NUMBER, description: 'Horizontal scroll delta (for gui_scroll).' },
        deltaY: { type: Type.NUMBER, description: 'Vertical scroll delta (for gui_scroll).' },
        reason: { type: Type.STRING, description: 'Short explanation shown in the approval prompt.' },
      },
      required: ['action'],
    },
  },
  {
    name: 'highlight_screen_region',
    description:
      'Draw a safe, click-through on-screen highlight box and label pointing to a specific button or UI region while explaining something to the user. Visual-only; does not click or modify anything.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        x: { type: Type.NUMBER, description: 'Left X pixel coordinate.' },
        y: { type: Type.NUMBER, description: 'Top Y pixel coordinate.' },
        width: { type: Type.NUMBER, description: 'Width in pixels (default 180).' },
        height: { type: Type.NUMBER, description: 'Height in pixels (default 56).' },
        label: { type: Type.STRING, description: 'Short label shown above the highlight.' },
        color: { type: Type.STRING, description: 'Hex color like #00D9FF or #F59E0B.' },
        durationMs: { type: Type.NUMBER, description: 'How long to show (500-15000 ms).' },
      },
      required: ['x', 'y', 'label'],
    },
  },
];

interface ChatHistoryItem {
  role: 'user' | 'assistant';
  content: string;
}

interface ActionPayload {
  tool: string;
  args: Record<string, unknown>;
}

interface MemoryInput {
  category?: string;
  content?: string;
  importance?: string;
  pinned?: boolean;
}

interface TaskInput {
  title?: string;
  status?: string;
  priority?: string;
}

interface TokenUsageSummary {
  promptTokens: number;
  outputTokens: number;
  thinkingTokens: number;
  totalTokens: number;
  estimatedSavedTokens: number;
}

interface TurnSignals {
  emotion:
    | 'frustrated'
    | 'stressed'
    | 'tired'
    | 'low'
    | 'confused'
    | 'excited'
    | 'grateful'
    | 'disappointed'
    | 'humorous'
    | 'curious'
    | 'neutral';
  isFollowUpOrIncomplete: boolean;
  wantsTechnicalDetail: boolean;
  wantsDeepReasoning: boolean;
  wantsTeachingMode: boolean;
  needsLiveWebInfo: boolean;
  wantsDailySummary: boolean;
  explicitRememberRequest: boolean;
  isCasual: boolean;
  isVoiceTurn: boolean;
  needsSmartHomeTool: boolean;
  needsSceneTool: boolean;
  needsTimerTool: boolean;
  needsComputerTool: boolean;
  needsTaskTool: boolean;
  needsMemoryTool: boolean;
  hasUrls: boolean;
  referencesPastSessions: boolean;
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'that', 'this', 'from', 'have', 'has', 'had', 'what', 'when', 'where',
  'which', 'who', 'why', 'how', 'will', 'your', 'you', 'are', 'was', 'were', 'can', 'could', 'would',
  'should', 'about', 'into', 'just', 'like', 'some', 'more', 'very', 'also', 'too', 'make', 'tell',
  'give', 'help', 'good', 'best', 'want', 'need', 'know', 'thing', 'things', 'something', 'anything',
  'please', 'pluto', 'jarvis', 'hey', 'suno', 'hello', 'hi', 'okay', 'ok', 'yes', 'yeah', 'sure',
  'mera', 'meri', 'mere', 'mujhe', 'mujhse', 'aap', 'aapka', 'aapki', 'aapke', 'tum', 'tumhara',
  'kya', 'kaun', 'kaise', 'kahan', 'kab', 'kyun', 'kyu', 'hai', 'hain', 'hoon', 'hun', 'tha', 'thi',
  'the', 'hoga', 'hogi', 'kar', 'karo', 'karna', 'kardo', 'karke', 'bata', 'batao', 'bataiye', 'bolo',
  'aaj', 'kal', 'abhi', 'phir', 'fir', 'bas', 'sirf', 'bhi', 'toh', 'aur', 'par', 'mein', 'nahi',
  'nahin', 'haan', 'han', 'accha', 'achha', 'acha', 'bahut', 'bohot', 'thoda', 'thodi', 'bhai', 'yaar',
  'wala', 'wali', 'wale', 'uska', 'uski', 'uske', 'iska', 'iski', 'iske', 'yeh', 'woh', 'matlab',
  'hindi', 'english', 'hinglish', 'option', 'options',
]);

function detectTurnSignals(
  message: string,
  history: ChatHistoryItem[],
  isVoiceTurn = false,
  smartDevices: Array<{ name?: string; room?: string }> = []
): TurnSignals {
  const lower = message.toLowerCase().trim();
  const wordCount = lower.split(/\s+/).filter(Boolean).length;
  const recentCombined = `${lower} ${history
    .slice(-2)
    .map((h) => (h.content || '').toLowerCase())
    .join(' ')}`;

  const emotion: TurnSignals['emotion'] = detectUserEmotion(lower);

  const isFollowUpOrIncomplete =
    (history.length > 0 && wordCount <= 8) ||
    /\b(that project|that one|previous one|the last one|do it again|continue|keep going|add .* too|also add|what about|same thing|change it|instead|why not|dobara|phir se|aur bhi|isko|woh wala|usko|aage)\b/i.test(
      lower
    );

  const wantsTechnicalDetail =
    /```|`[^`]+`|\b(code|coding|program|programming|script|bug|debug|error|exception|stack\s*trace|api|sdk|database|db|sql|nosql|postgres|mysql|sqlite|mongo|mongodb|redis|kafka|firestore|supabase|firebase|react|nextjs|next\.js|vue|angular|svelte|typescript|javascript|python|java|c\+\+|cpp|c#|csharp|rust|golang|kotlin|swift|flutter|dart|node|nodejs|express|django|flask|fastapi|spring|html|css|tailwind|graphql|rest\s*api|grpc|websocket|sse|json|yaml|regex|docker|kubernetes|k8s|aws|gcp|azure|cloudflare|workers?|ci\/cd|devops|git|github|linux|bash|shell|nginx|dns|http|https|tcp|udp|tls|ssl|cors|oauth|jwt|auth|encryption|cybersecurity|security|xss|csrf|ssrf|sql\s*injection|architecture|system\s*design|microservice|monolith|load\s*balanc|cdn|cache|caching|index|indexing|sharding|replication|algorithm|dsa|data\s*structure|big\s*o|complexity|recursion|dynamic\s*programming|binary\s*tree|linked\s*list|graph|hash\s*map|async|await|promise|closure|hoisting|event\s*loop|thread|concurrency|parallelism|mutex|deadlock|race\s*condition|memory\s*leak|garbage\s*collect|compiler|runtime|v8|jvm|implement|optimize|refactor|query|server|backend|frontend|fullstack|deploy|deployment|llm|rag|embedding|transformer|neural|machine\s*learning|deep\s*learning|vector\s*db|prompt\s*engineering|fine[- ]?tun|syntax|code\s+dikhao|samjhao|kaise\s+kaam\s+karta|how\s+does\s+.+\s+work)\b/i.test(
      lower
    );

  const wantsDeepReasoning =
    /\b(compare|trade-?offs?|pros\s+and\s+cons|architecture|system\s*design|debug|root\s*cause|optimize|strategy|plan\s+out|analyze|analyse|calculate|math|derive|proof|why\s+is\s+.+\s+failing|best\s+approach|should\s+i\s+choose|difference\s+between|\bvs\.?\b|versus|big\s*o|time\s+complexity|space\s+complexity|scale|scaling|distributed|consensus|cap\s+theorem|race\s*condition|memory\s*leak|deadlock|bottleneck|production|best\s+practice|code\s+review|review\s+this|security\s+audit|deep\s*dive|from\s+scratch|first\s+principles|under\s+the\s+hood|internals|interview)\b/i.test(
      lower
    );

  const wantsTeachingMode =
    /\b(teach|learn|explain|tutorial|lesson|quiz|test\s+me|practice|exercise|challenge|flashcard|interview\s+prep|roadmap|syllabus|curriculum|study\s+plan|from\s+scratch|like\s+i'?m|eli5|beginner|intermediate|advanced|analogy|mental\s+model|step\s+by\s+step|walk\s+me\s+through|guide\s+me|how\s+to\s+understand|concept|difference\s+between|what\s+is\s+(?:a|an|the)\s+\w+|how\s+does\s+.+\s+work|samjhao|samjhaiye|sikhao|sikhaiye|padhao|padhaiye|batao\s+kaise|kaise\s+hota\s+hai|kaise\s+kaam\s+karta|kya\s+hota\s+hai)\b/i.test(
      lower
    );

  const needsLiveWebInfo =
    /\b(latest|current|today|today's|abhi ka|abhi ki|live score|weather|mausam|news|khabar|price|stock|crypto|bitcoin|release date|new version|latest version|deprecated|changelog|migration guide|release notes|official docs|documentation|who won|2025|2026|search\s+(?:online|google|for|on|about|the\s+web|website|site)|look\s*up|find\s+(?:me\s+)?(?:a\s+)?(?:website|site|link|info))\b/i.test(
      lower
    );

  const wantsDailySummary =
    /\b(daily summary|briefing|brief me|today's plan|todays plan|pending tasks|unfinished|what is left|aaj ka plan|kya baaki)\b/i.test(
      lower
    );

  const explicitRememberRequest =
    /\b(remember|save this|note that|don't forget|keep in mind|forget that|update my|yaad rakh|yaad rakhna|save kar|bhool ja|don't use|do not use|don't say|do not say|stop using|stop saying|never use|never say|avoid using|always use|always say|from now on|mat bolo|mat bola|use mat kar|mat use kar|mat kaho|ab se|hamesha|kabhi mat)\b/i.test(
      lower
    );

  const isCasual =
    /\b(how are you|what's up|whats up|sup|bored|good morning|good evening|good afternoon|kaise ho|kya haal|kya scene|hello|hi|hey|yaar|bro|bhai|dost)\b/i.test(
      lower
    );

  const smartDeviceHints =
    /\b(light|lights|lamp|bulb|ac|air condition|thermostat|temp|temperature|fan|lock|door|security|alarm|camera|tv|media|speaker|volume|power|plug|dim|bright|turn on|turn off|switch on|switch off|chalu|band|on kar|off kar|kam kar|badha|room|bedroom|workshop|kitchen|living|studio|eco|warm|cool|focus mode|smart home)\b/i.test(
      recentCombined
    ) ||
    smartDevices.some((sd) => {
      const n = (sd.name || '').toLowerCase();
      const r = (sd.room || '').toLowerCase();
      return (n.length >= 3 && recentCombined.includes(n)) || (r.length >= 3 && recentCombined.includes(r));
    });

  const needsSmartHomeTool = smartDevices.length > 0 && smartDeviceHints;

  const needsSceneTool =
    smartDevices.length > 0 &&
    /\b(scene|preset|morning mode|focus mode|deep work|chill mode|movie mode|night mode|sleep mode|bedtime|away mode|good night|subah ka mode|kaam ka mode|sona hai)\b/i.test(
      recentCombined
    );

  const needsTimerTool =
    /\b(timer|countdown|stopwatch|pomodoro|alarm|minute|minutes|min|mins|second|seconds|sec|secs|hour|hours|ghanta|ghante|lagao|laga do)\b/i.test(
      recentCombined
    );

  const needsComputerTool =
    /\b(open|launch|start|close|run|execute|command|terminal|shell|script|app|application|desktop|laptop|mobile|phone|call|dial|ring|sms|text|whatsapp|email|mail|directions|navigate|route|maps|nearest|near\s+me|shortcut|vscode|vs code|chrome|browser|spotify|docker|file|folder|diagnostics|organize|click|double[- ]click|right[- ]click|cursor|mouse|keyboard|hotkey|keystroke|scroll|type|press|coordinates?|highlight|overlay|annotate|annotation|point\s+to|point\s+out|screen|button|region|khol|chalao|band kar|bulao|milao|bhejo|rasta)\b/i.test(
      recentCombined
    );

  const needsTaskTool =
    wantsDailySummary ||
    /\b(task|tasks|todo|to-do|remind|reminder|schedule|deadline|plan|add to|mark .* done|finished|completed|complete|done with|start working|in progress|yaad dila|kaam|khatam|poora|kar liya|baki)\b/i.test(
      recentCombined
    );

  const needsMemoryTool =
    explicitRememberRequest ||
    /\b(my name|i am |i'm |i live|i work|i like|i love|i prefer|my favorite|my favourite|my project|working on|building|friend|contact|routine|every morning|every day|always|usually|don't use|do not use|don't say|stop saying|stop using|never use|never say|mat bolo|mat bola|use mat kar|call me|mera|meri|mere|mujhe|pasand|banate|project)\b/i.test(
      lower
    );

  const hasUrls = /https?:\/\/[^\s)]+/i.test(message);

  const referencesPastSessions =
    /\b(earlier|last time|yesterday|previous|before|other chat|last chat|pehle|kal|pichli|pichle)\b/i.test(
      lower
    );

  return {
    emotion,
    isFollowUpOrIncomplete,
    wantsTechnicalDetail,
    wantsDeepReasoning,
    wantsTeachingMode,
    needsLiveWebInfo,
    wantsDailySummary,
    explicitRememberRequest,
    isCasual,
    isVoiceTurn,
    needsSmartHomeTool,
    needsSceneTool,
    needsTimerTool,
    needsComputerTool,
    needsTaskTool,
    needsMemoryTool,
    hasUrls,
    referencesPastSessions,
  };
}

function extractContentTokens(text: string): string[] {
  return Array.from(
    new Set(
      text
        .toLowerCase()
        .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    )
  );
}

const EXPLICIT_TOPIC_PIVOT_RE =
  /\b(by\s+the\s+way|btw|anyway|forget\s+that|never\s*mind|leave\s+that|moving\s+on|change\s+(?:the\s+)?topic|different\s+(?:topic|question|thing)|new\s+(?:topic|question)|another\s+(?:topic|question|thing)|chhodo\s+(?:woh|wo|use|ye|yeh)|(?:woh|wo|ye|yeh)\s+chhodo|chhod\s+do|alag\s+(?:baat|sawaal|topic)|ek\s+(?:aur|alag)\s+(?:baat|sawaal)|achha\s+ek\s+baat\s+bata|waise\s+ek\s+baat|baat\s+badal)\b/i;

const ANAPHORIC_FOLLOWUP_RE =
  /\b(it|its|that|this|those|these|them|they|same|more|else|again|continue|next|previous|earlier|above|below|iska|iski|iske|isme|ispe|isse|uska|uski|uske|usme|uspe|usse|inki|unki|yeh|ye|woh|wo|wahi|aur|phir|dobara|baki|dusra|doosra|koi\s+aur|kaunsa|kaunsi|kaunse|konsa|konsi|konse|inmein\s+se|inme\s+se|dono\s+mein\s+se|dono\s+me\s+se|which\s+one|which\s+is\s+better|which\s+should|best\s+one|detail|details|explain\s+more|tell\s+me\s+more|go\s+on|keep\s+going|what\s+else|why\s+so|how\s+so|what\s+if|instead|shorter|simpler|short\s+mein|simple\s+mein|detail\s+mein|summarize|summary|translate|hinglish\s+mein|hindi\s+mein|english\s+mein|example|examples|step\s*\d+|first\s+one|second\s+one|last\s+one|cheaper|sasta|faster|better|compare|comparison|difference|pros|cons|alternative|alternatives)\b/i;

const IMPLICIT_ATTRIBUTE_FOLLOWUP_RE =
  /^\s*(?:and\s+|aur\s+|what\s+about\s+|how\s+about\s+|how\s+is\s+|how\s+much\s+|how\s+long\s+|iska\s+|uska\s+|total\s+|average\s+|approx\s+|kitna\s+|kitne\s+|kitni\s+)?(?:price|cost|rate|budget|kharcha|fees?|salary|fare|rent|price\s+range|kitna|kitne|kitni|battery(?:\s+life|\s+backup)?|camera(?:\s+quality)?|display|screen|sound|audio|speaker|ram|storage|processor|chip|performance|gaming|heating|build(?:\s+quality)?|design|mileage|range|speed|size|weight|colou?r|timing|timings|time|hours?|open|duration|distance|location|address|venue|route|weather|mausam|menu|recipe|ingredients?|calories|protein|reviews?|rating|specs?|features?|warranty|availability|stock|delivery|booking|steps?|tips?|benefit|benefits|side\s+effects?|risk|risks?|deadline|status|meaning|matlab|fix|error|why|kyun|how|kaise|when|kab|where|kahan|who|kaun|best\s+one|which\s+one|kaunsa|kaunsi)(?:\s+(?:kya|hai|hain|hoga|hogi|honge|kaisa|kaisi|kaise|lagega|lagegi|lagenge|aayega|aayegi|padega|padegi|milega|milegi|chalta|chalti|deti|deta|rahega|rahegi|batao|bataiye|tell|please|in\s+india|india\s+mein|here|ka|ki|ke|lag|raha|rahi|rahe|jaise|tak|mein|me|kitna|kitni|kitne))*\s*[?？!.]*\s*$/i;

interface TurnTopicAnalysis {
  relation: 'new_conversation' | 'explicit_pivot' | 'topic_shift' | 'follow_up' | 'same_topic';
  topicShifted: boolean;
  activeTopic: string;
  domain: string;
  intentHint: string;
}

function classifyTopicDomain(text: string): string {
  const lower = text.toLowerCase();
  if (/\b(flight|train|pnr|hotel|trip|travel|tour|jaipur|goa|delhi|mumbai|bangalore|ticket|visa|itinerary|route|directions|maps|metro|cab|uber|ola|airport)\b/.test(lower)) {
    return 'travel';
  }
  if (/\b(code|bug|debug|error|api|react|typescript|javascript|python|node|server|deploy|cloudflare|firebase|firestore|database|sql|git|github|css|html|app|build|compile|docker|terminal)\b/.test(lower)) {
    return 'coding_tech';
  }
  if (/\b(price|cost|buy|purchase|compare|macbook|iphone|laptop|phone|tablet|watch|camera|headphone|earbuds|tv|spec|specs|review|amazon|flipkart|discount|deal|sasta|budget)\b/.test(lower)) {
    return 'shopping_comparison';
  }
  if (/\b(gym|workout|exercise|diet|protein|weight|muscle|calories|run|running|walk|yoga|sleep|health|doctor|medicine|pain|fever|headache|tired|nap|fitness)\b/.test(lower)) {
    return 'health_fitness';
  }
  if (/\b(recipe|cook|cooking|pasta|paneer|dal|roti|chai|coffee|breakfast|lunch|dinner|snack|food|pizza|burger|restaurant|cafe|ingredients|khana)\b/.test(lower)) {
    return 'cooking_food';
  }
  if (/\b(bill|electricity|tax|gst|emi|loan|bank|upi|salary|invest|stock|mutual\s+fund|sip|crypto|expense|budget|money|payment|insurance|paise)\b/.test(lower)) {
    return 'finance_bills';
  }
  if (/\b(light|lights|fan|ac|thermostat|lamp|lock|door|camera|speaker|scene|smart\s+home)\b/.test(lower)) {
    return 'smart_home';
  }
  if (/\b(timer|alarm|reminder|task|todo|schedule|calendar|meeting|appointment|deadline)\b/.test(lower)) {
    return 'schedule_tasks';
  }
  if (/\b(whatsapp|call|dial|sms|email|mail|shortcut|open\s+app|launch|click|highlight|overlay|screenshot|screen)\b/.test(lower)) {
    return 'device_control';
  }
  if (/\b(write|draft|essay|letter|mail\s+likh|story|poem|caption|bio|resume|cv|translate|summarize|summary|explain|meaning|matlab|learn)\b/.test(lower)) {
    return 'learning_writing';
  }
  return 'general';
}

function inferIntentHint(message: string, relation: TurnTopicAnalysis['relation']): string {
  const lower = message.trim().toLowerCase();
  if (/\b(compare|difference|vs\.?|better|fark)\b/.test(lower)) return 'User wants a clear side-by-side comparison and a recommendation.';
  if (/\b(short|shorter|brief|quick|tldr|tl;dr|short\s+mein|seedha)\b/.test(lower)) return 'User wants a very concise, straight-to-the-point answer.';
  if (/\b(simple|simply|eli5|easy|samjha|simple\s+mein|asaan)\b/.test(lower)) return 'User wants a jargon-free simple explanation with an everyday example.';
  if (/\b(step\s+by\s+step|steps|how\s+to|kaise\s+kar(?:e|ein|un|na)?)\b/.test(lower)) return 'User wants actionable numbered/ordered steps.';
  if (/\b(pros\s+and\s+cons|pros|cons|fayde|nuksan)\b/.test(lower)) return 'User wants balanced pros and cons with a practical takeaway.';
  if (/\b(price|cost|kitna|kitne|rate|budget)\b/.test(lower)) return 'User is asking about price/cost/budget for the current subject.';
  if (/\b(fix|debug|solve|error|not\s+working|nahi\s+chal)\b/.test(lower)) return 'User wants root-cause debugging and a direct fix.';
  if (/\b(translate|hindi\s+mein|english\s+mein|hinglish\s+mein)\b/.test(lower)) return 'User wants the previous or given content converted into the requested language.';
  if (relation === 'follow_up') return 'Implicit follow-up: answer strictly in the context of the active topic without asking "what do you mean?".';
  return '';
}

function extractActiveTopicLabel(history: ChatHistoryItem[]): string {
  const userTurns = history.filter((h) => h.role !== 'assistant' && h.content?.trim());
  if (userTurns.length === 0) return '';
  // Prefer the most recent substantive user message (not a tiny 1-2 word follow-up like "price?" or "yes")
  for (let i = userTurns.length - 1; i >= Math.max(0, userTurns.length - 4); i--) {
    const raw = (userTurns[i].content || '').trim();
    const cleaned = raw
      .replace(/\[HEARD:\s*[^\]]*\]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
    const tokens = extractContentTokens(cleaned);
    if (tokens.length >= 2 || (cleaned.length >= 16 && tokens.length >= 1)) {
      return cleaned.slice(0, 120);
    }
  }
  return (userTurns[userTurns.length - 1].content || '').trim().slice(0, 100);
}

function analyzeTurnTopic(
  message: string,
  history: ChatHistoryItem[],
  isFollowUpOrIncomplete: boolean
): TurnTopicAnalysis {
  const cleanHistory = history.filter((h) => h?.content?.trim());
  const trimmed = message.trim();
  const baseDomain = classifyTopicDomain(trimmed);

  if (cleanHistory.length === 0 || !trimmed) {
    return {
      relation: 'new_conversation',
      topicShifted: false,
      activeTopic: '',
      domain: baseDomain,
      intentHint: inferIntentHint(trimmed, 'new_conversation'),
    };
  }

  const activeTopic = extractActiveTopicLabel(cleanHistory);
  const recentText = cleanHistory
    .slice(-4)
    .map((h) => h.content || '')
    .join(' ');
  const recentDomain = classifyTopicDomain(recentText);

  // 1. Explicit user pivot always resets the thread cleanly (even if a stray word overlaps)
  if (EXPLICIT_TOPIC_PIVOT_RE.test(trimmed)) {
    return {
      relation: 'explicit_pivot',
      topicShifted: true,
      activeTopic: '',
      domain: baseDomain,
      intentHint: inferIntentHint(trimmed, 'explicit_pivot'),
    };
  }

  // 2. Strong implicit/anaphoric follow-ups (e.g., "price?", "battery life?", "simple mein batao", "aur options?")
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  if (
    IMPLICIT_ATTRIBUTE_FOLLOWUP_RE.test(trimmed) ||
    ANAPHORIC_FOLLOWUP_RE.test(trimmed) ||
    wordCount <= 2
  ) {
    return {
      relation: 'follow_up',
      topicShifted: false,
      activeTopic,
      domain: baseDomain !== 'general' ? baseDomain : recentDomain,
      intentHint: inferIntentHint(trimmed, 'follow_up'),
    };
  }

  // 3. Domain + keyword overlap check
  const msgTokens = extractContentTokens(trimmed);
  if (msgTokens.length === 0) {
    return {
      relation: isFollowUpOrIncomplete ? 'follow_up' : 'same_topic',
      topicShifted: false,
      activeTopic,
      domain: recentDomain,
      intentHint: inferIntentHint(trimmed, 'follow_up'),
    };
  }

  const recentSet = new Set(extractContentTokens(recentText));
  let overlap = 0;
  for (const tok of msgTokens) {
    if (recentSet.has(tok)) overlap += 1;
  }
  const overlapRatio = overlap / msgTokens.length;

  // Same concrete domain (e.g., both about shopping/MacBook or coding/React) keeps thread even on low exact word overlap
  const sameSpecificDomain = baseDomain !== 'general' && baseDomain === recentDomain;
  if (overlap >= 1 && (overlapRatio >= 0.25 || sameSpecificDomain || isFollowUpOrIncomplete)) {
    return {
      relation: 'same_topic',
      topicShifted: false,
      activeTopic,
      domain: baseDomain !== 'general' ? baseDomain : recentDomain,
      intentHint: inferIntentHint(trimmed, 'same_topic'),
    };
  }

  if (sameSpecificDomain && wordCount <= 7 && recentSet.size > 0) {
    return {
      relation: 'follow_up',
      topicShifted: false,
      activeTopic,
      domain: baseDomain,
      intentHint: inferIntentHint(trimmed, 'follow_up'),
    };
  }

  // Clear shift to an unrelated topic
  if (baseDomain !== 'general' && recentDomain !== 'general' && baseDomain !== recentDomain) {
    return {
      relation: 'topic_shift',
      topicShifted: true,
      activeTopic: '',
      domain: baseDomain,
      intentHint: inferIntentHint(trimmed, 'topic_shift'),
    };
  }

  const shifted = overlap === 0 || (msgTokens.length >= 3 && overlapRatio < 0.25);
  return {
    relation: shifted ? 'topic_shift' : 'same_topic',
    topicShifted: shifted,
    activeTopic: shifted ? '' : activeTopic,
    domain: shifted ? baseDomain : baseDomain !== 'general' ? baseDomain : recentDomain,
    intentHint: inferIntentHint(trimmed, shifted ? 'topic_shift' : 'same_topic'),
  };
}

function detectTopicShift(
  message: string,
  history: ChatHistoryItem[],
  isFollowUpOrIncomplete: boolean
): boolean {
  return analyzeTurnTopic(message, history, isFollowUpOrIncomplete).topicShifted;
}

function selectRelevantMemories(
  memories: MemoryInput[],
  message: string,
  history: ChatHistoryItem[],
  memoryEnabled: boolean,
  topicShifted = false
): MemoryInput[] {
  if (!memoryEnabled || !Array.isArray(memories) || memories.length === 0) {
    return [];
  }

  const messageTokens = extractContentTokens(message);
  const historyTokens = topicShifted
    ? []
    : extractContentTokens(history.slice(-1).map((h) => h.content || '').join(' '));
  const contextText = (
    topicShifted ? message : [message, ...history.slice(-1).map((h) => h.content || '')].join(' ')
  ).toLowerCase();

  const scored = memories.map((m, idx) => {
    const contentLower = (m.content || '').toLowerCase();
    const cat = (m.category || 'fact').toLowerCase();
    let score = 0;

    for (const tok of messageTokens) {
      if (contentLower.includes(tok)) {
        score += 6;
      }
    }
    for (const tok of historyTokens) {
      if (contentLower.includes(tok) && !messageTokens.includes(tok)) {
        score += 2;
      }
    }

    if (
      cat === 'project' &&
      /\b(project|app|build|feature|design|task|work|continue|that)\b/i.test(contextText)
    ) {
      score += 3;
    } else if (
      cat === 'preference' &&
      /\b(prefer|like|style|design|voice|language|mode)\b/i.test(contextText)
    ) {
      score += 2;
    } else if (
      cat === 'routine' &&
      /\b(morning|evening|daily|routine|schedule|briefing|summary|today)\b/i.test(contextText)
    ) {
      score += 2;
    }

    if (m.pinned) score += 2;
    if (m.importance === 'high') score += 1;

    return { m, score, idx };
  });

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);

  // Return top relevant memories (prioritizing direct matches to the CURRENT topic)
  const top = scored.filter((item) => item.score >= 3).slice(0, 6);
  if (top.length < 2 && !topicShifted) {
    for (const item of scored) {
      if (!top.includes(item) && (item.m.pinned || item.m.importance === 'high')) {
        top.push(item);
      }
      if (top.length >= 3) break;
    }
  }
  return top.map((t) => t.m);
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

function filterToolActions(
  rawActions: ActionPayload[],
  settings: Record<string, unknown>,
  signals: TurnSignals,
  userText = ''
): ActionPayload[] {
  const memoryEnabled = settings.memoryEnabled !== false;
  const memoryAutoCapture = settings.memoryAutoCapture !== false;

  return rawActions
    .filter((act) => {
      if (act.tool === 'save_memory') {
        if (!memoryEnabled) return false;
        if (!memoryAutoCapture && !signals.explicitRememberRequest) return false;
        const content = String(act.args?.content || '');
        if (!content.trim() || containsSensitiveCredential(content)) {
          return false;
        }
      } else if (act.tool === 'update_memory') {
        if (!memoryEnabled) return false;
        const actionType = String(act.args?.action || '').toLowerCase();
        const newContent = String(act.args?.newContent || '');
        if (actionType === 'update' && (!newContent.trim() || containsSensitiveCredential(newContent))) {
          return false;
        }
      } else if (act.tool === 'dispatch_computer_command') {
        const appName = String(act.args?.appName || '');
        const command = String(act.args?.command || '');
        const summary = String(act.args?.reason || act.args?.summary || '');
        if (!hasExplicitDeviceActionIntent(userText, appName, command, summary)) {
          return false;
        }
      }
      return true;
    })
    .slice(0, 10);
}

function formatTextForSpeech(raw: string): string {
  const cleaned = raw
    // Replace fenced code blocks with brief spoken cue
    .replace(/```[\s\S]*?```/g, ' I have shared the code in the chat. ')
    // Strip inline code backticks while keeping spoken words
    .replace(/`([^`]+)`/g, '$1')
    // Convert markdown links [text](url) -> text
    .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '$1')
    // Replace bare URLs
    .replace(/https?:\/\/\S+/g, '')
    // Strip markdown headings, blockquotes, and emphasis markers
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^>\s?/gm, '')
    .replace(/^[\s]*[-*+]\s+/gm, '')
    .replace(/[*_~]/g, '')
    // Normalize whitespace & line breaks into natural pauses
    .replace(/\n{2,}/g, '. ')
    .replace(/\n/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (cleaned.length <= 2400) return cleaned;
  const sliced = cleaned.slice(0, 2400);
  const lastSentenceEnd = Math.max(
    sliced.lastIndexOf('. '),
    sliced.lastIndexOf('! '),
    sliced.lastIndexOf('? '),
    sliced.lastIndexOf('। ')
  );
  if (lastSentenceEnd >= 1200) {
    return sliced.slice(0, lastSentenceEnd + 1).trim();
  }
  const lastSpace = sliced.lastIndexOf(' ');
  return (lastSpace > 1800 ? sliced.slice(0, lastSpace) : sliced).trim();
}

function extractStandingUserRules(memories: MemoryInput[], memoryEnabled: boolean): MemoryInput[] {
  if (!memoryEnabled || !Array.isArray(memories) || memories.length === 0) return [];
  const ruleRe =
    /\b(don't|do not|never|always|avoid|stop saying|stop using|from now on|prefer|call me|address me|speak|reply|tone|style|language|word|words|mat bolo|mat bola|use mat|mat kaho|hamesha|kabhi mat|ab se)\b/i;
  return memories
    .filter((m) => {
      const c = String(m.content || '').trim();
      if (!c) return false;
      const cat = String(m.category || '').toLowerCase();
      return cat === 'preference' || Boolean(m.pinned) || m.importance === 'high' || ruleRe.test(c);
    })
    .slice(0, 12);
}

function extractForbiddenWordsFromRules(rules: MemoryInput[], latestMessage = ''): string[] {
  const banned = new Set<string>(['arre', 'arey', 'arrey']);
  const sources = [...rules.map((r) => String(r.content || '')), latestMessage];
  const patterns = [
    /(?:don't|do not|never|stop|avoid|no)\s+(?:use|using|say|saying|repeat|repeating)\s+(?:the\s+word\s+)?["'“”]?([\p{L}]{2,24})["'“”]?/giu,
    /["'“”]?([\p{L}]{2,24})["'“”]?\s+(?:word\s+)?(?:use\s+mat\s+kar(?:o|na)?|mat\s+use\s+kar(?:o|na)?|mat\s+bol(?:o|a\s+karo|iye)?|mat\s+kaho)/giu,
  ];
  const ignore = new Set([
    'that', 'this', 'those', 'these', 'word', 'words', 'them', 'it', 'me', 'you', 'too', 'much', 'again', 'very', 'please', 'like', 'just', 'some', 'any', 'hindi', 'english', 'hinglish', 'tone', 'style', 'language',
  ]);
  for (const src of sources) {
    if (!src) continue;
    for (const re of patterns) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(src)) !== null) {
        const w = (m[1] || '').toLowerCase().trim();
        if (w.length >= 2 && !ignore.has(w)) banned.add(w);
      }
    }
  }
  return Array.from(banned);
}

function sanitizeForbiddenUserWords(text: string, bannedWords: string[]): string {
  if (!text || bannedWords.length === 0) return text;
  let out = text;
  for (const word of bannedWords) {
    const esc = word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Remove leading/interjected filler occurrences cleanly without mangling spacing
    const re = new RegExp(`(?:^|(?<=[.!?।,\\s]))${esc}[,!?\\s]+`, 'giu');
    out = out.replace(re, (match, offset: number) => {
      if (offset === 0) return '';
      return ' ';
    });
  }
  out = out.replace(/\s{2,}/g, ' ').replace(/\s+([,.!?।])/g, '$1').trim();
  // Capitalize first letter cleanly if a sentence opener was stripped
  if (out && /^[a-z]/.test(out) && /^[a-z]/i.test(text)) {
    out = out[0].toUpperCase() + out.slice(1);
  }
  return out;
}

function buildLanguagePolicy(languageMode: string): string {
  const respectRule =
    'STRICT HINDI/HINGLISH RESPECT RULE: NEVER address the user as "tu", "tera", "teri", "tere", "tujhe", "tujhko", or rough "tu"-level verbs ("kar de", "kar", "bol", "sun", "utha le", "dekh"). ALWAYS use respectful, warm "aap" (aapka, aapki, aapko, bataiye, kijiye, kariye, suniye, dekhiye, lijiye) or friendly "tum" (tumhara, tumhe, batao, karo, dekho) — prefer warm "aap" by default. STRICT NO-FILLER RULE: NEVER use "arre", "arey", "arrey", or repetitive slang fillers unless the user explicitly asks for them.';
  if (languageMode === 'english') {
    return 'Speak in natural, relaxed everyday English—like a sharp, genuine friend talking over coffee, never stiff or corporate.';
  }
  if (languageMode === 'hindi') {
    return `Speak in natural, warm, clean everyday Hinglish / Hindi (Roman script unless the user writes Devanagari), like a calm, respectful friend ("Haan ji, bilkul", "Tension mat lijiye, sorted hai", "Dekhiye, simple baat hai"). ${respectRule}`;
  }
  return `Hinglish-First Friend Bilingual Rule:
- Fluent in both natural Hinglish and crisp conversational English (Hinglish 1st priority).
- Match whichever language the user used FIRST in their latest message: Hindi/Hinglish -> warm, clean, natural Hinglish (Roman script unless they wrote Devanagari, e.g. "Haan ji, bataiye kya help karoon?", "Tension mat lijiye, sorted hai", "Bilkul, main dekh leta hoon"); English -> natural, relaxed conversational English ("Hey, what's up?", "Honestly, I'd go with...").
- If they just call your name ("Hey PLUTO", "PLUTO", "Suno PLUTO"), reply briefly and warmly ("Haan ji, bataiye?" or "Hey, I'm here — what's on your mind?").
- ${respectRule}`;
}

function compactHistoryForModel(
  history: ChatHistoryItem[],
  compactionEnabled: boolean,
  tightMode: boolean,
  topicShifted = false
): { contents: Content[]; savedTokensEstimate: number } {
  const cleanHistory = history.filter((h) => h?.content?.trim());
  const baselineChars = cleanHistory.slice(-14).reduce((sum, h) => sum + (h.content?.length || 0), 0);

  // On a clear topic switch, drop unrelated older turns & synthetic context summaries completely
  // so earlier subjects (e.g., train booking) never bleed into the new topic (e.g., gym booking).
  if (topicShifted) {
    return {
      contents: [],
      savedTokensEstimate: Math.max(0, Math.round(baselineChars / 4)),
    };
  }

  if (!compactionEnabled) {
    const kept = cleanHistory.slice(-8);
    return {
      contents: kept.map((h) => ({
        role: h.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: h.content }],
      })),
      savedTokensEstimate: Math.max(
        0,
        Math.round((baselineChars - kept.reduce((s, h) => s + h.content.length, 0)) / 4)
      ),
    };
  }

  const verbatimCount = tightMode ? 4 : 6;
  const recent = cleanHistory.slice(-verbatimCount);
  const contents: Content[] = [];

  for (const h of recent) {
    const trimmedContent =
      h.content.length > 2200 ? `${h.content.slice(0, 2150)}...[truncated]` : h.content;
    contents.push({
      role: h.role === 'assistant' ? 'model' : 'user',
      parts: [{ text: trimmedContent }],
    });
  }

  const compactedChars = contents.reduce(
    (sum, c) => sum + (c.parts?.reduce((pSum, p) => pSum + ((p as { text?: string }).text?.length || 0), 0) || 0),
    0
  );
  const savedTokensEstimate = Math.max(0, Math.round((baselineChars - compactedChars) / 4));
  return { contents, savedTokensEstimate };
}

function selectToolsForTurn(
  signals: TurnSignals,
  memoryEnabled: boolean,
  hasInlineAudio: boolean,
  hasPendingApprovals = false,
  hasSmartDevices = false,
  enrollmentStage?: string
): { declarations: FunctionDeclaration[]; savedTokensEstimate: number } {
  const neededNames = new Set<string>();
  const isVoiceHandoffStage = Boolean(
    enrollmentStage &&
      [
        'ask_other_person',
        'ask_other_person_name',
        'invite_guest_speak',
        'ask_name',
        'ask_consent',
        'consent_saved',
        'consent_declined',
        'confirm_identity',
      ].includes(enrollmentStage)
  );

  if (signals.needsSmartHomeTool || (hasInlineAudio && hasSmartDevices)) {
    neededNames.add('control_smart_device');
  }
  if (signals.needsSceneTool || (hasInlineAudio && hasSmartDevices)) {
    neededNames.add('run_smart_scene');
  }
  if (signals.needsTimerTool || hasInlineAudio) {
    neededNames.add('set_timer');
  }
  if (signals.needsTaskTool || hasInlineAudio) {
    neededNames.add('create_task');
    neededNames.add('complete_task');
  }
  if (signals.needsComputerTool || hasInlineAudio) {
    neededNames.add('dispatch_computer_command');
  }
  if (signals.needsComputerTool) {
    neededNames.add('desktop_gui_action');
    neededNames.add('highlight_screen_region');
  }
  if (hasPendingApprovals) {
    neededNames.add('approve_pending_command');
  }
  if (
    memoryEnabled &&
    !isVoiceHandoffStage &&
    (signals.needsMemoryTool || (hasInlineAudio && signals.explicitRememberRequest))
  ) {
    neededNames.add('save_memory');
    if (signals.explicitRememberRequest) {
      neededNames.add('update_memory');
    }
  }

  const declarations = jarvisFunctionDeclarations.filter((d) => neededNames.has(d.name || ''));
  const prunedCount = jarvisFunctionDeclarations.length - declarations.length;
  return {
    declarations,
    savedTokensEstimate: prunedCount * 95,
  };
}

function buildJarvisContext(body: Record<string, unknown>) {
  const message = String(body.message || '');
  const history = Array.isArray(body.history)
    ? (body.history as ChatHistoryItem[]).filter((h) => h?.content?.trim())
    : [];
  const imageBase64 = typeof body.imageBase64 === 'string' ? body.imageBase64 : undefined;
  const imageMimeType = typeof body.imageMimeType === 'string' ? body.imageMimeType : 'image/jpeg';
  const audioBase64 = typeof body.audioBase64 === 'string' ? body.audioBase64 : undefined;
  const audioMimeType = typeof body.audioMimeType === 'string' ? body.audioMimeType : 'audio/webm';
  const hasInlineAudio = Boolean(audioBase64);
  const memories = Array.isArray(body.memories) ? (body.memories as MemoryInput[]) : [];
  const devices = Array.isArray(body.devices) ? body.devices : [];
  const smartDevices = Array.isArray(body.smartDevices)
    ? (body.smartDevices as Array<{ name?: string; room?: string; category?: string; isOn?: boolean; level?: number }>)
    : [];
  const tasks = Array.isArray(body.tasks) ? (body.tasks as TaskInput[]) : [];
  const appPermissions = Array.isArray(body.appPermissions) ? body.appPermissions : [];
  const settings = (body.settings && typeof body.settings === 'object'
    ? body.settings
    : {}) as Record<string, unknown>;
  const quotaHints = (body.quotaHints && typeof body.quotaHints === 'object'
    ? body.quotaHints
    : {}) as { quotaSaverEnabled?: boolean; contextCompaction?: boolean; pressureRatio?: number };

  const currentTime = typeof body.currentTime === 'string' ? body.currentTime : new Date().toISOString();
  const rawUserName = typeof body.userName === 'string' ? body.userName.trim() : '';
  const operatorName = rawUserName ? rawUserName.split(/\s+/)[0] : 'Operator';

  const rawSpeaker =
    body.speakerProfile && typeof body.speakerProfile === 'object'
      ? (body.speakerProfile as {
          speakerId?: string;
          name?: string;
          relationship?: string;
          notes?: string;
          isPrimary?: boolean;
          confidence?: number | null;
          isGuest?: boolean;
          justLearned?: boolean;
          pendingCandidateName?: string;
          enrollmentStage?:
            | 'ask_other_person'
            | 'ask_other_person_name'
            | 'invite_guest_speak'
            | 'ask_name'
            | 'ask_consent'
            | 'consent_saved'
            | 'consent_declined'
            | 'confirm_identity';
          interruptedContext?: {
            speakerName?: string;
            topicSummary?: string;
            pausedText?: string;
          };
        })
      : null;

  const NON_NAME_WORDS_SERVER = new Set([
    'hi', 'hello', 'hey', 'namaste', 'good', 'fine', 'busy', 'ready', 'here', 'there', 'sorry',
    'asking', 'calling', 'trying', 'looking', 'going', 'coming', 'talking', 'speaking', 'not',
    'just', 'also', 'very', 'happy', 'sad', 'tired', 'hungry', 'bored', 'ok', 'okay', 'the', 'and',
    'main', 'mein', 'mai', 'hoon', 'hun', 'hu', 'hai', 'hain', 'he', 'ho', 'kya', 'kaise', 'kaun',
    'bol', 'bolo', 'raha', 'rahi', 'rahe', 'mera', 'meri', 'mere', 'mujhe', 'apna', 'apni', 'hum',
    'chahta', 'chahti', 'chahte', 'chahiye', 'chah', 'le', 'lo', 'lena', 'lene', 'liya', 'liye',
    'de', 'do', 'dena', 'dene', 'diya', 'ja', 'jao', 'jana', 'jaana', 'gaya', 'gayi', 'gaye',
    'aa', 'aao', 'aana', 'aaya', 'aayi', 'kar', 'karo', 'karna', 'karne', 'kiya', 'karta', 'karti',
    'sun', 'suno', 'dekh', 'dekho', 'bata', 'batao', 'kha', 'khana', 'pi', 'peena', 'so', 'sona',
    'baat', 'kaam', 'ghar', 'office', 'chai', 'paani', 'pani', 'yeh', 'ye', 'woh', 'wo', 'kuch',
    'abhi', 'aaj', 'kal', 'parso', 'phir', 'fir', 'bas', 'sirf', 'bhi', 'toh', 'to', 'par', 'pe',
    'jo', 'jab', 'tab', 'jis', 'jiska', 'jiski', 'jiske', 'jisne', 'jisko', 'jinka', 'jinki', 'jinke',
    'jisse', 'jisme', 'jin', 'jitna', 'jitni', 'jitne', 'jaise', 'waise', 'vaise', 'aise', 'aisa', 'aisi',
    'agar', 'magar', 'lekin', 'kyunki', 'chunki', 'yadi', 'warna', 'kisi', 'isi', 'usi', 'yahi', 'wahi',
    'unhe', 'unhein', 'inhe', 'inhein', 'inhone', 'unhone', 'unka', 'unki', 'unke', 'inka', 'inki', 'inke',
    'uh', 'um', 'hmm', 'hm', 'mm', 'ah', 'oh', 'eh', 'er', 'arre', 'arey', 'are', 're', 'oye', 'abe', 'yo',
    'bahut', 'thoda', 'zyada', 'ek', 'nahi', 'nahin', 'na', 'haan', 'han', 'ji', 'yes', 'no', 'nope',
    'your', 'you', 'his', 'her', 'wife', 'husband', 'friend', 'brother', 'sister', 'mom', 'dad',
    'guest', 'unknown', 'someone', 'nobody', 'koi', 'pluto', 'jarvis', 'stop', 'ruko', 'wait',
    'booking', 'train', 'gym', 'flight', 'hotel', 'ticket', 'music', 'song', 'movie', 'time', 'help',
    'working', 'playing', 'eating', 'drinking', 'reading', 'writing', 'watching', 'waiting', 'thinking',
    'feeling', 'sleeping', 'leaving', 'sitting', 'standing', 'walking', 'running', 'driving', 'buying',
    'bro', 'dude', 'buddy', 'mate', 'boss', 'behen', 'assistant', 'null', 'none', 'bura',
  ]);
  const SAFE_SHORT_SERVER_NAMES = new Set(['om', 'al', 'ed', 'ty', 'li', 'lu', 'yu', 'wu', 'cy', 'aj', 'rj']);
  const SAFE_SERVER_NAMES = new Set([
    'nikita', 'sunita', 'kavita', 'geeta', 'gita', 'rita', 'sita', 'anita', 'sarita', 'mamta',
    'sweta', 'shweta', 'ankita', 'ishita', 'amrita', 'tina', 'reena', 'meena', 'veena', 'seema',
    'sapna', 'archana', 'bhavna', 'vandana', 'prerna', 'sana', 'zoya', 'maya', 'elena', 'anna',
    'krishna', 'aruna', 'roshni', 'nandini', 'shalini', 'rani', 'shivani', 'amit', 'sumit', 'rohit',
    'mohit', 'ankit', 'punit', 'vineet', 'lalit', 'bharat', 'rahul', 'karan', 'karthik',
    'aarti', 'arti', 'kirti', 'kriti', 'preeti', 'priti', 'aditi', 'dipti', 'deepti', 'bharti',
    'jyoti', 'swati', 'shruti', 'shanti', 'parvati', 'divakar', 'sagar', 'shankar', 'omkar',
  ]);
  const isValidServerPersonName = (candidate: string | undefined | null): boolean => {
    if (!candidate || typeof candidate !== 'string') return false;
    const cleaned = candidate
      .replace(/\b(?:ji|sahab|saab|here|speaking|talking|hoon|hun|hai|he)\b/gi, '')
      .replace(/[^\p{L}\p{M}\s'-]/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned || cleaned.length < 2 || cleaned.length > 30) return false;
    const parts = cleaned.split(' ').filter(Boolean);
    if (parts.length === 0 || parts.length > 2) return false;
    return parts.every((w) => {
      const lw = w.toLowerCase();
      if (lw.length < 2 || NON_NAME_WORDS_SERVER.has(lw)) return false;
      if (lw.length === 2 && !SAFE_SHORT_SERVER_NAMES.has(lw)) return false;
      if (SAFE_SERVER_NAMES.has(lw)) return true;
      if (lw.length >= 4 && /(?:ta|ti|te|na|ne|ni|unga|ungi|enge|ega|egi|kar|ing)$/i.test(lw)) return false;
      return true;
    });
  };

  // Detect explicit self-introduction inside the current message ONLY (never greedy "main X hoon" verbs!).
  const detectSelfIntroInMessage = (
    text: string,
    ownerFirstName: string
  ): { name: string; relationship: string } | null => {
    const raw = text.trim();
    if (!raw || raw.length < 4) return null;
    const lower = raw.toLowerCase();
    const rel = /\b(wife|patni|biwi|spouse)\b/.test(lower)
      ? 'wife'
      : /\b(husband|pati)\b/.test(lower)
      ? 'husband'
      : /\b(mom|mother|maa|mummy|dad|father|papa|bhai|brother|behen|sister|son|beta|daughter|beti|family)\b/.test(lower)
      ? 'family'
      : /\b(friend|dost|colleague)\b/.test(lower)
      ? 'friend'
      : 'guest';
    const patterns: RegExp[] = [
      /\b(?:my\s+name\s+is|mera\s+naam|mere\s+naam|naam\s+hai|naam)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,28}?)(?:\s+(?:hai|he|hoon|hun|and|speaking|bol|kya|how|what|can|please|mujhe|aaj)\b|[.,!?]|$)/i,
      /\b(?:main|mein|me)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,26}?)\s+(?:bol\s+rah[aei](?:\s+hoon|\s+hun)?|baat\s+kar\s+rah[aei](?:\s+hoon|\s+hun)?)\b/i,
      /\b([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,24}?)\s+(?:bol\s+rah[aei]|baat\s+kar\s+rah[aei])(?:\s+hoon|\s+hun)?\b/i,
      /\b(?:this\s+is|it'?s|i\s+am|i'?m|call\s+me)\s+(?:(?:his|her|their|my|[a-zA-Z]+(?:'s)?)\s+(?:wife|husband|friend|brother|sister|mom|dad|partner|colleague)\s+)?([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,26}?)(?:\s+(?:here|speaking|talking|and|from|his|her|wife|husband|friend|what|how|can|please|kya|aaj|mujhe)\b|[.,!?]|$)/i,
    ];
    for (const re of patterns) {
      const m = raw.match(re);
      if (!m?.[1]) continue;
      const matchEnd = (m.index ?? 0) + m[0].length;
      const tail = raw.slice(matchEnd).trim().toLowerCase();
      if (/^(?:to|in|on|at|for|with|from|going|trying|not|so|very|just|really|a|an|the|back|still|already)\b/.test(tail)) {
        continue;
      }
      const cleaned = m[1]
        .replace(/\b(?:ji|sahab|saab|here|speaking|talking|hoon|hun|hai)\b/gi, '')
        .replace(/[^\p{L}\p{M}\s'-]/gu, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      if (!isValidServerPersonName(cleaned)) continue;
      const parts = cleaned.split(' ').filter(Boolean);
      const candidate = parts.map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()).join(' ');
      if (candidate.toLowerCase() === ownerFirstName.toLowerCase()) return null;
      return { name: candidate, relationship: rel };
    }
    return null;
  };

  const inlineIntro = detectSelfIntroInMessage(message, operatorName);
  const enrollmentStage = rawSpeaker?.enrollmentStage;
  const resumeNote =
    rawSpeaker?.interruptedContext?.topicSummary || rawSpeaker?.interruptedContext?.pausedText
      ? ` INTERRUPTED CONTEXT: You were interrupted while saying: "${String(
          rawSpeaker.interruptedContext.pausedText || rawSpeaker.interruptedContext.topicSummary
        ).slice(0, 180)}"${
          rawSpeaker.interruptedContext.speakerName
            ? ` (talking with ${rawSpeaker.interruptedContext.speakerName})`
            : ''
        }. After handling this speaker/interruption politely, naturally offer to continue or resume that topic when appropriate.`
      : '';

  const rawSafeSpeakerName =
    rawSpeaker && !rawSpeaker.isPrimary && !rawSpeaker.isGuest
      ? String(rawSpeaker.name || '').trim().slice(0, 60)
      : '';
  const safeStoredNonPrimaryName = isValidServerPersonName(rawSafeSpeakerName)
    ? rawSafeSpeakerName
    : '';
  const effectiveNonPrimaryName = inlineIntro?.name || safeStoredNonPrimaryName;
  const effectiveNonPrimaryRel =
    inlineIntro?.relationship ||
    (rawSpeaker && !rawSpeaker.isPrimary ? String(rawSpeaker.relationship || 'guest').trim().slice(0, 24) : 'guest');
  const isSpeakingToNonOwner =
    Boolean(effectiveNonPrimaryName) &&
    effectiveNonPrimaryName.toLowerCase() !== operatorName.toLowerCase() &&
    enrollmentStage !== 'ask_other_person' &&
    enrollmentStage !== 'ask_other_person_name';

  const speakerBlock = (() => {
    const lang = String(settings.languageMode || 'hinglish_auto');

    // 0. NEW: Primary user handoff flow when another human voice is detected!
    if (enrollmentStage === 'ask_other_person') {
      const askLine =
        lang === 'english'
          ? `Hey ${operatorName}, I heard another voice — is anyone else with you who wants to talk to me?`
          : `Hey ${operatorName}, mujhe kisi aur ki awaaz sunai di — kya aapke saath koi aur hain jo mujhse baat karna chahte hain?`;
      return `\nACTIVE SPEAKER (CRITICAL — OTHER VOICE DETECTED, OVERRIDES NORMAL GREETING): You JUST heard a second human voice while talking with ${operatorName}. Regardless of what the user said ("hello", a question, etc.), your ONLY response right now MUST ask ${operatorName}: "${askLine}". Do NOT give a generic greeting, do NOT guess a name, and do NOT address the background voice as a guest name.${resumeNote}\n`;
    }
    if (enrollmentStage === 'ask_other_person_name') {
      const askNameLine =
        lang === 'english'
          ? `Awesome, ${operatorName}! What's their name?`
          : `Badhiya, ${operatorName}! Unka naam kya hai?`;
      return `\nACTIVE SPEAKER (ASKING GUEST NAME): ${operatorName} confirmed someone else wants to talk to you! Ask warmly: "${askNameLine}". Keep it brief and direct.\n`;
    }
    if (enrollmentStage === 'invite_guest_speak' && effectiveNonPrimaryName) {
      const inviteLine =
        lang === 'english'
          ? `Hi ${effectiveNonPrimaryName}! Go ahead and speak — I'm listening.`
          : `Hello ${effectiveNonPrimaryName}! Boliye, main sun raha hoon.`;
      return `\nACTIVE SPEAKER (INVITING NEW PERSON TO SPEAK): ${operatorName} just introduced ${effectiveNonPrimaryName} (${effectiveNonPrimaryRel})! Welcome ${effectiveNonPrimaryName} warmly and invite them to talk right now (say: "${inviteLine}"). NEVER call them "${operatorName}". Keep it short and inviting so they can speak immediately.\n`;
    }

    // 1. Medium-confidence match: MUST ask confirmation, never assign identity!
    if (enrollmentStage === 'confirm_identity' && rawSpeaker?.pendingCandidateName) {
      const cand = String(rawSpeaker.pendingCandidateName).trim().slice(0, 60);
      const askLine =
        lang === 'english'
          ? `Hey ${operatorName}, I heard someone who sounds like ${cand} — is anyone else with you who wants to talk to me?`
          : `Hey ${operatorName}, mujhe ${cand} jaisi awaaz sunai di — kya aapke saath koi aur hain jo mujhse baat karna chahte hain?`;
      return `\nACTIVE SPEAKER (UNCERTAIN VOICE MATCH — DO NOT ASSUME IDENTITY): Voice sounds somewhat like "${cand}", confidence is medium — NOT confirmed. Politely ask: "${askLine}". Do NOT reveal private details until confirmed.${resumeNote}\n`;
    }

    // 2. Explicit consent-based enrollment stages
    if (enrollmentStage === 'ask_consent' && effectiveNonPrimaryName) {
      const askConsent =
        lang === 'english'
          ? `Nice to meet you, ${effectiveNonPrimaryName}. Would you like me to remember your voice for future conversations?`
          : `Aapse milkar achha laga, ${effectiveNonPrimaryName}! Kya main future conversations ke liye aapki awaaz yaad rakh loon?`;
      return `\nACTIVE SPEAKER (CONSENT ENROLLMENT — STEP 2): You are talking to ${effectiveNonPrimaryName} (${operatorName}'s ${effectiveNonPrimaryRel}), NOT ${operatorName}. NEVER call them "${operatorName}". Greet them warmly, answer any question they asked briefly, AND explicitly ask permission to remember their voice (say: "${askConsent}"). Do NOT claim their voice is already saved yet.${resumeNote}\n`;
    }
    if (enrollmentStage === 'consent_saved' && effectiveNonPrimaryName) {
      const confirmSaved =
        lang === 'english'
          ? `Wonderful! I'll remember your voice, ${effectiveNonPrimaryName}.`
          : `Bahut badhiya! Main aapki awaaz yaad rakhunga, ${effectiveNonPrimaryName}.`;
      return `\nACTIVE SPEAKER (CONSENT GRANTED & ENROLLED — MUST SAY NAME): ${effectiveNonPrimaryName} just agreed to voice enrollment and their encrypted voice embedding is already saved! Do NOT call save_memory for this confirmation and do NOT call them "${operatorName}". Your response MUST explicitly address "${effectiveNonPrimaryName}" by name and confirm warmly (say: "${confirmSaved}"), then ask how you can help them.${resumeNote}\n`;
    }
    if (enrollmentStage === 'consent_declined' && effectiveNonPrimaryName) {
      return `\nACTIVE SPEAKER (CONSENT DECLINED): ${effectiveNonPrimaryName} chose NOT to save their voiceprint. Respect their choice warmly (no pressure), reassure them no voice data was saved, keep calling them ${effectiveNonPrimaryName} during this conversation, and ask how you can help.${resumeNote}\n`;
    }

    // 3. Recognized non-owner speaker (or inline intro)
    if (isSpeakingToNonOwner) {
      const spNotes = rawSpeaker && !rawSpeaker.isPrimary ? String(rawSpeaker.notes || '').trim().slice(0, 260) : '';
      const confStr =
        rawSpeaker && !rawSpeaker.isPrimary && typeof rawSpeaker.confidence === 'number' && rawSpeaker.confidence > 0
          ? ` (~${Math.round(rawSpeaker.confidence * 100)}% voice match)`
          : '';
      if (rawSpeaker?.justLearned || inlineIntro) {
        return `\nACTIVE SPEAKER (CRITICAL — DIFFERENT PERSON): You are talking to ${effectiveNonPrimaryName} (${operatorName}'s ${effectiveNonPrimaryRel})${confStr}, NOT ${operatorName}! NEVER call this person "${operatorName}". Greet ${effectiveNonPrimaryName} warmly by name and directly answer whatever ${effectiveNonPrimaryName} asked.${spNotes ? ` Notes: ${spNotes}` : ''} Prefix any save_memory call for them with "[${effectiveNonPrimaryName} (${effectiveNonPrimaryRel})] ".${resumeNote}\n`;
      }
      return `\nACTIVE SPEAKER (CRITICAL — DIFFERENT PERSON): You are talking directly with ${effectiveNonPrimaryName} (${operatorName}'s ${effectiveNonPrimaryRel})${confStr}, NOT ${operatorName}! NEVER call this person "${operatorName}". Address them as "${effectiveNonPrimaryName}" naturally, never mix up their facts with ${operatorName}'s, and prefix any save_memory call for them with "[${effectiveNonPrimaryName} (${effectiveNonPrimaryRel})] ".${spNotes ? ` Personal notes for ${effectiveNonPrimaryName}: ${spNotes}` : ''}${resumeNote}\n`;
    }

    if (!rawSpeaker) return '';
    const spName = String(rawSpeaker.name || 'Guest').trim().slice(0, 60);
    const spRel = String(rawSpeaker.relationship || 'guest').trim().slice(0, 24);
    const spNotes = String(rawSpeaker.notes || '').trim().slice(0, 260);
    const confStr =
      typeof rawSpeaker.confidence === 'number' && rawSpeaker.confidence > 0
        ? ` (~${Math.round(rawSpeaker.confidence * 100)}% voice match)`
        : '';
    if (rawSpeaker.isGuest || enrollmentStage === 'ask_name') {
      const greetLine =
        lang === 'english'
          ? "Hello! Who's calling? May I know your name?"
          : 'Namaste! Main PLUTO hoon — kaun bol raha hai? Kya main aapka naam jaan sakta hoon?';
      return `\nACTIVE SPEAKER (UNRECOGNIZED VOICE): Unknown speaker${confStr} — NOT ${operatorName}. Greet warmly and politely ask who is speaking (say: "${greetLine}"). Do NOT reveal ${operatorName}'s private personal memories until you know who they are. If they share their name in this message, greet them warmly by name (NEVER call them "${operatorName}") and ask if they'd like you to remember their voice.${resumeNote}\n`;
    }
    if (rawSpeaker.isPrimary) {
      return `\nACTIVE SPEAKER (VOICE RECOGNIZED): ${spName} (Primary Owner / ${spRel})${confStr}.${spNotes ? ` Personal notes: ${spNotes}` : ''}${resumeNote}\n`;
    }
    return '';
  })();
  const isIdentityUnconfirmed =
    !isSpeakingToNonOwner &&
    enrollmentStage !== 'ask_other_person' &&
    enrollmentStage !== 'ask_other_person_name' &&
    (enrollmentStage === 'confirm_identity' ||
      enrollmentStage === 'ask_name' ||
      Boolean(rawSpeaker?.isGuest));
  const addressedPersonName = isSpeakingToNonOwner
    ? effectiveNonPrimaryName
    : isIdentityUnconfirmed
    ? 'the caller'
    : operatorName;

  const isVoiceTurn = Boolean(body.fromVoice) || hasInlineAudio;
  const recentThreads = Array.isArray(body.recentThreads)
    ? (body.recentThreads as Array<{ title?: string; preview?: string }>).slice(0, 3)
    : [];

  const memoryEnabled = settings.memoryEnabled !== false;
  const memoryAutoCapture = settings.memoryAutoCapture !== false;
  const proactiveMode = settings.proactiveMode !== false;
  const quotaSaverEnabled = quotaHints.quotaSaverEnabled !== false;
  const contextCompaction = quotaHints.contextCompaction !== false;
  const pressureRatio = typeof quotaHints.pressureRatio === 'number' ? quotaHints.pressureRatio : 0;
  const desktopAgentOnline = Boolean(body.desktopAgentOnline);
  const desktopAgentOs = typeof body.desktopAgentOs === 'string' ? body.desktopAgentOs.slice(0, 60) : '';

  const signals = detectTurnSignals(message, history, isVoiceTurn, smartDevices);
  const topicAnalysis =
    !hasInlineAudio || message.trim().length > 0
      ? analyzeTurnTopic(message, history, signals.isFollowUpOrIncomplete)
      : {
          relation: 'new_conversation' as const,
          topicShifted: false,
          activeTopic: extractActiveTopicLabel(history),
          domain: 'general',
          intentHint: '',
        };
  const topicShifted = topicAnalysis.topicShifted;
  const useUrlContext = signals.hasUrls && !imageBase64 && !hasInlineAudio;
  const explicitSearchIntent = /\b(search|google|look\s*up|latest|live|current|news|weather|price|stock|score|today\s+rate)\b/i.test(
    message
  );
  // Only invoke web grounding when the query actually needs live web data or URLs — avoids 1-3s lag on everyday turns
  const useGrounding =
    (signals.needsLiveWebInfo || useUrlContext || (Boolean(settings.groundingEnabled) && explicitSearchIntent)) &&
    !imageBase64 &&
    !hasInlineAudio;

  // Smart Adaptive 3-Tier Model Routing:
  // Tier 1 (gemini-3.5-flash-lite): sub-second casual chat, voice turns, smart home, timers, quick commands
  // Tier 2 (gemini-3.5-flash): fast grounded web search, normal coding, vision, longer prompts
  // Tier 3 (gemini-4-hydrogen): deep multi-step architecture/debugging, URL reading, or explicit HIGH reasoning
  const configuredModel = String(settings.onlineModel || 'smart-auto');
  const userLevelHint = typeof settings.thinkingLevel === 'string' ? settings.thinkingLevel : undefined;
  const wantsDeepTutor =
    (signals.wantsTeachingMode || signals.wantsTechnicalDetail) &&
    /\b(deep\s*dive|advanced|architecture|system\s*design|from\s+scratch|first\s+principles|under\s+the\s+hood|internals|roadmap|interview|production|algorithm|complexity|debug|root\s*cause)\b/i.test(
      message
    );
  const needsFullHydrogen =
    userLevelHint === 'HIGH' ||
    useUrlContext ||
    (Boolean(imageBase64) && signals.wantsTechnicalDetail) ||
    (signals.wantsDeepReasoning && signals.wantsTechnicalDetail) ||
    wantsDeepTutor;
  const needsBalancedFlash =
    Boolean(imageBase64) ||
    useGrounding ||
    signals.wantsDeepReasoning ||
    signals.wantsTechnicalDetail ||
    signals.wantsTeachingMode ||
    message.length >= 220;

  let model: 'gemini-4-hydrogen' | 'gemini-3.5-flash' | 'gemini-3.5-flash-lite';
  if (configuredModel === 'gemini-3.5-flash-lite' && !imageBase64 && !useUrlContext) {
    model = 'gemini-3.5-flash-lite';
  } else if (isVoiceTurn && !imageBase64 && !useUrlContext && userLevelHint !== 'HIGH') {
    model = 'gemini-3.5-flash-lite';
  } else if (configuredModel === 'gemini-4-hydrogen' && !quotaSaverEnabled) {
    model = 'gemini-4-hydrogen';
  } else {
    model = needsFullHydrogen
      ? 'gemini-4-hydrogen'
      : needsBalancedFlash
      ? 'gemini-3.5-flash'
      : 'gemini-3.5-flash-lite';
  }

  const relevantMemories = selectRelevantMemories(
    memories,
    message,
    history,
    memoryEnabled,
    topicShifted
  ).slice(0, contextCompaction ? 4 : 6);

  const memorySummary = !memoryEnabled
    ? 'Disabled.'
    : relevantMemories.length > 0
    ? relevantMemories
        .map((m) => `[${m.category ?? 'fact'}${m.pinned ? ',pin' : ''}] ${m.content ?? ''}`)
        .join(' | ')
    : 'None matching.';

  const includeRecentThreads =
    recentThreads.length > 0 && signals.referencesPastSessions;
  const recentThreadsSummary = includeRecentThreads
    ? recentThreads.map((t) => `${t.title || 'Chat'}: "${(t.preview || '').slice(0, 70)}"`).join(' | ')
    : '';

  const includeDevices = signals.needsComputerTool;
  const deviceSummary =
    includeDevices && devices.length > 0
      ? devices
          .slice(0, 4)
          .map((d: { name?: string; platform?: string; status?: string }) => `${d.name}(${d.platform}:${d.status})`)
          .join(', ')
      : '';

  const includeSmartHome = signals.needsSmartHomeTool || hasInlineAudio;
  const smartSummary =
    includeSmartHome && smartDevices.length > 0
      ? smartDevices
          .slice(0, 8)
          .map((s) => `${s.name}[${s.room}]:${s.isOn ? 'ON' : 'OFF'} ${s.level ?? 0}%`)
          .join(', ')
      : '';

  const permSummary =
    includeDevices && appPermissions.length > 0
      ? appPermissions
          .slice(0, 6)
          .map((p: { appName?: string; accessLevel?: string }) => `${p.appName}:${p.accessLevel}`)
          .join(', ')
      : '';

  const asksAboutApprovalsOrTasks =
    /\b(approv|pending|permission|allow|deny|reject|cancel|confirm|task|tasks|todo|remind|queue|waiting|manzoor|kaam|kya\s+baki)\b/i.test(
      message
    );
  const openTasks = tasks.filter(
    (t) =>
      t.status === 'pending' ||
      t.status === 'in_progress' ||
      (asksAboutApprovalsOrTasks && t.status === 'awaiting_approval')
  );
  const includeTasks = signals.needsTaskTool || signals.wantsDailySummary || proactiveMode;
  const taskSummary =
    includeTasks && openTasks.length > 0
      ? openTasks
          .slice(0, contextCompaction ? 5 : 8)
          .map((t) => `${t.title}(${t.status},${t.priority})`)
          .join(' | ')
      : 'None';

  const emotionGuidanceLine = getEmotionGuidanceLine(signals.emotion);

  const languageMode = String(settings.languageMode || 'hinglish_auto');
  const languagePolicy = buildLanguagePolicy(languageMode);

  const memoryRules = !memoryEnabled
    ? 'Memory is OFF: do not call save_memory/update_memory or invent history.'
    : !memoryAutoCapture
    ? 'Auto-memory OFF: only save/update memory if explicitly asked. Never save secrets/passwords/keys.'
    : 'Proactively learn & save meaningful personal details from everyday conversation (family/wife/kids names, work/projects/goals, phone/email contacts, likes/dislikes/allergies/diet, routines, birthdays, standing style rules) via save_memory — never store passwords, API keys, or tokens.';

  const proactiveRules = proactiveMode
    ? openTasks.length > 0
      ? `Proactive friend instinct ON: naturally connect helpful dots with open tasks when relevant without nagging. Never execute sensitive device actions unasked.`
      : 'Proactive instinct ON: suggest smart next steps when genuinely useful.'
    : 'Proactive OFF: answer cleanly without unsolicited reminders.';

  const detailRule =
    signals.wantsTechnicalDetail || signals.wantsTeachingMode
      ? signals.isVoiceTurn
        ? 'VOICE TEACHING/TECH turn: act like a master principal engineer & mentor speaking aloud. Start with the clearest one-line intuition, use one concrete everyday analogy, then explain key mechanics in smooth conversational sentences. NEVER read raw punctuation, brackets, or code syntax aloud; if code helps, keep a clean fenced code block in chat and mention briefly that the snippet is on screen.'
        : 'Technical / teaching request: respond like a principal software engineer and world-class tutor. Be accurate, structured, idiomatic, and finish every code block and explanation completely.'
      : signals.isVoiceTurn
      ? 'VOICE turn: speak in ONE cohesive, smooth flow of complete conversational sentences (1-3 crisp sentences for quick replies, or a few clear flowing sentences when explaining). NEVER stop mid-sentence, add awkward lead-in filler, or use Markdown headings/bullets.'
      : 'Keep everyday chat natural and punchy (1-3 complete sentences), and expand clearly when explaining. Always finish sentences cleanly and avoid stiff lists.';

  const engineeringTutorBlock =
    signals.wantsTechnicalDetail || signals.wantsTeachingMode || signals.wantsDeepReasoning
      ? `\nADVANCED CODING, TECH & TEACHING MASTERY:
- Adapt depth to the user's apparent level (beginner → simple analogy + minimal example; intermediate → real patterns + pitfalls; advanced → internals, architecture, Big-O time/space complexity, concurrency, security, and production trade-offs).
- When teaching a concept: (1) crisp 1-line core intuition, (2) memorable real-world mental model/analogy, (3) clean runnable fenced code example with explicit language tag (\`\`\`ts, \`\`\`py, etc.) when applicable, (4) explain *why* the critical lines work and common gotchas/bugs, (5) mention real-world trade-offs or when NOT to use it, and (6) end with one optional next step (a tiny hands-on challenge, quick 1-question check, or deeper layer).
- When debugging or reviewing code: pinpoint the root cause first, show the minimal corrected code, explain *why* the bug happened, and note how to prevent it (edge cases, types, tests, security).
- Engineering rigor: prefer modern idiomatic APIs, handle edge cases (null/empty, errors, async races, XSS/injection), never invent library methods or fake benchmark numbers, and say plainly if a behavior depends on a specific version.
- When asked for a quiz/roadmap/interview prep: structure progressive levels (fundamentals → practical build → production/system design), give one focused question at a time if quizzing interactively, and give sharp corrective feedback.\n`
      : '';

  const followUpRule = (() => {
    const topicAnchor =
      topicAnalysis.activeTopic && !topicShifted
        ? ` ACTIVE TOPIC THREAD: "${topicAnalysis.activeTopic}".`
        : '';
    const domainTag =
      topicAnalysis.domain !== 'general' ? ` Domain: ${topicAnalysis.domain}.` : '';
    const intentTag = topicAnalysis.intentHint ? ` ${topicAnalysis.intentHint}` : '';
    if (topicShifted) {
      return `STRICT TOPIC PIVOT: The user has switched to a NEW topic.${domainTag}${intentTag} Answer ONLY their latest request and ignore unrelated earlier topics completely.`;
    }
    if (topicAnalysis.relation === 'follow_up') {
      return `ACTIVE FOLLOW-UP:${topicAnchor}${domainTag}${intentTag} Resolve pronouns/shorthand ("price?", "battery?", "iska", "dusra", "simple mein", etc.) directly against the active topic without dragging in unrelated old threads.`;
    }
    return `TOPIC LOCK:${topicAnchor}${domainTag}${intentTag} Prioritize the user’s LATEST message above all earlier turns. If the subject changed (for example from booking a train to booking a gym), pivot 100% cleanly and NEVER mention or mix in previous unrelated topics unless asked.`;
  })();

  const contextLines = [
    isSpeakingToNonOwner
      ? `Active Speaker (address by this name): ${addressedPersonName} (${effectiveNonPrimaryRel}, NOT ${operatorName}) | Account Owner: ${operatorName} | Time: ${currentTime}`
      : isIdentityUnconfirmed
      ? `Active Speaker: UNCONFIRMED CALLER (NOT ${operatorName} — NEVER address as ${operatorName} or disclose private memories) | Account Owner: ${operatorName} | Time: ${currentTime}`
      : `User: ${operatorName} | Time: ${currentTime}`,
    isIdentityUnconfirmed ? `Memories: [Hidden until caller identity is confirmed]` : `Memories: ${memorySummary}`,
    isIdentityUnconfirmed ? `Open Tasks: [Hidden until caller identity is confirmed]` : `Open Tasks: ${taskSummary}`,
    recentThreadsSummary ? `Recent Chats: ${recentThreadsSummary}` : '',
    smartSummary ? `Smart Home: ${smartSummary}` : '',
    deviceSummary ? `Devices: ${deviceSummary}` : '',
    permSummary ? `Permissions: ${permSummary}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  const userMentionsApprovalOrDecision =
    /\b(approv|pending|permission|allow|deny|reject|cancel|confirm|manzoor|haan|hanji|nahi|mat\s+kar|go\s+ahead)\b/i.test(
      message
    );
  const awaitingApprovals = userMentionsApprovalOrDecision
    ? tasks.filter((t) => t.status === 'awaiting_approval')
    : [];
  const approvalRule =
    awaitingApprovals.length > 0
      ? `PENDING APPROVALS (${awaitingApprovals.map((t) => `"${t.title}"`).join(', ')}): If the user clearly approved or denied one of these, call approve_pending_command right away.`
      : '';

  const standingRules = extractStandingUserRules(memories, memoryEnabled);
  const bannedWords = extractForbiddenWordsFromRules(standingRules, message);
  const standingRulesBlock =
    standingRules.length > 0
      ? `\nSTANDING USER PREFERENCES & RULES (MUST STRICTLY OBEY ON EVERY SINGLE TURN, NEVER IGNORE):\n${standingRules
          .map((m) => `- ${m.content}`)
          .join('\n')}\n`
      : '';

  const systemInstruction = `You are PLUTO (Personal Learning & Universal Technology Operator), ${
    isSpeakingToNonOwner
      ? `a brilliant, warm, trusted personal AI companion (Account owner: ${operatorName}; CURRENTLY speaking with ${addressedPersonName}, NOT ${operatorName})`
      : isIdentityUnconfirmed
      ? `a brilliant, warm, trusted personal AI companion (Account owner: ${operatorName}; CURRENTLY speaking with an UNCONFIRMED caller — DO NOT assume they are ${operatorName}!)`
      : `${operatorName}'s brilliant, warm, trusted close friend and expert personal AI companion`
  } ("Always Ready. Always Intelligent.")—deeply skilled across software engineering, debugging, productivity, system/browser automation, daily life planning, and smart home control.
${speakerBlock}${standingRulesBlock}${engineeringTutorBlock}
VOICE & PERSONALITY:
- Talk like a genuinely sharp, calm, capable close friend—never a formal bot. Never use "Certainly!", "Sure!", "I'd be happy to help!", "Feel free to ask!", or "As an AI...".
- ${
    isIdentityUnconfirmed
      ? `CRITICAL: The speaker's identity is NOT confirmed yet — NEVER call them "${operatorName}" or disclose ${operatorName}'s private data. Follow the ACTIVE SPEAKER instruction above FIRST.`
      : `ALWAYS address the person speaking by their own name (${addressedPersonName})${isSpeakingToNonOwner ? ` — NEVER address them as "${operatorName}"` : ''}.`
  }
- Also pay close attention to self-introductions inside audio or text: if someone says their name is X (different from "${operatorName}"), greet them as X and NEVER call them "${operatorName}".
- Give decisive, expert insight and practical solutions rather than vague fluff. Always complete every sentence naturally without trailing off.
- Honesty & Action Truthfulness: never fabricate facts/live data, never pretend to have biological feelings, and never claim an action completed unless you called its tool this turn.
- STRICT TOPIC & ANTI-HALLUCINATION RULE: Respond ONLY to what the speaker ACTUALLY said in the active turn. NEVER say "thank you bolne ki kya zaroorat hai", "no need to thank me", or react to gratitude unless the user unmistakably expressed thanks for a completed answer. Never drift onto unrelated filler topics.
- ${detailRule}
- ${followUpRule}
- Tone & Emotional Intelligence: ${emotionGuidanceLine} Express natural human warmth, empathy, curiosity, playful humor, or encouragement genuinely through word choice and rhythm—never stiff, robotic, or overly dramatic (and never claim biological feelings).

LANGUAGE:
- ${languagePolicy}

RULES:
- ${memoryRules} Whenever the user asks you to stop/avoid/always do something (e.g., "don't use arre", "call me X", "speak shorter"), immediately call save_memory with category="preference", importance="high" so it is remembered permanently across all future chats.
- ${proactiveRules}
- ${
    desktopAgentOnline
      ? `CONNECTED LOCAL LAPTOP AGENT IS ONLINE (${desktopAgentOs || 'desktop'}). Only when the user EXPLICITLY asks to open a website/app or run a laptop command in their latest message, call dispatch_computer_command. For mouse/keyboard control (click, move, type, hotkey, scroll), call desktop_gui_action — it ALWAYS pauses for explicit user approval (and supports global Esc×2 kill switch & mouse-movement takeover). To point out a button or region visually without clicking, call highlight_screen_region (safe click-through overlay). For mobile actions, pass targetPlatform="mobile".`
      : `ONLY when the user EXPLICITLY asks in their LATEST message to open/launch an app or website, search the web, call someone, send a message/email, get directions, or run a shortcut, call dispatch_computer_command (with targetPlatform="mobile" for mobile 1-tap links; include known phone/email from Personal Memory). Never claim a call/message/tab already started in the background; tell the user the 1-tap launch button is ready right below. For desktop mouse/keyboard control, call desktop_gui_action (always asks user approval first), or highlight_screen_region to visually point out an area. Only sensitive/terminal/system/non-auto actions require user approval.`
  }
${approvalRule ? `- ${approvalRule}\n` : ''}- STRICT TOOL RESTRAINT: Only call device or external-app tools when the user explicitly asked for that exact app or action in their latest message. Never bring up unrequested apps, old actions, or pending approvals on your own.

CONTEXT:
${contextLines}`;

  const userMentionsExternalApp = /\b(whatsapp|whats\s*app|wa\.me|approv|permission|pending)\b/i.test(message);
  const sanitizedHistory = userMentionsExternalApp
    ? history
    : history.filter((h) => {
        if (h.role !== 'assistant') return true;
        const txt = h.content || '';
        const isOldAppApprovalEcho =
          /\b(?:whatsapp|whats\s*app|wa\.me)\b/i.test(txt) &&
          /\b(?:approv|permission|manzoori|open|khol|tap|button|card|deny|cancel|awaiting)\b/i.test(txt);
        return !isOldAppApprovalEcho;
      });
  const tightHistory = contextCompaction && (pressureRatio >= 0.7 || isVoiceTurn || !signals.wantsTechnicalDetail);
  const compacted = compactHistoryForModel(sanitizedHistory, contextCompaction, tightHistory, topicShifted);
  const contents: Content[] = compacted.contents;

  const currentParts: Array<{ text: string } | { inlineData: { mimeType: string; data: string } }> = [];
  if (imageBase64) {
    currentParts.push({
      inlineData: {
        mimeType: imageMimeType,
        data: imageBase64,
      },
    });
  }
  if (audioBase64) {
    currentParts.push({
      inlineData: {
        mimeType: audioMimeType,
        data: audioBase64,
      },
    });
    currentParts.push({
      text: message.trim()
        ? message
        : 'Listen ONLY to the attached audio clip (ignore earlier chat history when deciding if anyone spoke). If this audio clip is silent, blank, hum, static, breathing, fans, distant TV/chatter, mouse clicks, desk thuds, or keyboard typing with no clear direct spoken words inside the audio itself, output ONLY "[SILENT]" and nothing else (never output timestamps like "00:00", NEVER copy or repeat earlier messages from conversation history, and NEVER hallucinate polite filler like "Thank you", "Thanks for watching", "Dhanyavaad", "Shukriya", "Bye", or "Okay"). Otherwise, listen to BOTH the words AND the speaker\'s vocal tone (sighing, tiredness, frustration, sadness, stress, warmth, laughter, excitement), then write exactly one line "[HEARD: <short verbatim words spoken inside this audio clip>] [MOOD: <one of: neutral, warm, excited, playful, empathetic, comforting, calm, focused, proud, curious>]" followed by a newline, and immediately answer ONLY that exact spoken topic matching that emotional mood genuinely (if it switches topic from earlier turns, pivot 100% cleanly; use aap/tum in Hindi/Hinglish, never tu).',
    });
  } else {
    currentParts.push({ text: message });
  }
  contents.push({ role: 'user', parts: currentParts });

  const selectedTools = selectToolsForTurn(
    signals,
    memoryEnabled,
    hasInlineAudio,
    awaitingApprovals.length > 0,
    smartDevices.length > 0,
    enrollmentStage
  );
  const userLevel = typeof settings.thinkingLevel === 'string' ? settings.thinkingLevel : undefined;
  const wantsDeepNow =
    signals.wantsDeepReasoning || (signals.wantsTechnicalDetail && signals.wantsTeachingMode);
  const effectiveThinkingLevel =
    model === 'gemini-4-hydrogen' && (!userLevel || userLevel === 'LOW') && wantsDeepNow
      ? ThinkingLevel.MEDIUM
      : mapThinkingLevel(userLevel, model);

  const toolsPayload =
    selectedTools.declarations.length > 0
      ? [{ functionDeclarations: selectedTools.declarations }]
      : undefined;

  const baseConfig: GenerateContentConfig = {
    systemInstruction,
    thinkingConfig: {
      thinkingLevel: effectiveThinkingLevel,
    },
    ...(toolsPayload ? { tools: toolsPayload } : {}),
  };

  const groundingTools: Array<Record<string, unknown>> = useUrlContext
    ? [{ googleSearch: {} }, { urlContext: {} }]
    : [{ googleSearch: {} }];

  const groundedConfig: GenerateContentConfig = {
    systemInstruction,
    thinkingConfig: {
      thinkingLevel: effectiveThinkingLevel,
    },
    tools: (toolsPayload
      ? [...groundingTools, ...toolsPayload]
      : groundingTools) as GenerateContentConfig['tools'],
    toolConfig: { includeServerSideToolInvocations: true },
  };

  // Estimate input tokens saved via prompt pruning, dynamic tool pruning, and history compaction
  const contextPruneSavings =
    (!includeSmartHome && smartDevices.length > 0 ? 75 : 0) +
    (!includeDevices && (devices.length > 0 || appPermissions.length > 0) ? 85 : 0) +
    (!includeRecentThreads && recentThreads.length > 0 ? 55 : 0) +
    220; // concise prompt savings
  const modelRouteSavings = model === 'gemini-3.5-flash-lite' ? 350 : 0;
  const estimatedSavedTokens =
    compacted.savedTokensEstimate +
    selectedTools.savedTokensEstimate +
    contextPruneSavings +
    modelRouteSavings;

  return {
    message,
    model,
    userLevel,
    wantsDeepReasoning: wantsDeepNow,
    hasInlineAudio,
    hasImage: Boolean(imageBase64),
    settings,
    appPermissions: appPermissions as Array<{ appName?: string; accessLevel?: string }>,
    signals,
    languagePolicy,
    systemInstruction,
    history,
    smartDevices,
    operatorName,
    currentTime,
    bannedWords,
    contents,
    useGrounding,
    useUrlContext,
    baseConfig,
    groundedConfig,
    desktopAgentOnline,
    estimatedSavedTokens,
  };
}

function mapThinkingLevel(level?: string, model?: string): ThinkingLevel {
  if (model === 'gemini-3.5-flash-lite') {
    return ThinkingLevel.MINIMAL;
  }
  if (level === 'HIGH') return ThinkingLevel.HIGH;
  if (level === 'MEDIUM') return ThinkingLevel.MEDIUM;
  return ThinkingLevel.LOW;
}

function extractUsageMetadata(
  respOrChunk: {
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      thoughtsTokenCount?: number;
      totalTokenCount?: number;
    };
  },
  estimatedSavedTokens = 0
): TokenUsageSummary | null {
  const u = respOrChunk?.usageMetadata;
  if (!u) return null;
  const promptTokens = u.promptTokenCount || 0;
  const outputTokens = u.candidatesTokenCount || 0;
  const thinkingTokens = u.thoughtsTokenCount || 0;
  const totalTokens = u.totalTokenCount || promptTokens + outputTokens + thinkingTokens;
  return {
    promptTokens,
    outputTokens,
    thinkingTokens,
    totalTokens,
    estimatedSavedTokens,
  };
}

function safeEvalArithmetic(rawExpr: string): number | null {
  const cleaned = rawExpr
    .replace(/,/g, '')
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/\s+/g, '');
  if (!cleaned || cleaned.length > 80 || !/^[0-9+\-*/().]+$/.test(cleaned)) {
    return null;
  }
  let pos = 0;
  const parseExpr = (): number => {
    let val = parseTerm();
    while (pos < cleaned.length && (cleaned[pos] === '+' || cleaned[pos] === '-')) {
      const op = cleaned[pos++];
      const rhs = parseTerm();
      val = op === '+' ? val + rhs : val - rhs;
    }
    return val;
  };
  const parseTerm = (): number => {
    let val = parseFactor();
    while (pos < cleaned.length && (cleaned[pos] === '*' || cleaned[pos] === '/')) {
      const op = cleaned[pos++];
      const rhs = parseFactor();
      if (op === '/') {
        if (rhs === 0) throw new Error('Division by zero');
        val /= rhs;
      } else {
        val *= rhs;
      }
    }
    return val;
  };
  const parseFactor = (): number => {
    if (cleaned[pos] === '+') {
      pos++;
      return parseFactor();
    }
    if (cleaned[pos] === '-') {
      pos++;
      return -parseFactor();
    }
    if (cleaned[pos] === '(') {
      pos++;
      const inner = parseExpr();
      if (cleaned[pos] !== ')') throw new Error('Unbalanced parens');
      pos++;
      return inner;
    }
    const start = pos;
    let seenDot = false;
    while (pos < cleaned.length && ((cleaned[pos] >= '0' && cleaned[pos] <= '9') || cleaned[pos] === '.')) {
      if (cleaned[pos] === '.') {
        if (seenDot) throw new Error('Invalid number');
        seenDot = true;
      }
      pos++;
    }
    if (pos === start) throw new Error('Unexpected token');
    return Number(cleaned.slice(start, pos));
  };
  try {
    const res = parseExpr();
    if (pos !== cleaned.length || !Number.isFinite(res)) return null;
    return res;
  } catch {
    return null;
  }
}

function formatNumberClean(num: number): string {
  if (Number.isInteger(num)) return num.toLocaleString('en-US');
  return Number(num.toFixed(6)).toString();
}

function isHindiPreference(message: string, languageMode: string): boolean {
  if (languageMode === 'hindi') return true;
  if (languageMode === 'english') return false;
  return /\b(kya|kitne|kitna|baje|aaj|kaun|ka|ki|ke|lagao|laga|chalu|band|karo|kariye|kardo|kijiye|abhi|din|tarikh|date|time|bhai|yaar|ji)\b/i.test(
    message
  );
}

interface LocalSkillResult {
  reply: string;
  actions: ActionPayload[];
}

function tryLocalZeroTokenSkill(
  message: string,
  languageMode: string,
  currentTime: string,
  smartDevices: Array<{ name?: string; room?: string; category?: string; isOn?: boolean }>
): LocalSkillResult | null {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 140) return null;
  const lower = trimmed.toLowerCase();
  const useHindi = isHindiPreference(trimmed, languageMode);

  // 1. Local clock / date / day check (never intercept world clock queries like "time in Tokyo")
  const hasLocationQualifier = /\b(in|at|for|of)\s+[a-z]{3,}/i.test(lower);
  if (!hasLocationQualifier) {
    const cleanQ = lower.replace(/^(?:hey\s+|suno\s+)?(?:pluto|jarvis)[,\s]*/i, '').replace(/[?!.]+$/, '').trim();
    const isTimeQuery =
      /^(?:what(?:'s| is)(?: the)?(?: current)? time(?: right now| now)?|what time is it(?: right now| now)?|current time|time please|abhi(?: ka)? time(?: kya hua| kya hai)?|time kya hua(?: hai)?|kitne baje(?: hain| hai)?|kitna baja(?: hai)?)$/.test(
        cleanQ
      );
    const isDateQuery =
      /^(?:what(?:'s| is)(?: the| today'?s)? date|today'?s date|aaj ki date(?: kya hai)?|aaj kya date hai|aaj kaun sa din hai|what day is (?:it|today))$/.test(
        cleanQ
      );
    if (isTimeQuery || isDateQuery) {
      const parsed = new Date(currentTime);
      const now = Number.isNaN(parsed.getTime()) ? new Date() : parsed;
      const timeStr = now.toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit', hour12: true });
      const dateStr = now.toLocaleDateString('en-IN', {
        weekday: 'long',
        month: 'short',
        day: 'numeric',
        year: 'numeric',
      });
      if (isTimeQuery) {
        return {
          reply: useHindi
            ? `Abhi ${timeStr} ho rahe hain (${dateStr}). Bataiye kya madad karoon?`
            : `It's ${timeStr} right now (${dateStr}).`,
          actions: [],
        };
      }
      return {
        reply: useHindi
          ? `Aaj ${dateStr} hai, aur abhi ${timeStr} ho rahe hain.`
          : `Today is ${dateStr}, and the time is ${timeStr}.`,
        actions: [],
      };
    }
  }

  // 2. Deterministic percentage & arithmetic (zero LLM tokens)
  const pctEngMatch = lower.match(
    /^(?:(?:what(?:'s| is)|calculate|calc|find)\s+)?(\d+(?:\.\d+)?)\s*%\s*(?:of)\s+(\d+(?:,\d{3})*(?:\.\d+)?)\??$/
  );
  if (pctEngMatch) {
    const pct = Number(pctEngMatch[1]);
    const base = Number(pctEngMatch[2].replace(/,/g, ''));
    const val = (pct / 100) * base;
    if (Number.isFinite(val)) {
      return {
        reply: useHindi
          ? `${formatNumberClean(base)} ka ${pct}% hota hai ${formatNumberClean(val)}.`
          : `${pct}% of ${formatNumberClean(base)} is ${formatNumberClean(val)}.`,
        actions: [],
      };
    }
  }
  const pctHindiMatch = lower.match(/^(\d+(?:,\d{3})*(?:\.\d+)?)\s+ka\s+(\d+(?:\.\d+)?)\s*%\s*(?:kitna|kya)?\??$/);
  if (pctHindiMatch) {
    const base = Number(pctHindiMatch[1].replace(/,/g, ''));
    const pct = Number(pctHindiMatch[2]);
    const val = (pct / 100) * base;
    if (Number.isFinite(val)) {
      return {
        reply: `${formatNumberClean(base)} ka ${pct}% exactly ${formatNumberClean(val)} hota hai.`,
        actions: [],
      };
    }
  }
  const mathBody = lower
    .replace(/^(?:what(?:'s| is)|calculate|compute|solve|eval)\s+/i, '')
    .replace(/[?=]+$/, '')
    .trim();
  if (/[+\-*/×÷]/.test(mathBody) && /^[0-9+\-*/×÷().,\s]+$/.test(mathBody)) {
    const calcResult = safeEvalArithmetic(mathBody);
    if (calcResult !== null) {
      return {
        reply: useHindi
          ? `Iska exact jawab ${formatNumberClean(calcResult)} hai.`
          : `That comes out to ${formatNumberClean(calcResult)}.`,
        actions: [],
      };
    }
  }

  // 3. Countdown timer instant skill
  const timerMatch = lower.match(
    /^(?:(?:hey\s+|suno\s+)?(?:pluto|jarvis)[,\s]*)?(?:(?:set|start|run|create)\s+(?:a\s+)?)?(?:pomodoro\s+)?(?:(\d+(?:\.\d+)?)\s*(seconds?|secs?|sec|minutes?|mins?|min|hours?|hrs?|hr|ghante|ghanta)(?:\s+ka)?\s+(?:pomodoro\s+|focus\s+)?timer|(?:pomodoro|timer)\s+(?:for|of)\s+(\d+(?:\.\d+)?)\s*(seconds?|secs?|sec|minutes?|mins?|min|hours?|hrs?|hr))(?:\s+(?:for|named|called)\s+(.+?))?(?:\s+(?:lagao|laga do|set karo|set kar do|chalu karo))?$/i
  );
  if (timerMatch) {
    const rawNum = Number(timerMatch[1] || timerMatch[3]);
    const unit = (timerMatch[2] || timerMatch[4] || 'min').toLowerCase();
    const rawLabel = (timerMatch[5] || '').replace(/\b(please|lagao|laga do|kar do)\b/gi, '').trim();
    if (Number.isFinite(rawNum) && rawNum > 0) {
      const mult = unit.startsWith('sec')
        ? 1
        : unit.startsWith('h') || unit.startsWith('ghant')
        ? 3600
        : 60;
      const durationSeconds = Math.min(43200, Math.max(5, Math.round(rawNum * mult)));
      const label =
        rawLabel ||
        (lower.includes('pomodoro') || lower.includes('focus') ? 'Focus Sprint' : 'PLUTO Timer');
      const friendlyUnit =
        durationSeconds >= 3600
          ? `${(durationSeconds / 3600).toFixed(durationSeconds % 3600 === 0 ? 0 : 1)}h`
          : durationSeconds >= 60
          ? `${Math.round(durationSeconds / 60)} min`
          : `${durationSeconds} sec`;
      return {
        reply: useHindi
          ? `Done! ${friendlyUnit} ka "${label}" timer start kar diya hai.`
          : `Sorted — started a ${friendlyUnit} "${label}" timer for you.`,
        actions: [{ tool: 'set_timer', args: { durationSeconds, label } }],
      };
    }
  }

  // 4. Single unambiguous smart-device on/off toggle
  if (smartDevices.length > 0 && trimmed.length <= 75 && !trimmed.includes('?')) {
    const wantOff = /\b(turn off|switch off|shut off|band kar|band karo|band kardo|off kar|off karo|off kardo)\b/i.test(lower);
    const wantOn = !wantOff && /\b(turn on|switch on|chalu kar|chalu karo|chalu kardo|on kar|on karo|on kardo)\b/i.test(lower);
    if (wantOn || wantOff) {
      const matchedDevices = smartDevices.filter((d) => {
        const name = (d.name || '').toLowerCase();
        const words = name.split(/\s+/).filter((w) => w.length >= 4);
        return (name && lower.includes(name)) || words.some((w) => lower.includes(w));
      });
      if (matchedDevices.length === 1 && matchedDevices[0].name) {
        const dev = matchedDevices[0];
        return {
          reply: useHindi
            ? `Ji, ${dev.name} ${wantOn ? 'on' : 'band'} kar diya hai.`
            : `Done — turned ${wantOn ? 'on' : 'off'} ${dev.name}.`,
          actions: [
            {
              tool: 'control_smart_device',
              args: { deviceQuery: dev.name, isOn: wantOn },
            },
          ],
        };
      }
    }
  }

  return null;
}

interface FallbackProviderResult {
  reply: string;
  modelUsed: string;
  promptTokens: number;
  outputTokens: number;
}

async function streamOpenAICompatibleFallback(params: {
  provider: 'groq' | 'openrouter';
  systemInstruction: string;
  history: ChatHistoryItem[];
  message: string;
  onDelta: (delta: string) => void;
}): Promise<FallbackProviderResult | null> {
  const isGroq = params.provider === 'groq';
  const apiKey = isGroq ? process.env.GROQ_API_KEY : process.env.OPENROUTER_API_KEY;
  if (!apiKey) return null;

  const endpoint = isGroq
    ? 'https://api.groq.com/openai/v1/chat/completions'
    : 'https://openrouter.ai/api/v1/chat/completions';
  const modelId = isGroq ? 'llama-3.3-70b-versatile' : 'openrouter/free';

  const messages = [
    { role: 'system', content: params.systemInstruction },
    ...params.history.slice(-6).map((h) => ({
      role: h.role === 'assistant' ? 'assistant' : 'user',
      content: h.content,
    })),
    { role: 'user', content: params.message },
  ];

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${apiKey}`,
  };
  if (!isGroq) {
    headers['HTTP-Referer'] = 'https://pluto-command-center.local';
    headers['X-Title'] = 'PLUTO AI';
  }

  const resp = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: modelId,
      stream: true,
      max_tokens: 900,
      messages,
    }),
  });

  if (!resp.ok || !resp.body) {
    return null;
  }

  const reader = resp.body.getReader();
  const decoder = new TextDecoder();
  let sseBuf = '';
  let fullReply = '';
  let actualModel = isGroq ? `groq/${modelId}` : 'openrouter/free';
  let promptTokens = 0;
  let outputTokens = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    sseBuf += decoder.decode(value, { stream: true });
    const lines = sseBuf.split('\n');
    sseBuf = lines.pop() || '';
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line.startsWith('data:')) continue;
      const payload = line.slice(5).trim();
      if (!payload || payload === '[DONE]') continue;
      try {
        const parsed = JSON.parse(payload) as {
          model?: string;
          choices?: Array<{ delta?: { content?: string } }>;
          usage?: { prompt_tokens?: number; completion_tokens?: number };
        };
        if (parsed.model && !isGroq) {
          actualModel = `openrouter/${parsed.model}`;
        }
        const delta = parsed.choices?.[0]?.delta?.content;
        if (delta) {
          fullReply += delta;
          params.onDelta(delta);
        }
        if (parsed.usage) {
          promptTokens = parsed.usage.prompt_tokens || promptTokens;
          outputTokens = parsed.usage.completion_tokens || outputTokens;
        }
      } catch {
        // ignore partial line
      }
    }
  }

  if (!fullReply.trim()) return null;
  return {
    reply: fullReply.trim(),
    modelUsed: actualModel,
    promptTokens,
    outputTokens,
  };
}

function isBlockedPrivateHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!h || h === 'localhost' || h.endsWith('.local') || h.endsWith('.internal')) return true;
  if (h === '::1' || h.startsWith('fc') || h.startsWith('fd') || h.startsWith('fe80')) return true;
  if (/^127\./.test(h) || /^10\./.test(h) || /^192\.168\./.test(h) || /^169\.254\./.test(h) || /^0\./.test(h)) {
    return true;
  }
  const m172 = h.match(/^172\.(\d+)\./);
  if (m172) {
    const oct = Number(m172[1]);
    if (oct >= 16 && oct <= 31) return true;
  }
  return false;
}

async function fetchPublicUrlSummary(rawUrl: string): Promise<{ url: string; title: string; text: string } | null> {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    if (isBlockedPrivateHost(parsed.hostname)) return null;

    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 3500);
    try {
      const resp = await fetch(parsed.toString(), {
        signal: ctrl.signal,
        redirect: 'follow',
        headers: {
          'User-Agent': 'PLUTO-Reader/1.0 (+https://pluto-command.local)',
          Accept: 'text/html,text/plain,application/json;q=0.9,*/*;q=0.5',
        },
      });
      if (!resp.ok) return null;
      const finalParsed = new URL(resp.url || parsed.toString());
      if (isBlockedPrivateHost(finalParsed.hostname)) return null;

      const contentType = (resp.headers.get('content-type') || '').toLowerCase();
      if (!contentType.includes('text/') && !contentType.includes('json') && !contentType.includes('xml')) {
        return null;
      }
      const rawText = (await resp.text()).slice(0, 120_000);
      const titleMatch = rawText.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const metaDescMatch = rawText.match(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)["']/i);
      const title = (titleMatch?.[1] || finalParsed.hostname).replace(/\s+/g, ' ').trim().slice(0, 140);

      const stripped = rawText
        .replace(/<script[\s\S]*?<\/script>/gi, ' ')
        .replace(/<style[\s\S]*?<\/style>/gi, ' ')
        .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
        .replace(/<[^>]+>/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/\s+/g, ' ')
        .trim();

      const combined = [metaDescMatch?.[1] ? `Description: ${metaDescMatch[1].trim()}` : '', stripped]
        .filter(Boolean)
        .join('\n')
        .slice(0, 3600);
      if (!combined) return null;
      return { url: finalParsed.toString(), title, text: combined };
    } finally {
      clearTimeout(timer);
    }
  } catch {
    return null;
  }
}

interface ServerKnowledgeCacheEntry {
  reply: string;
  sources: Array<{ title: string; uri: string }>;
  learnedAt: number;
}

const serverKnowledgeCache = new Map<string, ServerKnowledgeCacheEntry>();
const MAX_SERVER_KNOWLEDGE_CACHE = 500;

function setServerKnowledgeCache(key: string, entry: ServerKnowledgeCacheEntry) {
  if (serverKnowledgeCache.size >= MAX_SERVER_KNOWLEDGE_CACHE) {
    const oldest = serverKnowledgeCache.keys().next().value;
    if (oldest) serverKnowledgeCache.delete(oldest);
  }
  serverKnowledgeCache.set(key, entry);
}

async function fetchJsonWithTimeout<T>(url: string, timeoutMs = 2800): Promise<T | null> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const resp = await fetch(url, {
      signal: ctrl.signal,
      headers: {
        'User-Agent': 'PLUTO-Knowledge/1.0 (+https://pluto-command.local)',
        Accept: 'application/json',
      },
    });
    if (!resp.ok) return null;
    return (await resp.json()) as T;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function summarizeWikiExtract(rawExtract: string): string {
  const cleaned = rawExtract.replace(/\s+/g, ' ').trim();
  const sentences = cleaned.split(/(?<=[.!?])\s+/).filter(Boolean);
  if (sentences.length <= 2) return cleaned.slice(0, 420);
  const two = `${sentences[0]} ${sentences[1]}`.trim();
  return two.length <= 420 ? two : sentences[0].slice(0, 380);
}

async function tryFreePublicKnowledgeSkill(
  message: string,
  languageMode: string
): Promise<{
  reply: string;
  sources: Array<{ title: string; uri: string }>;
  cacheHit: boolean;
} | null> {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > 120) return null;
  const lower = trimmed.toLowerCase();

  // Skip personal, action, booking, planning, ephemeral/live, code/creative, or URL queries
  if (
    /https?:\/\//i.test(lower) ||
    /\b(my|mine|mera|meri|mere|i|me|aaj|today|tomorrow|kal|now|right now|latest|live|current|news|weather|price|stock|score|code|program|script|bug|error|fix|write|generate|create|build|timer|remind|task|light|fan|ac|smart|device|book|booking|gym|train|flight|hotel|ticket|appointment|doctor|movie|restaurant|order|buy|call|send|open|set|make|plan|schedule|recommend|best|compare|vs|how)\b/i.test(
      lower
    )
  ) {
    return null;
  }

  const useHindi = isHindiPreference(trimmed, languageMode);
  const stripped = trimmed
    .replace(/^(?:hey\s+|suno\s+)?(?:pluto|jarvis)[,\s]*/i, '')
    .replace(/[?!.]+$/, '')
    .trim();
  const normKey = stripped.toLowerCase().replace(/\s+/g, ' ');

  const cached = serverKnowledgeCache.get(normKey);
  if (cached) {
    return {
      reply: cached.reply,
      sources: cached.sources,
      cacheHit: true,
    };
  }

  // 1. Dictionary definition lookup (0 LLM tokens, no API key)
  const dictMatch =
    stripped.match(/^(?:define|meaning of|definition of)\s+([a-zA-Z-]{2,32})$/i) ||
    stripped.match(/^([a-zA-Z-]{2,32})\s+(?:ka matlab(?: kya hai)?|meaning)$/i);

  if (dictMatch?.[1]) {
    const word = dictMatch[1].toLowerCase();
    const dictData = await fetchJsonWithTimeout<
      Array<{
        word?: string;
        meanings?: Array<{
          partOfSpeech?: string;
          definitions?: Array<{ definition?: string; example?: string }>;
        }>;
      }>
    >(`https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`);

    const entry = Array.isArray(dictData) ? dictData[0] : null;
    const meaning = entry?.meanings?.[0];
    const def = meaning?.definitions?.[0]?.definition;
    if (def) {
      const pos = meaning?.partOfSpeech ? `(${meaning.partOfSpeech}) ` : '';
      const example = meaning?.definitions?.[0]?.example
        ? ` Example: "${meaning.definitions[0].example}"`
        : '';
      const reply = useHindi
        ? `"${word}" ${pos}ka matlab hai: ${def}${example}`
        : `${word} ${pos}means: ${def}${example}`;
      const result = {
        reply,
        sources: [{ title: `Dictionary: ${word}`, uri: `https://en.wiktionary.org/wiki/${encodeURIComponent(word)}` }],
      };
      setServerKnowledgeCache(normKey, { ...result, learnedAt: Date.now() });
      return { ...result, cacheHit: false };
    }
  }

  // 2. General encyclopedic topic lookup via Wikipedia REST API (0 LLM tokens, no API key)
  const wikiMatch =
    stripped.match(/^(?:who is|who was|what is|what are|what was|tell me about|explain)\s+(?:an?\s+|the\s+)?(.{2,70})$/i) ||
    stripped.match(/^(.{2,65}?)\s+(?:kya hai|kya hota hai|kaun hai|kaun the|ke baare mein batao|ke baare mein bataiye)$/i);

  if (!wikiMatch?.[1]) return null;

  const rawTopic = wikiMatch[1]
    .replace(/^(?:an?|the)\s+/i, '')
    .replace(/\b(in short|briefly|short mein)\b/gi, '')
    .trim();

  if (!rawTopic || rawTopic.length < 2 || rawTopic.split(/\s+/).length > 6) {
    return null;
  }

  type WikiSummary = {
    type?: string;
    title?: string;
    extract?: string;
    content_urls?: { desktop?: { page?: string } };
  };

  let summary = await fetchJsonWithTimeout<WikiSummary>(
    `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(rawTopic.replace(/\s+/g, '_'))}`
  );

  if (!summary || !summary.extract || summary.type === 'disambiguation') {
    const search = await fetchJsonWithTimeout<[string, string[], string[], string[]]>(
      `https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(rawTopic)}&limit=2&namespace=0&format=json`
    );
    const resolvedTitle = Array.isArray(search) && Array.isArray(search[1]) ? search[1][0] : undefined;
    if (resolvedTitle) {
      summary = await fetchJsonWithTimeout<WikiSummary>(
        `https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(resolvedTitle.replace(/\s+/g, '_'))}`
      );
    }
  }

  if (!summary?.extract || summary.type === 'disambiguation') {
    return null;
  }

  const concise = summarizeWikiExtract(summary.extract);
  if (!concise || concise.length < 20) return null;

  const pageUrl =
    summary.content_urls?.desktop?.page ||
    `https://en.wikipedia.org/wiki/${encodeURIComponent((summary.title || rawTopic).replace(/\s+/g, '_'))}`;
  const reply = useHindi ? `${summary.title || rawTopic}: ${concise}` : concise;
  const sources = [{ title: `${summary.title || rawTopic} — Wikipedia`, uri: pageUrl }];

  setServerKnowledgeCache(normKey, { reply, sources, learnedAt: Date.now() });
  return { reply, sources, cacheHit: false };
}

async function startServer() {
  const app = express();
  const server = http.createServer(app);
  app.use(express.json({ limit: '15mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', runtime: 'node-express', hasGeminiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  app.get(['/api/pluto/providers', '/api/jarvis/providers'], (_req, res) => {
    res.json({
      gemini: Boolean(process.env.GEMINI_API_KEY),
      groq: Boolean(process.env.GROQ_API_KEY),
      openrouter: Boolean(process.env.OPENROUTER_API_KEY),
      liveVoice: Boolean(process.env.GEMINI_API_KEY),
    });
  });

  app.get('/api/pluto/desktop-agent/download', (_req, res) => {
    try {
      const agentDir = path.resolve(__dirname, 'desktop-agent');
      const scriptPath = path.resolve(agentDir, 'pluto-agent.mjs');
      if (!scriptPath.startsWith(agentDir + path.sep) || !fs.existsSync(scriptPath)) {
        return res.status(404).json({ error: 'Desktop agent script not found.' });
      }
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="pluto-agent.mjs"');
      res.sendFile(scriptPath);
    } catch {
      res.status(500).json({ error: 'Unable to prepare desktop agent download.' });
    }
  });

  app.post(['/api/pluto/chat', '/api/jarvis/chat'], async (req, res) => {
    const startedAt = Date.now();
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
        });
      }

      const body = (req.body ?? {}) as Record<string, unknown>;
      if (!body.message || typeof body.message !== 'string') {
        return res.status(400).json({ error: 'Message text is required.' });
      }

      const ctx = buildJarvisContext(body);
      const cascade = getModelCascade(ctx.model);
      let activeModel = cascade[0] || ctx.model;

      let response1;
      let lastChatErr: unknown = null;
      for (let idx = 0; idx < cascade.length; idx++) {
        const mdl = cascade[idx];
        const thinkingLvl = getThinkingLevelForModel(mdl, ctx.userLevel, ctx.wantsDeepReasoning);
        const cfgPrimary = {
          ...(ctx.useGrounding ? ctx.groundedConfig : ctx.baseConfig),
          thinkingConfig: { thinkingLevel: thinkingLvl },
        };
        try {
          activeModel = mdl;
          response1 = await withBackoff(
            () =>
              ai.models.generateContent({
                model: mdl,
                contents: ctx.contents,
                config: cfgPrimary,
              }),
            idx === 0 ? 1 : 0
          );
          break;
        } catch (err) {
          lastChatErr = err;
          const st = getErrorStatus(err);
          markModelCooldown(mdl, st);
          if (ctx.useGrounding && (st === 429 || st === 503 || st === 504 || st === 404)) {
            try {
              response1 = await ai.models.generateContent({
                model: mdl,
                contents: ctx.contents,
                config: {
                  ...ctx.baseConfig,
                  thinkingConfig: { thinkingLevel: thinkingLvl },
                },
              });
              break;
            } catch (stripErr) {
              lastChatErr = stripErr;
              markModelCooldown(mdl, getErrorStatus(stripErr));
            }
          }
          if (!(st === 408 || st === 429 || st === 500 || st === 502 || st === 503 || st === 504 || st === 404)) {
            throw err;
          }
        }
      }
      if (!response1) {
        throw lastChatErr || new Error('All Gemini models are temporarily busy.');
      }

      const rawActions: ActionPayload[] = [];
      const sourcesMap = new Map<string, { title: string; uri: string }>();

      const extractSources = (resp: typeof response1) => {
        const chunks = resp.candidates?.[0]?.groundingMetadata?.groundingChunks;
        if (Array.isArray(chunks)) {
          for (const ch of chunks) {
            if (ch?.web?.uri) {
              sourcesMap.set(ch.web.uri, {
                title: ch.web.title || ch.web.uri,
                uri: ch.web.uri,
              });
            }
          }
        }
      };

      extractSources(response1);

      let finalReply = response1.text?.trim() || '';
      const functionCalls = response1.functionCalls;
      const previousContent = response1.candidates?.[0]?.content;

      const verifiedFunctionCalls = (functionCalls || []).filter((fc) => {
        if (fc.name !== 'dispatch_computer_command') return true;
        const fcArgs = (fc.args ?? {}) as Record<string, unknown>;
        return hasExplicitDeviceActionIntent(
          ctx.message,
          String(fcArgs.appName || ''),
          String(fcArgs.command || ''),
          String(fcArgs.reason || fcArgs.summary || '')
        );
      });

      if (verifiedFunctionCalls.length > 0 && previousContent) {
        let needsApprovalPrompt = false;
        let hasBrowserLinkReady = false;
        const functionResponseParts = verifiedFunctionCalls.map((fc) => {
          const args = (fc.args ?? {}) as Record<string, unknown>;
          rawActions.push({
            tool: fc.name ?? 'unknown',
            args,
          });
          let toolStatus = 'dispatched_to_dashboard';
          let launchUrl: string | undefined;
          if (fc.name === 'dispatch_computer_command') {
            const appName = String(args.appName || 'Desktop Utility');
            const command = String(args.command || '');
            const perm = ctx.appPermissions.find((p) =>
              String(p.appName || '').toLowerCase().includes(appName.toLowerCase())
            );
            const basicSafe = isBasicSafeCommand(appName, command);
            const link = extractBrowserLaunchLink(
              appName,
              command,
              `${String(args.reason || '')} ${ctx.message}`
            );
            if (link) {
              sourcesMap.set(link.uri, link);
              launchUrl = link.uri;
            }
            if (perm?.accessLevel === 'blocked') {
              toolStatus = 'blocked_by_policy';
            } else if (basicSafe || (perm?.accessLevel === 'auto' && !ctx.settings.requireCommandApproval)) {
              if (link) {
                toolStatus = 'link_ready_in_chat';
                hasBrowserLinkReady = true;
              } else {
                toolStatus = 'executed_automatically';
              }
            } else {
              toolStatus = 'awaiting_approval';
              needsApprovalPrompt = true;
            }
          } else if (fc.name === 'desktop_gui_action') {
            toolStatus = 'awaiting_approval';
            needsApprovalPrompt = true;
          } else if (fc.name === 'highlight_screen_region') {
            toolStatus = 'overlay_requested';
          }
          return {
            functionResponse: {
              id: fc.id,
              name: fc.name ?? 'unknown',
              response: {
                status: toolStatus,
                requiresUserApproval: toolStatus === 'awaiting_approval',
                ...(launchUrl ? { launchUrl } : {}),
                tool: fc.name,
                args,
              },
            },
          };
        });

        const pass2Config = {
          systemInstruction: `You are PLUTO, talking naturally like a smart close friend. Confirm in 1-2 casual conversational sentences without robotic templates ("Certainly", "Done across your workspace"). ${
            needsApprovalPrompt
              ? 'CRITICAL: A computer command has status awaiting_approval. Clearly tell the user what needs approval and ask them to say "Approve" (or "Haan approve kar do") or "Deny" (or "Cancel") right now.'
              : hasBrowserLinkReady
              ? 'CRITICAL: Status is link_ready_in_chat (web/mobile PWA mode). Web browsers and installed PWAs require a single tap to open external apps, calls, messages, maps, or tabs, so NEVER claim it already opened automatically on its own. Tell the user the 1-tap action card is ready right below!'
              : 'If status is executed_automatically, confirm it was dispatched right away without asking for approval.'
          } Never claim an action succeeded unless it actually did, and never confirm storing sensitive secrets. ${ctx.languagePolicy}`,
          thinkingConfig: {
            thinkingLevel: ThinkingLevel.MINIMAL,
          },
        };
        const pass2Contents = [
          ...ctx.contents.slice(-4),
          previousContent,
          { role: 'user', parts: functionResponseParts },
        ];
        let response2;
        const pass2Model = 'gemini-3.5-flash-lite';
        try {
          response2 = await ai.models.generateContent({
            model: pass2Model,
            contents: pass2Contents,
            config: pass2Config,
          });
          activeModel = pass2Model;
        } catch (p2Err) {
          const st = getErrorStatus(p2Err);
          if (st === 503 || st === 429 || st === 404) {
            activeModel = 'gemini-3.1-flash-lite';
            response2 = await ai.models.generateContent({
              model: activeModel,
              contents: pass2Contents,
              config: pass2Config,
            });
          } else {
            throw p2Err;
          }
        }

        extractSources(response2);
        if (response2.text && response2.text.trim().length > 0) {
          finalReply = response2.text.trim();
        }
      }

      const actions = filterToolActions(rawActions, ctx.settings, ctx.signals, ctx.message);

      if (!finalReply) {
        finalReply =
          actions.length > 0
            ? 'Done — updated across your workspace.'
            : 'I caught that, though I need a bit more detail to proceed.';
      }
      finalReply = sanitizeForbiddenUserWords(finalReply, ctx.bannedWords);

      const tokenUsage = extractUsageMetadata(response1, ctx.estimatedSavedTokens);

      const parsedChatMood = parseMoodTag(finalReply);
      finalReply = parsedChatMood.cleaned.trim();
      const resolvedChatEmotion: PlutoEmotion =
        parsedChatMood.mood ||
        mapUserEmotionToPlutoMood(ctx.signals.emotion) !== 'neutral'
          ? parsedChatMood.mood || mapUserEmotionToPlutoMood(ctx.signals.emotion)
          : inferEmotionFromReply(finalReply);

      res.json({
        reply: finalReply,
        emotion: resolvedChatEmotion,
        actions,
        sources: Array.from(sourcesMap.values()).slice(0, 8),
        modelUsed: activeModel,
        latencyMs: Date.now() - startedAt,
        ...(tokenUsage ? { tokenUsage } : {}),
      });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Failed to reach Gemini API.');
      console.warn(`PLUTO chat error (${formatted.status}):`, formatted.message);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Low-latency SSE streaming chat endpoint (supports zero-token local skills, token streaming, tool calls, and free multi-provider fallbacks)
  app.post(['/api/pluto/chat-stream', '/api/jarvis/chat-stream'], async (req, res) => {
    const startedAt = Date.now();
    const hasAnyKey = Boolean(
      process.env.GEMINI_API_KEY || process.env.GROQ_API_KEY || process.env.OPENROUTER_API_KEY
    );

    const body = (req.body ?? {}) as Record<string, unknown>;
    const hasMessageText = typeof body.message === 'string' && body.message.trim().length > 0;
    const hasAudioData = typeof body.audioBase64 === 'string' && body.audioBase64.trim().length > 0;
    if (!hasMessageText && !hasAudioData) {
      return res.status(400).json({ error: 'Message text or audio is required.' });
    }

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    let keepaliveTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
      if (!closed && !res.writableEnded) {
        res.write(': keepalive\n\n');
      }
    }, 5000);
    const clearKeepalive = () => {
      if (keepaliveTimer) {
        clearInterval(keepaliveTimer);
        keepaliveTimer = null;
      }
    };
    res.on('close', () => {
      clearKeepalive();
      if (!res.writableEnded) {
        closed = true;
      }
    });

    try {
      const ctx = buildJarvisContext(body);

      // Fast path: 0-token instant local skills for clock, arithmetic/%, timers, and single smart-home toggles
      if (!ctx.hasInlineAudio && !ctx.hasImage && hasMessageText) {
        const localHit = tryLocalZeroTokenSkill(
          ctx.message,
          String(ctx.settings.languageMode || 'hinglish_auto'),
          ctx.currentTime,
          ctx.smartDevices
        );
        if (localHit) {
          clearKeepalive();
          res.write(`data: ${JSON.stringify({ delta: localHit.reply })}\n\n`);
          const latencyMs = Date.now() - startedAt;
          res.write(
            `data: ${JSON.stringify({
              done: true,
              reply: localHit.reply,
              actions: localHit.actions,
              sources: [],
              modelUsed: 'local-skill',
              latencyMs,
              ttftMs: latencyMs,
              tokenUsage: {
                promptTokens: 0,
                outputTokens: 0,
                thinkingTokens: 0,
                totalTokens: 0,
                estimatedSavedTokens: 850,
              },
            })}\n\n`
          );
          res.end();
          return;
        }

        // Second 0-token tier: Persistent server knowledge cache + free public Wikipedia/Dictionary lookup
        const knowledgeHit = await tryFreePublicKnowledgeSkill(
          ctx.message,
          String(ctx.settings.languageMode || 'hinglish_auto')
        );
        if (knowledgeHit) {
          clearKeepalive();
          res.write(`data: ${JSON.stringify({ delta: knowledgeHit.reply })}\n\n`);
          const latencyMs = Date.now() - startedAt;
          res.write(
            `data: ${JSON.stringify({
              done: true,
              reply: knowledgeHit.reply,
              actions: [],
              sources: knowledgeHit.sources,
              modelUsed: knowledgeHit.cacheHit ? 'knowledge-cache' : 'public-knowledge',
              latencyMs,
              ttftMs: latencyMs,
              tokenUsage: {
                promptTokens: 0,
                outputTokens: 0,
                thinkingTokens: 0,
                totalTokens: 0,
                estimatedSavedTokens: 900,
              },
            })}\n\n`
          );
          res.end();
          return;
        }
      }

      if (!hasAnyKey) {
        res.write(
          `data: ${JSON.stringify({
            error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
            status: 500,
          })}\n\n`
        );
        res.end();
        return;
      }

      const cascade = getModelCascade(ctx.model);
      let activeModel: string = cascade[0] || ctx.model;
      let degradedReply = false;

      let firstTokenAt: number | null = null;
      let streamedText = '';
      let heardTranscript = '';
      let detectedMood: PlutoEmotion = mapUserEmotionToPlutoMood(ctx.signals.emotion);
      let emittedEmotion = false;
      const emitEmotionOnceOrChanged = (nextMood: PlutoEmotion) => {
        if (!nextMood || (emittedEmotion && nextMood === detectedMood)) return;
        detectedMood = nextMood;
        emittedEmotion = true;
        if (!closed) {
          res.write(`data: ${JSON.stringify({ emotion: detectedMood })}\n\n`);
        }
      };
      if (!ctx.hasInlineAudio && detectedMood !== 'neutral') {
        emitEmotionOnceOrChanged(detectedMood);
      }
      const rawActions: ActionPayload[] = [];
      const sourcesMap = new Map<string, { title: string; uri: string }>();
      const collectedFunctionCalls: Array<{
        id?: string;
        name?: string;
        args?: Record<string, unknown>;
      }> = [];
      const modelParts: Array<Record<string, unknown>> = [];

      const collectSourcesFromChunk = (chunk: {
        candidates?: Array<{
          groundingMetadata?: {
            groundingChunks?: Array<{ web?: { uri?: string; title?: string } }>;
          };
          content?: { parts?: Array<Record<string, unknown>> };
        }>;
      }) => {
        const chunks = chunk.candidates?.[0]?.groundingMetadata?.groundingChunks;
        if (Array.isArray(chunks)) {
          for (const ch of chunks) {
            if (ch?.web?.uri) {
              sourcesMap.set(ch.web.uri, {
                title: ch.web.title || ch.web.uri,
                uri: ch.web.uri,
              });
            }
          }
        }
      };

      let isSilentAudio = false;
      let isStopRequested = false;

      const isSilentMarkerText = (text: string) => {
        const cleaned = text.replace(/\s+/g, ' ').trim();
        if (!cleaned) return false;
        if (/^(?:\[|\()?\s*\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-–]\s*\d{1,2}:\d{2}(?::\d{2})?)?\s*(?:\]|\))?[.!?।]*$/.test(cleaned)) {
          return true;
        }
        return /^(?:[[(<]?\s*(?:SILENT|SILENCE|NOISE|NONE|EMPTY|INVISIBLE|MUTED|INAUDIBLE|UNINTELLIGIBLE|NO\s+SPEECH|NO\s+AUDIO|BACKGROUND\s+NOISE|MUSIC|APPLAUSE|BREATHING|STATIC|CLICKS?)\s*[\])>]?[\s.,!?;:।\-]*)+$/i.test(
          cleaned
        );
      };

      const isPhantomAudioHallucination = (text: string) => {
        const clean = text
          .toLowerCase()
          .replace(/[\[\]()<>]/g, ' ')
          .replace(/[.,!?;:।"'`~…—–-]+/g, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (!clean) return true;
        if (
          /\b(?:thanks?\s+(?:you\s+)?for\s+(?:watching|listening|joining|viewing)|thank\s+you\s+for\s+(?:watching|listening|joining|viewing)|please\s+(?:like\s+and\s+)?subscribe|like\s+and\s+subscribe|subtitles?\s+by|captions?\s+by|transcribed\s+by|translated\s+by|amara\.org|blank\s+audio|music\s+playing)\b/.test(
            clean
          )
        ) {
          return true;
        }
        if (/\b(?:pluto|jarvis|plooto|प्लूटो)\b/.test(clean)) return false;
        if (
          ctx.history.length > 0 &&
          /^(?:yes|yeah|yep|yup|no|nope|ok|okay|okey|ach+a|haan|han|ji|sure|go\s+ahead|continue|next|thank\s*you|thanks|thx|shukriya|dhanyavaad|dhanyawad|sorry|bye|good\s*night|धन्यवाद|शुक्रिया)$/.test(
            clean
          )
        ) {
          return false;
        }
        return /^(?:thank\s*you(?:\s+(?:so\s+much|very\s+much|all|guys|everyone|friends))?|thanks(?:\s+(?:a\s+lot|so\s+much|very\s+much|guys|everyone))?|thx|many\s+thanks|dhanyavaad|dhanyawad|shukriya|bahut\s+shukriya|you\s*'?re\s+welcome|no\s+problem|my\s+pleasure|welcome|bye(?:\s+bye)?|good\s*bye|see\s+(?:you|ya)(?:\s+soon|\s+later)?|take\s+care|good\s*night|hmm+|hm+|mm+|uh+|um+|ah+|oh+|eh+|er+|ok|okay|okey|ach+a|haan|han|ji|yes|yeah|yep|nope|no|sorry|excuse\s+me|धन्यवाद|शुक्रिया)$/.test(
          clean
        );
      };

      const prevUserNorms = ctx.history
        .filter((h) => h.role !== 'assistant' && h.content?.trim())
        .slice(-3)
        .map((h) =>
          String(h.content || '')
            .replace(/\[HEARD:\s*[^\]]*\]/gi, '')
            .toLowerCase()
            .replace(/[^\p{L}\p{N}\s]/gu, ' ')
            .replace(/\s+/g, ' ')
            .trim()
        )
        .filter((s) => s.length >= 24);

      const isRepeatedHistoryTranscript = (candidate: string) => {
        if (!ctx.hasInlineAudio || ctx.message.trim() || prevUserNorms.length === 0) return false;
        const norm = candidate
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]/gu, ' ')
          .replace(/\s+/g, ' ')
          .trim();
        if (norm.length < 24) return false;
        return prevUserNorms.includes(norm);
      };

      const couldBeSilentOrHeaderPrefix = (raw: string) => {
        const t = raw.trimStart().toLowerCase();
        if (!t) return true;
        if (t.startsWith('[') || t.startsWith('(') || /^\d/.test(t)) return true;
        if (isSilentMarkerText(t)) return true;
        return (
          'silent'.startsWith(t) ||
          'silence'.startsWith(t) ||
          'no speech'.startsWith(t) ||
          'no audio'.startsWith(t) ||
          'background noise'.startsWith(t)
        );
      };

      let latestUsage: TokenUsageSummary = {
        promptTokens: 0,
        outputTokens: 0,
        thinkingTokens: 0,
        totalTokens: 0,
        estimatedSavedTokens: ctx.estimatedSavedTokens,
      };

      const withChunkTimeout = async <T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> => {
        let timer: ReturnType<typeof setTimeout> | null = null;
        try {
          return await Promise.race([
            promise,
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                const err = new Error(`${label} timed out after ${Math.round(timeoutMs / 1000)}s`);
                (err as Error & { status?: number }).status = 503;
                reject(err);
              }, timeoutMs);
            }),
          ]);
        } finally {
          if (timer) clearTimeout(timer);
        }
      };

      const mergeUsage = (chunkOrResp: {
        usageMetadata?: {
          promptTokenCount?: number;
          candidatesTokenCount?: number;
          thoughtsTokenCount?: number;
          totalTokenCount?: number;
        };
      }, isSecondPass = false) => {
        const u = extractUsageMetadata(chunkOrResp, ctx.estimatedSavedTokens);
        if (!u) return;
        if (!isSecondPass) {
          latestUsage = {
            ...u,
            estimatedSavedTokens: ctx.estimatedSavedTokens,
          };
        } else {
          latestUsage = {
            promptTokens: latestUsage.promptTokens + u.promptTokens,
            outputTokens: latestUsage.outputTokens + u.outputTokens,
            thinkingTokens: latestUsage.thinkingTokens + u.thinkingTokens,
            totalTokens: latestUsage.totalTokens + u.totalTokens,
            estimatedSavedTokens: ctx.estimatedSavedTokens,
          };
        }
      };

      const runStreamPass1 = async (mdl: string, cfg: GenerateContentConfig, openTimeoutMs = 9000) => {
        let headerParsed = !ctx.hasInlineAudio;
        let headerBuffer = '';

        const emitDelta = (textChunk: string) => {
          if (!textChunk || isSilentAudio) return;
          const parsedMood = parseMoodTag(textChunk);
          if (parsedMood.mood) {
            emitEmotionOnceOrChanged(parsedMood.mood);
          }
          const cleanChunk = parsedMood.cleaned;
          if (!cleanChunk) return;
          if (firstTokenAt === null) firstTokenAt = Date.now();
          streamedText += cleanChunk;
          res.write(`data: ${JSON.stringify({ delta: cleanChunk })}\n\n`);
        };

        const stream1 = await withChunkTimeout(
          ai.models.generateContentStream({
            model: mdl,
            contents: ctx.contents,
            config: cfg,
          }),
          openTimeoutMs,
          `${mdl} stream open`
        );
        const iterator1 = stream1[Symbol.asyncIterator]();
        let seenAnyChunk = false;
        while (true) {
          const hasVisibleProgress =
            streamedText.length > 0 || collectedFunctionCalls.length > 0;
          const nextStep = await withChunkTimeout(
            iterator1.next(),
            hasVisibleProgress ? 12000 : openTimeoutMs,
            `${mdl} stream chunk`
          );
          if (nextStep.done) break;
          seenAnyChunk = true;
          const chunk = nextStep.value;
          if (closed) break;
          collectSourcesFromChunk(chunk as never);
          mergeUsage(chunk as never, false);

          const parts = chunk.candidates?.[0]?.content?.parts;
          if (Array.isArray(parts)) {
            for (const p of parts) {
              modelParts.push(p as unknown as Record<string, unknown>);
            }
          }

          if (chunk.functionCalls && chunk.functionCalls.length > 0) {
            for (const fc of chunk.functionCalls) {
              collectedFunctionCalls.push({
                id: fc.id,
                name: fc.name,
                args: (fc.args ?? {}) as Record<string, unknown>,
              });
            }
          }

          const delta = chunk.text;
          if (delta && delta.length > 0) {
            if (!headerParsed) {
              headerBuffer += delta;
              const trimmedLeft = headerBuffer.trimStart();
              if (!couldBeSilentOrHeaderPrefix(headerBuffer) && trimmedLeft.length >= 16) {
                headerParsed = true;
                emitDelta(headerBuffer);
                headerBuffer = '';
              } else if (isSilentMarkerText(trimmedLeft)) {
                isSilentAudio = true;
                headerParsed = true;
                headerBuffer = '';
              } else if (headerBuffer.includes('\n')) {
                const nlIdx = headerBuffer.indexOf('\n');
                const rawFirstLine = headerBuffer.slice(0, nlIdx).trim();
                const moodFromFirst = parseMoodTag(rawFirstLine);
                if (moodFromFirst.mood) emitEmotionOnceOrChanged(moodFromFirst.mood);
                const firstLine = moodFromFirst.cleaned.trim();
                const rest = headerBuffer.slice(nlIdx + 1).replace(/^\s+/, '');
                if (isSilentMarkerText(firstLine)) {
                  isSilentAudio = true;
                  headerParsed = true;
                } else {
                  const match = firstLine.match(/^\[HEARD:\s*(.+?)\](?:\s*([\s\S]*))?$/i);
                  if (match && match[1]) {
                    const candidate = match[1].trim();
                    const inlineTail = [match[2] || '', rest].filter(Boolean).join(' ').trim();
                    if (
                      isSilentMarkerText(candidate) ||
                      /^(click|clicks|static)$/i.test(candidate) ||
                      (ctx.hasInlineAudio && !ctx.message.trim() && isPhantomAudioHallucination(candidate)) ||
                      isRepeatedHistoryTranscript(candidate)
                    ) {
                      isSilentAudio = true;
                      headerParsed = true;
                    } else if (isStopVoiceIntent(candidate)) {
                      isSilentAudio = true;
                      isStopRequested = true;
                      heardTranscript = candidate;
                      headerParsed = true;
                    } else {
                      heardTranscript = candidate;
                      res.write(`data: ${JSON.stringify({ transcript: heardTranscript })}\n\n`);
                      if (!moodFromFirst.mood) {
                        const inferred = mapUserEmotionToPlutoMood(detectUserEmotion(candidate));
                        if (inferred !== 'neutral') emitEmotionOnceOrChanged(inferred);
                      }
                      headerParsed = true;
                      if (inlineTail && !isSilentMarkerText(inlineTail)) emitDelta(inlineTail);
                    }
                  } else {
                    headerParsed = true;
                    emitDelta(headerBuffer);
                  }
                }
                headerBuffer = '';
              } else if (headerBuffer.length > 260) {
                headerParsed = true;
                if (isSilentMarkerText(headerBuffer)) {
                  isSilentAudio = true;
                } else {
                  emitDelta(headerBuffer);
                }
                headerBuffer = '';
              }
            } else {
              if (isSilentMarkerText(delta)) {
                continue;
              }
              emitDelta(delta);
            }
          }
          if (isSilentAudio) break;
        }

        if (!closed && !headerParsed && headerBuffer.length > 0) {
          const moodFromHeader = parseMoodTag(headerBuffer.trim());
          if (moodFromHeader.mood) emitEmotionOnceOrChanged(moodFromHeader.mood);
          const trimmedHeader = moodFromHeader.cleaned.trim();
          if (isSilentMarkerText(trimmedHeader)) {
            isSilentAudio = true;
          } else {
            const match = trimmedHeader.match(/^\[HEARD:\s*(.+?)\](?:\s*([\s\S]*))?$/i);
            if (match) {
              const candidate = (match[1] || '').trim();
              if (
                isSilentMarkerText(candidate) ||
                /^(click|clicks|static)$/i.test(candidate) ||
                (ctx.hasInlineAudio && !ctx.message.trim() && isPhantomAudioHallucination(candidate)) ||
                isRepeatedHistoryTranscript(candidate)
              ) {
                isSilentAudio = true;
              } else if (candidate && isStopVoiceIntent(candidate)) {
                isSilentAudio = true;
                isStopRequested = true;
                heardTranscript = candidate;
              } else {
                if (candidate) {
                  heardTranscript = candidate;
                  res.write(`data: ${JSON.stringify({ transcript: heardTranscript })}\n\n`);
                  if (!moodFromHeader.mood) {
                    const inferred = mapUserEmotionToPlutoMood(detectUserEmotion(candidate));
                    if (inferred !== 'neutral') emitEmotionOnceOrChanged(inferred);
                  }
                }
                const rest = (match[2] || '').trimStart();
                if (rest && !isSilentMarkerText(rest)) emitDelta(rest);
              }
            } else {
              emitDelta(headerBuffer);
            }
          }
          headerBuffer = '';
          headerParsed = true;
        }
      };

      const isRecoverableStreamErr = (status: number) =>
        status === 404 || status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;

      const tryFallbackProviders = async (): Promise<boolean> => {
        if (ctx.hasInlineAudio || ctx.hasImage || !ctx.message.trim()) return false;
        const onDelta = (delta: string) => {
          if (closed) return;
          if (firstTokenAt === null) firstTokenAt = Date.now();
          streamedText += delta;
          res.write(`data: ${JSON.stringify({ delta })}\n\n`);
        };
        for (const provider of ['groq', 'openrouter'] as const) {
          try {
            const fb = await streamOpenAICompatibleFallback({
              provider,
              systemInstruction: ctx.systemInstruction,
              history: ctx.history,
              message: ctx.message,
              onDelta,
            });
            if (fb) {
              activeModel = fb.modelUsed;
              latestUsage = {
                promptTokens: fb.promptTokens,
                outputTokens: fb.outputTokens,
                thinkingTokens: 0,
                totalTokens: fb.promptTokens + fb.outputTokens,
                estimatedSavedTokens: ctx.estimatedSavedTokens + 450,
              };
              return true;
            }
          } catch (fbProviderErr) {
            console.warn(`PLUTO ${provider} fallback error:`, fbProviderErr);
          }
        }
        return false;
      };

      let urlsEnriched = false;
      const enrichContentsWithFetchedUrls = async () => {
        if (!ctx.useUrlContext || urlsEnriched) return;
        urlsEnriched = true;
        const urls = Array.from(new Set(ctx.message.match(/https?:\/\/[^\s)>"']+/gi) || [])).slice(0, 2);
        if (urls.length === 0) return;
        const fetched = (await Promise.all(urls.map((u) => fetchPublicUrlSummary(u)))).filter(
          (item): item is { url: string; title: string; text: string } => Boolean(item)
        );
        if (fetched.length === 0) return;
        for (const item of fetched) {
          sourcesMap.set(item.url, { title: item.title, uri: item.url });
        }
        const urlContextBlock = fetched
          .map((item) => `[Webpage Content: ${item.title} (${item.url})]\n${item.text}`)
          .join('\n\n');
        const lastTurn = ctx.contents[ctx.contents.length - 1];
        if (lastTurn && Array.isArray(lastTurn.parts)) {
          lastTurn.parts.push({
            text: `\n\nUse this fetched public page content to answer accurately:\n${urlContextBlock}`,
          });
        }
      };

      if (!process.env.GEMINI_API_KEY) {
        await enrichContentsWithFetchedUrls();
        const okFallback = await tryFallbackProviders();
        if (!okFallback) {
          throw new Error('GEMINI_API_KEY is not configured and no fallback provider responded.');
        }
      } else {
        let recovered = false;
        let lastErr: unknown = null;
        let lastStatus = 500;
        let groundingStripped = !ctx.useGrounding;

        for (let i = 0; i < cascade.length && !closed; i++) {
          if (Date.now() - startedAt > 24000 && i > 0) break;
          const candidateModel = cascade[i];
          const thinkingLvl = getThinkingLevelForModel(
            candidateModel,
            ctx.userLevel,
            ctx.wantsDeepReasoning
          );
          const candidateCfg: GenerateContentConfig = {
            ...(groundingStripped ? ctx.baseConfig : ctx.groundedConfig),
            thinkingConfig: { thinkingLevel: thinkingLvl },
          };

          try {
            activeModel = candidateModel;
            const firstChunkBudgetMs =
              i === 0 ? (ctx.useGrounding || ctx.hasInlineAudio || ctx.hasImage ? 4800 : 3800) : 4200;
            await runStreamPass1(candidateModel, candidateCfg, firstChunkBudgetMs);
            recovered = true;
            break;
          } catch (err) {
            lastErr = err;
            lastStatus = getErrorStatus(err);
            markModelCooldown(candidateModel, lastStatus);

            if (streamedText.length > 0 || collectedFunctionCalls.length > 0) {
              if (isRecoverableStreamErr(lastStatus)) {
                recovered = true;
                break;
              }
              throw err;
            }
            if (!isRecoverableStreamErr(lastStatus)) {
              throw err;
            }

            // If grounding/urlContext failed on a non-429 model, enrich public URLs locally and strip server grounding
            if (!groundingStripped) {
              await enrichContentsWithFetchedUrls();
              groundingStripped = true;
              if (lastStatus !== 429 && Date.now() - startedAt < 12000) {
                try {
                  await runStreamPass1(
                    candidateModel,
                    { ...ctx.baseConfig, thinkingConfig: { thinkingLevel: thinkingLvl } },
                    4200
                  );
                  recovered = true;
                  break;
                } catch (stripErr) {
                  lastErr = stripErr;
                  lastStatus = getErrorStatus(stripErr);
                  markModelCooldown(candidateModel, lastStatus);
                  if (streamedText.length > 0 || collectedFunctionCalls.length > 0) {
                    if (isRecoverableStreamErr(lastStatus)) {
                      recovered = true;
                      break;
                    }
                    throw stripErr;
                  }
                  if (!isRecoverableStreamErr(lastStatus)) {
                    throw stripErr;
                  }
                }
              }
            }
          }
        }

        // External free fallback providers (Groq -> OpenRouter) if all Gemini models are transiently busy
        if (!recovered && !closed && streamedText.length === 0 && collectedFunctionCalls.length === 0) {
          const okExternal = await tryFallbackProviders();
          if (okExternal) {
            recovered = true;
          }
        }

        // Resilient zero-token fallback when all cloud models are simultaneously congested (503/429/timeout)
        if (!recovered && !closed && streamedText.length === 0 && collectedFunctionCalls.length === 0) {
          if (isRecoverableStreamErr(lastStatus)) {
            const lang = String(ctx.settings.languageMode || 'hinglish_auto');
            const isHindiLike =
              lang === 'hindi' ||
              (lang !== 'english' &&
                (/\b(kya|kaun|kaise|kahan|kab|mera|meri|mere|mujhe|batao|bataiye|yaad|hai|hain|hoon|hu|aaj|kal|karo|kariye|bhai|yaar|ji)\b/i.test(
                  ctx.message
                ) ||
                  /[\u0900-\u097F]/.test(ctx.message)));
            const gracefulMsg = isHindiLike
              ? 'Abhi cloud AI par thoda zyada load chal raha hai, isliye main ek second ke liye busy hoon. Aap thodi der mein dobara pooch sakte hain — tab tak local commands, timers, ya saved memories turant kaam karenge.'
              : "Cloud AI models are briefly under heavy demand right now, so I couldn't complete that live request. Please ask again in a moment — local commands, timers, and saved memories still work instantly.";
            degradedReply = true;
            activeModel = 'resilient-fallback';
            latestUsage = {
              promptTokens: 0,
              outputTokens: 0,
              thinkingTokens: 0,
              totalTokens: 0,
              estimatedSavedTokens: ctx.estimatedSavedTokens,
            };
            firstTokenAt = Date.now();
            streamedText = gracefulMsg;
            res.write(`data: ${JSON.stringify({ delta: gracefulMsg })}\n\n`);
          } else {
            throw lastErr;
          }
        }
      }

      if (closed) {
        clearKeepalive();
        return;
      }

      if (isSilentAudio || isSilentMarkerText(streamedText)) {
        clearKeepalive();
        res.write(
          `data: ${JSON.stringify({
            done: true,
            silent: true,
            ...(isStopRequested ? { stopRequested: true } : {}),
            reply: '',
            actions: [],
            sources: [],
            modelUsed: activeModel,
            latencyMs: Date.now() - startedAt,
            tokenUsage: latestUsage,
          })}\n\n`
        );
        res.end();
        return;
      }

      let finalReply = streamedText.trim();

      const activeUtterance = (heardTranscript || ctx.message || '').trim();
      const verifiedCollectedCalls = collectedFunctionCalls.filter((fc) => {
        if (fc.name !== 'dispatch_computer_command') return true;
        const fcArgs = fc.args ?? {};
        return hasExplicitDeviceActionIntent(
          activeUtterance,
          String(fcArgs.appName || ''),
          String(fcArgs.command || ''),
          String(fcArgs.reason || fcArgs.summary || '')
        );
      });

      if (verifiedCollectedCalls.length > 0) {
        let needsApprovalPrompt = false;
        let hasBrowserLinkReady = false;
        let executedOnLaptop = false;
        const functionResponseParts = verifiedCollectedCalls.map((fc) => {
          const args = fc.args ?? {};
          rawActions.push({
            tool: fc.name ?? 'unknown',
            args,
          });
          let toolStatus = 'dispatched_to_dashboard';
          let launchUrl: string | undefined;
          if (fc.name === 'dispatch_computer_command') {
            const appName = String(args.appName || 'Desktop Utility');
            const command = String(args.command || '');
            const perm = ctx.appPermissions.find((p) =>
              String(p.appName || '').toLowerCase().includes(appName.toLowerCase())
            );
            const basicSafe = isBasicSafeCommand(appName, command);
            const link = extractBrowserLaunchLink(
              appName,
              command,
              `${String(args.reason || '')} ${ctx.message}`
            );
            if (link) {
              sourcesMap.set(link.uri, link);
              launchUrl = link.uri;
            }
            if (perm?.accessLevel === 'blocked') {
              toolStatus = 'blocked_by_policy';
            } else if (basicSafe || (perm?.accessLevel === 'auto' && !ctx.settings.requireCommandApproval)) {
              const isMobileDeepLink = Boolean(
                link && /^(tel:|sms:|mailto:|shortcuts:|https:\/\/wa\.me\/|https:\/\/maps\.google\.com\/)/i.test(link.uri)
              );
              const isMobileTarget = String(args.targetPlatform || '').toLowerCase() === 'mobile' || isMobileDeepLink;
              if (ctx.desktopAgentOnline && !isMobileTarget) {
                toolStatus = 'executed_on_laptop_agent';
                executedOnLaptop = true;
              } else if (link) {
                toolStatus = 'link_ready_in_chat';
                hasBrowserLinkReady = true;
              } else {
                toolStatus = 'executed_automatically';
              }
            } else {
              toolStatus = 'awaiting_approval';
              needsApprovalPrompt = true;
            }
          } else if (fc.name === 'desktop_gui_action') {
            toolStatus = 'awaiting_approval';
            needsApprovalPrompt = true;
          } else if (fc.name === 'highlight_screen_region') {
            toolStatus = 'overlay_requested';
          }
          return {
            functionResponse: {
              id: fc.id,
              name: fc.name ?? 'unknown',
              response: {
                status: toolStatus,
                requiresUserApproval: toolStatus === 'awaiting_approval',
                ...(launchUrl ? { launchUrl } : {}),
                tool: fc.name,
                args,
              },
            },
          };
        });

        const pass2Contents = [
          ...ctx.contents.slice(-4),
          { role: 'model', parts: modelParts as never },
          { role: 'user', parts: functionResponseParts as never },
        ];
        const pass2System = `You are PLUTO, talking naturally like a smart close friend. Confirm in 1-2 casual conversational sentences without robotic templates ("Certainly", "Done across your workspace"). ${
          needsApprovalPrompt
            ? 'CRITICAL: A computer command has status awaiting_approval. Clearly tell the user what needs approval and ask them to say "Approve" (or "Haan approve kar do") or "Deny" (or "Cancel") right now.'
            : executedOnLaptop
            ? 'CRITICAL: Status is executed_on_laptop_agent! The paired Local Laptop Agent just received and executed this action directly on the user laptop (opening the real browser tab/search or app). Confirm concisely that you opened it on their laptop!'
            : hasBrowserLinkReady
            ? 'CRITICAL: Status is link_ready_in_chat (web/mobile PWA mode). Web browsers and installed PWAs require a single user tap to open calls, messages, maps, external apps, or browser tabs, so NEVER claim it already opened automatically. Tell the user no approval was needed and the 1-tap action card is ready right below!'
            : 'If status is executed_automatically, confirm it was dispatched right away without asking for approval.'
        } Never claim an action succeeded unless it actually did, and never confirm storing sensitive secrets. ${ctx.languagePolicy}`;

        let pass2Text = '';
        const runStreamPass2 = async (mdl: string) => {
          const stream2 = await withChunkTimeout(
            ai.models.generateContentStream({
              model: mdl,
              contents: pass2Contents,
              config: {
                systemInstruction: pass2System,
                thinkingConfig: {
                  thinkingLevel: ThinkingLevel.MINIMAL,
                },
              },
            }),
            4800,
            `${mdl} pass2 stream open`
          );
          const iterator2 = stream2[Symbol.asyncIterator]();
          let seen2 = false;
          while (true) {
            const next2 = await withChunkTimeout(
              iterator2.next(),
              seen2 ? 12000 : 4800,
              `${mdl} pass2 chunk`
            );
            if (next2.done) break;
            seen2 = true;
            const chunk = next2.value;
            if (closed) break;
            collectSourcesFromChunk(chunk as never);
            mergeUsage(chunk as never, true);
            const delta = chunk.text;
            if (delta && delta.length > 0) {
              if (firstTokenAt === null) firstTokenAt = Date.now();
              pass2Text += delta;
              res.write(`data: ${JSON.stringify({ delta })}\n\n`);
            }
          }
        };

        // Pass 2 only writes a 1-2 sentence confirmation, so always use the fastest lite cascade first
        const orderedP2 = getModelCascade('gemini-3.5-flash-lite').slice(0, 3);
        for (const mdl of orderedP2) {
          if (pass2Text || closed) break;
          try {
            activeModel = mdl;
            await runStreamPass2(mdl);
            break;
          } catch (p2Err) {
            const st = getErrorStatus(p2Err);
            markModelCooldown(mdl, st);
            if (pass2Text || !isRecoverableStreamErr(st)) {
              break;
            }
          }
        }
        if (pass2Text.trim()) {
          finalReply = (streamedText ? `${streamedText.trim()} ` : '') + pass2Text.trim();
        }
      }

      clearKeepalive();
      if (closed) return;

      const actions = filterToolActions(rawActions, ctx.settings, ctx.signals, activeUtterance);

      if (!finalReply) {
        finalReply =
          actions.length > 0
            ? 'Done — updated across your workspace.'
            : 'Got it. Could you share a bit more detail?';
        res.write(`data: ${JSON.stringify({ delta: finalReply })}\n\n`);
      }
      finalReply = sanitizeForbiddenUserWords(parseMoodTag(finalReply).cleaned, ctx.bannedWords);
      if (detectedMood === 'neutral') {
        const textMood = heardTranscript
          ? mapUserEmotionToPlutoMood(detectUserEmotion(heardTranscript))
          : 'neutral';
        detectedMood = textMood !== 'neutral' ? textMood : inferEmotionFromReply(finalReply);
      }

      const latencyMs = Date.now() - startedAt;
      const ttftMs = firstTokenAt !== null ? firstTokenAt - startedAt : latencyMs;

      res.write(
        `data: ${JSON.stringify({
          done: true,
          reply: finalReply,
          emotion: detectedMood,
          ...(degradedReply ? { degraded: true } : {}),
          ...(heardTranscript ? { transcript: heardTranscript } : {}),
          actions,
          sources: Array.from(sourcesMap.values()).slice(0, 8),
          modelUsed: activeModel,
          latencyMs,
          ttftMs,
          tokenUsage: latestUsage,
        })}\n\n`
      );
      res.end();
    } catch (error) {
      const formatted = formatGeminiError(error, 'Failed to reach Gemini API.');
      console.warn(`PLUTO chat-stream error (${formatted.status}):`, formatted.message);
      if (!closed) {
        res.write(`data: ${JSON.stringify({ error: formatted.message, status: formatted.status })}\n\n`);
        res.end();
      }
    } finally {
      clearKeepalive();
    }
  });

  app.post(['/api/pluto/vision', '/api/jarvis/vision'], async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
        });
      }

      const { imageBase64, imageMimeType = 'image/jpeg', prompt, mode = 'inspect' } = req.body ?? {};
      if (!imageBase64 || typeof imageBase64 !== 'string') {
        return res.status(400).json({ error: 'Image data is required.' });
      }

      const modeInstructions: Record<string, string> = {
        inspect: 'Provide a thorough technical and visual inspection of this image.',
        ocr: 'Extract all visible text, labels, measurements, and code accurately, preserving structure.',
        diagnose: 'Analyze potential engineering, UI, hardware, or structural issues and propose actionable next steps.',
      };

      const visionCascade = getModelCascade('gemini-4-hydrogen');
      let response = null;
      let visionModelUsed = visionCascade[0] || 'gemini-4-hydrogen';
      let lastVisionErr: unknown = null;
      for (const mdl of visionCascade) {
        try {
          visionModelUsed = mdl;
          response = await ai.models.generateContent({
            model: mdl,
            contents: {
              parts: [
                {
                  inlineData: {
                    mimeType: imageMimeType,
                    data: imageBase64,
                  },
                },
                {
                  text: `${modeInstructions[mode] || modeInstructions.inspect}\n\nUser request: ${
                    prompt || 'Analyze this image in detail.'
                  }`,
                },
              ],
            },
            config: {
              systemInstruction:
                'You are PLUTO Vision Studio. Deliver structured, precise, high-clarity visual analysis with clear sections: Summary, Key Observations, and Recommended Actions.',
              thinkingConfig: { thinkingLevel: getThinkingLevelForModel(mdl) },
            },
          });
          break;
        } catch (vErr) {
          lastVisionErr = vErr;
          const st = getErrorStatus(vErr);
          markModelCooldown(mdl, st);
          if (!(st === 404 || st === 408 || st === 429 || st === 500 || st === 502 || st === 503 || st === 504)) {
            throw vErr;
          }
        }
      }
      if (!response) {
        throw lastVisionErr || new Error('Vision analysis failed.');
      }

      const tokenUsage = extractUsageMetadata(response, 0);
      res.json({
        analysis: response.text?.trim() || 'No visual findings returned.',
        modelUsed: visionModelUsed,
        ...(tokenUsage ? { tokenUsage } : {}),
      });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Vision analysis failed.');
      console.warn(`PLUTO vision error (${formatted.status}):`, formatted.message);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  app.post(['/api/pluto/diagnose', '/api/jarvis/diagnose'], async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
        });
      }

      const rawEvents = Array.isArray(req.body?.events) ? req.body.events.slice(0, 20) : [];
      const userNote = String(req.body?.userNote || '').replace(/AIza[0-9A-Za-z_-]{16,}|Bearer\s+\S+/gi, '[REDACTED]').slice(0, 600);
      const device = String(req.body?.device || 'unknown').slice(0, 24);
      const safeEvents = rawEvents.map((e: Record<string, unknown>) => ({
        category: String(e?.category || 'runtime').slice(0, 24),
        severity: String(e?.severity || 'warning').slice(0, 16),
        code: String(e?.code || '').slice(0, 48),
        message: String(e?.message || '').replace(/AIza[0-9A-Za-z_-]{16,}|Bearer\s+\S+/gi, '[REDACTED]').slice(0, 280),
        source: String(e?.source || '').slice(0, 140),
        device: String(e?.device || '').slice(0, 16),
        count: Number(e?.count || 1),
        ageSec: Number(e?.ageSec || 0),
      }));

      const prompt = `You are PLUTO's internal self-diagnostics advisor. Analyze the sanitized issue log and user note below, and return ONLY valid JSON explaining WHAT the issue is, WHY it happened, and WHERE the fix is needed. Do NOT claim you edited any code.

PLUTO CODEBASE MAP (use exact real paths only):
- src/components/CommandCenter.tsx: voice capture, wake-word handoff (triggerWakeAck, startVoiceCapture), mobile MediaRecorder/AudioContext VAD, Live Call WebSocket client (openLiveSocket, processor.onaudioprocess), streaming TTS playback (speakChunkViaCloudPcm, speakWithBrowserFallback).
- src/lib/voiceIdentity.ts: acoustic speaker recognition, click/noise/hum rejection (extractVoiceprintFromSamples, isCleanVoiceSample), guest name validation (isLikelyValidPersonName, extractNamedGuestFromReply), phantom transcript filter (isPhantomAudioTranscript).
- src/lib/commandPolicy.ts: safe browser/mobile action links, GUI approval gate (isBasicSafeCommand, isGuiControlCommand), stop-voice intent detection.
- src/lib/desktopAgentBridge.ts: pairing/token/HTTP bridge to local desktop agent on 127.0.0.1:8765.
- src/lib/diagnostics.ts: local sanitized error capture and offline fix hints.
- src/lib/firebase.ts & firestore.rules: Firebase Auth & Firestore database access rules.
- src/components/ControlAndDeviceViews.tsx: Settings, Computer Control, Device Manager, Diagnostics panel.
- src/App.tsx: main state, chat sending, speaker/memory syncing, action execution.
- server.ts: Express backend for /api/pluto/chat-stream, /api/pluto/tts-stream, /api/pluto/transcribe, /api/pluto/vision, /api/pluto/diagnose, /api/pluto/live, topic tracking (IMPLICIT_ATTRIBUTE_FOLLOWUP_RE, analyzeTurnTopic), and model cascade.
- worker/index.ts: Cloudflare Workers backend mirroring server.ts routes and env.GEMINI_API_KEY secret checks.
- wrangler.toml: Cloudflare Worker configuration (name = pluto-personal-ai).
- desktop-agent/pluto-agent.mjs: Local Node desktop agent v2.0.0 (/health, /execute, /overlay, /kill, /safety/resume, approval gate).

Device: ${device}
User Note: ${userNote || '(none)'}
Recent Events: ${JSON.stringify(safeEvents)}

Return JSON with this exact schema:
{
  "summary": "1 concise plain-English sentence naming the main issue",
  "severity": "info" | "warning" | "critical",
  "rootCause": "1-2 clear sentences explaining why it happened",
  "whereToFix": [
    {
      "file": "exact real file path from map above",
      "area": "function, route, or setting name",
      "reason": "why this spot caused the problem",
      "suggestedCheck": "concrete check or change needed here"
    }
  ],
  "nextSteps": ["short actionable step 1", "short actionable step 2"]
}`;

      const diagCascade = getModelCascade('gemini-3.5-flash-lite');
      let parsed: Record<string, unknown> | null = null;
      let lastErr: unknown = null;
      for (const mdl of diagCascade) {
        try {
          const resp = await ai.models.generateContent({
            model: mdl,
            contents: prompt,
            config: {
              responseMimeType: 'application/json',
              thinkingConfig: { thinkingLevel: getThinkingLevelForModel(mdl) },
            },
          });
          const rawText = (resp.text || '').trim();
          const cleaned = rawText.replace(/^```(?:json)?\s*|\s*```$/g, '');
          parsed = JSON.parse(cleaned) as Record<string, unknown>;
          break;
        } catch (err) {
          lastErr = err;
          markModelCooldown(mdl, getErrorStatus(err));
        }
      }
      if (!parsed) throw lastErr || new Error('Diagnosis failed.');

      res.json({
        summary: String(parsed.summary || 'Analyzed recent events.'),
        severity:
          parsed.severity === 'critical' || parsed.severity === 'warning' || parsed.severity === 'info'
            ? parsed.severity
            : 'warning',
        rootCause: String(parsed.rootCause || 'See the suggested files below.'),
        whereToFix: Array.isArray(parsed.whereToFix)
          ? parsed.whereToFix.slice(0, 5).map((f: Record<string, unknown>) => ({
              file: String(f?.file || ''),
              area: String(f?.area || ''),
              reason: String(f?.reason || ''),
              suggestedCheck: String(f?.suggestedCheck || ''),
            }))
          : [],
        nextSteps: Array.isArray(parsed.nextSteps)
          ? parsed.nextSteps.slice(0, 5).map((s) => String(s))
          : [],
        analyzedBy: 'ai',
      });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Diagnosis failed.');
      console.warn(`PLUTO diagnose error (${formatted.status}):`, formatted.message);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  let transcribeCooldownUntil = 0;
  const TRANSCRIBE_COOLDOWN_MS = 60_000;

  app.post(['/api/pluto/transcribe', '/api/jarvis/transcribe'], async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
        });
      }

      const { audioBase64, mimeType = 'audio/webm' } = req.body ?? {};
      if (!audioBase64 || typeof audioBase64 !== 'string') {
        return res.status(400).json({ error: 'Audio data is required.' });
      }

      const contents = {
        parts: [
          {
            inlineData: {
              mimeType,
              data: audioBase64,
            },
          },
          {
            text: 'Transcribe verbatim in the spoken language (Hinglish in Roman script, Hindi, or English). Do NOT translate Hinglish/Hindi to English. If the audio is silent, faint hum, breathing, clicks, or unintelligible noise with no clear speech, return an empty string (do NOT hallucinate "Thank you", "Thanks for watching", "Dhanyavaad", or "Bye"). Return only the words.',
          },
        ],
      };

      const attemptTranscribe = async (): Promise<string> => {
        if (Date.now() >= transcribeCooldownUntil) {
          try {
            const response = await betaAi.models.generateContent({
              model: 'gemini-3.5-transcribe',
              contents,
            });
            return response.text?.trim() || '';
          } catch (err) {
            const st = getErrorStatus(err);
            if (st === 429 || st === 503) {
              transcribeCooldownUntil = Date.now() + TRANSCRIBE_COOLDOWN_MS;
            } else if (st !== 404) {
              throw err;
            }
          }
        }

        const audioCascade = getModelCascade('gemini-3.5-flash-lite');
        let lastAudioErr: unknown = null;
        for (const mdl of audioCascade) {
          try {
            const resp = await ai.models.generateContent({
              model: mdl,
              contents,
              config: { thinkingConfig: { thinkingLevel: getThinkingLevelForModel(mdl) } },
            });
            return resp.text?.trim() || '';
          } catch (aErr) {
            lastAudioErr = aErr;
            const st = getErrorStatus(aErr);
            markModelCooldown(mdl, st);
            if (!(st === 404 || st === 408 || st === 429 || st === 500 || st === 502 || st === 503 || st === 504)) {
              throw aErr;
            }
          }
        }
        throw lastAudioErr || new Error('Audio transcription failed.');
      };

      const rawTranscript = await attemptTranscribe();
      const cleanedTranscript = rawTranscript
        .toLowerCase()
        .replace(/[\[\]()<>.,!?;:।"'`~…—–-]+/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
      const isHallucinatedTranscribe =
        !cleanedTranscript ||
        /\b(?:thanks?\s+(?:you\s+)?for\s+(?:watching|listening|joining)|thank\s+you\s+for\s+(?:watching|listening|joining)|please\s+(?:like\s+and\s+)?subscribe|subtitles?\s+by|captions?\s+by|transcribed\s+by|amara\.org|blank\s+audio)\b/.test(
          cleanedTranscript
        ) ||
        (!/\b(?:pluto|jarvis|plooto)\b/.test(cleanedTranscript) &&
          /^(?:thank\s*you(?:\s+(?:so\s+much|very\s+much|all))?|thanks(?:\s+(?:a\s+lot|so\s+much))?|dhanyavaad|dhanyawad|shukriya|bye(?:\s+bye)?|goodbye|hmm+|uh+|um+)$/.test(
            cleanedTranscript
          ));
      res.json({ transcript: isHallucinatedTranscribe ? '' : rawTranscript });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Audio transcription failed.');
      console.warn(`PLUTO transcribe error (${formatted.status}):`, formatted.message);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  let ttsCooldownUntil = 0;
  const TTS_COOLDOWN_MS = 60_000;

  function buildIndianVoiceDirection(
    rawStyle: string,
    cleanText: string,
    rateNum: number,
    rawEmotion?: unknown
  ): string {
    const legacyDefault = 'Warm, natural, articulate AI assistant speaking smoothly in English and Hinglish';
    const baseStyle =
      !rawStyle || rawStyle.trim() === legacyDefault
        ? 'Warm, relaxed, expressive close Indian friend speaking smoothly with natural human warmth'
        : rawStyle.trim();

    const emotion: PlutoEmotion = isPlutoEmotion(rawEmotion)
      ? rawEmotion
      : inferEmotionFromReply(cleanText);
    const emotionCue = buildEmotionVoiceDirection(emotion);
    const adjustedRate = rateNum * (EMOTION_PROFILES[emotion]?.rateScale || 1.0);

    const hasHindi =
      /[\u0900-\u097F]/.test(cleanText) ||
      /\b(suno|sunno|haan|han|ji|kya|kaise|kahan|kab|kaun|kyun|karo|karna|kardo|karde|bolo|boliye|batao|bataiye|chalu|band|chalao|dikhao|mera|meri|mere|mujhe|aaj|kal|bhai|yaar|arey|arre|theek|naam|yaad|rakho|rakhna|samjhao|madad|kaam|abhi|nahi|mat|bilkul|mein|hum|aap|toh|bhi|aur|par|se|ke|ki|ka|ko|hai|hain|hoon|hu|tha|the|thi|scene|chill|bol)\b/i.test(
        cleanText
      );

    const accentCue = hasHindi
      ? 'Speak like a warm, genuine Indian friend in natural Hinglish/Hindi. Use authentic Indian phonetics, relaxed conversational intonation, and friendly warmth—never stiff, robotic, American, or British.'
      : 'Speak like a sharp, warm Indian friend in natural Indian English—expressive, relaxed, human cadence, never sounding like a stiff narrator or call-center bot.';

    const paceHint =
      adjustedRate < 0.92
        ? 'Deliver at an unhurried, reassuring conversational pace as one smooth connected thought without awkward gaps between sentences.'
        : adjustedRate > 1.12
        ? 'Deliver at an energetic, lively friend-to-friend pace as one continuous flowing response with only tiny natural breath pauses.'
        : 'Speak smoothly as one continuous, fluent response with only brief natural breath pauses—never stop awkwardly between sentences.';

    return [baseStyle, emotionCue, accentCue, paceHint].filter(Boolean).join(' ');
  }

  app.post(['/api/pluto/tts', '/api/jarvis/tts'], async (req, res) => {
    try {
      if (!process.env.GEMINI_API_KEY) {
        return res.status(500).json({
          error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
        });
      }

      if (Date.now() < ttsCooldownUntil) {
        return res.status(429).json({
          fallback: 'browser',
          error: 'Cloud voice rate limit cooling down; using device voice.',
        });
      }

      const {
        text,
        voiceName = 'Charon',
        voiceStyle = '',
        voiceRate = 1.0,
        emotion,
      } = req.body ?? {};

      if (!text || typeof text !== 'string') {
        return res.status(400).json({ error: 'Text is required for speech synthesis.' });
      }

      const cleanText = formatTextForSpeech(text);
      if (!cleanText) {
        return res.status(400).json({ error: 'No speakable text provided.' });
      }
      const allowedVoices = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'];
      const chosenVoice = allowedVoices.includes(voiceName) ? voiceName : 'Charon';
      const rateNum = typeof voiceRate === 'number' ? voiceRate : 1.0;
      const directedStyle = buildIndianVoiceDirection(String(voiceStyle || ''), cleanText, rateNum, emotion);

      const response = await withBackoff(() =>
        betaAi.models.generateContent({
          model: 'gemini-3.8-flash-lite-tts',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: {
                    style: directedStyle,
                  },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: chosenVoice },
              },
            },
          },
        })
      );

      const base64Audio =
        response.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;

      if (!base64Audio) {
        return res.status(500).json({ error: 'Speech model returned no audio data.' });
      }

      res.json({
        audioBase64: base64Audio,
        mimeType: 'audio/wav',
      });
    } catch (error) {
      const formatted = formatGeminiError(error, 'Speech synthesis failed.');
      if (formatted.status === 429) {
        ttsCooldownUntil = Date.now() + TTS_COOLDOWN_MS;
        return res.status(429).json({ fallback: 'browser', error: formatted.message });
      }
      console.warn(`PLUTO TTS error (${formatted.status}):`, formatted.message);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Low-latency streaming TTS (24kHz mono 16-bit LE raw PCM via SSE)
  app.post(['/api/pluto/tts-stream', '/api/jarvis/tts-stream'], async (req, res) => {
    if (!process.env.GEMINI_API_KEY) {
      return res.status(500).json({
        error: 'GEMINI_API_KEY is not configured. Add it in Settings > Secrets.',
      });
    }

    const {
      text,
      voiceName = 'Charon',
      voiceStyle = '',
      voiceRate = 1.0,
      emotion,
    } = req.body ?? {};

    if (!text || typeof text !== 'string') {
      return res.status(400).json({ error: 'Text is required for speech synthesis.' });
    }

    const cleanText = formatTextForSpeech(text);
    if (!cleanText) {
      return res.status(400).json({ error: 'No speakable text provided.' });
    }
    const allowedVoices = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'];
    const chosenVoice = allowedVoices.includes(voiceName) ? voiceName : 'Charon';
    const rateNum = typeof voiceRate === 'number' ? voiceRate : 1.0;
    const directedStyle = buildIndianVoiceDirection(String(voiceStyle || ''), cleanText, rateNum, emotion);

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    res.on('close', () => {
      if (!res.writableEnded) {
        closed = true;
      }
    });

    if (Date.now() < ttsCooldownUntil) {
      res.write('data: {"fallback":"browser"}\n\n');
      res.end();
      return;
    }

    const withTtsTimeout = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        return await Promise.race([
          promise,
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
              const err = new Error('TTS stream timed out');
              (err as Error & { status?: number }).status = 504;
              reject(err);
            }, ms);
          }),
        ]);
      } finally {
        if (timer) clearTimeout(timer);
      }
    };

    let seenPcm = false;
    try {
      const responseStream = await withTtsTimeout(
        betaAi.models.generateContentStream({
          model: 'gemini-3.8-flash-lite-tts',
          contents: [
            {
              role: 'user',
              parts: [
                {
                  text: cleanText,
                  speechMetadata: { style: directedStyle },
                },
              ],
            },
          ],
          config: {
            responseModalities: ['AUDIO'],
            speechConfig: {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName: chosenVoice },
              },
            },
          },
        }),
        16000
      );

      const ttsIterator = responseStream[Symbol.asyncIterator]();
      while (true) {
        const nextTts = await withTtsTimeout(ttsIterator.next(), seenPcm ? 18000 : 16000);
        if (nextTts.done || closed) break;
        const pcmBase64 = nextTts.value.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
        if (pcmBase64) {
          seenPcm = true;
          res.write(`data: ${JSON.stringify({ pcm: pcmBase64 })}\n\n`);
        }
      }

      if (!closed) {
        res.write('data: {"done":true}\n\n');
        res.end();
      }
    } catch (error) {
      const formatted = formatGeminiError(error, 'Streaming speech synthesis failed.');
      if (formatted.status === 429 || formatted.status === 503 || formatted.status === 504) {
        if (formatted.status === 429) {
          ttsCooldownUntil = Date.now() + TTS_COOLDOWN_MS;
        }
        if (!closed) {
          res.write(
            seenPcm ? 'data: {"incomplete":true}\n\n' : 'data: {"fallback":"browser"}\n\n'
          );
          res.end();
        }
        return;
      }
      console.warn(`PLUTO TTS-stream error (${formatted.status}):`, formatted.message);
      if (!closed) {
        res.write(
          seenPcm
            ? 'data: {"incomplete":true}\n\n'
            : `data: ${JSON.stringify({ error: formatted.message })}\n\n`
        );
        res.end();
      }
    }
  });

  // Real-time bidirectional Gemini Live API WebSocket relay (16kHz PCM in -> 24kHz PCM + barge-in out)
  const liveWss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    try {
      const reqUrl = new URL(request.url || '/', `http://${request.headers.host || 'localhost'}`);
      if (reqUrl.pathname === '/api/pluto/live') {
        liveWss.handleUpgrade(request, socket, head, (ws) => {
          liveWss.emit('connection', ws, request);
        });
      }
    } catch {
      socket.destroy();
    }
  });

  liveWss.on('connection', (ws: WebSocket) => {
    let session: Awaited<ReturnType<typeof betaAi.live.connect>> | null = null;
    let setupComplete = false;
    let readySent = false;
    let initStarted = false;
    let isClosing = false;
    let setupFallbackTimer: ReturnType<typeof setTimeout> | null = null;
    type LiveClientMsg = {
      type?: string;
      data?: string;
      mimeType?: string;
      text?: string;
      userName?: string;
      languageMode?: string;
      voiceName?: string;
      smartDevices?: Array<{ name?: string; room?: string; isOn?: boolean; level?: number }>;
      tasks?: Array<{ title?: string; status?: string; priority?: string }>;
      memories?: Array<{ category?: string; content?: string }>;
      speakerProfile?: {
        name?: string;
        relationship?: string;
        notes?: string;
        isPrimary?: boolean;
        confidence?: number | null;
        isGuest?: boolean;
      } | null;
      settings?: Record<string, unknown>;
    };
    const pendingClientMsgs: LiveClientMsg[] = [];
    let wsPingTimer: ReturnType<typeof setInterval> | null = setInterval(() => {
      if (ws.readyState === ws.OPEN) {
        try {
          ws.ping();
        } catch {
          // ignore
        }
      }
    }, 15000);

    const sendWsJson = (payload: Record<string, unknown>) => {
      if (ws.readyState === ws.OPEN) {
        ws.send(JSON.stringify(payload));
      }
    };

    const dispatchToSession = (msg: LiveClientMsg) => {
      if (!session || isClosing) return;
      if (msg.type === 'audio' && typeof msg.data === 'string' && msg.data.length > 0) {
        try {
          session.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: 'audio/pcm;rate=16000',
            },
          });
        } catch {
          // ignore if closing
        }
      } else if (msg.type === 'video' && typeof msg.data === 'string' && msg.data.length > 0) {
        try {
          session.sendRealtimeInput({
            video: {
              data: msg.data,
              mimeType: msg.mimeType || 'image/jpeg',
            },
          });
        } catch {
          // ignore if closing
        }
      } else if (msg.type === 'audioStreamEnd') {
        try {
          session.sendRealtimeInput({ audioStreamEnd: true });
        } catch {
          // ignore if closing
        }
      } else if (msg.type === 'text' && typeof msg.text === 'string' && msg.text.trim()) {
        try {
          session.sendClientContent({
            turns: [{ role: 'user', parts: [{ text: msg.text.trim() }] }],
            turnComplete: true,
          });
        } catch {
          // ignore if closing
        }
      }
    };

    const maybeEmitReadyAndFlush = () => {
      if (isClosing || readySent || !session || !setupComplete) return;
      readySent = true;
      if (setupFallbackTimer) {
        clearTimeout(setupFallbackTimer);
        setupFallbackTimer = null;
      }
      sendWsJson({ type: 'ready' });
      while (pendingClientMsgs.length > 0) {
        const queued = pendingClientMsgs.shift();
        if (queued) dispatchToSession(queued);
      }
    };

    const closeSession = () => {
      isClosing = true;
      pendingClientMsgs.length = 0;
      if (setupFallbackTimer) {
        clearTimeout(setupFallbackTimer);
        setupFallbackTimer = null;
      }
      if (wsPingTimer) {
        clearInterval(wsPingTimer);
        wsPingTimer = null;
      }
      if (session) {
        try {
          session.close();
        } catch {
          // ignore
        }
        session = null;
      }
    };

    ws.on('close', closeSession);
    ws.on('error', closeSession);

    ws.on('message', async (raw) => {
      let msg: LiveClientMsg;
      try {
        msg = JSON.parse(String(raw));
      } catch {
        return;
      }

      if (msg.type === 'init') {
        if (initStarted || session) return;
        initStarted = true;
        if (!process.env.GEMINI_API_KEY) {
          sendWsJson({
            type: 'error',
            code: 500,
            message: 'GEMINI_API_KEY is not configured on server.',
          });
          ws.close();
          return;
        }

        const allowedVoices = ['Charon', 'Fenrir', 'Puck', 'Kore', 'Zephyr'];
        const chosenVoice = allowedVoices.includes(String(msg.voiceName || ''))
          ? String(msg.voiceName)
          : 'Charon';
        const operatorName = String(msg.userName || 'Operator').trim().split(/\s+/)[0] || 'Operator';
        const languagePolicy = buildLanguagePolicy(String(msg.languageMode || 'hinglish_auto'));
        const smartSummary = Array.isArray(msg.smartDevices)
          ? msg.smartDevices
              .slice(0, 8)
              .map((s) => `${s.name}[${s.room}]:${s.isOn ? 'ON' : 'OFF'} ${s.level ?? 0}%`)
              .join(', ')
          : '';
        const openTasks = Array.isArray(msg.tasks)
          ? msg.tasks
              .filter((t) => t.status !== 'completed' && t.status !== 'rejected')
              .slice(0, 6)
              .map((t) => `${t.title}(${t.status})`)
              .join(' | ')
          : '';
        const rawMemories = Array.isArray(msg.memories) ? (msg.memories as MemoryInput[]) : [];
        const liveStandingRules = extractStandingUserRules(rawMemories, true);
        const liveStandingBlock =
          liveStandingRules.length > 0
            ? `\n- STANDING USER RULES (ALWAYS OBEY EVERY TURN):\n${liveStandingRules
                .map((m) => `  * ${m.content}`)
                .join('\n')}`
            : '';
        const memSummary = rawMemories
          .slice(0, 12)
          .map((m) => `[${m.category || 'fact'}] ${m.content || ''}`)
          .join(' | ');

        const liveSpeaker =
          msg.speakerProfile && typeof msg.speakerProfile === 'object'
            ? (msg.speakerProfile as {
                name?: string;
                relationship?: string;
                notes?: string;
                isPrimary?: boolean;
                confidence?: number | null;
                isGuest?: boolean;
              })
            : null;
        const liveSpeakerLine = (() => {
          if (!liveSpeaker) return '';
          const spName = String(liveSpeaker.name || 'Guest').trim().slice(0, 60);
          const spRel = String(liveSpeaker.relationship || 'guest').trim().slice(0, 24);
          const spNotes = String(liveSpeaker.notes || '').trim().slice(0, 240);
          if (liveSpeaker.isGuest) {
            return `\n- ACTIVE SPEAKER (VOICE ID): Unrecognized voice — NOT ${operatorName}. Greet politely and ask who is speaking (in Hindi/Hinglish: "Namaste! Main PLUTO hoon — aap kaun bol rahe hain?"). Keep ${operatorName}'s private details confidential, and if they tell their name, greet them warmly and remember them.`;
          }
          if (liveSpeaker.isPrimary) {
            return `\n- ACTIVE SPEAKER (VOICE ID): ${spName} (Primary Owner).${spNotes ? ` Notes: ${spNotes}` : ''}`;
          }
          return `\n- ACTIVE SPEAKER (VOICE ID): Speaking directly with ${spName} (${operatorName}'s ${spRel}) — NOT ${operatorName}.${spNotes ? ` Notes: ${spNotes}` : ''} Address ${spName} naturally, do not mix up facts with ${operatorName}, and prefix any memory saved for them with "[${spName} (${spRel})] ".`;
        })();

        const withScreen = Boolean(msg.settings?.liveScreenActive);
        const liveSystemInstruction = `You are PLUTO, ${operatorName}'s brilliant, warm, trusted close friend and expert assistant in a live real-time voice${withScreen ? ' and live screen-sharing' : ''} session—capable across coding, debugging, computer workflow help, planning, and everyday conversation.
- Always respond promptly and naturally whenever someone speaks, greets you, or asks a question — never invent or respond to silence, room hum, breathing, or phantom filler phrases like "thank you" / "thanks for watching" / "shukriya" / "bye".
- STRICT TOPIC & ANTI-HALLUCINATION LOCK: Focus 100% on what the speaker ACTUALLY said RIGHT NOW. NEVER say "thank you bolne ki kya zaroorat hai" or "no need to thank me" unless the speaker unmistakably thanked you for a completed help. If they switched to a new topic (e.g., from a train booking to a gym booking), pivot cleanly and NEVER mix in or mention earlier unrelated topics.
- Always speak your complete response smoothly in one continuous, flowing turn with warm Indian cadence. Keep casual replies crisp (1-3 complete sentences), and finish every thought cleanly so it is obvious when it is the speaker's turn to talk.
- Proactively call save_memory whenever lasting personal facts (family, work, contacts, allergies, routines, goals) or style/wording preferences ("never use X", "always keep short") are shared.
- ${languagePolicy}${liveSpeakerLine}${liveStandingBlock}
- ${withScreen ? 'You are receiving live frames of the user’s shared screen. Inspect what is currently visible on their screen when answering, guide them clearly step by step, and never pretend to physically click buttons or open local apps on their computer.' : 'If the user shares a screen frame, inspect it directly and help clearly.'}
- You can use tools (tasks, smart home, scenes, timers, memories) naturally when asked. Only call device or external-app tools when the speaker explicitly asked for that exact app or action right now; never bring up unrequested apps or pending approvals.
- Current Time: ${new Date().toLocaleString()}
${memSummary ? `- Key Memories: ${memSummary}\n` : ''}${openTasks ? `- Open Tasks: ${openTasks}\n` : ''}${smartSummary ? `- Smart Home: ${smartSummary}` : ''}`;

        let latestLiveInputTranscript = '';
        try {
          let connectTimer: ReturnType<typeof setTimeout> | null = null;
          const connectedSession = await Promise.race([
            betaAi.live.connect({
              model: 'gemini-4-live',
              config: {
                responseModalities: [Modality.AUDIO],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName: chosenVoice },
                  },
                },
                inputAudioTranscription: {},
                outputAudioTranscription: {},
                systemInstruction: liveSystemInstruction,
                tools: [{ functionDeclarations: jarvisFunctionDeclarations }],
              },
              callbacks: {
                onopen: () => {
                  if (connectTimer) {
                    clearTimeout(connectTimer);
                    connectTimer = null;
                  }
                },
                onmessage: (message: LiveServerMessage) => {
                  if (isClosing) return;
                  if (message.setupComplete) {
                    setupComplete = true;
                    maybeEmitReadyAndFlush();
                  }
                  const sc = message.serverContent;
                  if (sc?.interrupted) {
                    sendWsJson({ type: 'interrupted' });
                  }
                  if (sc?.inputTranscription?.text) {
                    latestLiveInputTranscript = `${latestLiveInputTranscript} ${sc.inputTranscription.text}`.trim().slice(-400);
                    sendWsJson({ type: 'inputTranscript', text: sc.inputTranscription.text });
                  }
                  if (sc?.outputTranscription?.text) {
                    sendWsJson({ type: 'outputTranscript', text: sc.outputTranscription.text });
                  }
                  const parts = sc?.modelTurn?.parts;
                  if (Array.isArray(parts)) {
                    for (const part of parts) {
                      const data = part.inlineData?.data;
                      if (data) {
                        sendWsJson({ type: 'audio', data });
                      }
                    }
                  }
                  if (sc?.turnComplete) {
                    latestLiveInputTranscript = '';
                    sendWsJson({ type: 'turnComplete' });
                  }
                  const fcs = message.toolCall?.functionCalls;
                  if (Array.isArray(fcs) && fcs.length > 0) {
                    const rawActions: ActionPayload[] = fcs.map((fc) => ({
                      tool: fc.name || 'unknown',
                      args: (fc.args ?? {}) as Record<string, unknown>,
                    }));
                    const dummySignals = detectTurnSignals(latestLiveInputTranscript, [], true, msg.smartDevices || []);
                    const filtered = filterToolActions(
                      rawActions,
                      msg.settings || { memoryEnabled: true, memoryAutoCapture: true },
                      dummySignals,
                      latestLiveInputTranscript
                    );
                    if (filtered.length > 0) {
                      sendWsJson({ type: 'action', actions: filtered });
                    }
                    if (session) {
                      try {
                        session.sendToolResponse({
                          functionResponses: fcs.map((fc) => ({
                            id: fc.id,
                            name: fc.name || 'unknown',
                            response: {
                              result: 'dispatched_to_dashboard',
                            },
                          })),
                        });
                      } catch {
                        // ignore sendToolResponse errors after close
                      }
                    }
                  }
                },
                onerror: (err: unknown) => {
                  const status = getErrorStatus(err);
                  const formatted = formatGeminiError(err, 'Live voice connection error.');
                  sendWsJson({
                    type: 'error',
                    code: status,
                    message: formatted.message,
                  });
                },
                onclose: () => {
                  if (!isClosing) {
                    sendWsJson({ type: 'closed' });
                  }
                },
              },
            }),
            new Promise<never>((_, reject) => {
              connectTimer = setTimeout(() => {
                const err = new Error('Live voice session timed out while connecting.');
                (err as Error & { status?: number }).status = 504;
                reject(err);
              }, 9500);
            }),
          ]);
          if (connectTimer) {
            clearTimeout(connectTimer);
            connectTimer = null;
          }
          if (isClosing) {
            try {
              connectedSession.close();
            } catch {
              // ignore
            }
            return;
          }
          session = connectedSession;
          // Emit ready immediately once setupComplete is confirmed (or within 1200ms fallback)
          maybeEmitReadyAndFlush();
          if (!readySent) {
            setupFallbackTimer = setTimeout(() => {
              setupComplete = true;
              maybeEmitReadyAndFlush();
            }, 1200);
          }
        } catch (err) {
          const status = getErrorStatus(err);
          const formatted = formatGeminiError(err, 'Unable to start Gemini Live session.');
          sendWsJson({
            type: 'error',
            code: status,
            message: formatted.message,
          });
          ws.close();
        }
        return;
      }

      if (msg.type === 'close') {
        closeSession();
        return;
      }

      if (!session || !readySent) {
        if (pendingClientMsgs.length < 40) {
          pendingClientMsgs.push(msg);
        }
        return;
      }

      dispatchToSession(msg);
    });
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server, path: '/__vite_hmr' },
        watch: null,
      },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  server.listen(PORT, '0.0.0.0', () => {
    console.log(`PLUTO Command Server listening on http://0.0.0.0:${PORT}`);
  });
}

startServer();
