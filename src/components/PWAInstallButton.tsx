import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { Download, ExternalLink, Share, Smartphone, WifiOff, X } from 'lucide-react';
import { useOnlineStatus, usePWAInstall } from '../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  compact?: boolean;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({ compact = false }) => {
  const { isInstallable, isInstalled, isIOS, isInIframe, install } = usePWAInstall();
  const [showGuide, setShowGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const handleClick = () => {
    if (isInstallable) {
      void install();
      return;
    }
    setShowGuide(true);
  };

  return (
    <>
      <button
        type="button"
        onClick={handleClick}
        title={isInstallable ? 'Install PLUTO App' : 'Install PLUTO on Phone or Desktop'}
        aria-label="Install PLUTO App"
        className={`inline-flex items-center gap-1.5 rounded-lg border transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
          compact ? 'min-h-[40px] px-2.5 py-1.5 text-xs' : 'px-3 py-1.5 text-xs'
        } ${
          isInstallable
            ? 'bg-[#00D9FF] text-[#050912] border-[#00D9FF] font-semibold hover:bg-[#75ECFF]'
            : 'bg-[#0A1324] border-[#00D9FF]/25 text-[#75ECFF] hover:border-[#00D9FF]/55 font-medium'
        }`}
      >
        <Download className="w-3.5 h-3.5 shrink-0" />
        <span>{compact ? 'Install' : 'Install App'}</span>
      </button>

      {showGuide &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            className="fixed inset-0 z-[9999] flex items-center justify-center bg-black/75 backdrop-blur-sm p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-install-title"
            onClick={() => setShowGuide(false)}
          >
            <div
              className="w-full max-w-sm rounded-2xl bg-[#0A1222] border border-[#00D9FF]/30 p-5 text-left shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-9 h-9 rounded-xl bg-[#00D9FF]/15 border border-[#00D9FF]/30 flex items-center justify-center shrink-0">
                  <Smartphone className="w-4 h-4 text-[#75ECFF]" />
                </div>
                <div>
                  <h3 id="pwa-install-title" className="font-display text-base font-semibold text-[#F3F8FF]">
                    Install PLUTO App
                  </h3>
                  <p className="text-xs text-[#91A5BE]">Add PLUTO to your home screen</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowGuide(false)}
                aria-label="Close install instructions"
                className="p-1.5 rounded-lg text-[#91A5BE] hover:text-[#F3F8FF] hover:bg-[#0F1E36] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isInIframe && (
              <div className="mt-4 rounded-xl bg-[#0F1E36] border border-[#00D9FF]/25 p-3 space-y-2">
                <p className="text-xs text-[#F3F8FF] leading-relaxed">
                  First open PLUTO in a direct browser tab so your phone or desktop browser can install it.
                </p>
                <a
                  href={typeof window !== 'undefined' ? window.location.href : '/'}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-[#00D9FF] text-[#050912] text-xs font-semibold hover:bg-[#75ECFF] transition-colors"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  Open Full Tab to Install
                </a>
              </div>
            )}

            <div className="mt-4 space-y-2.5 text-xs text-[#91A5BE] leading-relaxed">
              {isIOS ? (
                <>
                  <p className="text-[#F3F8FF] font-medium">On iPhone / iPad (Safari):</p>
                  <p className="flex items-center gap-2">
                    <Share className="w-3.5 h-3.5 text-[#00D9FF] shrink-0" />
                    <span>1. Tap the Share button in Safari&apos;s toolbar.</span>
                  </p>
                  <p>2. Scroll down and tap &ldquo;Add to Home Screen&rdquo;.</p>
                </>
              ) : (
                <>
                  <p className="text-[#F3F8FF] font-medium">On Android Chrome or Desktop:</p>
                  <p>1. Open the browser menu (or address bar install icon).</p>
                  <p>2. Tap &ldquo;Install app&rdquo; or &ldquo;Add to Home screen&rdquo;.</p>
                </>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowGuide(false)}
              className="mt-5 w-full min-h-[42px] rounded-xl bg-[#0F1E36] border border-[#00D9FF]/25 text-xs font-medium text-[#F3F8FF] hover:border-[#00D9FF]/50 cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>,
          document.body
        )}
    </>
  );
};

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();

  if (isOnline) return null;

  return (
    <div
      role="status"
      className="fixed bottom-4 left-4 z-50 flex items-center gap-2 rounded-xl bg-[#F59E0B] px-3.5 py-2 text-xs font-semibold text-[#050912] shadow-lg"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0" />
      <span>Offline Mode — Cached shell &amp; device voice active</span>
    </div>
  );
};
