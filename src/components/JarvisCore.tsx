import React, { useEffect, useRef, useState } from 'react';
import type { CoreState } from '../types/jarvis';
import { EMOTION_PROFILES, type PlutoEmotion } from '../lib/emotionEngine';

interface JarvisCoreProps {
  state: CoreState;
  audioLevel: number; // 0..1 normalized live mic or speech amplitude
  emotion?: PlutoEmotion;
  onCoreClick?: () => void;
  compact?: boolean;
}

const STATE_LABELS: Record<CoreState, string> = {
  idle: 'Standby',
  listening: 'Listening',
  identifying: 'Identifying',
  thinking: 'Processing',
  speaking: 'Speaking',
  interrupted: 'Interrupted',
};

const STATE_COLORS: Record<CoreState, { primary: string; rgb: string }> = {
  idle: { primary: '#00D9FF', rgb: '0, 217, 255' },
  listening: { primary: '#22C55E', rgb: '34, 197, 94' },
  identifying: { primary: '#F59E0B', rgb: '245, 158, 11' },
  thinking: { primary: '#3B82F6', rgb: '59, 130, 246' },
  speaking: { primary: '#75ECFF', rgb: '117, 236, 255' },
  interrupted: { primary: '#FB7185', rgb: '251, 113, 133' },
};

export const JarvisCore: React.FC<JarvisCoreProps> = ({
  state,
  audioLevel,
  emotion = 'neutral',
  onCoreClick,
  compact = false,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef<CoreState>(state);
  const emotionRef = useRef<PlutoEmotion>(emotion);
  const audioRef = useRef<number>(audioLevel);
  const smoothAudioRef = useRef<number>(0.1);
  stateRef.current = state;
  emotionRef.current = emotion;
  audioRef.current = audioLevel;

  const [waveTick, setWaveTick] = useState(0);

  // Smooth waveform phase tick for compact bar mode (full stage uses 60fps canvas renderer)
  useEffect(() => {
    if (!compact) return;
    let rafId = 0;
    let lastTick = 0;
    const step = (now: number) => {
      const interval = state === 'idle' ? 90 : 28;
      if (now - lastTick >= interval) {
        lastTick = now;
        setWaveTick((prev) => (prev + 1) % 360);
      }
      rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [state, compact]);

  // 3D Geodesic Wireframe Mesh + Orbital Ellipses Canvas Renderer
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let angleY = 0.4;
    let angleX = 0.24;

    const renderSphere = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssSize = compact ? 156 : 264;
      if (canvas.width !== cssSize * dpr || canvas.height !== cssSize * dpr) {
        canvas.width = cssSize * dpr;
        canvas.height = cssSize * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssSize, cssSize);

      const curState = stateRef.current;
      const curEmotion = emotionRef.current;
      const moodProfile = EMOTION_PROFILES[curEmotion] || EMOTION_PROFILES.neutral;
      const useMoodColor =
        curEmotion !== 'neutral' &&
        (curState === 'idle' || curState === 'speaking' || curState === 'listening');
      const targetLvl = Math.min(1, Math.max(0.08, audioRef.current));
      smoothAudioRef.current += (targetLvl - smoothAudioRef.current) * 0.22;
      const lvl = smoothAudioRef.current;
      const rgb = useMoodColor ? moodProfile.rgb : STATE_COLORS[curState].rgb;

      const cx = cssSize / 2;
      const cy = cssSize / 2;
      const baseR = compact ? 42 : 74;
      const radius = baseR + (curState === 'idle' ? 0 : lvl * (compact ? 6 : 9));

      // Soft inner core atmospheric bloom (brightens with live voice energy & shifts with mood)
      const bloomAlpha =
        curState === 'idle'
          ? useMoodColor
            ? 0.3
            : 0.24
          : Math.min(0.54, 0.28 + lvl * 0.24);
      const grad = ctx.createRadialGradient(cx, cy, radius * 0.08, cx, cy, radius * 1.48);
      grad.addColorStop(0, `rgba(${rgb}, ${bloomAlpha.toFixed(2)})`);
      grad.addColorStop(0.55, useMoodColor ? `rgba(${rgb}, 0.12)` : `rgba(59, 130, 246, 0.1)`);
      grad.addColorStop(1, 'rgba(5, 9, 18, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(cx, cy, radius * 1.48, 0, Math.PI * 2);
      ctx.fill();

      // Rotate gently (modulated by state and emotional cadence)
      if (!prefersReduced) {
        const baseSpeed =
          curState === 'thinking'
            ? 0.024
            : curState === 'identifying'
            ? 0.02 + lvl * 0.012
            : curState === 'interrupted'
            ? 0.028
            : curState === 'speaking'
            ? 0.015 + lvl * 0.016
            : curState === 'listening'
            ? 0.011 + lvl * 0.012
            : 0.005;
        angleY += baseSpeed * (useMoodColor ? moodProfile.motionScale : 1);
        angleX = 0.24 + Math.sin(angleY * 0.5) * 0.1;
      }

      const cosY = Math.cos(angleY);
      const sinY = Math.sin(angleY);
      const cosX = Math.cos(angleX);
      const sinX = Math.sin(angleX);

      const project = (x: number, y: number, z: number) => {
        const x1 = x * cosY - z * sinY;
        const z1 = x * sinY + z * cosY;
        const y2 = y * cosX - z1 * sinX;
        const z2 = y * sinX + z1 * cosX;
        const depth = (z2 + radius) / (radius * 2);
        return {
          px: cx + x1,
          py: cy + y2,
          depth,
        };
      };

      // Draw latitude rings
      const latSteps = 7;
      const lonSegs = 28;
      for (let i = 1; i < latSteps; i++) {
        const phi = (i / latSteps) * Math.PI - Math.PI / 2;
        const rRing = Math.cos(phi) * radius;
        const yRing = Math.sin(phi) * radius;
        for (let j = 0; j < lonSegs; j++) {
          const t0 = (j / lonSegs) * Math.PI * 2;
          const t1 = ((j + 1) / lonSegs) * Math.PI * 2;
          const p0 = project(Math.cos(t0) * rRing, yRing, Math.sin(t0) * rRing);
          const p1 = project(Math.cos(t1) * rRing, yRing, Math.sin(t1) * rRing);
          const dAvg = (p0.depth + p1.depth) * 0.5;
          ctx.strokeStyle = `rgba(${rgb}, ${(0.08 + dAvg * 0.36).toFixed(3)})`;
          ctx.lineWidth = dAvg > 0.55 ? 1.05 : 0.65;
          ctx.beginPath();
          ctx.moveTo(p0.px, p0.py);
          ctx.lineTo(p1.px, p1.py);
          ctx.stroke();
        }
      }

      // Draw longitude meridians + luminous geodesic nodes
      const meridians = 10;
      const latSegs = 20;
      for (let m = 0; m < meridians; m++) {
        const theta = (m / meridians) * Math.PI * 2;
        for (let k = 0; k < latSegs; k++) {
          const pA = -Math.PI / 2 + (k / latSegs) * Math.PI;
          const pB = -Math.PI / 2 + ((k + 1) / latSegs) * Math.PI;
          const a = project(
            Math.cos(pA) * Math.cos(theta) * radius,
            Math.sin(pA) * radius,
            Math.cos(pA) * Math.sin(theta) * radius
          );
          const b = project(
            Math.cos(pB) * Math.cos(theta) * radius,
            Math.sin(pB) * radius,
            Math.cos(pB) * Math.sin(theta) * radius
          );
          const dAvg = (a.depth + b.depth) * 0.5;
          ctx.strokeStyle = useMoodColor
            ? `rgba(${rgb}, ${(0.07 + dAvg * 0.34).toFixed(3)})`
            : `rgba(117, 236, 255, ${(0.06 + dAvg * 0.3).toFixed(3)})`;
          ctx.lineWidth = dAvg > 0.55 ? 0.95 : 0.55;
          ctx.beginPath();
          ctx.moveTo(a.px, a.py);
          ctx.lineTo(b.px, b.py);
          ctx.stroke();

          if (k % 3 === 0 && dAvg > 0.58) {
            ctx.fillStyle = `rgba(${rgb}, ${(0.38 + dAvg * 0.55).toFixed(3)})`;
            ctx.beginPath();
            ctx.arc(a.px, a.py, compact ? 1.25 : 1.5, 0, Math.PI * 2);
            ctx.fill();
          }
        }
      }

      // Dual angled telemetry orbital ellipses around the sphere (present in both hero & compact voice mode)
      const drawOrbit = (rx: number, ry: number, rot: number, alpha: number) => {
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rot);
        ctx.strokeStyle = `rgba(${rgb}, ${alpha})`;
        ctx.lineWidth = compact ? 0.9 : 1;
        ctx.setLineDash([4, 6]);
        ctx.beginPath();
        ctx.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      };
      drawOrbit(radius * 1.42, radius * 0.36, -0.22 + Math.sin(angleY * 0.3) * 0.06, 0.38);
      drawOrbit(radius * 1.3, radius * 0.28, 0.28 - Math.cos(angleY * 0.25) * 0.05, 0.24);
      ctx.setLineDash([]);

      // Ground perspective horizon rings beneath sphere in full hero view
      if (!compact) {
        for (let rIdx = 1; rIdx <= 3; rIdx++) {
          ctx.strokeStyle = `rgba(${rgb}, ${(0.22 - rIdx * 0.05).toFixed(2)})`;
          ctx.lineWidth = 0.9;
          ctx.setLineDash(rIdx === 2 ? [3, 5] : []);
          ctx.beginPath();
          ctx.ellipse(
            cx,
            cy + radius * 1.16,
            radius * (0.55 + rIdx * 0.24),
            radius * (0.1 + rIdx * 0.04),
            0,
            0,
            Math.PI * 2
          );
          ctx.stroke();
        }
        ctx.setLineDash([]);
      }

      if (!prefersReduced) {
        rafId = requestAnimationFrame(renderSphere);
      }
    };

    renderSphere();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [compact]);

  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);

  // Real-time Dynamic Holographic Audio Waveform (active in full visual identity mode)
  useEffect(() => {
    if (compact) return;
    const canvas = waveCanvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const prefersReduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

    let rafId = 0;
    let phase = 0;
    let smoothAmp = 0.1;

    const drawWave = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const cssW = Math.max(280, canvas.clientWidth || 440);
      const cssH = 68;
      if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
        canvas.width = cssW * dpr;
        canvas.height = cssH * dpr;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const curState = stateRef.current;
      const curEmotion = emotionRef.current;
      const moodProfile = EMOTION_PROFILES[curEmotion] || EMOTION_PROFILES.neutral;
      const useMoodColor =
        curEmotion !== 'neutral' &&
        (curState === 'idle' || curState === 'speaking' || curState === 'listening');
      const target = Math.min(1, Math.max(0.08, audioRef.current));
      smoothAmp += (target - smoothAmp) * 0.24;
      const primary = useMoodColor ? moodProfile.primary : STATE_COLORS[curState].primary;
      const rgb = useMoodColor ? moodProfile.rgb : STATE_COLORS[curState].rgb;

      const isActive = curState !== 'idle';
      const baseSpeed =
        curState === 'speaking'
          ? 0.14 + smoothAmp * 0.12
          : curState === 'interrupted'
          ? 0.22
          : curState === 'identifying'
          ? 0.18
          : curState === 'listening'
          ? 0.11 + smoothAmp * 0.1
          : curState === 'thinking'
          ? 0.16
          : 0.035;
      if (!prefersReduced) {
        phase += baseSpeed * (useMoodColor ? moodProfile.motionScale : 1);
      }

      const midY = cssH / 2;
      const maxSwing = isActive
        ? curState === 'thinking' || curState === 'identifying'
          ? cssH * 0.28
          : curState === 'interrupted'
          ? cssH * 0.34
          : cssH * (0.16 + smoothAmp * 0.29)
        : cssH * 0.1;

      // Subtle center datum line
      ctx.strokeStyle = `rgba(${rgb}, ${isActive ? 0.22 : 0.12})`;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(12, midY);
      ctx.lineTo(cssW - 12, midY);
      ctx.stroke();

      // Mirrored precision spectrum bars behind the harmonic ribbon
      const tickCount = 44;
      const spanW = cssW - 32;
      for (let i = 0; i < tickCount; i++) {
        const u = i / (tickCount - 1);
        const env = Math.sin(u * Math.PI);
        const barH =
          (0.18 +
            Math.abs(Math.sin(u * Math.PI * 5 + phase * 1.15)) * 0.52 +
            Math.abs(Math.cos(u * Math.PI * 9 - phase * 0.75)) * 0.3) *
          maxSwing *
          env *
          0.9;
        const x = 16 + u * spanW;
        ctx.fillStyle = `rgba(${rgb}, ${(isActive ? 0.26 + smoothAmp * 0.32 : 0.15).toFixed(3)})`;
        ctx.fillRect(x - 1, midY - barH, 2, barH * 2);
      }

      // Layered harmonic holographic waveforms
      const layers = [
        { freq: 2.6, mult: 1.0, phaseShift: 0, alpha: isActive ? 0.95 : 0.48, width: 2 },
        { freq: 4.1, mult: -0.68, phaseShift: 1.1, alpha: isActive ? 0.58 : 0.25, width: 1.35 },
        { freq: 6.0, mult: 0.42, phaseShift: 2.2, alpha: isActive ? 0.34 : 0.14, width: 1 },
      ];

      for (const layer of layers) {
        ctx.beginPath();
        const steps = 96;
        for (let s = 0; s <= steps; s++) {
          const u = s / steps;
          const env = Math.pow(Math.sin(u * Math.PI), 1.35);
          const yOffset =
            (Math.sin(u * Math.PI * 2 * layer.freq + phase + layer.phaseShift) * 0.65 +
              Math.sin(u * Math.PI * 2 * (layer.freq * 1.65) - phase * 1.35) * 0.35) *
            maxSwing *
            layer.mult *
            env;
          const x = 12 + u * (cssW - 24);
          const y = midY + yOffset;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = primary;
        ctx.globalAlpha = layer.alpha;
        ctx.lineWidth = layer.width;
        ctx.stroke();
        ctx.globalAlpha = 1;
      }

      if (!prefersReduced) {
        rafId = requestAnimationFrame(drawWave);
      }
    };

    drawWave();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [compact]);

  const sizeClass = compact ? 'w-28 h-28 sm:w-36 sm:h-36' : 'w-60 h-60 sm:w-68 sm:h-68';
  const boost = Math.min(1, Math.max(0.08, audioLevel));
  const moodProfile = EMOTION_PROFILES[emotion] || EMOTION_PROFILES.neutral;
  const useMoodColor =
    emotion !== 'neutral' &&
    (state === 'idle' || state === 'speaking' || state === 'listening');
  const ringColor = useMoodColor ? moodProfile.primary : STATE_COLORS[state].primary;
  const displayLabel =
    state === 'idle' && emotion !== 'neutral'
      ? moodProfile.label
      : state === 'speaking' && emotion !== 'neutral'
      ? moodProfile.label
      : STATE_LABELS[state];

  const barCount = compact ? 20 : 36;
  const bars = Array.from({ length: barCount }, (_, i) => {
    const phase = (i / barCount) * Math.PI * 2 + waveTick * 0.11;
    const envelope = Math.sin((i / (barCount - 1)) * Math.PI);
    const amplitude =
      state === 'idle'
        ? (0.14 + Math.sin(phase * 0.8) * 0.06) * (0.55 + envelope * 0.45)
        : state === 'thinking'
        ? (0.32 + Math.sin(phase * 2) * 0.26) * (0.5 + envelope * 0.5)
        : (0.18 + Math.abs(Math.sin(phase * 1.6)) * (0.45 + boost * 0.55)) *
          (0.45 + envelope * 0.55);
    return Math.min(1, Math.max(0.08, amplitude));
  });

  return (
    <div className={`flex flex-col items-center justify-center select-none ${compact ? 'shrink-0' : 'w-full'}`}>
      <button
        type="button"
        onClick={onCoreClick}
        aria-label={`PLUTO Core — ${STATE_LABELS[state]}. Click to toggle voice activation.`}
        className={`group relative ${sizeClass} rounded-full flex items-center justify-center cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-[#00D9FF] focus-visible:ring-offset-4 focus-visible:ring-offset-[#050912]`}
      >
        {/* Outer precision tick dial */}
        <svg
          viewBox="0 0 260 260"
          className="absolute inset-0 w-full h-full overflow-visible pointer-events-none"
          aria-hidden="true"
        >
          <g className="animate-orbit-slow" style={{ transformOrigin: '130px 130px' }}>
            <circle
              cx="130"
              cy="130"
              r="122"
              fill="none"
              stroke={ringColor}
              strokeOpacity={state === 'idle' ? '0.22' : (0.32 + boost * 0.4).toFixed(2)}
              strokeWidth={state === 'idle' ? '1' : '1.35'}
              strokeDasharray="2 8"
            />
            <circle
              cx="130"
              cy="130"
              r="116"
              fill="none"
              stroke={ringColor}
              strokeOpacity={state === 'idle' ? '0.45' : '0.78'}
              strokeWidth="1.5"
              strokeDasharray="40 28 10 28"
            />
          </g>
          <g
            className={state === 'thinking' || state === 'speaking' ? 'animate-orbit-fast' : 'animate-orbit-medium'}
            style={{ transformOrigin: '130px 130px' }}
          >
            <circle
              cx="130"
              cy="130"
              r="102"
              fill="none"
              stroke={state === 'idle' ? '#3B82F6' : ringColor}
              strokeOpacity={state === 'idle' ? '0.38' : '0.55'}
              strokeWidth="1.25"
              strokeDasharray="56 32 12 32"
            />
          </g>
        </svg>

        {/* 3D Geodesic Wireframe Sphere Canvas */}
        <canvas
          ref={canvasRef}
          className="w-full h-full pointer-events-none"
          aria-hidden="true"
        />

        {/* Center Identity & Status Overlay */}
        <div className="absolute inset-0 flex flex-col items-center justify-center pointer-events-none">
          <div className={`${compact ? 'px-2 py-0.5' : 'px-3 py-1'} rounded-full bg-[#050912]/60 backdrop-blur-xs`}>
            <span
              className={`block font-display ${
                compact ? 'text-[11px] sm:text-xs tracking-[0.24em] pl-[0.24em]' : 'text-sm sm:text-base tracking-[0.3em] pl-[0.3em]'
              } font-bold text-[#F3F8FF]`}
            >
              PLUTO
            </span>
          </div>
          <span
            className={`mt-0.5 font-mono-tabular ${
              compact ? 'text-[9px] tracking-[0.14em]' : 'text-[10px] tracking-[0.18em]'
            } font-medium uppercase`}
            style={{ color: ringColor }}
          >
            {displayLabel}
          </span>
        </div>
      </button>

      {/* Dynamic Holographic Audio Waveform (Full Stage) or Precision Spectrum Bars (Compact) */}
      {compact ? (
        <div
          className="mt-1 h-4 px-2 gap-[3px] flex items-center justify-center"
          aria-hidden="true"
        >
          {bars.map((val, idx) => (
            <span
              key={idx}
              className="w-[2px] rounded-full transition-transform duration-75"
              style={{
                height: '14px',
                backgroundColor: ringColor,
                opacity: state === 'idle' ? 0.36 : 0.94,
                transform: `scaleY(${val})`,
              }}
            />
          ))}
        </div>
      ) : (
        <div className="mt-2 w-full max-w-md px-2" aria-hidden="true">
          <canvas
            ref={waveCanvasRef}
            className="w-full h-[68px] block pointer-events-none"
          />
        </div>
      )}
    </div>
  );
};
