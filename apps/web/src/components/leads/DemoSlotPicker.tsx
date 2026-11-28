'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { Calendar, Loader2, AlertTriangle, CheckCircle2, RefreshCw } from 'lucide-react';
import { api } from '@/lib/apiClient';
import { localDateKey, addDaysToDateKey, formatTimeLabel } from '@/lib/dateUtils';

interface DemoSlot {
  time: string;
  iso: string;
  status: 'available' | 'booked' | 'blocked' | 'past';
  bookedBy?: { leadId: string; companyName: string; telecallerName: string | null; isMine: boolean };
}

interface DemoSlotsResponse {
  date: string;
  durationMinutes: number;
  stepMinutes: number;
  slots: DemoSlot[];
}

interface DemoSlotPickerProps {
  /** Selected demo start (ISO) or null */
  value: string | null;
  /** Called with the ISO of a free slot, or null when nothing valid is selected */
  onChange: (iso: string | null) => void;
  /** The lead being booked (its own current slot is not shown as taken) */
  leadId?: string;
}

/**
 * Calendar-based demo booking. Shows every slot of the chosen day as free, booked, overlapping
 * or past, and only lets the telecaller pick a free one. The server re-checks on save, so two
 * people booking the same slot at the same moment still cannot both succeed.
 */
export function DemoSlotPicker({ value, onChange, leadId }: DemoSlotPickerProps) {
  const today = localDateKey(new Date());
  const [date, setDate] = useState<string>(() => (value ? localDateKey(value) : today) || today);
  const [data, setData] = useState<DemoSlotsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .get<DemoSlotsResponse>('/leads/demo-slots', { date, excludeLeadId: leadId })
      .then((res) => {
        if (!cancelled && res.success && res.data) setData(res.data);
      })
      .catch((err) => {
        if (!cancelled) setError(err?.message || 'Could not load demo slots');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [date, leadId, reloadKey]);

  const selectedSlot = useMemo(
    () => (value && data ? data.slots.find((s) => new Date(s.iso).getTime() === new Date(value).getTime()) : undefined),
    [value, data]
  );

  // If the chosen slot turns out to be taken (someone else just booked it), clear the selection
  useEffect(() => {
    if (selectedSlot && selectedSlot.status !== 'available') onChange(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedSlot?.status]);

  const quickDays = [0, 1, 2, 3, 4, 5, 6].map((n) => addDaysToDateKey(today, n));
  const freeCount = data?.slots.filter((s) => s.status === 'available').length ?? 0;

  return (
    <div className="space-y-3">
      {/* Day selection */}
      <div>
        <label className="text-xs font-bold text-slate-700 flex items-center gap-1.5 mb-1.5">
          <Calendar className="h-3.5 w-3.5 text-sky-600" /> Demo date
        </label>
        <div className="flex flex-wrap gap-1.5">
          {quickDays.map((d) => {
            const dt = new Date(`${d}T00:00:00`);
            const label = d === today ? 'Today' : d === addDaysToDateKey(today, 1) ? 'Tomorrow' : dt.toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric' });
            return (
              <button
                key={d}
                type="button"
                onClick={() => setDate(d)}
                className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold border cursor-pointer ${
                  date === d ? 'bg-sky-600 text-white border-sky-600' : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {label}
              </button>
            );
          })}
          <input
            type="date"
            value={date}
            min={today}
            onChange={(e) => e.target.value && setDate(e.target.value)}
            className="px-2 py-1 rounded-lg text-[11px] font-bold border border-slate-200 bg-white text-slate-700 cursor-pointer"
            aria-label="Pick another date"
          />
        </div>
      </div>

      {/* Slot grid */}
      <div>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-xs font-bold text-slate-700">
            Time slots{data ? ` · ${data.durationMinutes} min each · ${freeCount} free` : ''}
          </span>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="p-1 rounded hover:bg-slate-100 text-slate-500 cursor-pointer"
            title="Refresh availability"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>

        {error ? (
          <div className="p-2.5 rounded-lg bg-rose-50 border border-rose-200 text-[11px] text-rose-700 font-semibold">{error}</div>
        ) : !data ? (
          <div className="flex items-center justify-center py-8 text-slate-400">
            <Loader2 className="h-5 w-5 animate-spin" />
          </div>
        ) : (
          <div className={`grid grid-cols-3 sm:grid-cols-4 gap-1.5 max-h-60 overflow-y-auto pr-1 ${loading ? 'opacity-60' : ''}`}>
            {data.slots.map((slot) => {
              const isSelected = selectedSlot?.iso === slot.iso;
              const base = 'px-1.5 py-2 rounded-lg text-[11px] font-bold border text-center leading-tight';
              if (slot.status === 'available') {
                return (
                  <button
                    key={slot.iso}
                    type="button"
                    onClick={() => onChange(slot.iso)}
                    className={`${base} cursor-pointer ${
                      isSelected
                        ? 'bg-sky-600 text-white border-sky-600 ring-2 ring-sky-300'
                        : 'bg-emerald-50 text-emerald-800 border-emerald-200 hover:bg-emerald-100'
                    }`}
                  >
                    {formatTimeLabel(slot.time)}
                    <span className="block text-[9px] font-semibold opacity-80">{isSelected ? 'Selected' : 'Free'}</span>
                  </button>
                );
              }
              const title =
                slot.status === 'booked'
                  ? `Booked: ${slot.bookedBy?.companyName}${slot.bookedBy?.telecallerName ? ` (${slot.bookedBy.telecallerName})` : ''}`
                  : slot.status === 'blocked'
                    ? `Overlaps the demo for ${slot.bookedBy?.companyName}`
                    : 'Time has passed';
              return (
                <div
                  key={slot.iso}
                  title={title}
                  className={`${base} cursor-not-allowed ${
                    slot.status === 'booked'
                      ? 'bg-rose-50 text-rose-700 border-rose-200'
                      : slot.status === 'blocked'
                        ? 'bg-amber-50 text-amber-700 border-amber-200'
                        : 'bg-slate-50 text-slate-400 border-slate-200 line-through'
                  }`}
                >
                  {formatTimeLabel(slot.time)}
                  <span className="block text-[9px] font-semibold no-underline truncate">
                    {slot.status === 'booked'
                      ? slot.bookedBy?.isMine
                        ? slot.bookedBy.companyName
                        : 'Booked'
                      : slot.status === 'blocked'
                        ? 'Overlaps'
                        : 'Past'}
                  </span>
                </div>
              );
            })}
          </div>
        )}
        <div className="flex flex-wrap gap-3 mt-2 text-[10px] font-semibold text-slate-500">
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-emerald-200" /> Free</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-rose-200" /> Booked</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-amber-200" /> Overlaps a demo</span>
          <span className="flex items-center gap-1"><span className="w-2.5 h-2.5 rounded bg-slate-200" /> Past</span>
        </div>
      </div>

      {data && freeCount === 0 && (
        <div className="p-2.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] text-amber-800 font-semibold flex items-center gap-1.5">
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" /> No free demo slots on this day. Please choose another date.
        </div>
      )}
      {value && selectedSlot?.status === 'available' && (
        <div className="p-2.5 rounded-lg bg-sky-50 border border-sky-200 text-[11px] text-sky-800 font-bold flex items-center gap-1.5">
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" /> Demo slot:{' '}
          {new Date(value).toLocaleString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}
        </div>
      )}
    </div>
  );
}
