'use client';

/**
 * Lead save queue.
 *
 * When a telecaller changes the status of several leads quickly, every change used to fire its own
 * request at the same moment. On Vercel + MySQL that burst exhausted the connection pool, some
 * requests failed, and the rows silently jumped back to the old status.
 *
 * Now every lead edit goes through this queue:
 *  - edits of the SAME lead run strictly in order (the last choice always wins),
 *  - at most MAX_CONCURRENT requests run at once across all leads,
 *  - temporary failures (network, 502/503/504, DB reconnects) are retried with back-off,
 *  - one status summary is published: "Saving 3…", "5 changes saved", "4 saved, 1 failed".
 */

const MAX_CONCURRENT = 3;
const MAX_ATTEMPTS = 3;

export interface SaveFailure {
  leadId: string;
  label: string;
  message: string;
}

export interface SaveStatus {
  pending: number;
  saved: number;
  failed: SaveFailure[];
  lastLabel: string | null;
  /** true once everything in the current batch has finished */
  done: boolean;
}

type Listener = (s: SaveStatus) => void;

let active = 0;
const waiting: (() => void)[] = [];
const leadTails = new Map<string, Promise<unknown>>();
const listeners = new Set<Listener>();
let status: SaveStatus = { pending: 0, saved: 0, failed: [], lastLabel: null, done: true };
let resetTimer: ReturnType<typeof setTimeout> | null = null;

function publish(next: Partial<SaveStatus>) {
  status = { ...status, ...next };
  listeners.forEach((l) => l(status));
}

export function subscribeSaveStatus(listener: Listener): () => void {
  listeners.add(listener);
  listener(status);
  return () => {
    listeners.delete(listener);
  };
}

export function getSaveStatus(): SaveStatus {
  return status;
}

export function dismissSaveStatus(): void {
  if (status.pending > 0) return;
  publish({ saved: 0, failed: [], lastLabel: null, done: true });
}

export function hasPendingSaves(): boolean {
  return status.pending > 0;
}

function acquire(): Promise<void> {
  if (active < MAX_CONCURRENT) {
    active++;
    return Promise.resolve();
  }
  return new Promise((resolve) =>
    waiting.push(() => {
      active++;
      resolve();
    })
  );
}

function release() {
  active--;
  const next = waiting.shift();
  if (next) next();
}

function isTransient(err: any): boolean {
  if (err?.transient) return true;
  const status = err?.status;
  if (status === 0 || status === 502 || status === 503 || status === 504) return true;
  return /network|failed to fetch|temporar|connection was temporarily lost|server is busy/i.test(String(err?.message || ''));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Queue one save for a lead. Resolves with the task result or rejects with the final error
 * (after retries). `label` is shown in the status toast ("Saved: Demo Scheduled").
 */
export function enqueueLeadSave<T>(leadId: string, label: string, task: () => Promise<T>): Promise<T> {
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
  // A new batch starts after the previous summary was shown
  if (status.done) publish({ saved: 0, failed: [], lastLabel: null, done: false, pending: 0 });
  publish({ pending: status.pending + 1, done: false });

  const previous = leadTails.get(leadId) || Promise.resolve();
  const run = previous
    .catch(() => undefined)
    .then(async () => {
      await acquire();
      try {
        for (let attempt = 1; ; attempt++) {
          try {
            return await task();
          } catch (err) {
            if (attempt >= MAX_ATTEMPTS || !isTransient(err)) throw err;
            await sleep(700 * attempt);
          }
        }
      } finally {
        release();
      }
    });

  leadTails.set(leadId, run);

  run.then(
    () => {
      publish({ pending: status.pending - 1, saved: status.saved + 1, lastLabel: label });
    },
    (err: any) => {
      publish({
        pending: status.pending - 1,
        failed: [...status.failed, { leadId, label, message: String(err?.message || 'Save failed') }],
      });
    }
  ).finally(() => {
    if (leadTails.get(leadId) === run) leadTails.delete(leadId);
    if (status.pending === 0) {
      publish({ done: true });
      // Successful batches fade away; failures stay until dismissed
      if (status.failed.length === 0) {
        resetTimer = setTimeout(() => publish({ saved: 0, lastLabel: null }), 3500);
      }
    }
  });

  return run;
}

// Warn before closing the tab while changes are still being saved
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', (e) => {
    if (status.pending > 0) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

/** Publishes the outcome of a bulk request (one request, many leads) through the same toast. */
export function reportBulkResult(saved: number, failures: SaveFailure[], label: string): void {
  if (resetTimer) {
    clearTimeout(resetTimer);
    resetTimer = null;
  }
  publish({
    saved: status.saved + saved,
    failed: [...status.failed, ...failures],
    lastLabel: label,
    done: status.pending === 0,
  });
  if (status.pending === 0 && failures.length === 0) {
    resetTimer = setTimeout(() => publish({ saved: 0, lastLabel: null }), 3500);
  }
}
