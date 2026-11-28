'use client';

import React, { useEffect, useState } from 'react';
import { CheckCircle2, Loader2, AlertTriangle, X } from 'lucide-react';
import { subscribeSaveStatus, dismissSaveStatus, SaveStatus } from '@/lib/leadSaveQueue';

/** One clear message for all lead saves: in progress, all saved, or which ones failed. */
export function SaveStatusToast() {
  const [s, setS] = useState<SaveStatus | null>(null);
  useEffect(() => subscribeSaveStatus(setS), []);

  if (!s) return null;
  const visible = s.pending > 0 || s.saved > 0 || s.failed.length > 0;
  if (!visible) return null;

  const total = s.saved + s.failed.length + s.pending;

  let tone = 'bg-slate-900 text-white';
  let icon = <Loader2 className="h-4 w-4 animate-spin" />;
  let text: React.ReactNode = `Saving ${s.pending} change${s.pending === 1 ? '' : 's'}…`;

  if (s.pending === 0 && s.failed.length === 0) {
    tone = 'bg-emerald-600 text-white';
    icon = <CheckCircle2 className="h-4 w-4" />;
    text = s.saved === 1 && s.lastLabel ? s.lastLabel : `All ${s.saved} changes saved`;
  } else if (s.pending === 0 && s.failed.length > 0) {
    tone = 'bg-rose-600 text-white';
    icon = <AlertTriangle className="h-4 w-4" />;
    text = (
      <span>
        {s.saved > 0 ? `${s.saved} saved, ` : ''}
        {s.failed.length} failed and {s.failed.length === 1 ? 'was' : 'were'} put back to the saved value.
        <span className="block text-[11px] font-medium opacity-90 mt-0.5">
          {s.failed
            .slice(0, 3)
            .map((f) => `${f.label}: ${f.message}`)
            .join(' · ')}
          {s.failed.length > 3 ? ` · +${s.failed.length - 3} more` : ''}
        </span>
      </span>
    );
  } else if (total > 1) {
    text = `Saving ${s.pending} of ${total} changes…`;
  }

  return (
    <div className="fixed bottom-20 md:bottom-6 left-1/2 -translate-x-1/2 z-[1100] max-w-[92vw]" role="status" aria-live="polite">
      <div className={`flex items-start gap-2.5 px-4 py-2.5 rounded-xl shadow-2xl text-xs font-bold ${tone}`}>
        <span className="mt-0.5 shrink-0">{icon}</span>
        <div className="min-w-0">{text}</div>
        {s.pending === 0 && (
          <button
            type="button"
            onClick={dismissSaveStatus}
            className="ml-1 p-0.5 rounded hover:bg-white/20 shrink-0 cursor-pointer"
            aria-label="Dismiss"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
