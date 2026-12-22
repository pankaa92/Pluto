import React, { useEffect, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  Check,
  CheckCircle2,
  Copy,
  FileCode2,
  Loader2,
  Search,
  Trash2,
} from 'lucide-react';
import {
  clearDiagnostics,
  diagnoseLocally,
  requestSmartDiagnosis,
  subscribeDiagnostics,
  type DiagnosisReport,
  type DiagnosticEvent,
} from '../lib/diagnostics';

function formatAgo(ts: number): string {
  const sec = Math.max(0, Math.round((Date.now() - ts) / 1000));
  if (sec < 60) return `${sec}s ago`;
  const min = Math.round(sec / 60);
  if (min < 60) return `${min}m ago`;
  return `${Math.round(min / 60)}h ago`;
}

export const DiagnosticsPanel: React.FC = () => {
  const [events, setEvents] = useState<DiagnosticEvent[]>([]);
  const [note, setNote] = useState('');
  const [report, setReport] = useState<DiagnosisReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    return subscribeDiagnostics((next) => setEvents(next));
  }, []);

  const handleDiagnose = async () => {
    setLoading(true);
    try {
      const res = await requestSmartDiagnosis(note);
      setReport(res);
    } catch {
      setReport(diagnoseLocally(events, note));
    } finally {
      setLoading(false);
    }
  };

  const handleCopy = async () => {
    const active = report || diagnoseLocally(events, note);
    const lines = [
      `PLUTO Diagnosis (${active.analyzedBy === 'ai' ? 'AI-Assisted' : 'Offline Heuristic'})`,
      `Severity: ${active.severity}`,
      `Issue: ${active.summary}`,
      `Root Cause: ${active.rootCause}`,
      '',
      'Where To Fix:',
      ...active.whereToFix.map(
        (f) => `- ${f.file}${f.area ? ` (${f.area})` : ''}: ${f.reason} — Check: ${f.suggestedCheck}`
      ),
      ...(active.nextSteps.length > 0 ? ['', 'Next Steps:', ...active.nextSteps.map((s) => `- ${s}`)] : []),
    ];
    try {
      await navigator.clipboard.writeText(lines.join('\n'));
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleClear = () => {
    clearDiagnostics();
    setReport(null);
  };

  const severityStyles = (sev: DiagnosisReport['severity']) => {
    if (sev === 'critical') return 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#FCA5A5]';
    if (sev === 'warning') return 'border-[#F59E0B]/40 bg-[#F59E0B]/10 text-[#FCD34D]';
    return 'border-[#00D9FF]/30 bg-[#00D9FF]/10 text-[#75ECFF]';
  };

  return (
    <section className="jarvis-glass rounded-2xl p-5 sm:p-6 space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-[#00D9FF]/15 border border-[#00D9FF]/30 flex items-center justify-center text-[#00D9FF]">
            <Activity className="w-5 h-5" />
          </div>
          <div>
            <h3 className="font-display text-base font-semibold text-[#F3F8FF]">
              Self-Diagnostics &amp; Fix Advisor
            </h3>
            <p className="text-xs text-[#91A5BE]">
              Identifies what went wrong and exactly which file or setting needs a fix (never edits code automatically).
            </p>
          </div>
        </div>
        {events.length > 0 && (
          <button
            type="button"
            onClick={handleClear}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-white/10 text-xs text-[#91A5BE] hover:text-[#F3F8FF] hover:bg-white/5 transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" />
            Clear ({events.length})
          </button>
        )}
      </div>

      <div className="flex flex-col sm:flex-row gap-2.5">
        <input
          type="text"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder="Optional: describe what happened (e.g., mic stopped after wake word on phone)"
          className="flex-1 px-3.5 py-2.5 rounded-xl bg-[#080D18]/80 border border-white/10 text-sm text-[#F3F8FF] placeholder-[#64748B] focus:outline-none focus:border-[#00D9FF]/50"
        />
        <button
          type="button"
          onClick={() => void handleDiagnose()}
          disabled={loading}
          className="inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-[#00D9FF] text-[#080D18] text-sm font-semibold hover:bg-[#75ECFF] disabled:opacity-60 transition-colors cursor-pointer shrink-0"
        >
          {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
          {loading ? 'Analyzing…' : 'Diagnose Issue'}
        </button>
      </div>

      {report && (
        <div className={`rounded-xl border p-4 space-y-3 ${severityStyles(report.severity)}`}>
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              {report.severity === 'info' ? (
                <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" />
              ) : (
                <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              )}
              <div className="space-y-1">
                <p className="text-sm font-semibold text-[#F3F8FF]">{report.summary}</p>
                <p className="text-xs text-[#CBD5E1] leading-relaxed">{report.rootCause}</p>
              </div>
            </div>
            <button
              type="button"
              onClick={() => void handleCopy()}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-white/10 hover:bg-white/15 text-[11px] font-medium text-[#F3F8FF] shrink-0 cursor-pointer"
            >
              {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
              {copied ? 'Copied' : 'Copy'}
            </button>
          </div>

          {report.whereToFix.length > 0 && (
            <div className="space-y-2 pt-2 border-t border-white/10">
              <p className="text-[11px] uppercase tracking-wider font-semibold text-[#91A5BE]">
                Where Fix Is Needed
              </p>
              {report.whereToFix.map((loc, idx) => (
                <div
                  key={`${loc.file}-${idx}`}
                  className="rounded-lg bg-[#080D18]/70 border border-white/10 p-3 space-y-1"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <FileCode2 className="w-3.5 h-3.5 text-[#00D9FF] shrink-0" />
                    <code className="font-mono text-[#75ECFF]">{loc.file}</code>
                    {loc.area && <span className="text-[#91A5BE]">· {loc.area}</span>}
                  </div>
                  <p className="text-xs text-[#CBD5E1]">{loc.reason}</p>
                  {loc.suggestedCheck && (
                    <p className="text-[11px] text-[#91A5BE]">
                      Check: {loc.suggestedCheck}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}

          {report.nextSteps.length > 0 && (
            <ul className="space-y-1 pt-1 text-xs text-[#CBD5E1] list-disc list-inside">
              {report.nextSteps.map((step, i) => (
                <li key={i}>{step}</li>
              ))}
            </ul>
          )}

          <p className="text-[10px] text-[#91A5BE]">
            Analyzed via {report.analyzedBy === 'ai' ? 'Gemini Diagnostics' : 'Offline Heuristic Rules'}
          </p>
        </div>
      )}

      {events.length > 0 ? (
        <div className="space-y-2">
          <p className="text-[11px] uppercase tracking-wider font-semibold text-[#91A5BE]">
            Recent Captured Events
          </p>
          <div className="max-h-56 overflow-y-auto space-y-1.5 pr-1">
            {events.slice(0, 12).map((ev) => (
              <div
                key={ev.id}
                className="rounded-lg bg-[#080D18]/60 border border-white/10 px-3 py-2 flex items-start justify-between gap-3"
              >
                <div className="min-w-0 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="uppercase font-semibold text-[#00D9FF]">{ev.category}</span>
                    {ev.code && <span className="text-[#91A5BE]">{ev.code}</span>}
                    {ev.device && <span className="text-[#64748B]">{ev.device}</span>}
                    {ev.count > 1 && <span className="text-[#FCD34D]">×{ev.count}</span>}
                  </div>
                  <p className="text-xs text-[#E2E8F0] break-words">{ev.message}</p>
                  {ev.source && <p className="text-[10px] font-mono text-[#64748B]">{ev.source}</p>}
                </div>
                <span className="text-[10px] text-[#64748B] shrink-0">{formatAgo(ev.ts)}</span>
              </div>
            ))}
          </div>
        </div>
      ) : (
        <p className="text-xs text-[#64748B]">
          No errors logged in this session. Any API, mic, Live Call, TTS, or runtime failure will appear here automatically.
        </p>
      )}
    </section>
  );
};
