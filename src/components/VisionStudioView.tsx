import React, { useRef, useState } from 'react';
import { Camera, Eye, Scan, Trash2, Upload, X } from 'lucide-react';
import { recordQuotaUsage } from '../lib/quotaTracker';
import type { VisionLog } from '../types/jarvis';

interface VisionStudioProps {
  logs: VisionLog[];
  onSaveLog: (input: {
    title: string;
    prompt: string;
    analysis: string;
    imageLabel: string;
  }) => Promise<void>;
  onDeleteLog: (id: string) => Promise<void>;
}

const SAMPLES = [
  {
    label: 'Robotic Actuator Blueprint',
    src: '/src/assets/images/vision_sample_blueprint_1797245901075.jpg',
    defaultPrompt: 'Identify every subsystem and verify mechanical tolerances.',
  },
  {
    label: 'Engineering Workstation',
    src: '/src/assets/images/vision_sample_workstation_1797245902892.jpg',
    defaultPrompt: 'Inspect the telemetry screen, hardware prototype, and desk setup.',
  },
];

export const VisionStudioView: React.FC<VisionStudioProps> = ({
  logs,
  onSaveLog,
  onDeleteLog,
}) => {
  const [imagePreview, setImagePreview] = useState<string | null>(SAMPLES[0].src);
  const [imageLabel, setImageLabel] = useState<string>(SAMPLES[0].label);
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imageMimeType, setImageMimeType] = useState<string>('image/jpeg');
  const [prompt, setPrompt] = useState(SAMPLES[0].defaultPrompt);
  const [mode, setMode] = useState<'inspect' | 'ocr' | 'diagnose'>('inspect');
  const [analyzing, setAnalyzing] = useState(false);
  const [analysis, setAnalysis] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cameraOpen, setCameraOpen] = useState(false);

  const fileRef = useRef<HTMLInputElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const loadSample = async (sample: (typeof SAMPLES)[number]) => {
    setImagePreview(sample.src);
    setImageLabel(sample.label);
    setPrompt(sample.defaultPrompt);
    setImageBase64(null);
    setAnalysis(null);
    setError(null);
  };

  const handleFile = (file: File) => {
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
          setImagePreview(compressed);
          setImageLabel(file.name);
          setImageMimeType('image/jpeg');
          setImageBase64(compressed.split(',')[1] || '');
          setAnalysis(null);
          setError(null);
          return;
        }
        setImagePreview(dataUrl);
        setImageLabel(file.name);
        setImageMimeType(file.type || 'image/jpeg');
        setImageBase64(dataUrl.split(',')[1] || '');
        setAnalysis(null);
        setError(null);
      };
      img.onerror = () => {
        setImagePreview(dataUrl);
        setImageLabel(file.name);
        setImageMimeType(file.type || 'image/jpeg');
        setImageBase64(dataUrl.split(',')[1] || '');
        setAnalysis(null);
        setError(null);
      };
      img.src = dataUrl;
    };
    reader.readAsDataURL(file);
  };

  const openCamera = async () => {
    setError(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ video: true });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 50);
    } catch {
      setError('Camera access was denied or is unavailable.');
    }
  };

  const closeCamera = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraOpen(false);
  };

  const captureFrame = () => {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 1280;
    canvas.height = videoRef.current.videoHeight || 720;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      setImagePreview(dataUrl);
      setImageLabel('Live Camera Snapshot');
      setImageMimeType('image/jpeg');
      setImageBase64(dataUrl.split(',')[1] || '');
      setAnalysis(null);
    }
    closeCamera();
  };

  const resolveImageBase64 = async (): Promise<{ base64: string; mimeType: string }> => {
    if (imageBase64) return { base64: imageBase64, mimeType: imageMimeType };
    if (!imagePreview) throw new Error('Select or upload an image first.');
    const resp = await fetch(imagePreview);
    const blob = await resp.blob();
    const base64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(String(reader.result || '').split(',')[1] || '');
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    return { base64, mimeType: blob.type || 'image/jpeg' };
  };

  const handleAnalyze = async () => {
    setAnalyzing(true);
    setError(null);
    try {
      const payload = await resolveImageBase64();
      const resp = await fetch('/api/pluto/vision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          imageBase64: payload.base64,
          imageMimeType: payload.mimeType,
          prompt,
          mode,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Vision inspection failed');
      if (data.tokenUsage || data.modelUsed) {
        recordQuotaUsage({
          ...data.tokenUsage,
          modelUsed: data.modelUsed,
        });
      }
      setAnalysis(data.analysis);
      await onSaveLog({
        title: `${mode.toUpperCase()}: ${imageLabel}`.slice(0, 150),
        prompt,
        analysis: data.analysis,
        imageLabel,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to analyze image.');
    } finally {
      setAnalyzing(false);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 sm:px-8 py-6">
      <div className="max-w-5xl mx-auto space-y-6">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#F3F8FF]">
            Vision Studio
          </h1>
          <p className="mt-1 text-sm text-[#91A5BE]">
            Multimodal visual inspection, technical diagram OCR, and diagnostic analysis.
          </p>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Left: Image Source & Controls */}
          <div className="jarvis-surface rounded-2xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <input
                  ref={fileRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFile(f);
                  }}
                  className="hidden"
                />
                <button
                  type="button"
                  onClick={() => fileRef.current?.click()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14243A] border border-[#00D9FF]/30 text-xs font-medium text-[#75ECFF] hover:border-[#00D9FF] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Upload Image
                </button>
                <button
                  type="button"
                  onClick={cameraOpen ? closeCamera : openCamera}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#14243A] border border-[#00D9FF]/30 text-xs font-medium text-[#F3F8FF] hover:border-[#00D9FF] cursor-pointer"
                >
                  <Camera className="w-3.5 h-3.5" />
                  {cameraOpen ? 'Close Camera' : 'Camera'}
                </button>
              </div>

              <div className="flex items-center gap-1.5">
                {SAMPLES.map((s) => (
                  <button
                    key={s.label}
                    type="button"
                    onClick={() => loadSample(s)}
                    className={`px-2.5 py-1 rounded-lg text-[11px] border cursor-pointer ${
                      imageLabel === s.label
                        ? 'border-[#00D9FF] text-[#75ECFF] bg-[#14243A]'
                        : 'border-[#00D9FF]/15 text-[#91A5BE] hover:text-[#F3F8FF]'
                    }`}
                  >
                    {s.label.split(' ')[0]}
                  </button>
                ))}
              </div>
            </div>

            {cameraOpen ? (
              <div className="relative rounded-xl overflow-hidden bg-[#080D18] border border-[#00D9FF]/30">
                <video ref={videoRef} className="w-full aspect-video object-cover" muted />
                <div className="p-3 flex justify-end gap-2 bg-[#080D18]/90">
                  <button
                    type="button"
                    onClick={closeCamera}
                    className="px-3 py-1.5 rounded-lg text-xs text-[#91A5BE] hover:text-[#F3F8FF] cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={captureFrame}
                    className="px-3.5 py-1.5 rounded-lg bg-[#00D9FF] text-[#080D18] text-xs font-semibold cursor-pointer"
                  >
                    Capture Frame
                  </button>
                </div>
              </div>
            ) : (
              <div className="relative rounded-xl overflow-hidden bg-[#080D18] border border-[#00D9FF]/15 aspect-video flex items-center justify-center">
                {imagePreview ? (
                  <img
                    src={imagePreview}
                    alt={imageLabel}
                    referrerPolicy="no-referrer"
                    className="w-full h-full object-contain"
                  />
                ) : (
                  <div className="text-center text-xs text-[#91A5BE] p-6">
                    <Eye className="w-8 h-8 mx-auto mb-2 text-[#00D9FF]/50" />
                    Upload an image or select a sample to inspect
                  </div>
                )}
              </div>
            )}

            <div className="flex items-center gap-1 p-1 bg-[#080D18] rounded-xl border border-[#00D9FF]/15">
              {(
                [
                  { id: 'inspect', label: 'Inspect Scene' },
                  { id: 'ocr', label: 'Extract Text / Code' },
                  { id: 'diagnose', label: 'Diagnose Issues' },
                ] as const
              ).map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => setMode(m.id)}
                  className={`flex-1 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                    mode === m.id
                      ? 'bg-[#14243A] text-[#75ECFF]'
                      : 'text-[#91A5BE] hover:text-[#F3F8FF]'
                  }`}
                >
                  {m.label}
                </button>
              ))}
            </div>

            <textarea
              rows={2}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="What should PLUTO inspect in this image?"
              className="w-full rounded-xl bg-[#080D18] border border-[#00D9FF]/20 px-3.5 py-2 text-sm text-[#F3F8FF] focus:outline-none focus:border-[#00D9FF]"
            />

            {error && (
              <div className="flex items-center justify-between gap-2 rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 px-3 py-2 text-xs text-[#FCA5A5]">
                <span>{error}</span>
                <button type="button" onClick={() => setError(null)} className="cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={handleAnalyze}
              disabled={analyzing || !imagePreview}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#00D9FF] text-[#080D18] text-xs font-semibold hover:bg-[#75ECFF] disabled:opacity-50 cursor-pointer"
            >
              <Scan className="w-4 h-4" />
              {analyzing ? 'Analyzing Visual Data…' : 'Analyze Image'}
            </button>
          </div>

          {/* Right: Analysis Output */}
          <div className="jarvis-surface rounded-2xl p-5 flex flex-col">
            <div className="flex items-center justify-between pb-3 border-b border-[#00D9FF]/12">
              <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
                Visual Intelligence Report
              </h2>
              <span className="text-xs text-[#91A5BE] truncate max-w-[180px]">
                {imageLabel}
              </span>
            </div>

            <div className="flex-1 overflow-y-auto pt-4 text-sm text-[#F3F8FF] leading-relaxed whitespace-pre-wrap">
              {analyzing ? (
                <p className="text-[#91A5BE]">Processing image frames with Gemini 4…</p>
              ) : analysis ? (
                analysis
              ) : (
                <p className="text-[#91A5BE]">
                  Run an inspection to generate structured observations, extracted text, and engineering notes.
                </p>
              )}
            </div>
          </div>
        </div>

        {/* Saved Vision Logs */}
        <section className="space-y-3">
          <h2 className="font-display text-base font-semibold text-[#F3F8FF]">
            Recent Inspections
          </h2>
          {logs.length === 0 ? (
            <p className="text-xs text-[#91A5BE]">No saved visual inspections yet.</p>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {logs.map((log) => (
                <div key={log.id} className="jarvis-surface rounded-xl p-4 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[#75ECFF] truncate">
                        {log.title}
                      </p>
                      <p className="text-[11px] text-[#91A5BE] truncate">{log.prompt}</p>
                    </div>
                    <button
                      type="button"
                      onClick={() => onDeleteLog(log.id)}
                      aria-label="Delete inspection log"
                      className="p-1 text-[#91A5BE] hover:text-[#EF4444] cursor-pointer shrink-0"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <p className="text-xs text-[#F3F8FF] line-clamp-4 whitespace-pre-wrap">
                    {log.analysis}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
};
