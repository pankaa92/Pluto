import type { VoiceProfile, VoiceRelationship } from '../types/jarvis';

export interface VoiceFingerprint {
  version: 1;
  pitchHz: number;
  pitchStd: number;
  centroidHz: number;
  zcr: number;
  bands: number[]; // 16 L2-normalized log-energy formant bands (80Hz - 4400Hz)
  voicedFrames: number;
}

export interface SpeakerMatchResult {
  status: 'matched' | 'uncertain' | 'unknown';
  confidence: number; // 0..1
  profile: VoiceProfile | null;
  pitchHz?: number;
  fingerprint?: VoiceFingerprint;
}

const BAND_EDGES_HZ = [
  80, 120, 165, 220, 290, 380, 500, 650, 840, 1080, 1380, 1740, 2180, 2700, 3250, 3800, 4400,
];

const CACHE_KEY = 'pluto_voice_profiles_cache_v1';

export function saveVoiceProfilesCache(profiles: VoiceProfile[]): void {
  try {
    const serializable = profiles.map((p) => ({
      id: p.id,
      ownerId: p.ownerId,
      name: p.name,
      relationship: p.relationship,
      notes: p.notes,
      fingerprintJson: p.fingerprintJson,
      sampleCount: p.sampleCount,
      isPrimary: p.isPrimary,
    }));
    localStorage.setItem(CACHE_KEY, JSON.stringify(serializable));
  } catch {
    // Ignore storage quota errors
  }
}

export function loadVoiceProfilesCache(): VoiceProfile[] {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? (parsed as VoiceProfile[]) : [];
  } catch {
    return [];
  }
}

export function parseFingerprint(jsonStr: string): VoiceFingerprint | null {
  try {
    const parsed = JSON.parse(jsonStr) as Partial<VoiceFingerprint>;
    if (
      parsed &&
      typeof parsed.pitchHz === 'number' &&
      Array.isArray(parsed.bands) &&
      parsed.bands.length === 16
    ) {
      return {
        version: 1,
        pitchHz: parsed.pitchHz,
        pitchStd: typeof parsed.pitchStd === 'number' ? parsed.pitchStd : 22,
        centroidHz: typeof parsed.centroidHz === 'number' ? parsed.centroidHz : 1200,
        zcr: typeof parsed.zcr === 'number' ? parsed.zcr : 0.08,
        bands: parsed.bands.map((v) => (Number.isFinite(v) ? Number(v) : 0)),
        voicedFrames: typeof parsed.voicedFrames === 'number' ? parsed.voicedFrames : 1,
      };
    }
    return null;
  } catch {
    return null;
  }
}

function l2Normalize(vec: number[]): number[] {
  let sumSq = 0;
  for (let i = 0; i < vec.length; i++) sumSq += vec[i] * vec[i];
  const norm = Math.sqrt(sumSq);
  if (norm <= 1e-8) return vec.map(() => 0);
  return vec.map((v) => Number((v / norm).toFixed(5)));
}

/**
 * Lightweight Cooley-Tukey radix-2 FFT magnitude spectrum (real signal).
 */
function fftMagnitude(frame: Float32Array): Float32Array {
  const n = frame.length;
  const re = new Float32Array(n);
  const im = new Float32Array(n);
  // Hann window
  for (let i = 0; i < n; i++) {
    const w = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (n - 1)));
    re[i] = frame[i] * w;
  }

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const tr = re[i];
      re[i] = re[j];
      re[j] = tr;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wStepR = Math.cos(angle);
    const wStepI = Math.sin(angle);
    for (let i = 0; i < n; i += len) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k++) {
        const uR = re[i + k];
        const uI = im[i + k];
        const vR = re[i + k + half] * wr - im[i + k + half] * wi;
        const vI = re[i + k + half] * wi + im[i + k + half] * wr;
        re[i + k] = uR + vR;
        im[i + k] = uI + vI;
        re[i + k + half] = uR - vR;
        im[i + k + half] = uI - vI;
        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }

  const out = new Float32Array(n >> 1);
  for (let i = 0; i < out.length; i++) {
    out[i] = Math.sqrt(re[i] * re[i] + im[i] * im[i]);
  }
  return out;
}

/**
 * Autocorrelation F0 pitch detector (65Hz - 400Hz).
 */
function estimatePitchHz(frame: Float32Array, sampleRate: number): number | null {
  const minLag = Math.max(2, Math.floor(sampleRate / 400));
  const maxLag = Math.min(frame.length - 2, Math.floor(sampleRate / 65));
  if (maxLag <= minLag) return null;

  let energy = 0;
  for (let i = 0; i < frame.length; i++) energy += frame[i] * frame[i];
  if (energy < 1e-4) return null;

  let bestLag = -1;
  let bestCorr = 0;
  for (let lag = minLag; lag <= maxLag; lag++) {
    let sum = 0;
    let e1 = 0;
    let e2 = 0;
    for (let i = 0; i < frame.length - lag; i++) {
      const a = frame[i];
      const b = frame[i + lag];
      sum += a * b;
      e1 += a * a;
      e2 += b * b;
    }
    const denom = Math.sqrt(e1 * e2);
    if (denom <= 1e-8) continue;
    const normCorr = sum / denom;
    if (normCorr > bestCorr) {
      bestCorr = normCorr;
      bestLag = lag;
    }
  }
  // Reject unvoiced / noisy frames
  if (bestLag <= 0 || bestCorr < 0.42) return null;
  return sampleRate / bestLag;
}

export function extractVoiceprintFromSamples(
  samples: Float32Array,
  sampleRate: number
): VoiceFingerprint | null {
  const frameSize = 1024;
  const hop = 512;
  if (!samples || samples.length < frameSize * 2) return null;

  // Compute global RMS to reject silence
  let peakRms = 0;
  const rmsList: number[] = [];
  for (let start = 0; start + frameSize <= samples.length; start += hop) {
    let sumSq = 0;
    for (let i = 0; i < frameSize; i++) {
      const v = samples[start + i];
      sumSq += v * v;
    }
    const rms = Math.sqrt(sumSq / frameSize);
    rmsList.push(rms);
    if (rms > peakRms) peakRms = rms;
  }
  if (peakRms < 0.008) return null;
  const energyThreshold = Math.max(0.008, peakRms * 0.22);

  const bandAccum = new Array<number>(16).fill(0);
  const pitches: number[] = [];
  let centroidAccum = 0;
  let zcrAccum = 0;
  let voicedFrames = 0;

  let frameIdx = 0;
  for (let start = 0; start + frameSize <= samples.length; start += hop) {
    const rms = rmsList[frameIdx++];
    if (rms < energyThreshold) continue;

    const frame = samples.subarray(start, start + frameSize);

    // Zero crossing rate
    let crossings = 0;
    for (let i = 1; i < frameSize; i++) {
      if ((frame[i - 1] >= 0 && frame[i] < 0) || (frame[i - 1] < 0 && frame[i] >= 0)) {
        crossings += 1;
      }
    }
    zcrAccum += crossings / frameSize;

    // Spectrum + 16 formant log-energy bands
    const mag = fftMagnitude(frame);
    const binHz = sampleRate / frameSize;
    let magSum = 0;
    let weightedSum = 0;
    for (let i = 1; i < mag.length; i++) {
      const f = i * binHz;
      if (f > 4800) break;
      magSum += mag[i];
      weightedSum += f * mag[i];
    }
    if (magSum > 1e-6) {
      centroidAccum += weightedSum / magSum;
    }

    for (let b = 0; b < 16; b++) {
      const lowBin = Math.max(1, Math.floor(BAND_EDGES_HZ[b] / binHz));
      const highBin = Math.min(mag.length - 1, Math.ceil(BAND_EDGES_HZ[b + 1] / binHz));
      let e = 0;
      let cnt = 0;
      for (let i = lowBin; i <= highBin; i++) {
        e += mag[i] * mag[i];
        cnt += 1;
      }
      const meanE = cnt > 0 ? e / cnt : 0;
      bandAccum[b] += Math.log1p(meanE * 40);
    }

    const f0 = estimatePitchHz(frame, sampleRate);
    if (f0 !== null && f0 >= 65 && f0 <= 400) {
      pitches.push(f0);
    }

    voicedFrames += 1;
  }

  if (voicedFrames < 4) return null;

  const meanBands = bandAccum.map((v) => v / voicedFrames);
  const normBands = l2Normalize(meanBands);

  // Robust median pitch F0
  let pitchHz = 160;
  let pitchStd = 24;
  if (pitches.length >= 2) {
    const sorted = [...pitches].sort((a, b) => a - b);
    pitchHz = sorted[Math.floor(sorted.length / 2)];
    const meanP = sorted.reduce((s, v) => s + v, 0) / sorted.length;
    const variance = sorted.reduce((s, v) => s + (v - meanP) * (v - meanP), 0) / sorted.length;
    pitchStd = Math.max(10, Math.min(80, Math.sqrt(variance)));
  }

  return {
    version: 1,
    pitchHz: Number(pitchHz.toFixed(1)),
    pitchStd: Number(pitchStd.toFixed(1)),
    centroidHz: Number((centroidAccum / voicedFrames).toFixed(1)),
    zcr: Number((zcrAccum / voicedFrames).toFixed(4)),
    bands: normBands,
    voicedFrames,
  };
}

export async function extractVoiceprintFromBlob(blob: Blob): Promise<VoiceFingerprint | null> {
  if (!blob || blob.size < 1800) return null;
  let ctx: AudioContext | null = null;
  try {
    const arrayBuffer = await blob.arrayBuffer();
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    ctx = new AudioCtx();
    const decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    const channelData = decoded.getChannelData(0);
    return extractVoiceprintFromSamples(channelData, decoded.sampleRate);
  } catch {
    return null;
  } finally {
    if (ctx) {
      ctx.close().catch(() => {});
    }
  }
}

export function mergeVoiceprints(
  existing: VoiceFingerprint,
  existingWeight: number,
  incoming: VoiceFingerprint
): VoiceFingerprint {
  const w1 = Math.max(1, existingWeight);
  const wTotal = w1 + 1;
  const mergedBands = existing.bands.map(
    (v, idx) => (v * w1 + (incoming.bands[idx] ?? 0)) / wTotal
  );
  return {
    version: 1,
    pitchHz: Number(((existing.pitchHz * w1 + incoming.pitchHz) / wTotal).toFixed(1)),
    pitchStd: Number(((existing.pitchStd * w1 + incoming.pitchStd) / wTotal).toFixed(1)),
    centroidHz: Number(((existing.centroidHz * w1 + incoming.centroidHz) / wTotal).toFixed(1)),
    zcr: Number(((existing.zcr * w1 + incoming.zcr) / wTotal).toFixed(4)),
    bands: l2Normalize(mergedBands),
    voicedFrames: existing.voicedFrames + incoming.voicedFrames,
  };
}

export function compareVoiceprints(a: VoiceFingerprint, b: VoiceFingerprint): number {
  // 1. Cosine similarity on 16-band formant envelope (0..1)
  let dot = 0;
  let nA = 0;
  let nB = 0;
  for (let i = 0; i < 16; i++) {
    const va = a.bands[i] ?? 0;
    const vb = b.bands[i] ?? 0;
    dot += va * vb;
    nA += va * va;
    nB += vb * vb;
  }
  const cosSim = nA > 0 && nB > 0 ? Math.max(0, Math.min(1, dot / Math.sqrt(nA * nB))) : 0;

  // 2. Pitch F0 Gaussian similarity (strong separation between male / female / child voices)
  const pitchRatioDiff = Math.abs(Math.log2(Math.max(50, a.pitchHz) / Math.max(50, b.pitchHz)));
  const pitchSim = Math.exp(-Math.pow(pitchRatioDiff / 0.34, 2));

  // 3. Spectral centroid similarity
  const centRatioDiff = Math.abs(Math.log2(Math.max(100, a.centroidHz) / Math.max(100, b.centroidHz)));
  const centSim = Math.exp(-Math.pow(centRatioDiff / 0.55, 2));

  // Stretch cosine similarity slightly since normalized log-spectrum bands cluster near 0.78-0.99
  const calibratedCos = Math.max(0, Math.min(1, (cosSim - 0.72) / 0.28));

  return Number((calibratedCos * 0.5 + pitchSim * 0.35 + centSim * 0.15).toFixed(3));
}

export function identifySpeakerFromVoiceprint(
  sample: VoiceFingerprint | null,
  profiles: VoiceProfile[]
): SpeakerMatchResult {
  if (!sample || profiles.length === 0) {
    return {
      status: 'unknown',
      confidence: 0,
      profile: null,
      pitchHz: sample?.pitchHz,
      fingerprint: sample ?? undefined,
    };
  }

  let bestProfile: VoiceProfile | null = null;
  let bestScore = 0;

  for (const p of profiles) {
    const fp = parseFingerprint(p.fingerprintJson);
    if (!fp) continue;
    const score = compareVoiceprints(sample, fp);
    if (score > bestScore) {
      bestScore = score;
      bestProfile = p;
    }
  }

  if (bestProfile && bestScore >= 0.6) {
    return {
      status: 'matched',
      confidence: bestScore,
      profile: bestProfile,
      pitchHz: sample.pitchHz,
      fingerprint: sample,
    };
  }
  if (bestProfile && bestScore >= 0.45) {
    return {
      status: 'uncertain',
      confidence: bestScore,
      profile: bestProfile,
      pitchHz: sample.pitchHz,
      fingerprint: sample,
    };
  }
  return {
    status: 'unknown',
    confidence: bestScore,
    profile: null,
    pitchHz: sample.pitchHz,
    fingerprint: sample,
  };
}

export async function identifySpeakerFromBlob(
  blob: Blob,
  profiles: VoiceProfile[]
): Promise<SpeakerMatchResult> {
  const fp = await extractVoiceprintFromBlob(blob);
  return identifySpeakerFromVoiceprint(fp, profiles);
}

const NOT_A_NAME_WORDS = new Set([
  'hi', 'hello', 'hey', 'namaste', 'namaskar', 'haan', 'han', 'ha', 'hanji', 'ji', 'yes', 'yeah',
  'yep', 'no', 'nahi', 'nahin', 'na', 'nope', 'stop', 'ruko', 'wait', 'band', 'chup', 'quiet',
  'what', 'kya', 'kaun', 'who', 'why', 'kyu', 'kyun', 'how', 'kaise', 'where', 'kahan', 'when',
  'kab', 'ok', 'okay', 'theek', 'thik', 'accha', 'achha', 'good', 'fine', 'busy', 'ready', 'here',
  'there', 'sorry', 'please', 'thanks', 'thank', 'bye', 'pluto', 'jarvis', 'sir', 'madam', 'bhai',
  'yaar', 'dost', 'guest', 'unknown', 'me', 'main', 'mein', 'i', 'am', 'hoon', 'hun', 'bol', 'raha',
  'rahi', 'speaking', 'talking', 'calling', 'not', 'someone', 'nobody', 'koi', 'hum', 'we', 'testing',
  'test', 'hello', 'sun', 'suno', 'batao', 'bata', 'help', 'time', 'weather', 'news', 'song', 'music',
]);

function inferRelationshipFromIntro(text: string): VoiceRelationship | undefined {
  const lower = text.toLowerCase();
  if (/\b(wife|patni|biwi|better half|spouse)\b/.test(lower)) return 'wife';
  if (/\b(husband|pati|spouse)\b/.test(lower)) return 'husband';
  if (/\b(mom|mother|maa|mummy|ama|dad|father|papa|bhai|brother|behen|sister|son|beta|daughter|beti|bhabhi|chacha|mama|uncle|aunt|cousin|family|parivaar)\b/.test(lower)) {
    return 'family';
  }
  if (/\b(friend|dost|buddy|mate|colleague|roommate)\b/.test(lower)) return 'friend';
  return undefined;
}

function cleanSpeakerNameCandidate(rawName: string): string | null {
  const cleaned = rawName
    .replace(/\b(?:ji|sahab|saab|here|speaking|talking|bol\s+raha|bol\s+rahi|bol\s+rahe|hoon|hun|hai|he)\b/gi, '')
    .replace(/[^\p{L}\p{M}\s.'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 36) return null;
  const words = cleaned.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 3) return null;
  if (words.every((w) => NOT_A_NAME_WORDS.has(w.toLowerCase()))) return null;
  // Filter phrases that start with common non-name filler/question words
  if (NOT_A_NAME_WORDS.has(words[0].toLowerCase())) return null;
  return words
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join(' ');
}

export function extractIntroducedSpeaker(
  text: string,
  expectingName: boolean
): { name: string; relationship?: VoiceRelationship } | null {
  const raw = text.trim();
  if (!raw || raw.length < 2) return null;
  const relationship = inferRelationshipFromIntro(raw);

  // Explicit English/Hindi/Hinglish self-introduction patterns (even when followed by a question)
  const patterns: RegExp[] = [
    /\b(?:my\s+name\s+is|mera\s+naam|mere\s+naam|naam)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,36}?)(?:\s+(?:hai|he|hoon|hun|and|speaking|bol|kya|how|what|can|please|mujhe|aaj)\b|[.,!?]|$)/i,
    /\b(?:main|mein|me)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,32}?)\s+(?:bol\s+rah[aei](?:\s+hoon|\s+hun)?|baat\s+kar\s+rah[aei](?:\s+hoon|\s+hun)?|hoon|hun)\b/i,
    /\b([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,30}?)\s+(?:bol\s+rah[aei]|baat\s+kar\s+rah[aei])(?:\s+hoon|\s+hun)?\b/i,
    /\b(?:this\s+is|it'?s|i\s+am|i'?m|call\s+me)\s+(?:(?:his|her|their|[a-zA-Z]+(?:'s)?)\s+(?:wife|husband|friend|brother|sister|mom|dad|partner|colleague)\s+)?([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,32}?)(?:\s+(?:here|speaking|talking|and|from|his|her|wife|husband|friend|what|how|can|please|kya|aaj|mujhe)\b|[.,!?]|$)/i,
  ];

  for (const re of patterns) {
    const m = raw.match(re);
    if (m?.[1]) {
      const name = cleanSpeakerNameCandidate(m[1]);
      if (name) return { name, relationship };
    }
  }

  // If PLUTO specifically just asked "Kaun bol raha hai?", accept a short bare name reply (e.g. "Priya" or "Amit Sharma")
  if (expectingName && raw.length <= 42 && !/[?？]/.test(raw)) {
    const stripped = raw
      .replace(/^(?:ji|hello|hi|hey|namaste|main|mein|i\s*am|i'?m|it'?s|its|this\s*is)\s+/i, '')
      .replace(/\s+(?:here|speaking|hoon|hun|hai|ji|bol\s+raha.*|bol\s+rahi.*|from\s+.*|his\s+wife|her\s+husband|wife|husband|friend|brother|sister)$/i, '')
      .trim();
    const name = cleanSpeakerNameCandidate(stripped);
    if (name) return { name, relationship };
  }

  return null;
}

export function formatRelationshipLabel(rel: VoiceRelationship): string {
  switch (rel) {
    case 'self':
      return 'Owner';
    case 'wife':
      return 'Wife';
    case 'husband':
      return 'Husband';
    case 'family':
      return 'Family';
    case 'friend':
      return 'Friend';
    default:
      return 'Guest';
  }
}
