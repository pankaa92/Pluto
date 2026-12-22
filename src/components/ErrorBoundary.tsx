import React from 'react';
import { AlertTriangle, FileCode2, RotateCcw } from 'lucide-react';
import { diagnoseLocally, recordDiagnostic } from '../lib/diagnostics';

interface State {
  hasError: boolean;
  message: string;
  stackHint: string;
}

export class ErrorBoundary extends React.Component<
  { children: React.ReactNode },
  State
> {
  constructor(props: { children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '', stackHint: '' };
  }

  static getDerivedStateFromError(error: Error): State {
    let readable = error.message || 'An unexpected error occurred.';
    try {
      const parsed = JSON.parse(error.message);
      if (parsed && typeof parsed.error === 'string') {
        readable = `${parsed.error} (${parsed.operationType || 'operation'} on ${parsed.path || 'database'})`;
      }
    } catch {
      // Plain error message
    }
    const firstFrame = (error.stack || '')
      .split('\n')
      .map((l) => l.trim())
      .find((l) => l.startsWith('at ') && !l.includes('node_modules')) || '';
    return { hasError: true, message: readable, stackHint: firstFrame };
  }

  componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const firstComponent = (info.componentStack || '').trim().split('\n')[0]?.trim() || '';
    recordDiagnostic({
      category: 'runtime',
      severity: 'critical',
      code: error.name || 'RenderError',
      message: error.message || 'React render crash',
      source: firstComponent || undefined,
    });
  }

  render() {
    if (this.state.hasError) {
      const diag = diagnoseLocally([], `${this.state.message} ${this.state.stackHint}`);
      const primaryFix = diag.whereToFix[0];
      return (
        <div className="min-h-screen bg-[#080D18] text-[#F3F8FF] flex items-center justify-center p-6">
          <div className="max-w-lg w-full jarvis-glass rounded-2xl p-6 space-y-4">
            <div className="flex items-center gap-3 text-[#EF4444]">
              <AlertTriangle className="w-6 h-6 shrink-0" />
              <h2 className="font-display text-lg font-semibold">
                System Recovery Required
              </h2>
            </div>
            <p className="text-sm text-[#91A5BE] leading-relaxed break-words">
              {this.state.message}
            </p>
            {primaryFix && (
              <div className="rounded-xl bg-[#080D18]/80 border border-white/10 p-3.5 space-y-1">
                <div className="flex items-center gap-2 text-xs text-[#75ECFF]">
                  <FileCode2 className="w-3.5 h-3.5 shrink-0" />
                  <code className="font-mono">{primaryFix.file}</code>
                  {primaryFix.area && <span className="text-[#91A5BE]">· {primaryFix.area}</span>}
                </div>
                <p className="text-xs text-[#CBD5E1]">{primaryFix.suggestedCheck}</p>
              </div>
            )}
            <button
              type="button"
              onClick={() => this.setState({ hasError: false, message: '', stackHint: '' })}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#00D9FF] text-[#080D18] text-sm font-semibold hover:bg-[#75ECFF] transition-colors cursor-pointer"
            >
              <RotateCcw className="w-4 h-4" />
              Reload Workspace
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
