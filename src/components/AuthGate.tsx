import React, { useState } from 'react';
import { LogIn, ShieldCheck, Cpu, Mic, Smartphone } from 'lucide-react';
import { JarvisCore } from './JarvisCore';
import { signInWithGoogle } from '../lib/firebase';

export const AuthGate: React.FC = () => {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleLogin = async () => {
    setLoading(true);
    setError(null);
    try {
      await signInWithGoogle();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Sign-in could not be completed. Please try again.'
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#050912] jarvis-grid-backdrop text-[#F3F8FF] flex items-center justify-center p-6">
      <div className="max-w-3xl w-full grid grid-cols-1 md:grid-cols-2 gap-8 items-center hud-panel rounded-2xl p-8 sm:p-10 shadow-2xl">
        <div className="flex flex-col items-center justify-center py-4">
          <JarvisCore state="idle" audioLevel={0.1} compact />
        </div>

        <div className="space-y-6">
          <div>
            <p className="text-xs font-medium tracking-[0.16em] uppercase text-[#00D9FF]">
              Personal Learning &amp; Universal Technology Operator
            </p>
            <h1 className="mt-2 font-display text-3xl font-semibold tracking-tight text-[#F3F8FF] text-balance">
              Sign in to PLUTO
            </h1>
            <p className="mt-1.5 text-xs font-medium text-[#75ECFF]">
              Always Ready. Always Intelligent.
            </p>
            <p className="mt-2 text-sm text-[#91A5BE] leading-relaxed">
              Your personal AI companion and intelligent digital assistant. Synchronize your conversations, personal memory, approved desktop automations, and connected devices securely across web, desktop, and mobile.
            </p>
          </div>

          <div className="space-y-3 text-xs text-[#91A5BE]">
            <div className="flex items-center gap-3">
              <Mic className="w-4 h-4 text-[#00D9FF] shrink-0" />
              <span>Voice-activated natural language & speech synthesis</span>
            </div>
            <div className="flex items-center gap-3">
              <Cpu className="w-4 h-4 text-[#3478F6] shrink-0" />
              <span>Hybrid cloud & local AI planning with tool execution</span>
            </div>
            <div className="flex items-center gap-3">
              <Smartphone className="w-4 h-4 text-[#75ECFF] shrink-0" />
              <span>Multi-platform device sync & safety approval gates</span>
            </div>
          </div>

          {error && (
            <div className="rounded-lg bg-[#EF4444]/10 border border-[#EF4444]/30 px-3.5 py-2.5 text-xs text-[#FCA5A5]">
              {error}
            </div>
          )}

          <button
            type="button"
            onClick={handleLogin}
            disabled={loading}
            className="w-full inline-flex items-center justify-center gap-2.5 px-5 py-3 rounded-xl bg-[#00D9FF] text-[#080D18] font-semibold text-sm hover:bg-[#75ECFF] transition-colors disabled:opacity-60 cursor-pointer"
          >
            <LogIn className="w-4 h-4" />
            {loading ? 'Connecting…' : 'Continue with Google'}
          </button>

          <div className="flex items-center gap-2 text-[11px] text-[#91A5BE]">
            <ShieldCheck className="w-3.5 h-3.5 text-[#22C55E] shrink-0" />
            <span>Private data isolated per verified account</span>
          </div>
        </div>
      </div>
    </div>
  );
};
