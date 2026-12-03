'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { api } from './apiClient';

interface CacheEntry<T> {
  data: T;
  timestamp: number;
}

// Global in-memory cache map
const memoryCache = new Map<string, CacheEntry<any>>();
const listeners = new Map<string, Set<(data: any) => void>>();

/*
 * Lead mutation tracking.
 * A background re-fetch that STARTED before a lead was edited returns the old row.
 * Applying it blindly made dropdowns "jump back" to the previous status for a moment
 * (or permanently, if the response arrived last). We remember when each lead was last
 * changed locally and which leads have a save in flight, and keep the local version
 * of those rows when merging server lists.
 */
const leadMutationAt = new Map<string, number>();
const pendingLeadSaves = new Map<string, number>();

/** In-flight GETs per cache key (deduplicates parallel fetches) and latest applied request time. */
const inflightRequests = new Map<string, { promise: Promise<any>; startedAt: number }>();
const lastAppliedRequestAt = new Map<string, number>();

export function beginLeadMutation(leadId: string): void {
  if (!leadId) return;
  pendingLeadSaves.set(leadId, (pendingLeadSaves.get(leadId) || 0) + 1);
  leadMutationAt.set(leadId, Date.now());
}

export function endLeadMutation(leadId: string): void {
  if (!leadId) return;
  const n = (pendingLeadSaves.get(leadId) || 1) - 1;
  if (n <= 0) pendingLeadSaves.delete(leadId);
  else pendingLeadSaves.set(leadId, n);
  leadMutationAt.set(leadId, Date.now());
}

function isLeadArray(data: any): data is any[] {
  return Array.isArray(data) && (data.length === 0 || (data[0] && typeof data[0] === 'object' && 'companyName' in data[0]));
}

/** Keeps locally-edited lead rows when a stale server list arrives. */
function mergeStaleSafe(key: string, fresh: any, requestStartedAt: number): any {
  if (!isLeadArray(fresh)) return fresh;
  const existing = memoryCache.get(key)?.data;
  if (!Array.isArray(existing) || existing.length === 0) return fresh;
  const localById = new Map<string, any>();
  existing.forEach((l: any) => l?.id && localById.set(l.id, l));
  let changed = false;
  const merged = fresh.map((row: any) => {
    const id = row?.id;
    if (!id) return row;
    const editedAt = leadMutationAt.get(id) || 0;
    if (pendingLeadSaves.has(id) || editedAt > requestStartedAt) {
      const local = localById.get(id);
      if (local) {
        changed = true;
        return { ...row, ...local };
      }
    }
    return row;
  });
  return changed ? merged : fresh;
}

/** Runs a GET once per key at a time and ignores responses older than one already applied. */
export async function fetchIntoCache<T>(key: string, endpoint: string, params?: Record<string, any>): Promise<T | undefined> {
  const running = inflightRequests.get(key);
  if (running) return running.promise;
  const startedAt = Date.now();
  const promise = (async () => {
    try {
      const res = await api.get<T>(endpoint, params);
      if (!res.success || res.data === undefined) return undefined;
      if ((lastAppliedRequestAt.get(key) || 0) > startedAt) {
        // A newer response is already in the cache; never overwrite it with older data
        return memoryCache.get(key)?.data as T | undefined;
      }
      lastAppliedRequestAt.set(key, startedAt);
      const merged = mergeStaleSafe(key, res.data, startedAt);
      setMemoryCache(key, merged);
      return merged as T;
    } finally {
      inflightRequests.delete(key);
    }
  })();
  inflightRequests.set(key, { promise, startedAt });
  return promise;
}

export function getCacheKey(endpoint: string, params?: Record<string, any>): string {
  if (!params) return endpoint;
  const sorted = Object.entries(params)
    .filter(([_, v]) => v !== undefined && v !== null && v !== '')
    .sort(([a], [b]) => a.localeCompare(b));
  return `${endpoint}?${new URLSearchParams(sorted as any).toString()}`;
}

const SESSION_CACHE_PREFIX = 'crm_c:';

/*
 * Writing a list of thousands of leads to sessionStorage takes tens of milliseconds and blocks the
 * page. It used to happen on EVERY single lead edit (and once per lead during bulk updates), which
 * froze the screen. Writes are now batched: at most one write per cache key every 400 ms.
 */
const persistTimers = new Map<string, ReturnType<typeof setTimeout>>();
function persistSoon(key: string): void {
  if (typeof window === 'undefined') return;
  const existing = persistTimers.get(key);
  if (existing) clearTimeout(existing);
  persistTimers.set(
    key,
    setTimeout(() => {
      persistTimers.delete(key);
      const entry = memoryCache.get(key);
      if (!entry) return;
      try {
        sessionStorage.setItem(SESSION_CACHE_PREFIX + key, JSON.stringify(entry));
      } catch {
        // ignore storage quota errors
      }
    }, 400)
  );
}

export function setMemoryCache<T>(key: string, data: T): void {
  memoryCache.set(key, { data, timestamp: Date.now() });
  persistSoon(key);
  const set = listeners.get(key);
  if (set) {
    set.forEach((fn) => fn(data));
  }
}

export const mutateCache = setMemoryCache;

export function getMemoryCache<T>(key: string, maxAgeMs = 600000): T | undefined {
  const entry = memoryCache.get(key);
  if (entry) {
    if (Date.now() - entry.timestamp > maxAgeMs) {
      memoryCache.delete(key);
      return undefined;
    }
    return entry.data;
  }
  // Fallback to session storage for instant 0ms restoration across page transitions
  if (typeof window !== 'undefined') {
    try {
      const stored = sessionStorage.getItem(SESSION_CACHE_PREFIX + key);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Date.now() - parsed.timestamp <= maxAgeMs) {
          memoryCache.set(key, parsed);
          return parsed.data;
        } else {
          sessionStorage.removeItem(SESSION_CACHE_PREFIX + key);
        }
      }
    } catch {
      // ignore JSON parse or storage errors
    }
  }
  return undefined;
}

export function invalidateCache(prefix?: string): void {
  if (!prefix) {
    memoryCache.clear();
    if (typeof window !== 'undefined') {
      try {
        const keys = Object.keys(sessionStorage);
        keys.forEach((k) => {
          if (k.startsWith(SESSION_CACHE_PREFIX)) sessionStorage.removeItem(k);
        });
      } catch {}
      window.dispatchEvent(new CustomEvent('crm:cache-invalidated', { detail: { prefix: '' } }));
    }
    return;
  }
  const toDelete: string[] = [];
  memoryCache.forEach((_, k) => {
    if (k.startsWith(prefix)) {
      toDelete.push(k);
    }
  });
  toDelete.forEach((k) => memoryCache.delete(k));
  if (typeof window !== 'undefined') {
    try {
      const targetPref = SESSION_CACHE_PREFIX + prefix;
      const keys = Object.keys(sessionStorage);
      keys.forEach((k) => {
        if (k.startsWith(targetPref)) sessionStorage.removeItem(k);
      });
    } catch {}
    window.dispatchEvent(new CustomEvent('crm:cache-invalidated', { detail: { prefix } }));
  }
}

/**
 * Prepend newly created lead into all active cached queries in 0ms.
 */
export function prependCachedLead(lead: any): void {
  if (!lead || !lead.id) return;
  memoryCache.forEach((entry, key) => {
    if (key.startsWith('/leads') && Array.isArray(entry.data)) {
      if (!entry.data.some((l: any) => l.id === lead.id)) {
        const nextList = [lead, ...entry.data];
        entry.data = nextList;
        entry.timestamp = Date.now();
        const set = listeners.get(key);
        if (set) {
          set.forEach((fn) => fn(nextList));
        }
      }
    }
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('crm:lead-created', { detail: { lead } }));
  }
}

/**
 * Remove deleted lead from all active cached queries in 0ms.
 */
export function removeCachedLead(leadId: string): void {
  if (!leadId) return;
  memoryCache.forEach((entry, key) => {
    if (key.startsWith('/leads') && Array.isArray(entry.data)) {
      const nextList = entry.data.filter((l: any) => l.id !== leadId);
      entry.data = nextList;
      entry.timestamp = Date.now();
      const set = listeners.get(key);
      if (set) {
        set.forEach((fn) => fn(nextList));
      }
    }
  });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('crm:lead-deleted', { detail: { leadId } }));
  }
}

/**
 * Fast in-place cache mutation for leads:
 * Updates the lead in all cached queries in 0ms without clearing cache or triggering full page re-fetches.
 */
export function updateCachedLead(updatedLead: any): void {
  if (!updatedLead || !updatedLead.id) return;
  updateCachedLeads([updatedLead]);
}

/**
 * Merges many updated leads into every cached list in ONE pass per list (bulk updates used to
 * copy and re-serialize the whole list once per lead).
 */
export function updateCachedLeads(updatedLeads: any[]): void {
  const valid = (updatedLeads || []).filter((l) => l && l.id);
  if (valid.length === 0) return;
  const now = Date.now();
  const byId = new Map<string, any>();
  valid.forEach((l) => {
    leadMutationAt.set(l.id, now);
    byId.set(l.id, { ...(byId.get(l.id) || {}), ...l });
  });

  memoryCache.forEach((entry, key) => {
    if (key.startsWith('/leads') && Array.isArray(entry.data)) {
      let changed = false;
      const nextList = entry.data.map((item: any) => {
        const upd = item && byId.get(item.id);
        if (!upd) return item;
        changed = true;
        return { ...item, ...upd };
      });
      if (!changed) return;
      entry.data = nextList;
      entry.timestamp = now;
      persistSoon(key);
      listeners.get(key)?.forEach((fn) => fn(nextList));
    } else if (key.startsWith('/leads/') && entry.data && byId.has(entry.data.id)) {
      const nextItem = { ...entry.data, ...byId.get(entry.data.id) };
      entry.data = nextItem;
      entry.timestamp = now;
      listeners.get(key)?.forEach((fn) => fn(nextItem));
    }
  });

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('crm:lead-updated', { detail: { leads: Array.from(byId.values()) } }));
  }
}

/**
 * Optimistic local edit of a lead in every cached list (and the open drawer) without a network call.
 */
export function patchCachedLead(leadId: string, patch: Record<string, any>): void {
  if (!leadId) return;
  updateCachedLead({ ...patch, id: leadId });
}

/**
 * Instantly retrieve a lead from memory cache (either from `/leads/:id` or any cached lead array).
 * Returns undefined if not yet present in cache.
 */
export function findLeadInCache(leadId: string): any | undefined {
  if (!leadId) return undefined;
  const direct = getMemoryCache<any>(`/leads/${leadId}`, 60000);
  if (direct) return direct;
  for (const [key, entry] of memoryCache.entries()) {
    if (key.startsWith('/leads') && Array.isArray(entry.data)) {
      const match = entry.data.find((l: any) => l?.id === leadId);
      if (match) return match;
    }
  }
  return undefined;
}

/**
 * useSWRData hook for instant navigation with Stale-While-Revalidate caching.
 * Revisiting any page renders cached data instantly (0ms) and refreshes in background.
 */
export function useSWRData<T>(
  endpoint: string | null,
  params?: Record<string, any>,
  options: { revalidateOnFocus?: boolean; ttlMs?: number } = {}
) {
  const cacheKey = endpoint ? getCacheKey(endpoint, params) : null;
  const cached = cacheKey ? getMemoryCache<T>(cacheKey) : undefined;

  const [data, setData] = useState<T | undefined>(cached);
  const [loading, setLoading] = useState<boolean>(!cached && !!endpoint);
  const [error, setError] = useState<Error | null>(null);

  const fetcherRef = useRef<() => Promise<void>>();

  const fetchData = useCallback(async (isSilent = false) => {
    if (!endpoint || !cacheKey) return;
    if (!isSilent && !getMemoryCache(cacheKey)) {
      setLoading(true);
    }
    setError(null);
    try {
      const result = await fetchIntoCache<T>(cacheKey, endpoint, params);
      if (result !== undefined) {
        setData(result);
      }
    } catch (err: any) {
      setError(err);
    } finally {
      setLoading(false);
    }
  }, [endpoint, cacheKey, JSON.stringify(params)]);

  fetcherRef.current = fetchData;

  useEffect(() => {
    if (!cacheKey) return;

    // 1. Sync with memory cache if available
    const existing = getMemoryCache<T>(cacheKey);
    if (existing !== undefined) {
      setData(existing);
      setLoading(false);
      // Background revalidation
      fetchData(true);
    } else {
      fetchData(false);
    }

    // 2. Subscribe to cache updates from mutations
    const listener = (newData: T) => {
      setData(newData);
    };
    if (!listeners.has(cacheKey)) {
      listeners.set(cacheKey, new Set());
    }
    listeners.get(cacheKey)!.add(listener);

    // 3. React to cache invalidation events
    const handleInvalidation = (e: Event) => {
      const customEvent = e as CustomEvent<{ prefix?: string }>;
      const prefix = customEvent.detail?.prefix;
      if (!prefix || cacheKey.startsWith(prefix)) {
        fetchData(true);
      }
    };
    window.addEventListener('crm:cache-invalidated', handleInvalidation);

    // 4. React to window focus for real-time freshness
    const handleFocus = () => {
      if (options.revalidateOnFocus !== false) {
        fetchData(true);
      }
    };
    window.addEventListener('focus', handleFocus);

    // 5. In-place sync on instant lead update
    const handleLeadUpdated = (e: Event) => {
      const detail = (e as CustomEvent<{ lead?: any; leads?: any[] }>).detail || {};
      const list = detail.leads || (detail.lead ? [detail.lead] : []);
      if (list.length === 0) return;
      const byId = new Map<string, any>(list.filter((l) => l && l.id).map((l) => [l.id, l]));
      setData((prev: any) => {
        if (!prev) return prev;
        if (Array.isArray(prev)) {
          let changed = false;
          const next = prev.map((item: any) => {
            const upd = item && byId.get(item.id);
            if (!upd) return item;
            changed = true;
            return { ...item, ...upd };
          });
          return (changed ? next : prev) as any;
        }
        const upd = byId.get(prev.id);
        return upd ? ({ ...prev, ...upd } as any) : prev;
      });
    };
    window.addEventListener('crm:lead-updated', handleLeadUpdated);

    return () => {
      listeners.get(cacheKey)?.delete(listener);
      window.removeEventListener('crm:cache-invalidated', handleInvalidation);
      window.removeEventListener('focus', handleFocus);
      window.removeEventListener('crm:lead-updated', handleLeadUpdated);
    };
  }, [cacheKey, fetchData, options.revalidateOnFocus]);

  const mutate = useCallback(
    (updater?: T | ((prev: T | undefined) => T)) => {
      if (!cacheKey) return;
      if (updater === undefined) {
        return fetchData(true);
      }
      setData((prev) => {
        const next = typeof updater === 'function' ? (updater as any)(prev) : updater;
        setMemoryCache(cacheKey, next);
        return next;
      });
    },
    [cacheKey, fetchData]
  );

  const refresh = useCallback(() => {
    return fetchData(false);
  }, [fetchData]);

  return { data, loading, error, mutate, refresh };
}
