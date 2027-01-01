import type { TaskItem } from '../types/jarvis';

const SENSITIVE_OR_SYSTEM_PATTERN =
  /\b(rm\s+-|rmdir|del\s+|erase|format\s+[a-z]:|mkfs|dd\s+if=|sudo|su\s+|shutdown|reboot|poweroff|restart|kill|killall|pkill|chmod|chown|powershell|pwsh|terminal|bash|zsh|cmd\.exe|shell|script|eval|exec|registry|reg\s+add|reg\s+delete|drop\s+table|drop\s+database|truncate\s+table|uninstall|password|passcode|secret|api[_ ]?key|token|credential|payment|transfer|wire|bank|credit card|debit card|ssh\s+|scp\s+|docker\s+rm|systemctl|netsh|iptables)\b/i;

const SAFE_BROWSER_APP_PATTERN =
  /^(?:web\s*)?(?:browser|google\s*chrome|chrome|microsoft\s*edge|edge|firefox|mozilla\s*firefox|safari|brave|opera|arc|vivaldi|search|web|google|youtube|wikipedia|maps|google\s*maps|github|phone|dialer|call|sms|messages|messaging|whatsapp|gmail|email|mail|directions|navigation|shortcuts|apple\s*shortcuts)(?:\s+(?:app|web|desktop|browser|mobile))?$/i;

const SAFE_BROWSER_COMMAND_PATTERN =
  /\b(open\s+(?:the\s+)?(?:browser|web\s*browser|chrome|firefox|safari|edge|brave|google|youtube|wikipedia|github|maps|linkedin|reddit|stack\s*overflow|gmail|whatsapp|messages|phone|dialer|site|website|webpage|page|url|link|tab)|https?:\/\/\S+|tel:\S+|sms:\S+|mailto:\S+|shortcuts:\/\/\S+|(?:[a-z0-9-]+\.)+(?:com|org|net|io|dev|in|co|ai|edu|gov)\b|search\s+(?:for|on|the\s+web|google|youtube|wikipedia|maps|site|sites)|google\s+.+|browse\s+.+|visit\s+.+|go\s+to\s+.+|look\s*up\s+.+|find\s+(?:sites?|websites?|links?|pages?|directions?|nearest|places?)\b|(?:call|dial|ring)\s+.+|(?:sms|text|whatsapp)\s+.+|send\s+(?:an?\s+)?(?:sms|text|whatsapp|email|mail)\b.+|(?:email|mail)\s+[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}|(?:get\s+|show\s+|find\s+)?directions\s+to\s+.+|navigate\s+to\s+.+|route\s+to\s+.+|run\s+(?:the\s+)?shortcut\s+.+|open\s+shortcut\s+.+)\b/i;

function extractPhoneNumber(text: string): { display: string; sanitized: string; waDigits: string } | null {
  const match = text.match(/(\+?\d[\d\s().-]{2,18}\d)/);
  if (!match || !match[1]) return null;
  const display = match[1].trim();
  const hasPlus = display.startsWith('+');
  const digits = display.replace(/\D/g, '');
  if (digits.length < 3 || digits.length > 16) return null;
  return {
    display,
    sanitized: `${hasPlus ? '+' : ''}${digits}`,
    waDigits: digits,
  };
}

function extractMessageBody(text: string): string {
  const uriTextParam = text.match(/[?&](?:text|body)=([^&\s]+)/i);
  if (uriTextParam && uriTextParam[1]) {
    try {
      return decodeURIComponent(uriTextParam[1].replace(/\+/g, ' ')).trim().slice(0, 280);
    } catch {
      return uriTextParam[1].trim().slice(0, 280);
    }
  }
  const bodyMatch =
    text.match(/\bsaying\s+(?:that\s+)?["']?(.+?)["']?$/i) ||
    text.match(/\bwith\s+(?:the\s+)?(?:message|text|body)\s+["']?(.+?)["']?$/i) ||
    text.match(/\b(?:message|text|body)\s*:\s*["']?(.+?)["']?$/i) ||
    text.match(/(?<!:)\s*:\s*["']?([^"'\n]{2,240})["']?\s*$/) ||
    text.match(/["']([^"']{2,240})["']\s*$/);
  if (!bodyMatch || !bodyMatch[1]) return '';
  const candidate = bodyMatch[1].trim().slice(0, 280);
  if (/^(?:\/\/|to\s+\+?\d|for\s+\+?\d)/i.test(candidate)) return '';
  return candidate;
}

function extractEmailAddress(text: string): string | null {
  const match = text.match(/\b([a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,})\b/);
  return match && match[1] ? match[1].trim() : null;
}

const GUI_CONTROL_PATTERN =
  /\b(gui_click|gui_move|gui_type|gui_hotkey|gui_scroll|double[- ]?click|right[- ]?click|left[- ]?click|click\s+(?:at|on|the|button)|move\s+(?:the\s+)?(?:mouse|cursor)|press\s+(?:hotkey|shortcut|key|cmd|ctrl|alt|enter|escape)|type\s+(?:text|into|"|')|scroll\s+(?:up|down|left|right|by))\b/i;

export function isGuiControlCommand(appName: string, command: string): boolean {
  const combined = `${appName} ${command}`.trim();
  return GUI_CONTROL_PATTERN.test(combined);
}

/**
 * Verifies that the user's latest actual utterance (typed message or voice transcript)
 * explicitly requests launching or acting on the target app/device command.
 * Prevents hallucinated tool calls (especially WhatsApp/call/SMS approvals) during casual chat.
 */
export function hasExplicitDeviceActionIntent(
  userText: string,
  appName: string,
  command: string,
  summary = ''
): boolean {
  const utterance = userText.replace(/\[HEARD:\s*([^\]]*)\]/gi, '$1').trim();
  if (!utterance) return false;

  const target = `${appName} ${command} ${summary}`.toLowerCase();
  const lower = utterance.toLowerCase();

  // Explicit mention + action check for WhatsApp (most common hallucination target)
  if (/\b(?:whatsapp|whats\s*app|watsapp|wa\.me)\b/i.test(target)) {
    const mentionsWhatsApp =
      /\b(?:whatsapp|whats\s*app|watsapp|wa\.me)\b|वॉट्सऐप|व्हाट्सएप|वाट्सएप/i.test(utterance);
    if (!mentionsWhatsApp) return false;
    // Block purely conceptual questions like "how does WhatsApp encryption work?"
    const asksConceptual =
      /^(?:how\s+(?:does|do|is|to\s+(?:build|code|clone))|what\s+is|why\s+(?:does|is)|explain|teach|compare|difference\s+between)\b/i.test(
        lower
      );
    const hasActionVerb =
      /\b(?:open|launch|start|send|msg|message|text|chat|call|ping|khol|kholo|khol\s*do|bhej|bhejo|bhej\s*do|karo|kar\s*do)\b|खोल|भेज/i.test(
        utterance
      );
    return !asksConceptual || hasActionVerb;
  }

  // Phone call / dialer
  if (
    /^(?:phone|dialer|call)(?:\s+app)?$/i.test(appName.trim()) ||
    /\btel:\S+/i.test(target) ||
    /\b(?:place|make)\s+(?:a\s+)?(?:phone\s+)?call\b/i.test(target)
  ) {
    return /\b(?:call|dial|ring|phone\s+kar|call\s+kar|call\s+laga|bulao|milao)\b|कॉल|मिलाओ|फ़ोन\s*कर|फोन\s*कर/i.test(
      utterance
    );
  }

  // SMS / text message
  if (
    /^(?:sms|messages|messaging)(?:\s+app)?$/i.test(appName.trim()) ||
    /\bsms:\S+/i.test(target) ||
    /\bsend\s+(?:an?\s+)?sms\b/i.test(target)
  ) {
    return /\b(?:sms|text\s+(?:message|kar|him|her|to|\+?\d)|send\s+(?:a\s+|an\s+)?(?:sms|text|message)|message\s+bhej|msg\s+bhej|bhejo)\b|एसएमएस|मैसेज|भेज/i.test(
      utterance
    );
  }

  // Email / Gmail compose
  if (
    /^(?:email|mail|gmail)(?:\s+app)?$/i.test(appName.trim()) ||
    /\bmailto:\S+/i.test(target) ||
    /\bsend\s+(?:an?\s+)?(?:email|mail)\b/i.test(target)
  ) {
    return /\b(?:email|e-mail|gmail|mail\s+(?:kar|bhej|send|compose|open)|send\s+(?:an?\s+)?(?:email|mail)|open\s+(?:gmail|email|mail)|khol\s*(?:do)?\s*(?:gmail|mail))\b|ईमेल|मेल\s*भेज/i.test(
      utterance
    );
  }

  // Maps / directions
  if (
    /^(?:maps|google\s*maps|directions|navigation)(?:\s+app)?$/i.test(appName.trim()) ||
    /\bmaps\.google\.com\b/i.test(target)
  ) {
    return /\b(?:maps?|directions?|navigate|navigation|route|rasta|nearest|near\s+me)\b|रास्ता|मैप/i.test(
      utterance
    );
  }

  // Apple Shortcuts
  if (/\bshortcuts?:\/\//i.test(target) || /\bapple\s*shortcuts?\b/i.test(target)) {
    return /\bshortcuts?\b/i.test(utterance);
  }

  // General browser/app/desktop command requires an explicit imperative launch/action verb or URL
  const hasLaunchVerb =
    /\b(?:open|launch|start|browse|visit|go\s+to|search(?:\s+for|\s+on|\s+the\s+web)?|google|play|close|shut|kill|restart|run\s+(?:the\s+|my\s+)?(?:command|app|script|terminal|diagnostics|shortcut)|execute|khol|kholo|khol\s*do|chalao|chala\s*do|band\s*kar|search\s+kar|laga\s*do|lagao)\b|खोल|खोलो|चलाओ|बंद\s*कर/i.test(
      utterance
    );
  const hasExplicitUrl = /\bhttps?:\/\/\S+|\b[a-z0-9-]+\.(?:com|org|net|io|dev|in|co|ai)\b/i.test(
    utterance
  );
  if (!hasLaunchVerb && !hasExplicitUrl) return false;

  // Guard against learning/coding questions like "How do I run a python script?" or "What is open source?"
  if (
    /^(?:how\s+(?:do|can|to)|what\s+(?:is|are)|why\s+(?:is|does)|explain|teach\s+me|tell\s+me\s+how|write\s+(?:a|an|me)?\s*code|debug|fix\s+(?:this|my)\s+code|kaise\s+(?:run|open|karu|kare))\b/i.test(
      lower
    ) &&
    !/\bplease\s+(?:open|launch|go\s+to|search|google|call|send)\b/i.test(lower)
  ) {
    return false;
  }
  return true;
}

/**
 * Basic non-destructive browser, web-search, and mobile 1-tap communication/navigation actions
 * do not require manual approval. GUI mouse/keyboard control actions ALWAYS require approval.
 */
export function isBasicSafeCommand(appName: string, command: string): boolean {
  const app = appName.trim();
  const cmd = command.trim();
  const combined = `${app} ${cmd}`.trim();
  if (!combined) return false;
  if (SENSITIVE_OR_SYSTEM_PATTERN.test(combined) || GUI_CONTROL_PATTERN.test(combined)) {
    return false;
  }
  if (SAFE_BROWSER_APP_PATTERN.test(app)) {
    return true;
  }
  if (SAFE_BROWSER_COMMAND_PATTERN.test(cmd)) {
    return true;
  }
  return false;
}

export interface ParsedGuiTaskPayload {
  actionKind: 'gui_move' | 'gui_click' | 'gui_type' | 'gui_hotkey' | 'gui_scroll';
  gui: {
    x?: number;
    y?: number;
    button?: 'left' | 'right' | 'middle';
    doubleClick?: boolean;
    text?: string;
    keys?: string[];
    deltaX?: number;
    deltaY?: number;
  };
}

export function encodeGuiTaskPayload(payload: ParsedGuiTaskPayload): string {
  return `[PLUTO_GUI]${JSON.stringify(payload)}`;
}

export function parseGuiTaskPayload(raw?: string | null): ParsedGuiTaskPayload | null {
  if (!raw || !raw.startsWith('[PLUTO_GUI]')) return null;
  try {
    const parsed = JSON.parse(raw.slice('[PLUTO_GUI]'.length)) as Partial<ParsedGuiTaskPayload>;
    if (
      parsed &&
      typeof parsed.actionKind === 'string' &&
      ['gui_move', 'gui_click', 'gui_type', 'gui_hotkey', 'gui_scroll'].includes(
        parsed.actionKind
      ) &&
      parsed.gui &&
      typeof parsed.gui === 'object'
    ) {
      return parsed as ParsedGuiTaskPayload;
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Extracts a safe clickable https:// or mobile deep-link URI (tel:, sms:, mailto:, wa.me, maps, shortcuts:)
 * for browser/mobile actions when applicable.
 */
export function extractBrowserLaunchLink(
  appName: string,
  command: string,
  contextHint = ''
): { title: string; uri: string } | null {
  const combined = `${appName} ${command} ${contextHint}`.trim();
  if (!isBasicSafeCommand(appName, command)) return null;

  const explicitUrl = combined.match(/https?:\/\/[^\s)>"']+/i);
  if (explicitUrl) {
    try {
      const parsed = new URL(explicitUrl[0]);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        return { title: `Open ${parsed.hostname}`, uri: parsed.toString() };
      }
    } catch {
      // ignore invalid URL
    }
  }

  const explicitTel = combined.match(/\btel:([+\d-]{3,20})/i);
  if (explicitTel && explicitTel[1]) {
    return { title: `Call ${explicitTel[1]}`, uri: `tel:${explicitTel[1]}` };
  }

  const explicitSms = combined.match(/\bsms:([^\s)>"']+)/i);
  if (explicitSms && explicitSms[1]) {
    return { title: 'Send SMS', uri: `sms:${explicitSms[1]}` };
  }

  const explicitMailto = combined.match(/\bmailto:([^\s)>"']+)/i);
  if (explicitMailto && explicitMailto[1]) {
    const addr = explicitMailto[1].split('?')[0];
    return { title: `Email ${addr}`, uri: `mailto:${explicitMailto[1]}` };
  }

  const explicitShortcut = combined.match(/\bshortcuts:\/\/[^\s)>"']+/i);
  if (explicitShortcut) {
    return { title: 'Run Shortcut', uri: explicitShortcut[0] };
  }

  const querySource = `${command} ${contextHint}`.trim();

  // 1-Tap WhatsApp Link
  if (/\bwhatsapp\b|\bwa\.me\b/i.test(`${appName} ${command}`)) {
    const phone = extractPhoneNumber(querySource);
    const body = extractMessageBody(command) || extractMessageBody(querySource);
    if (phone) {
      const qs = body ? `?text=${encodeURIComponent(body)}` : '';
      return {
        title: `WhatsApp ${phone.display}`,
        uri: `https://wa.me/${phone.waDigits}${qs}`,
      };
    }
    if (body) {
      return {
        title: 'Send on WhatsApp',
        uri: `https://wa.me/?text=${encodeURIComponent(body)}`,
      };
    }
    return { title: 'Open WhatsApp', uri: 'https://wa.me/' };
  }

  // 1-Tap SMS / Text Message Link
  if (
    /^(?:sms|messages|messaging)$/i.test(appName.trim()) ||
    /\b(?:send\s+(?:an?\s+)?(?:sms|text)|sms\s+.+|text\s+\+?\d|text\s+message)\b/i.test(command)
  ) {
    const phone = extractPhoneNumber(querySource);
    const body = extractMessageBody(command) || extractMessageBody(querySource);
    if (phone) {
      const qs = body ? `?body=${encodeURIComponent(body)}` : '';
      return {
        title: `Text ${phone.display}`,
        uri: `sms:${phone.sanitized}${qs}`,
      };
    }
    if (body) {
      return {
        title: 'Compose SMS',
        uri: `sms:?body=${encodeURIComponent(body)}`,
      };
    }
    return { title: 'Open Messages', uri: 'sms:' };
  }

  // 1-Tap Phone Call / Dialer Link
  if (
    /^(?:phone|dialer|call)$/i.test(appName.trim()) ||
    /\b(?:call|dial|ring)\b/i.test(command)
  ) {
    const phone = extractPhoneNumber(querySource);
    if (phone) {
      return {
        title: `Call ${phone.display}`,
        uri: `tel:${phone.sanitized}`,
      };
    }
  }

  // 1-Tap Email Link
  if (
    /^(?:email|mail)$/i.test(appName.trim()) ||
    /\b(?:email|send\s+(?:an?\s+)?(?:email|mail))\b/i.test(command)
  ) {
    const email = extractEmailAddress(querySource);
    if (email) {
      const body = extractMessageBody(command) || extractMessageBody(querySource);
      const qs = body ? `?body=${encodeURIComponent(body)}` : '';
      return {
        title: `Email ${email}`,
        uri: `mailto:${email}${qs}`,
      };
    }
  }

  // 1-Tap Apple Shortcuts Link
  const shortcutMatch = querySource.match(
    /(?:run\s+(?:the\s+)?shortcut|open\s+shortcut|shortcut)\s+["']?([a-z0-9 _-]{2,60})["']?/i
  );
  if (shortcutMatch && shortcutMatch[1]?.trim()) {
    const name = shortcutMatch[1].trim();
    return {
      title: `Shortcut: ${name}`,
      uri: `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`,
    };
  }

  // 1-Tap Maps Directions & Nearby Search
  const mapsQueryMatch = querySource.match(
    /(?:directions?\s+to|navigate\s+to|route\s+to|how\s+to\s+(?:get|reach)\s+to|find\s+(?:the\s+)?nearest|search\s+maps\s+for)\s+(.+?)(?:\s+(?:on|in)\s+(?:google\s*)?maps|[.!?]|$)/i
  );
  if (mapsQueryMatch && mapsQueryMatch[1]?.trim()) {
    const place = mapsQueryMatch[1].trim().replace(/^["']|["']$/g, '');
    return {
      title: `Directions: ${place}`,
      uri: `https://maps.google.com/?q=${encodeURIComponent(place)}`,
    };
  }
  if (/\bnear\s+me\b/i.test(command)) {
    return {
      title: `Maps: ${command.trim()}`,
      uri: `https://maps.google.com/?q=${encodeURIComponent(command.trim())}`,
    };
  }

  const ytSearch = querySource.match(
    /(?:search(?:\s+for)?|play|find|look\s*up)\s+(.+?)\s+(?:on|in)\s+youtube/i
  );
  if (ytSearch && ytSearch[1]?.trim()) {
    const q = ytSearch[1].trim();
    return {
      title: `YouTube Search: ${q}`,
      uri: `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}`,
    };
  }

  const wikiSearch = querySource.match(
    /(?:search(?:\s+for)?|look\s*up|find)\s+(.+?)\s+(?:on|in)\s+wikipedia/i
  );
  if (wikiSearch && wikiSearch[1]?.trim()) {
    const q = wikiSearch[1].trim();
    return {
      title: `Wikipedia: ${q}`,
      uri: `https://en.wikipedia.org/wiki/Special:Search?search=${encodeURIComponent(q)}`,
    };
  }

  const webSearch =
    command.match(
      /^(?:please\s+)?(?:search(?:\s+for|\s+the\s+web\s+for|\s+on\s+google\s+for)?|google|look\s*up|browse(?:\s+for)?)\s+(.+?)(?:\s+(?:on|in)\s+(?:google|web|browser|chrome))?$/i
    ) ||
    querySource.match(
      /(?:search(?:\s+for|\s+the\s+web\s+for|\s+on\s+google\s+for)|look\s*up)\s+(.+?)(?:\s+(?:as\s+requested|on\s+google|on\s+the\s+web|in\s+browser|for\s+me)|[.!?]|$)/i
    );
  if (webSearch && webSearch[1]?.trim()) {
    const q = webSearch[1].trim().replace(/^["']|["']$/g, '');
    if (q && !/^(?:the\s+web|google|site|website|browser)$/i.test(q)) {
      return {
        title: `Search: ${q}`,
        uri: `https://www.google.com/search?q=${encodeURIComponent(q)}`,
      };
    }
  }

  const domainMatch = combined.match(
    /\b([a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|org|net|io|dev|in|co|ai|edu|gov)(?:\/[^\s]*)?)\b/i
  );
  if (domainMatch && domainMatch[1]) {
    return {
      title: `Open ${domainMatch[1]}`,
      uri: `https://${domainMatch[1]}`,
    };
  }

  const knownSites: Array<[RegExp, string, string]> = [
    [/\byoutube\b/i, 'Open YouTube', 'https://www.youtube.com'],
    [/\bwikipedia\b/i, 'Open Wikipedia', 'https://en.wikipedia.org'],
    [/\bgithub\b/i, 'Open GitHub', 'https://github.com'],
    [/\bgoogle\s*maps|\bmaps\b/i, 'Open Google Maps', 'https://maps.google.com'],
    [/\bgmail\b/i, 'Open Gmail', 'https://mail.google.com'],
    [/\bgoogle\b|\bbrowser\b|\bchrome\b/i, 'Open Google Search', 'https://www.google.com'],
  ];
  for (const [pattern, title, uri] of knownSites) {
    if (pattern.test(combined)) {
      return { title, uri };
    }
  }

  return null;
}

function getTaskTimestampMs(task: TaskItem): number {
  const c = task.createdAt as { toMillis?: () => number; seconds?: number } | number | undefined;
  if (typeof c === 'number') return c;
  if (c && typeof c.toMillis === 'function') return c.toMillis();
  if (c && typeof c.seconds === 'number') return c.seconds * 1000;
  return 0;
}

export interface VoiceApprovalMatch {
  decision: 'approve' | 'deny';
  targetTask: TaskItem;
}

/**
 * Detects explicit user intent to stop PLUTO from talking or listening immediately.
 */
export function isStopVoiceIntent(rawText: string): boolean {
  const cleaned = rawText
    .toLowerCase()
    .replace(/^(?:hey\s+|ok\s+|okay\s+|please\s+|suno\s+)*(?:pluto|jarvis)[,\s]*/i, '')
    .replace(/^(?:please\s+)/i, '')
    .replace(/\s+(?:pluto|jarvis|please|now|right\s+now|already)$/i, '')
    .replace(/[.!?,।]+$/g, '')
    .trim();

  if (!cleaned || cleaned.length > 48) return false;

  return /^(?:stop(?:\s+(?:talking|speaking|listening|it|that|this|recording|voice|call|session|karo|kardo|kar\s*do))?|shut\s*up|be\s+quiet|quiet|silence|pause(?:\s+(?:talking|speaking|listening))?|cancel(?:\s+(?:listening|recording|voice|karo|kardo))?|never\s*mind|nevermind|leave\s+it|nothing|chup(?:\s+ho\s+jao|\s+raho|\s+karo)?|ruko|ruk\s+jao|bas(?:\s+karo|\s+kardo)?|band\s+(?:karo|kardo|kar\s*do)|sunna\s+band\s+(?:karo|kardo)|bye|goodbye|good\s*bye|end\s+(?:call|voice|session)|hang\s*up)$/i.test(
    cleaned
  );
}

/**
 * Matches spoken or typed approval/denial responses against pending `awaiting_approval` tasks.
 */
export function parseVoiceApprovalIntent(params: {
  query: string;
  pendingTasks: TaskItem[];
  lastAssistantMessage?: string;
}): VoiceApprovalMatch | null {
  const awaiting = params.pendingTasks.filter((t) => t.status === 'awaiting_approval');
  if (awaiting.length === 0) return null;

  const cleaned = params.query
    .toLowerCase()
    .replace(/^(?:hey\s+|ok\s+|suno\s+)?(?:pluto|jarvis)[,\s]*/i, '')
    .replace(/[.!?,।]+$/g, '')
    .trim();

  if (!cleaned || cleaned.length > 90) return null;

  const hasNegation = /\b(don't|dont|do\s+not|not|mat|nahi|no|nope|nah|cancel|never)\b/i.test(
    cleaned
  );

  const explicitDeny =
    /\b(deny|denied|reject|rejected|decline|block|cancel(?:\s+(?:it|that|this|command|task|approval|kar\s*do|kardo|karo|kariye))?|mat\s+chalao|mat\s+karo|mana\s+hai|rehne\s+do)\b/i.test(
      cleaned
    ) ||
    /\b(?:don't|dont|do\s+not|mat|nahi|no|na)\s+(?:approve|allow|confirm|run|execute|proceed)\b/i.test(
      cleaned
    ) ||
    /^(?:no|nope|nah|nahi|na)\s+(?:cancel|stop|mat|rehne)\b/i.test(cleaned);

  const explicitApprove =
    !hasNegation &&
    (/\b(approve|approved|allow|grant|confirm|confirmed|accept|manzoor)\b/i.test(cleaned) ||
      /^(?:haan|hanji|haan\s+ji|yes|yeah|yep|ok|okay|sure|bilkul)\s+(?:approve|allow|confirm|run|execute|kar\s*do|kardo|kariye|chalao)\b/i.test(
        cleaned
      ));

  const shortApprove =
    /^(?:yes|yeah|yep|yup|ok|okay|sure|go\s+ahead|do\s+it|proceed|run\s+it|execute\s+it|haan|haan\s+ji|hanji|ji\s+haan|theek\s+hai|thik\s+hai|bilkul|kar\s*do|kardo|kariye|kar\s+dijiye|chalao|chala\s+do|haan\s+kar\s*do|yes\s+please)$/i.test(
      cleaned
    );

  const shortDeny =
    /^(?:no|nope|nah|cancel|stop|don't|dont|nahi|na|mat\s+karo|mat\s+kariye|rehne\s+do|chhod\s+do|nahi\s+chahiye)$/i.test(
      cleaned
    );

  let decision: 'approve' | 'deny' | null = null;
  if (explicitDeny) {
    decision = 'deny';
  } else if (explicitApprove) {
    decision = 'approve';
  } else if (shortApprove || shortDeny) {
    // Only interpret bare "yes"/"no"/"haan"/"nahi" as approval if an approval is fresh (<5m)
    // or the assistant just asked for approval in the previous turn.
    const latestTask = awaiting[0];
    const taskTs = getTaskTimestampMs(latestTask);
    const isRecent = taskTs > 0 && Date.now() - taskTs < 5 * 60 * 1000;
    const assistantAskedApproval = Boolean(
      params.lastAssistantMessage &&
        /\b(approv|permission|confirm|allow|deny|say\s+"?approve|manzoor|chalaun|karoon|aage\s+badh)\b/i.test(
          params.lastAssistantMessage
        )
    );
    if (isRecent || assistantAskedApproval) {
      decision = shortApprove ? 'approve' : 'deny';
    }
  }

  if (!decision) return null;

  // Pick specific task if the user named words from it, otherwise pick the latest awaiting task
  const queryWords = cleaned
    .split(/\s+/)
    .filter(
      (w) =>
        w.length >= 3 &&
        ![
          'approve',
          'approved',
          'allow',
          'confirm',
          'deny',
          'reject',
          'cancel',
          'yes',
          'haan',
          'kar',
          'karo',
          'kardo',
          'command',
          'task',
          'that',
          'this',
          'please',
        ].includes(w)
    );

  let targetTask = awaiting[0];
  if (queryWords.length > 0) {
    const best = awaiting
      .map((t) => {
        const hay = `${t.title} ${t.commandPayload || ''}`.toLowerCase();
        const hits = queryWords.filter((w) => hay.includes(w)).length;
        return { t, hits };
      })
      .sort((a, b) => b.hits - a.hits)[0];
    if (best && best.hits > 0) {
      targetTask = best.t;
    }
  }

  return { decision, targetTask };
}
