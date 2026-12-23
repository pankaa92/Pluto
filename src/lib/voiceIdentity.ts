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
  status: 'matched' | 'uncertain' | 'unknown' | 'no_speech';
  confidence: number; // 0..1
  profile: VoiceProfile | null;
  pitchHz?: number;
  fingerprint?: VoiceFingerprint;
}

export interface VoiceThresholdConfig {
  highThreshold: number;
  mediumThreshold: number;
}

export const DEFAULT_VOICE_THRESHOLDS: VoiceThresholdConfig = {
  highThreshold: 0.7,
  mediumThreshold: 0.48,
};

export function normalizeVoiceThresholds(
  high?: number,
  medium?: number
): VoiceThresholdConfig {
  const rawHigh = typeof high === 'number' && Number.isFinite(high) ? high : DEFAULT_VOICE_THRESHOLDS.highThreshold;
  const highThreshold = Math.max(0.45, Math.min(0.9, Number(rawHigh.toFixed(2))));
  const rawMed = typeof medium === 'number' && Number.isFinite(medium) ? medium : DEFAULT_VOICE_THRESHOLDS.mediumThreshold;
  const mediumThreshold = Math.max(0.25, Math.min(highThreshold - 0.05, Number(rawMed.toFixed(2))));
  return { highThreshold, mediumThreshold };
}

export function generateSpeakerId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'speaker';
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10);
  return `spk_${slug}_${rand}`;
}

export function isCleanVoiceSample(fp: VoiceFingerprint | null | undefined, minVoicedFrames = 8): boolean {
  if (!fp) return false;
  if (!Number.isFinite(fp.voicedFrames) || fp.voicedFrames < minVoicedFrames) return false;
  if (!Number.isFinite(fp.pitchHz) || fp.pitchHz < 75 || fp.pitchHz > 380) return false;
  if (Number.isFinite(fp.centroidHz) && fp.centroidHz < 200) return false;
  if (Number.isFinite(fp.zcr) && fp.zcr > 0.24) return false;
  if (!Array.isArray(fp.bands) || fp.bands.length !== 16) return false;
  const energySum = fp.bands.reduce((acc, v) => acc + v * v, 0);
  return energySum > 0.25;
}

const BAND_EDGES_HZ = [
  80, 120, 165, 220, 290, 380, 500, 650, 840, 1080, 1380, 1740, 2180, 2700, 3250, 3800, 4400,
];

const CACHE_KEY = 'pluto_voice_profiles_cache_v2';

export function saveVoiceProfilesCache(profiles: VoiceProfile[]): void {
  try {
    const serializable = profiles.map((p) => ({
      id: p.id,
      ownerId: p.ownerId,
      speakerId: p.speakerId,
      name: p.name,
      relationship: p.relationship,
      notes: p.notes,
      fingerprintJson: p.fingerprintJson,
      sampleCount: p.sampleCount,
      isPrimary: p.isPrimary,
      consentStatus: p.consentStatus ?? 'granted',
      enrolledAt: p.enrolledAt,
      lastRecognizedAt: p.lastRecognizedAt,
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
    if (!Array.isArray(parsed)) return [];
    return (parsed as VoiceProfile[]).filter(
      (p) => p && (p.isPrimary || isLikelyValidPersonName(p.name))
    );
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
  // Reject unvoiced / noisy / impulsive click frames strictly
  if (bestLag <= 0 || bestCorr < 0.52) return null;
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
  if (peakRms < 0.015) return null;
  const energyThreshold = Math.max(0.012, peakRms * 0.24);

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

    // Zero crossing rate — reject impulsive clicks, keyboard snaps & hiss bursts
    let crossings = 0;
    let peakAmp = 0;
    for (let i = 0; i < frameSize; i++) {
      const a = Math.abs(frame[i]);
      if (a > peakAmp) peakAmp = a;
      if (i > 0 && ((frame[i - 1] >= 0 && frame[i] < 0) || (frame[i - 1] < 0 && frame[i] >= 0))) {
        crossings += 1;
      }
    }
    const frameZcr = crossings / frameSize;
    const crestFactor = rms > 1e-6 ? peakAmp / rms : 99;
    if (frameZcr > 0.28 || crestFactor > 7.5) continue;

    const f0 = estimatePitchHz(frame, sampleRate);
    // Count energy & formant features only on frames with real human vocal spectrum (skip sharp unvoiced clicks)
    if (f0 !== null && f0 >= 65 && f0 <= 380) {
      pitches.push(f0);
    } else if (frameZcr > 0.16) {
      continue;
    }

    zcrAccum += frameZcr;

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

    voicedFrames += 1;
  }

  // Require real sustained human speech (>=8 voiced frames AND >=4 periodic F0 pitch frames).
  // Never fabricate a fake default pitch (160Hz) for mouse clicks, desk taps, or fan noise!
  if (voicedFrames < 8 || pitches.length < 4) return null;

  const meanZcr = zcrAccum / voicedFrames;
  if (meanZcr > 0.24) return null;

  const meanCentroid = centroidAccum / voicedFrames;
  // Reject 50/60Hz AC mains hum, desk rumble, and pure sub-bass tones (human speech centroid >= 200Hz)
  if (!Number.isFinite(meanCentroid) || meanCentroid < 200) return null;

  const meanBands = bandAccum.map((v) => v / voicedFrames);
  const normBands = l2Normalize(meanBands);

  // Robust median pitch F0
  const sorted = [...pitches].sort((a, b) => a - b);
  const pitchHz = sorted[Math.floor(sorted.length / 2)];
  if (pitchHz < 75 || pitchHz > 380) return null;
  const meanP = sorted.reduce((s, v) => s + v, 0) / sorted.length;
  const variance = sorted.reduce((s, v) => s + (v - meanP) * (v - meanP), 0) / sorted.length;
  const rawPitchStd = Math.sqrt(variance);
  // Reject wildly erratic broadband noise jumping across the entire pitch spectrum
  if (rawPitchStd > 75 && pitches.length < 8) return null;
  const pitchStd = Math.max(10, Math.min(80, rawPitchStd));

  return {
    version: 1,
    pitchHz: Number(pitchHz.toFixed(1)),
    pitchStd: Number(pitchStd.toFixed(1)),
    centroidHz: Number(meanCentroid.toFixed(1)),
    zcr: Number(meanZcr.toFixed(4)),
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
    const decodePromise = ctx.decodeAudioData(arrayBuffer.slice(0));
    const decoded = await Promise.race<AudioBuffer | null>([
      decodePromise,
      new Promise<null>((resolve) => {
        setTimeout(() => resolve(null), 2500);
      }),
    ]);
    if (!decoded) return null;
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

  // 2. Pitch F0 Gaussian similarity (sharper separation between different male/female voices)
  const pitchRatioDiff = Math.abs(Math.log2(Math.max(50, a.pitchHz) / Math.max(50, b.pitchHz)));
  const pitchSim = Math.exp(-Math.pow(pitchRatioDiff / 0.22, 2));

  // 3. Spectral centroid similarity
  const centRatioDiff = Math.abs(Math.log2(Math.max(100, a.centroidHz) / Math.max(100, b.centroidHz)));
  const centSim = Math.exp(-Math.pow(centRatioDiff / 0.36, 2));

  // Calibrate cosine similarity tightly since normalized log-spectrum bands cluster near 0.84-1.0
  const calibratedCos = Math.max(0, Math.min(1, (cosSim - 0.84) / 0.16));

  return Number((calibratedCos * 0.45 + pitchSim * 0.4 + centSim * 0.15).toFixed(3));
}

export function identifySpeakerFromVoiceprint(
  sample: VoiceFingerprint | null,
  profiles: VoiceProfile[],
  thresholds?: Partial<VoiceThresholdConfig>
): SpeakerMatchResult {
  const { highThreshold, mediumThreshold } = normalizeVoiceThresholds(
    thresholds?.highThreshold,
    thresholds?.mediumThreshold
  );

  // Only consider profiles that have NOT revoked consent and have readable embeddings
  const activeProfiles = profiles.filter((p) => p.consentStatus !== 'revoked');

  if (!sample || !isCleanVoiceSample(sample, 8)) {
    return {
      status: 'no_speech',
      confidence: 0,
      profile: null,
    };
  }

  if (activeProfiles.length === 0) {
    return {
      status: 'unknown',
      confidence: 0,
      profile: null,
      pitchHz: sample.pitchHz,
      fingerprint: sample,
    };
  }

  let bestProfile: VoiceProfile | null = null;
  let bestScore = 0;

  for (const p of activeProfiles) {
    const fp = parseFingerprint(p.fingerprintJson);
    if (!fp) continue;
    const score = compareVoiceprints(sample, fp);
    if (score > bestScore) {
      bestScore = score;
      bestProfile = p;
    }
  }

  if (bestProfile && bestScore >= highThreshold) {
    return {
      status: 'matched',
      confidence: bestScore,
      profile: bestProfile,
      pitchHz: sample.pitchHz,
      fingerprint: sample,
    };
  }
  if (bestProfile && bestScore >= mediumThreshold) {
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
  profiles: VoiceProfile[],
  thresholds?: Partial<VoiceThresholdConfig>
): Promise<SpeakerMatchResult> {
  const fp = await extractVoiceprintFromBlob(blob);
  return identifySpeakerFromVoiceprint(fp, profiles, thresholds);
}

/**
 * Checks whether an utterance is an explicit wake call/interruption addressing PLUTO.
 */
export function isWakeCallPluto(text: string): boolean {
  const clean = text.trim().toLowerCase();
  if (!clean) return false;
  return /\b(?:hey\s+|hi\s+|hello\s+|ok\s+|okay\s+|suno\s+)?(?:pluto|jarvis|plooto|प्लूटो)\b/.test(
    clean
  );
}

/**
 * Detects classic silence/noise hallucination transcripts emitted by speech/audio models
 * (e.g., "Thank you", "Thanks for watching", "Subtitles by...", "Dhanyavaad", "Bye", etc.)
 * when the mic only captured room hum, breathing, clicks, or residual speaker tail.
 * Never flags real sentences directed to PLUTO or containing extra topic words.
 */
export function isPhantomAudioTranscript(text: string): boolean {
  const clean = text
    .toLowerCase()
    .replace(/[\[\]()<>]/g, ' ')
    .replace(/[.,!?;:।"'`~…—–-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return true;

  // Unconditional YouTube/subtitle/caption hallucinations (always bogus on a live mic)
  if (
    /\b(?:thanks?\s+(?:you\s+)?for\s+(?:watching|listening|joining|viewing)|thank\s+you\s+for\s+(?:watching|listening|joining|viewing)|please\s+(?:like\s+and\s+)?subscribe|like\s+and\s+subscribe|subtitles?\s+by|captions?\s+by|transcribed\s+by|translated\s+by|amara\.org|blank\s+audio|music\s+playing)\b/.test(
      clean
    )
  ) {
    return true;
  }

  // If the user explicitly called PLUTO or spoke a multi-word real sentence, keep it
  if (/\b(?:pluto|jarvis|plooto|प्लूटो)\b/.test(clean)) return false;

  // Bare gratitude/sign-off/filler hallucinations commonly emitted on silence or speaker tails
  return /^(?:thank\s*you(?:\s+(?:so\s+much|very\s+much|all|guys|everyone|friends))?|thanks(?:\s+(?:a\s+lot|so\s+much|very\s+much|guys|everyone))?|thx|many\s+thanks|dhanyavaad|dhanyawad|shukriya|bahut\s+shukriya|you\s*'?re\s+welcome|no\s+problem|my\s+pleasure|welcome|bye(?:\s+bye)?|good\s*bye|see\s+(?:you|ya)(?:\s+soon|\s+later)?|take\s+care|good\s*night|hmm+|hm+|mm+|uh+|um+|ah+|oh+|eh+|er+|ok|okay|okey|ach+a|haan|han|ji|yes|yeah|yep|nope|no|sorry|excuse\s+me|धन्यवाद|शुक्रिया)$/.test(
    clean
  );
}

/**
 * Detects affirmative consent/identity confirmations in English & Hinglish.
 */
export function isConfirmationYes(text: string): boolean {
  const clean = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  if (/\b(?:no|nope|nahi|nahin|na|mat|don'?t|do\s+not|wrong|not\s+me|rehne\s+do|cancel)\b/.test(clean)) {
    return false;
  }
  return /\b(?:yes|yeah|yep|yup|sure|okay|ok|of\s+course|please\s+do|go\s+ahead|save\s+it|remember|absolutely|definitely|haan|han|hanji|haa|ha|ji|bilkul|zaroor|kar\s+lo|yaad\s+rakh\s+lo|rakh\s+lo|theek\s+hai|thik\s+hai|sahi|correct|right|that'?s\s+me|it'?s\s+me|main\s+hi\s+hoon|mai\s+hi\s+hoon|haan\s+ji|हां|जी)\b/.test(
    clean
  );
}

/**
 * Detects negative consent/identity confirmations in English & Hinglish.
 */
export function isConfirmationNo(text: string): boolean {
  const clean = text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return false;
  return /\b(?:no|nope|nah|nahi|nahin|na|mat|don'?t|do\s+not|never|forget\s+it|skip|not\s+now|rehne\s+do|wrong|not\s+me|koi\s+aur|someone\s+else|mat\s+karo|yaad\s+mat\s+rakho|नहीं|ना)\b/.test(
    clean
  );
}

/**
 * Finds an existing profile matching the given name (case-insensitive) to prevent duplicates.
 */
export function findProfileByName(
  profiles: VoiceProfile[],
  name: string
): VoiceProfile | undefined {
  const target = name.trim().toLowerCase();
  if (!target) return undefined;
  return profiles.find((p) => p.name.trim().toLowerCase() === target);
}

const NOT_A_NAME_WORDS = new Set([
  // Greetings & particles
  'hi', 'hello', 'hey', 'hii', 'hiii', 'namaste', 'namaskar', 'pranam', 'haan', 'han', 'ha', 'haa',
  'hanji', 'ji', 'yes', 'yeah', 'yep', 'yup', 'no', 'nahi', 'nahin', 'na', 'naa', 'nope', 'nah',
  'ok', 'okay', 'okk', 'theek', 'thik', 'accha', 'achha', 'acha', 'badhiya', 'sahi', 'bilkul', 'zaroor',
  'sorry', 'please', 'pls', 'plz', 'thanks', 'thank', 'thankyou', 'shukriya', 'dhanyawad', 'bye',
  // Assistant / generic labels
  'pluto', 'jarvis', 'plooto', 'sir', 'madam', 'maam', 'mam', 'bhai', 'bhaiya', 'didi', 'yaar', 'dost',
  'guest', 'unknown', 'someone', 'somebody', 'nobody', 'anyone', 'anybody', 'everyone', 'person', 'koi',
  'caller', 'user', 'owner', 'operator', 'friend', 'wife', 'husband', 'family', 'brother', 'sister',
  'mom', 'mother', 'dad', 'father', 'son', 'daughter', 'beta', 'beti', 'uncle', 'aunt', 'aunty',
  'cousin', 'patni', 'biwi', 'pati', 'maa', 'mummy', 'papa', 'bhabhi', 'chacha', 'mama', 'dada', 'dadi',
  'nana', 'nani', 'colleague', 'roommate', 'partner', 'spouse', 'boss', 'neighbour', 'neighbor', 'banda',
  // Question / control words
  'stop', 'ruko', 'ruk', 'wait', 'band', 'chup', 'quiet', 'silent', 'pause', 'mute', 'cancel', 'exit',
  'what', 'kya', 'kaun', 'kon', 'who', 'why', 'kyu', 'kyun', 'how', 'kaise', 'kaisa', 'kaisi',
  'where', 'kahan', 'kaha', 'kidhar', 'when', 'kab', 'which', 'konsa', 'kaunsa', 'kitna', 'kitni',
  // Pronouns & determiners (English + Hinglish)
  'i', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'he', 'him', 'his', 'she', 'her', 'hers',
  'we', 'us', 'our', 'they', 'them', 'their', 'it', 'its', 'this', 'that', 'these', 'those', 'a', 'an', 'the',
  'main', 'mein', 'mai', 'mjhe', 'mujhe', 'mujhse', 'mera', 'meri', 'mere', 'hum', 'hume', 'humein',
  'humara', 'humari', 'humare', 'hamara', 'hamari', 'hamare', 'aap', 'aapka', 'aapki', 'aapke', 'aapse',
  'tum', 'tumhara', 'tumhari', 'tumhare', 'tu', 'tera', 'teri', 'tere', 'yeh', 'ye', 'woh', 'wo',
  'iska', 'iski', 'iske', 'uska', 'uski', 'uske', 'inka', 'inki', 'inke', 'unka', 'unki', 'unke',
  'inhe', 'inhein', 'unhe', 'unhein', 'inhone', 'unhone', 'isme', 'usme', 'inme', 'unme',
  'kuch', 'sab', 'sara', 'sari', 'sare', 'apna', 'apni', 'apne', 'khud', 'dusra', 'doosra', 'aur', 'ya',
  // Hindi/Hinglish verbs, auxiliaries & common sentence words (CRITICAL: blocks "chahta", "le rahe", etc.)
  'hoon', 'hun', 'hu', 'hai', 'hain', 'he', 'ho', 'hoga', 'hogi', 'honge', 'tha', 'thi', 'the', 'thaa',
  'raha', 'rahi', 'rahe', 'rah', 'rahega', 'rahegi', 'rahenge', 'rahunga', 'rahungi',
  'chahta', 'chahti', 'chahte', 'chah', 'chahiye', 'chahie', 'chahu', 'chahe', 'chaht',
  'le', 'lo', 'lena', 'leni', 'lene', 'liya', 'liye', 'li', 'leta', 'leti', 'lete', 'lunga', 'lungi',
  'de', 'do', 'dena', 'deni', 'dene', 'diya', 'diye', 'di', 'deta', 'deti', 'dete', 'dunga', 'dungi',
  'ja', 'jao', 'jana', 'jaana', 'jani', 'jane', 'gaya', 'gayi', 'gaye', 'jata', 'jati', 'jate', 'jaunga', 'jaungi',
  'aa', 'aao', 'aana', 'aani', 'aane', 'aaya', 'aayi', 'aaye', 'aata', 'aati', 'aate', 'aunga', 'aungi',
  'kar', 'karo', 'karna', 'karni', 'karne', 'kiya', 'kiye', 'ki', 'karta', 'karti', 'karte', 'karunga', 'karungi',
  'bol', 'bolo', 'bolna', 'bolni', 'bolne', 'bola', 'boli', 'bole', 'bolta', 'bolti', 'bolte',
  'sun', 'suno', 'sunna', 'sunni', 'sunne', 'suna', 'suni', 'sune', 'sunta', 'sunti', 'sunte',
  'dekh', 'dekho', 'dekhna', 'dekhni', 'dekhne', 'dekha', 'dekhi', 'dekhe', 'dekhta', 'dekhti', 'dekhte',
  'bata', 'batao', 'batana', 'batani', 'batane', 'bataya', 'batayi', 'bataye',
  'kha', 'khao', 'khana', 'khani', 'khane', 'khaya', 'khayi', 'khaye', 'khata', 'khati', 'khate',
  'pi', 'piyo', 'pina', 'peena', 'peeni', 'peene', 'piya', 'pita', 'piti', 'pite',
  'so', 'sona', 'soni', 'sone', 'soya', 'soyi', 'soye', 'sota', 'soti', 'sote',
  'baith', 'baitho', 'baithna', 'uth', 'utho', 'uthna', 'chal', 'chalo', 'chalna', 'chalte',
  'puch', 'poocho', 'puchna', 'pooch', 'poochho', 'poochhna', 'samajh', 'samajhna', 'samjha', 'samjhi',
  'mil', 'milo', 'milna', 'mila', 'mili', 'mile', 'milte', 'soch', 'socho', 'sochna', 'socha',
  'lag', 'laga', 'lagi', 'lage', 'lagta', 'lagti', 'lagte', 'pata', 'pad', 'padta', 'padti', 'padte', 'pda',
  'hota', 'hoti', 'hote', 'hua', 'hui', 'hue', 'hona', 'hone', 'sakta', 'sakti', 'sakte', 'sak',
  'khel', 'khelna', 'khelta', 'khelti', 'khelte', 'likh', 'likhna', 'padh', 'padhna', 'bana', 'banana',
  'bhej', 'bhejo', 'bhejna', 'rakh', 'rakho', 'rakhna', 'nikal', 'nikalna', 'pahunchna', 'pahunch',
  'baat', 'kaam', 'ghar', 'office', 'dost', 'waqt', 'samay', 'dimaag', 'dil', 'naam', 'awaaz', 'awaz',
  'chai', 'paani', 'pani', 'doodh', 'roti', 'subah', 'shaam', 'raat', 'dopahar', 'aaj', 'kal', 'parso',
  'abhi', 'phir', 'fir', 'bas', 'sirf', 'bhi', 'toh', 'to', 'par', 'pe', 'se', 'ko', 'ke', 'ka', 'ne',
  'jo', 'jab', 'tab', 'jis', 'jiska', 'jiski', 'jiske', 'jisne', 'jisko', 'jinka', 'jinki', 'jinke', 'jisse',
  'jisme', 'jin', 'jitna', 'jitni', 'jitne', 'jaise', 'waise', 'vaise', 'aise', 'aisa', 'aisi', 'agar',
  'magar', 'lekin', 'kyunki', 'chunki', 'yadi', 'warna', 'varana', 'taki', 'taaki', 'kisi', 'isi', 'usi',
  'yahi', 'wahi', 'vahi', 'inhi', 'unhi', 'sabhi', 'kahin', 'kahi', 'yahin', 'wahin', 'ab', 'vo', 'yo',
  'uh', 'uhh', 'um', 'umm', 'hmm', 'hm', 'mm', 'mmm', 'ah', 'ahh', 'oh', 'ohh', 'eh', 'er', 'err', 'shh',
  'hah', 'huh', 'heh', 'meh', 'ugh', 'wow', 'whoa', 'oops', 'oye', 'oy', 'abe', 'abey', 'arre', 'arey', 're',
  'bahut', 'bohot', 'thoda', 'thodi', 'thode', 'zyada', 'jyada', 'kam', 'ek', 'do', 'teen', 'char', 'paanch',
  'minute', 'min', 'second', 'ghanta', 'saath', 'sath', 'paas', 'dur', 'andar', 'bahar', 'upar', 'neeche',
  'yahan', 'yaha', 'wahan', 'waha', 'idhar', 'udhar', 'saamne', 'peeche', 'pehle', 'baad', 'mat', 'zaroori',
  // Common English verbs, adjectives, states & assistant nouns
  'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'do', 'does', 'did',
  'will', 'would', 'shall', 'should', 'can', 'could', 'may', 'might', 'must', 'got', 'get', 'getting',
  'good', 'bad', 'fine', 'great', 'nice', 'cool', 'okay', 'well', 'better', 'best', 'worst', 'busy',
  'ready', 'free', 'late', 'early', 'here', 'there', 'back', 'home', 'away', 'gone', 'done', 'new', 'old',
  'happy', 'sad', 'tired', 'sleepy', 'hungry', 'thirsty', 'bored', 'angry', 'upset', 'stressed', 'confused',
  'excited', 'worried', 'scared', 'nervous', 'sick', 'ill', 'hot', 'cold', 'warm', 'big', 'small', 'little',
  'not', 'only', 'just', 'very', 'really', 'quite', 'pretty', 'also', 'still', 'already', 'always', 'never',
  'soon', 'later', 'today', 'tomorrow', 'yesterday', 'now', 'then', 'actually', 'maybe', 'probably', 'almost',
  'speaking', 'talking', 'calling', 'asking', 'telling', 'saying', 'listening', 'hearing', 'looking', 'seeing',
  'watching', 'waiting', 'sitting', 'standing', 'walking', 'running', 'driving', 'travelling', 'traveling',
  'going', 'coming', 'leaving', 'staying', 'working', 'studying', 'playing', 'eating', 'drinking', 'cooking',
  'sleeping', 'waking', 'reading', 'writing', 'thinking', 'feeling', 'trying', 'testing', 'test', 'checking',
  'booking', 'buying', 'ordering', 'selling', 'paying', 'taking', 'giving', 'making', 'doing', 'using',
  'opening', 'closing', 'starting', 'stopping', 'sending', 'getting', 'wanting', 'needing', 'liking', 'loving',
  'want', 'need', 'like', 'love', 'hate', 'know', 'think', 'feel', 'believe', 'remember', 'forget', 'understand',
  'book', 'train', 'gym', 'flight', 'hotel', 'ticket', 'cab', 'taxi', 'movie', 'song', 'music', 'video',
  'order', 'food', 'coffee', 'tea', 'lunch', 'dinner', 'breakfast', 'water', 'milk', 'help', 'time', 'date',
  'weather', 'news', 'alarm', 'timer', 'reminder', 'task', 'note', 'email', 'message', 'msg', 'phone', 'call',
  'open', 'close', 'play', 'resume', 'turn', 'switch', 'light', 'fan', 'tv', 'room', 'door', 'show', 'tell',
  'find', 'search', 'check', 'send', 'set', 'make', 'give', 'take', 'come', 'go', 'see', 'hear', 'say',
  'in', 'on', 'at', 'for', 'with', 'from', 'of', 'by', 'as', 'about', 'into', 'over', 'after', 'before',
  'and', 'or', 'but', 'if', 'so', 'because', 'when', 'while', 'where', 'that', 'this', 'one', 'two', 'three',
  'bro', 'dude', 'buddy', 'mate', 'boss', 'behen', 'assistant', 'null', 'none', 'bura',
]);

const HINDI_VERB_SUFFIX_PATTERN =
  /(?:ta|ti|te|na|ne|ni|unga|ungi|enge|ega|egi|kar|ing)$/i;

// Known real Indian/international name exceptions whose endings look like -ta/-na/-te (e.g., Nikita, Sunita, Kavita, Geeta, Tina, Reena, Meena, Veena, Elena, Anna, Maya)
const SAFE_NAME_EXCEPTIONS = new Set([
  'nikita', 'sunita', 'kavita', 'geeta', 'gita', 'rita', 'sita', 'seeta', 'babita', 'anita', 'sarita',
  'mamta', 'sweta', 'shweta', 'sangita', 'sangeeta', 'arpita', 'namrata', 'ankita', 'ishita', 'amrita',
  'tina', 'teena', 'reena', 'rina', 'meena', 'mina', 'veena', 'vina', 'neena', 'nina', 'heena', 'hina',
  'seema', 'sima', 'sapna', 'kalpana', 'archana', 'bhavna', 'bhavana', 'rachana', 'wandana', 'vandana',
  'prerna', 'kangana', 'sana', 'zoya', 'maya', 'elena', 'anna', 'diana', 'hanna', 'hana', 'nina', 'mona',
  'sona', 'luna', 'krishna', 'aruna', 'karuna', 'yamuna', 'ratna', 'chetna', 'meghna', 'sugandha',
  'roshni', 'ashwini', 'nandini', 'ragini', 'kamini', 'shalini', 'padmini', 'damini', 'mini', 'rani',
  'vani', 'bani', 'kalyani', 'shivani', 'himani', 'avani', 'dhvani', 'devyani', 'saloni', 'soni', 'moni',
  'bharat', 'amit', 'sumit', 'rohit', 'mohit', 'ankit', 'punit', 'vineet', 'lalit', 'harit', 'smit',
  'divakar', 'prabhakar', 'bhaskar', 'sudhakar', 'omkar', 'shankar', 'sagar', 'rahul', 'karan', 'karthik',
  'aarti', 'arti', 'kirti', 'kriti', 'preeti', 'priti', 'smriti', 'aditi', 'dipti', 'deepti',
  'bharti', 'bharati', 'jyoti', 'swati', 'shruti', 'stuti', 'niti', 'neeti', 'parvati', 'shanti',
  'shakti', 'bhakti', 'srishti', 'shristi', 'awanti', 'jayanti', 'malati', 'malti', 'revati',
]);

// Genuine 2-letter human names allowed; blocks random 2-letter syllables/pronouns like "Jo", "Vo", "Ab", "Uh"
const SAFE_SHORT_NAMES = new Set(['om', 'al', 'ed', 'ty', 'li', 'lu', 'yu', 'wu', 'cy', 'aj', 'rj']);

function isValidSingleNameToken(word: string): boolean {
  const lower = word.toLowerCase();
  if (lower.length < 2 || lower.length > 20) return false;
  if (!/^[\p{L}\p{M}]+$/u.test(word)) return false;
  if (NOT_A_NAME_WORDS.has(lower)) return false;
  if (lower.length === 2 && !SAFE_SHORT_NAMES.has(lower)) return false;
  if (SAFE_NAME_EXCEPTIONS.has(lower)) return true;
  // Reject words ending in common Hindi/English verb inflections (e.g., chahta, jaana, karni, going, eating)
  if (lower.length >= 4 && HINDI_VERB_SUFFIX_PATTERN.test(lower)) return false;
  return true;
}

export function isLikelyValidPersonName(rawName: string | undefined | null): boolean {
  if (!rawName || typeof rawName !== 'string') return false;
  const cleaned = rawName
    .replace(/\b(?:ji|sahab|saab|here|speaking|talking|bol\s+raha|bol\s+rahi|bol\s+rahe|hoon|hun|hai|he)\b/gi, '')
    .replace(/[^\p{L}\p{M}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 32) return false;
  const words = cleaned.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 2) return false;
  return words.every((w) => isValidSingleNameToken(w));
}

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
    .replace(/[^\p{L}\p{M}\s'-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned || cleaned.length < 2 || cleaned.length > 32) return null;
  const words = cleaned.split(' ').filter(Boolean);
  if (words.length === 0 || words.length > 2) return null;
  if (!words.every((w) => isValidSingleNameToken(w))) return null;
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

  // Explicit English/Hindi/Hinglish self-introduction patterns ONLY.
  // NOTE: Never match greedy "main <X> hoon" — that falsely catches "main jaana chahta hoon" -> "Chahta"!
  const patterns: RegExp[] = [
    /\b(?:my\s+name\s+is|mera\s+naam|mere\s+naam|naam\s+hai|naam)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,28}?)(?:\s+(?:hai|he|hoon|hun|and|speaking|bol|kya|how|what|can|please|mujhe|aaj)\b|[.,!?]|$)/i,
    /\b(?:main|mein|me)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,26}?)\s+(?:bol\s+rah[aei](?:\s+hoon|\s+hun)?|baat\s+kar\s+rah[aei](?:\s+hoon|\s+hun)?)\b/i,
    /\b([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,24}?)\s+(?:bol\s+rah[aei]|baat\s+kar\s+rah[aei])(?:\s+hoon|\s+hun)?\b/i,
    /\b(?:this\s+is|it'?s|i\s+am|i'?m|call\s+me)\s+(?:(?:his|her|their|my|[a-zA-Z]+(?:'s)?)\s+(?:wife|husband|friend|brother|sister|mom|dad|partner|colleague)\s+)?([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,26}?)(?:\s+(?:here|speaking|talking|and|from|his|her|wife|husband|friend|what|how|can|please|kya|aaj|mujhe)\b|[.,!?]|$)/i,
  ];

  for (const re of patterns) {
    const m = raw.match(re);
    if (m?.[1]) {
      // Extra guard: for "i am / i'm <word>", reject trailing verb/preposition clauses like "I'm going to ..."
      const matchEnd = (m.index ?? 0) + m[0].length;
      const tail = raw.slice(matchEnd).trim().toLowerCase();
      if (/^(?:to|in|on|at|for|with|from|going|trying|not|so|very|just|really|a|an|the|back|still|already)\b/.test(tail)) {
        continue;
      }
      const name = cleanSpeakerNameCandidate(m[1]);
      if (name) return { name, relationship };
    }
  }

  // If PLUTO specifically just asked for a name, accept a clean 1-2 word bare name reply (e.g. "Priya" or "Amit Sharma")
  if (expectingName && raw.length <= 32 && !/[?？]/.test(raw)) {
    const stripped = raw
      .replace(/^(?:ji|hello|hi|hey|namaste|haan|han|yes|yeah|my\s+wife|my\s+husband|my\s+friend|meri\s+wife|mera\s+dost|main|mein|i\s*am|i'?m|it'?s|its|this\s*is|his\s+name\s+is|her\s+name\s+is|their\s+name\s+is|unka\s+naam|uska\s+naam|naam)\s+/i, '')
      .replace(/\s+(?:here|speaking|hoon|hun|hai|he|ji|bol\s+raha.*|bol\s+rahi.*|from\s+.*|his\s+wife|her\s+husband|wife|husband|friend|brother|sister)$/i, '')
      .trim();
    const name = cleanSpeakerNameCandidate(stripped);
    if (name) return { name, relationship };
  }

  return null;
}

/**
 * Extracts another person's name when the primary user replies to
 * "Is anyone else with you who wants to talk to me?" (e.g. "Yes, my wife Priya", "Haan Rahul", "His name is Amit").
 */
export function extractNamedGuestFromReply(
  text: string,
  allowBareName = false
): { name: string; relationship?: VoiceRelationship } | null {
  const raw = text.trim();
  if (!raw || raw.length < 2) return null;
  const relationship = inferRelationshipFromIntro(raw);

  // Explicit intro of someone else
  const patterns: RegExp[] = [
    /\b(?:his|her|their|unka|unki|uska|uski)\s+(?:name\s+is|naam)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,28}?)(?:\s+(?:hai|he|and|wants|want)\b|[.,!?]|$)/i,
    /\b(?:yes|yeah|yep|sure|haan|han|hanji|ji)[,.\s]+(?:(?:this\s+is|it'?s|its|my\s+(?:wife|husband|friend|brother|sister|mom|dad|son|daughter|cousin|colleague|partner)|meri\s+(?:wife|patni|biwi|behen|maa|mummy|dost)|mera\s+(?:dost|bhai|beta|papa|pati))\s+)?([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,28}?)(?:\s+(?:hai|he|is\s+here|wants|want|speaking|here|ji)\b|[.,!?]|$)/i,
    /\b(?:my|meri|mera)\s+(?:wife|husband|friend|brother|sister|mom|dad|son|daughter|cousin|colleague|partner|patni|biwi|pati|behen|bhai|dost|beta|beti)\s+([a-zA-Z\u0900-\u097F][a-zA-Z\u0900-\u097F\s'-]{1,28}?)(?:\s+(?:hai|he|is\s+here|wants|want|speaking|here|ji)\b|[.,!?]|$)/i,
  ];
  for (const re of patterns) {
    const m = raw.match(re);
    if (m?.[1]) {
      const name = cleanSpeakerNameCandidate(m[1]);
      if (name) return { name, relationship };
    }
  }
  return extractIntroducedSpeaker(raw, allowBareName);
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
