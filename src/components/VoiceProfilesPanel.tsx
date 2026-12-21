import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Lock,
  Mic,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  UserCheck,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import type {
  ActiveSpeakerInfo,
  VoiceConsentStatus,
  VoiceProfile,
  VoiceRelationship,
} from '../types/jarvis';
import {
  DEFAULT_VOICE_THRESHOLDS,
  extractVoiceprintFromBlob,
  findProfileByName,
  formatRelationshipLabel,
  isCleanVoiceSample,
  mergeVoiceprints,
  normalizeVoiceThresholds,
  parseFingerprint,
} from '../lib/voiceIdentity';

interface VoiceProfilesPanelProps {
  profiles: VoiceProfile[];
  activeSpeaker: ActiveSpeakerInfo | null;
  highThreshold?: number;
  mediumThreshold?: number;
  onUpdateThresholds?: (high: number, medium: number) => void;
  onSaveProfile: (input: {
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
  onRenameProfile?: (
    id: string,
    name: string,
    relationship?: VoiceRelationship,
    notes?: string
  ) => Promise<void>;
  onSetConsent?: (id: string, consentStatus: VoiceConsentStatus) => Promise<void>;
  onDeleteProfile: (id: string) => Promise<void>;
  onSelectActiveSpeaker: (speaker: ActiveSpeakerInfo | null) => void;
}

const RELATIONSHIP_OPTIONS: Array<{ value: VoiceRelationship; label: string }> = [
  { value: 'self', label: 'Owner / Me' },
  { value: 'wife', label: 'Wife' },
  { value: 'husband', label: 'Husband' },
  { value: 'family', label: 'Family' },
  { value: 'friend', label: 'Friend' },
  { value: 'guest', label: 'Guest' },
];

const ENROLL_SECONDS = 4;

function formatShortDate(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

export function VoiceProfilesPanel({
  profiles,
  activeSpeaker,
  highThreshold,
  mediumThreshold,
  onUpdateThresholds,
  onSaveProfile,
  onRenameProfile,
  onSetConsent,
  onDeleteProfile,
  onSelectActiveSpeaker,
}: VoiceProfilesPanelProps) {
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState<VoiceRelationship>('self');
  const [notes, setNotes] = useState('');
  const [isRecording, setIsRecording] = useState(false);
  const [recordingForId, setRecordingForId] = useState<string | null>(null);
  const [countdown, setCountdown] = useState(ENROLL_SECONDS);
  const [level, setLevel] = useState(0);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);

  // Inline edit state
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editRel, setEditRel] = useState<VoiceRelationship>('guest');
  const [editNotes, setEditNotes] = useState('');

  const thresholds = normalizeVoiceThresholds(
    highThreshold ?? DEFAULT_VOICE_THRESHOLDS.highThreshold,
    mediumThreshold ?? DEFAULT_VOICE_THRESHOLDS.mediumThreshold
  );

  const recRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const ctxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const cleanup = () => {
    cancelAnimationFrame(rafRef.current);
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    if (ctxRef.current) {
      ctxRef.current.close().catch(() => {});
      ctxRef.current = null;
    }
    recRef.current = null;
    setIsRecording(false);
    setRecordingForId(null);
    setLevel(0);
  };

  useEffect(() => () => cleanup(), []);

  const recordSampleAndSave = async (existing?: VoiceProfile, replaceSample = false) => {
    if (isRecording) return;
    const targetName = existing ? existing.name : name.trim();
    if (!targetName) {
      setErrMsg('Please enter a name (e.g., Pankaj, Rahul, or Priya) first.');
      return;
    }
    setErrMsg(null);
    setStatusMsg(null);

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      streamRef.current = stream;
      const mimeType = MediaRecorder.isTypeSupported('audio/webm')
        ? 'audio/webm'
        : 'audio/mp4';
      const recorder = new MediaRecorder(stream, { mimeType });
      recRef.current = recorder;
      const chunks: Blob[] = [];

      recorder.ondataavailable = (ev) => {
        if (ev.data.size > 0) chunks.push(ev.data);
      };

      const audioCtx = new AudioContext();
      ctxRef.current = audioCtx;
      const src = audioCtx.createMediaStreamSource(stream);
      const analyser = audioCtx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteFrequencyData(data);
        let sum = 0;
        for (let i = 0; i < 40 && i < data.length; i++) sum += data[i];
        setLevel(Math.min(1, sum / (40 * 140)));
        rafRef.current = requestAnimationFrame(tick);
      };
      tick();

      setIsRecording(true);
      setRecordingForId(existing?.id || 'new');
      setCountdown(ENROLL_SECONDS);

      let remaining = ENROLL_SECONDS;
      timerRef.current = setInterval(() => {
        remaining -= 1;
        setCountdown(Math.max(0, remaining));
        if (remaining <= 0 && recorder.state === 'recording') {
          recorder.stop();
        }
      }, 1000);

      recorder.onstop = async () => {
        // Raw audio blob is only processed locally in memory and discarded immediately
        const blob = new Blob(chunks, { type: mimeType });
        cleanup();
        setStatusMsg('Extracting encrypted voiceprint…');
        const fp = await extractVoiceprintFromBlob(blob);
        if (!fp || !isCleanVoiceSample(fp, 5)) {
          setStatusMsg(null);
          setErrMsg(
            'Could not capture a clean voice sample. Speak steadily near the microphone in a quiet spot and try again.'
          );
          return;
        }

        if (existing) {
          const oldFp = parseFingerprint(existing.fingerprintJson);
          const merged =
            !replaceSample && oldFp ? mergeVoiceprints(oldFp, existing.sampleCount, fp) : fp;
          const nextCount = replaceSample ? 1 : Math.min(50, existing.sampleCount + 1);
          await onSaveProfile({
            id: existing.id,
            speakerId: existing.speakerId,
            name: existing.name,
            relationship: existing.relationship,
            notes: existing.notes,
            fingerprintJson: JSON.stringify(merged),
            sampleCount: nextCount,
            isPrimary: existing.isPrimary,
            consentStatus: 'granted',
            enrolledAt: existing.enrolledAt,
          });
          setStatusMsg(
            replaceSample
              ? `Re-enrolled ${existing.name}’s encrypted voiceprint.`
              : `Updated ${existing.name}’s voiceprint (${nextCount} samples).`
          );
        } else {
          // Prevent duplicate profiles with the same name
          const duplicate = findProfileByName(profiles, targetName);
          if (duplicate) {
            const oldFp = parseFingerprint(duplicate.fingerprintJson);
            const merged = oldFp ? mergeVoiceprints(oldFp, duplicate.sampleCount, fp) : fp;
            await onSaveProfile({
              id: duplicate.id,
              speakerId: duplicate.speakerId,
              name: duplicate.name,
              relationship,
              notes: notes.trim() || duplicate.notes,
              fingerprintJson: JSON.stringify(merged),
              sampleCount: Math.min(50, duplicate.sampleCount + 1),
              isPrimary: duplicate.isPrimary || relationship === 'self',
              consentStatus: 'granted',
              enrolledAt: duplicate.enrolledAt,
            });
            setName('');
            setNotes('');
            setStatusMsg(
              `Updated existing profile for ${duplicate.name} instead of creating a duplicate.`
            );
            return;
          }

          const isPrimary = relationship === 'self' || profiles.length === 0;
          await onSaveProfile({
            name: targetName,
            relationship,
            notes: notes.trim(),
            fingerprintJson: JSON.stringify(fp),
            sampleCount: 1,
            isPrimary,
            consentStatus: 'granted',
          });
          setName('');
          setNotes('');
          setStatusMsg(
            `Enrolled ${targetName} (${formatRelationshipLabel(
              relationship
            )}) with encrypted storage — raw audio was discarded.`
          );
        }
      };

      recorder.start(160);
    } catch {
      cleanup();
      setErrMsg('Microphone permission is required to enroll a voice profile.');
    }
  };

  const startEditing = (p: VoiceProfile) => {
    setEditingId(p.id);
    setEditName(p.name);
    setEditRel(p.relationship);
    setEditNotes(p.notes || '');
  };

  const commitEdit = async (p: VoiceProfile) => {
    const clean = editName.trim();
    if (!clean) return;
    if (onRenameProfile) {
      await onRenameProfile(p.id, clean, editRel, editNotes.trim());
    } else {
      await onSaveProfile({
        id: p.id,
        speakerId: p.speakerId,
        name: clean,
        relationship: editRel,
        notes: editNotes.trim(),
        fingerprintJson: p.fingerprintJson,
        sampleCount: p.sampleCount,
        isPrimary: p.isPrimary,
        consentStatus: p.consentStatus ?? 'granted',
        enrolledAt: p.enrolledAt,
        lastRecognizedAt: p.lastRecognizedAt,
      });
    }
    setEditingId(null);
    setStatusMsg(`Updated profile for ${clean}.`);
  };

  return (
    <section className="jarvis-surface rounded-2xl p-5 space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-[#00D9FF]/12 border border-[#00D9FF]/25 flex items-center justify-center shrink-0">
            <Users className="w-4 h-4 text-[#75ECFF]" />
          </div>
          <div>
            <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
              Voice Profiles &amp; Speaker Recognition
            </h2>
            <p className="text-xs text-[#91A5BE] mt-0.5">
              Encrypted voice embeddings recognize you and enrolled family/friends automatically.
              Raw voice recordings are never saved.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <span className="inline-flex items-center gap-1 text-[11px] text-[#75ECFF]">
            <Lock className="w-3 h-3" />
            AES-GCM Encrypted
          </span>
          {activeSpeaker && (
            <button
              type="button"
              onClick={() => onSelectActiveSpeaker(null)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/35 text-[11px] font-medium text-[#86EFAC] cursor-pointer"
              title="Clear active speaker"
            >
              <UserCheck className="w-3.5 h-3.5" />
              {activeSpeaker.name}
            </button>
          )}
        </div>
      </div>

      {/* Add new profile form */}
      <div className="rounded-xl border border-white/10 bg-[#0A1322]/70 p-3.5 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="Name (e.g., Pankaj, Rahul, Priya)"
            className="bg-[#0F1D33] border border-white/10 rounded-lg px-3 py-2 text-xs text-[#F3F8FF] placeholder:text-[#667D9B] focus:outline-none focus:border-[#00D9FF]/60"
          />
          <select
            value={relationship}
            onChange={(e) => setRelationship(e.target.value as VoiceRelationship)}
            className="bg-[#0F1D33] border border-white/10 rounded-lg px-3 py-2 text-xs text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]/60"
          >
            {RELATIONSHIP_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
          <input
            type="text"
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            maxLength={400}
            placeholder="Optional note (e.g., prefers English)"
            className="bg-[#0F1D33] border border-white/10 rounded-lg px-3 py-2 text-xs text-[#F3F8FF] placeholder:text-[#667D9B] focus:outline-none focus:border-[#00D9FF]/60"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-[#7D92AE]">
            {isRecording && recordingForId === 'new'
              ? `Read aloud: “Hey PLUTO, it’s ${name.trim() || 'me'} — please remember my voice.” (${countdown}s)`
              : 'Tap Enroll to capture a 4-second encrypted voiceprint (with consent).'}
          </p>
          <button
            type="button"
            disabled={isRecording}
            onClick={() => void recordSampleAndSave()}
            className="inline-flex items-center gap-1.5 min-h-[38px] px-3.5 py-2 rounded-lg bg-[#00D9FF] text-[#050912] text-xs font-semibold hover:bg-[#3CE4FF] disabled:opacity-60 transition-colors cursor-pointer"
          >
            {isRecording && recordingForId === 'new' ? (
              <>
                <Volume2 className="w-3.5 h-3.5 animate-pulse" />
                Recording… {countdown}s
              </>
            ) : (
              <>
                <Plus className="w-3.5 h-3.5" />
                <Mic className="w-3.5 h-3.5" />
                Enroll Voice (4s)
              </>
            )}
          </button>
        </div>

        {isRecording && (
          <div className="h-1.5 rounded-full bg-white/10 overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-[#00D9FF] to-[#22C55E] transition-all duration-75"
              style={{ width: `${Math.max(8, Math.round(level * 100))}%` }}
            />
          </div>
        )}

        {statusMsg && (
          <p className="text-xs text-[#86EFAC] flex items-center gap-1.5">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            {statusMsg}
          </p>
        )}
        {errMsg && <p className="text-xs text-[#FCA5A5]">{errMsg}</p>}
      </div>

      {/* Enrolled profiles list */}
      {profiles.length > 0 && (
        <div className="space-y-2">
          {profiles.map((p) => {
            const isSelected = activeSpeaker?.profileId === p.id;
            const isRevoked = p.consentStatus === 'revoked';
            const isEditing = editingId === p.id;
            const fp = parseFingerprint(p.fingerprintJson);

            return (
              <div
                key={p.id}
                className={`rounded-xl border px-3.5 py-3 space-y-2 ${
                  isRevoked
                    ? 'border-amber-500/35 bg-amber-500/5'
                    : isSelected
                    ? 'border-[#22C55E]/45 bg-[#22C55E]/10'
                    : 'border-white/10 bg-[#0A1322]/50'
                }`}
              >
                {isEditing ? (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                    <input
                      type="text"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      maxLength={80}
                      className="bg-[#0F1D33] border border-[#00D9FF]/40 rounded-lg px-2.5 py-1.5 text-xs text-[#F3F8FF] focus:outline-none"
                    />
                    <select
                      value={editRel}
                      onChange={(e) => setEditRel(e.target.value as VoiceRelationship)}
                      className="bg-[#0F1D33] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-[#F3F8FF]"
                    >
                      {RELATIONSHIP_OPTIONS.map((opt) => (
                        <option key={opt.value} value={opt.value}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={editNotes}
                        onChange={(e) => setEditNotes(e.target.value)}
                        maxLength={400}
                        placeholder="Note"
                        className="flex-1 min-w-0 bg-[#0F1D33] border border-white/10 rounded-lg px-2.5 py-1.5 text-xs text-[#F3F8FF]"
                      />
                      <button
                        type="button"
                        onClick={() => void commitEdit(p)}
                        className="p-1.5 rounded-lg bg-[#22C55E]/20 border border-[#22C55E]/40 text-[#86EFAC] cursor-pointer"
                        title="Save changes"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="p-1.5 rounded-lg bg-[#0F1D33] border border-white/10 text-[#91A5BE] cursor-pointer"
                        title="Cancel"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                ) : (
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-medium text-[#F3F8FF] truncate">
                          {p.name}
                        </span>
                        <span className="text-[11px] text-[#75ECFF]">
                          {formatRelationshipLabel(p.relationship)}
                        </span>
                        {p.isPrimary && (
                          <span className="text-[10px] text-[#94A8C4]">Primary</span>
                        )}
                        <span
                          className={`inline-flex items-center gap-1 text-[10px] font-medium ${
                            isRevoked ? 'text-amber-300' : 'text-[#86EFAC]'
                          }`}
                        >
                          {isRevoked ? (
                            <>
                              <ShieldAlert className="w-3 h-3" />
                              Consent revoked
                            </>
                          ) : (
                            <>
                              <ShieldCheck className="w-3 h-3" />
                              Consent active
                            </>
                          )}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#7D92AE] truncate">
                        {p.sampleCount} sample{p.sampleCount > 1 ? 's' : ''}
                        {fp ? ` · ~${Math.round(fp.pitchHz)} Hz` : ''}
                        {p.enrolledAt ? ` · Enrolled ${formatShortDate(p.enrolledAt)}` : ''}
                        {p.lastRecognizedAt
                          ? ` · Last seen ${formatShortDate(p.lastRecognizedAt)}`
                          : ''}
                        {p.notes ? ` · ${p.notes}` : ''}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      {!isRevoked && (
                        <button
                          type="button"
                          onClick={() =>
                            onSelectActiveSpeaker(
                              isSelected
                                ? null
                                : {
                                    profileId: p.id,
                                    speakerId: p.speakerId,
                                    name: p.name,
                                    relationship: p.relationship,
                                    notes: p.notes,
                                    isPrimary: p.isPrimary,
                                    confidence: 1,
                                  }
                            )
                          }
                          className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer ${
                            isSelected
                              ? 'bg-[#22C55E]/20 border-[#22C55E]/40 text-[#86EFAC]'
                              : 'bg-[#0F1D33] border-white/10 text-[#C6D5E8] hover:border-[#00D9FF]/40'
                          }`}
                        >
                          {isSelected ? 'Speaking' : 'Use'}
                        </button>
                      )}
                      {onSetConsent && (
                        <button
                          type="button"
                          onClick={() =>
                            void onSetConsent(p.id, isRevoked ? 'granted' : 'revoked')
                          }
                          className={`px-2 py-1.5 rounded-lg text-[11px] font-medium border cursor-pointer ${
                            isRevoked
                              ? 'bg-[#22C55E]/15 border-[#22C55E]/35 text-[#86EFAC]'
                              : 'bg-[#0F1D33] border-white/10 text-[#FCD34D] hover:border-amber-400/40'
                          }`}
                          title={
                            isRevoked
                              ? 'Re-enable voice recognition for this person'
                              : 'Pause voice matching without deleting profile'
                          }
                        >
                          {isRevoked ? 'Restore' : 'Revoke'}
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startEditing(p)}
                        className="p-1.5 rounded-lg bg-[#0F1D33] border border-white/10 text-[#91A5BE] hover:text-[#F3F8FF] cursor-pointer"
                        title="Edit name, relationship, or notes"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={isRecording}
                        onClick={() => void recordSampleAndSave(p, true)}
                        className="p-1.5 rounded-lg bg-[#0F1D33] border border-white/10 text-[#91A5BE] hover:text-[#75ECFF] cursor-pointer disabled:opacity-50"
                        title="Re-enroll a fresh 4s voice sample"
                      >
                        <RefreshCw
                          className={`w-3.5 h-3.5 ${
                            isRecording && recordingForId === p.id
                              ? 'animate-spin text-[#00D9FF]'
                              : ''
                          }`}
                        />
                      </button>
                      <button
                        type="button"
                        onClick={() => void onDeleteProfile(p.id)}
                        className="p-1.5 rounded-lg bg-[#0F1D33] border border-white/10 text-[#91A5BE] hover:text-[#FCA5A5] cursor-pointer"
                        title="Delete voice profile"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Configurable recognition confidence thresholds */}
      {onUpdateThresholds && (
        <div className="rounded-xl border border-white/10 bg-[#0A1322]/60 p-3.5 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-medium text-[#F3F8FF]">
              Recognition Confidence Thresholds
            </p>
            <span className="text-[11px] text-[#7D92AE]">
              High ≥ {Math.round(thresholds.highThreshold * 100)}% · Confirm{' '}
              {Math.round(thresholds.mediumThreshold * 100)}–
              {Math.round(thresholds.highThreshold * 100 - 1)}% · Unknown &lt;{' '}
              {Math.round(thresholds.mediumThreshold * 100)}%
            </span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label className="space-y-1 text-[11px] text-[#91A5BE]">
              <div className="flex justify-between">
                <span>High Confidence (auto-recognize)</span>
                <span className="text-[#86EFAC] font-medium">
                  {Math.round(thresholds.highThreshold * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.5}
                max={0.85}
                step={0.01}
                value={thresholds.highThreshold}
                onChange={(e) => {
                  const nextHigh = parseFloat(e.target.value);
                  const nextMed = Math.min(thresholds.mediumThreshold, nextHigh - 0.05);
                  onUpdateThresholds(nextHigh, Math.max(0.25, Number(nextMed.toFixed(2))));
                }}
                className="w-full accent-[#22C55E]"
              />
            </label>
            <label className="space-y-1 text-[11px] text-[#91A5BE]">
              <div className="flex justify-between">
                <span>Medium Confidence (ask confirmation)</span>
                <span className="text-amber-300 font-medium">
                  {Math.round(thresholds.mediumThreshold * 100)}%
                </span>
              </div>
              <input
                type="range"
                min={0.3}
                max={Math.min(0.75, thresholds.highThreshold - 0.05)}
                step={0.01}
                value={thresholds.mediumThreshold}
                onChange={(e) => {
                  const nextMed = parseFloat(e.target.value);
                  onUpdateThresholds(thresholds.highThreshold, nextMed);
                }}
                className="w-full accent-[#F59E0B]"
              />
            </label>
          </div>
        </div>
      )}
    </section>
  );
}
