import React, { useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Mic,
  Plus,
  RefreshCw,
  Trash2,
  UserCheck,
  Users,
  Volume2,
} from 'lucide-react';
import type {
  ActiveSpeakerInfo,
  VoiceProfile,
  VoiceRelationship,
} from '../types/jarvis';
import {
  extractVoiceprintFromBlob,
  formatRelationshipLabel,
  mergeVoiceprints,
  parseFingerprint,
} from '../lib/voiceIdentity';

interface VoiceProfilesPanelProps {
  profiles: VoiceProfile[];
  activeSpeaker: ActiveSpeakerInfo | null;
  onSaveProfile: (input: {
    id?: string;
    name: string;
    relationship: VoiceRelationship;
    notes: string;
    fingerprintJson: string;
    sampleCount: number;
    isPrimary: boolean;
  }) => Promise<void>;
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

export function VoiceProfilesPanel({
  profiles,
  activeSpeaker,
  onSaveProfile,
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

  const recordSampleAndSave = async (existing?: VoiceProfile) => {
    if (isRecording) return;
    const targetName = existing ? existing.name : name.trim();
    if (!targetName) {
      setErrMsg('Please enter a name (e.g., your name or your wife’s name) first.');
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
        const blob = new Blob(chunks, { type: mimeType });
        cleanup();
        setStatusMsg('Analyzing voiceprint…');
        const fp = await extractVoiceprintFromBlob(blob);
        if (!fp) {
          setStatusMsg(null);
          setErrMsg('Could not hear a clear voice sample. Speak steadily near the mic and try again.');
          return;
        }

        if (existing) {
          const oldFp = parseFingerprint(existing.fingerprintJson);
          const merged = oldFp ? mergeVoiceprints(oldFp, existing.sampleCount, fp) : fp;
          await onSaveProfile({
            id: existing.id,
            name: existing.name,
            relationship: existing.relationship,
            notes: existing.notes,
            fingerprintJson: JSON.stringify(merged),
            sampleCount: Math.min(50, existing.sampleCount + 1),
            isPrimary: existing.isPrimary,
          });
          setStatusMsg(`Updated ${existing.name}’s voiceprint (${existing.sampleCount + 1} samples).`);
        } else {
          const isPrimary = relationship === 'self' || profiles.length === 0;
          await onSaveProfile({
            name: targetName,
            relationship,
            notes: notes.trim(),
            fingerprintJson: JSON.stringify(fp),
            sampleCount: 1,
            isPrimary,
          });
          setName('');
          setNotes('');
          setStatusMsg(`Enrolled ${targetName} (${formatRelationshipLabel(relationship)}) — PLUTO will now recognize this voice.`);
        }
      };

      recorder.start(160);
    } catch {
      cleanup();
      setErrMsg('Microphone permission is required to enroll a voice profile.');
    }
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
              Enroll your voice, your wife’s voice, or family members so PLUTO knows who is speaking and remembers each person’s preferences separately.
            </p>
          </div>
        </div>
        {activeSpeaker && (
          <button
            type="button"
            onClick={() => onSelectActiveSpeaker(null)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#22C55E]/15 border border-[#22C55E]/35 text-[11px] font-medium text-[#86EFAC] cursor-pointer"
            title="Clear manual speaker override"
          >
            <UserCheck className="w-3.5 h-3.5" />
            Active: {activeSpeaker.name}
          </button>
        )}
      </div>

      {/* Add new profile form */}
      <div className="rounded-xl border border-white/10 bg-[#0A1322]/70 p-3.5 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
          <input
            type="text"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            placeholder="Name (e.g., Rahul, Priya)"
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
            placeholder="Style note (optional, e.g., prefers English)"
            className="bg-[#0F1D33] border border-white/10 rounded-lg px-3 py-2 text-xs text-[#F3F8FF] placeholder:text-[#667D9B] focus:outline-none focus:border-[#00D9FF]/60"
          />
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-[#7D92AE]">
            {isRecording && recordingForId === 'new'
              ? `Read aloud: “Hey PLUTO, it’s ${name.trim() || 'me'} — recognize my voice.” (${countdown}s)`
              : 'Tap Enroll to record a 4-second voice sample.'}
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
            const fp = parseFingerprint(p.fingerprintJson);
            return (
              <div
                key={p.id}
                className={`rounded-xl border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 ${
                  isSelected
                    ? 'border-[#22C55E]/45 bg-[#22C55E]/10'
                    : 'border-white/10 bg-[#0A1322]/50'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-[#F3F8FF] truncate">
                      {p.name}
                    </span>
                    <span className="text-[11px] text-[#75ECFF]">
                      {formatRelationshipLabel(p.relationship)}
                    </span>
                    {p.isPrimary && (
                      <span className="text-[10px] text-[#94A8C4]">Primary</span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#7D92AE] truncate">
                    {p.sampleCount} sample{p.sampleCount > 1 ? 's' : ''}
                    {fp ? ` · ~${Math.round(fp.pitchHz)} Hz` : ''}
                    {p.notes ? ` · ${p.notes}` : ''}
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onSelectActiveSpeaker(
                        isSelected
                          ? null
                          : {
                              profileId: p.id,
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
                  <button
                    type="button"
                    disabled={isRecording}
                    onClick={() => void recordSampleAndSave(p)}
                    className="p-1.5 rounded-lg bg-[#0F1D33] border border-white/10 text-[#91A5BE] hover:text-[#75ECFF] cursor-pointer disabled:opacity-50"
                    title="Record another 4s sample to sharpen accuracy"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${
                        isRecording && recordingForId === p.id ? 'animate-spin text-[#00D9FF]' : ''
                      }`}
                    />
                  </button>
                  <button
                    type="button"
                    onClick={() => void onDeleteProfile(p.id)}
                    className="p-1.5 rounded-lg bg-[#0F1D33] border border-white/10 text-[#91A5BE] hover:text-[#FCA5A5] cursor-pointer"
                    title="Remove voice profile"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
