export interface WakePhraseMatch {
  matched: boolean;
  wakeOnly: boolean;
  trailingCommand: string;
  exactToken: boolean;
}

export interface WakeMatchOptions {
  isFinal?: boolean;
  confidence?: number;
}

const STRICT_WAKE_TOKEN = '(?:pluto|प्लूटो)';
const FUZZY_WAKE_TOKEN = '(?:pluto|प्लूटो|pludo|plooto|plutho)';
const WAKE_PREFIX = '(?:hey|hi|hello|ok|okay|suno|sunno|haan|han|arey|yo|हे|सुनो|ओके|हैलो)';
const WAKE_SUFFIX = '(?:sun|suno|ji|bhai|sir|please|जी|सुनो)';

const WAKE_ONLY_STRICT_REGEX = new RegExp(
  `^(?:${WAKE_PREFIX}\\s+)?${STRICT_WAKE_TOKEN}(?:\\s+${WAKE_SUFFIX})?$`
);

const WAKE_ONLY_FUZZY_REGEX = new RegExp(
  `^(?:${WAKE_PREFIX}\\s+)?${FUZZY_WAKE_TOKEN}(?:\\s+${WAKE_SUFFIX})?$`
);

const WAKE_CAPTURE_STRICT_REGEX = new RegExp(
  `(?:^|\\s)(?:${WAKE_PREFIX}\\s+)?${STRICT_WAKE_TOKEN}(?:$|[,\\s]+(.*))$`,
  'i'
);

const WAKE_CAPTURE_FUZZY_REGEX = new RegExp(
  `(?:^|\\s)(?:${WAKE_PREFIX}\\s+)?${FUZZY_WAKE_TOKEN}(?:$|[,\\s]+(.*))$`,
  'i'
);

export function normalizeWakeInput(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function isWakeOnlyUtterance(text: string): boolean {
  const cleaned = normalizeWakeInput(text);
  if (!cleaned) return false;
  return WAKE_ONLY_FUZZY_REGEX.test(cleaned);
}

export function matchWakePhrase(
  rawTranscript: string,
  options?: WakeMatchOptions
): WakePhraseMatch {
  const trimmed = rawTranscript.trim();
  if (!trimmed) {
    return { matched: false, wakeOnly: false, trailingCommand: '', exactToken: false };
  }

  const isFinal = options?.isFinal ?? true;
  const confidence = options?.confidence;

  // Reject low-confidence background noise / murmur transcripts when browser reports confidence
  if (typeof confidence === 'number' && confidence > 0 && confidence < (isFinal ? 0.58 : 0.7)) {
    return { matched: false, wakeOnly: false, trailingCommand: '', exactToken: false };
  }

  const normalized = normalizeWakeInput(trimmed);
  const strictMatch = normalized.match(WAKE_CAPTURE_STRICT_REGEX);
  const fuzzyMatch = isFinal ? normalized.match(WAKE_CAPTURE_FUZZY_REGEX) : null;
  const m = strictMatch || fuzzyMatch;
  if (!m) {
    return { matched: false, wakeOnly: false, trailingCommand: '', exactToken: false };
  }

  const exactToken = Boolean(strictMatch);
  // Extract trailing command preserving original casing when possible
  const rawStrict = trimmed.match(WAKE_CAPTURE_STRICT_REGEX);
  const rawFuzzy = isFinal ? trimmed.match(WAKE_CAPTURE_FUZZY_REGEX) : null;
  const rawCapture = rawStrict || rawFuzzy;
  const trailingCommand = (rawCapture?.[1] || m[1] || '').replace(/^[,.\s-]+/, '').trim();
  const wakeOnly =
    trailingCommand.length === 0 ||
    (exactToken ? WAKE_ONLY_STRICT_REGEX.test(normalized) : WAKE_ONLY_FUZZY_REGEX.test(normalized));

  return {
    matched: true,
    wakeOnly,
    trailingCommand: wakeOnly ? '' : trailingCommand,
    exactToken,
  };
}
