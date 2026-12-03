'use client';

import React, { useState, useEffect } from 'react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Select } from '../ui/Select';
import { Input } from '../ui/Input';
import { CALL_OUTCOMES, CallOutcome, TELECALLER_CALL_OUTCOMES, Lead, User, isDemoBookingOutcome } from '@crm/shared';
import { api } from '@/lib/apiClient';
import { PhoneCall, Calendar, UserCheck, Clock } from 'lucide-react';
import { useAuth } from '@/lib/authContext';
import { WhatsAppIcon } from './WhatsAppButton';
import { openWhatsAppChat } from '@/lib/whatsapp';
import { toDatetimeLocalValue, toIsoFromDatetimeLocal, getMinDatetimeLocal } from '@/lib/utils';
import { DateTimePicker } from './DateTimePicker';
import { DemoSlotPicker } from './DemoSlotPicker';
import { useOutcomeRules } from '@/lib/outcomeRules';

interface CallLogModalProps {
  isOpen: boolean;
  onClose: () => void;
  lead: Lead | null;
  onSuccess: (updatedLead: Lead) => void;
}

export function CallLogModal({ isOpen, onClose, lead, onSuccess }: CallLogModalProps) {
  const { user } = useAuth();
  const [outcome, setOutcome] = useState<CallOutcome>('' as CallOutcome);
  const outcomeRules = useOutcomeRules();
  const [notes, setNotes] = useState('');
  const [durationSeconds, setDurationSeconds] = useState('180');
  const [nextFollowUpDate, setNextFollowUpDate] = useState('');
  const [salesmen, setSalesmen] = useState<User[]>([]);
  const [selectedSalesmanId, setSelectedSalesmanId] = useState('');
  const [customOutcomes, setCustomOutcomes] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    if (isOpen) {
      loadSalesmen();
      api.get<{ priorities: string[]; callOutcomes: string[] }>('/leads/custom-options')
        .then((res) => {
          if (res.success && res.data?.callOutcomes) {
            setCustomOutcomes(res.data.callOutcomes);
          }
        })
        .catch(() => {});
      setError('');
      if (lead) {
        // Start empty so the user consciously picks this call's outcome. (It used to start with the
        // lead's PIPELINE stage, e.g. "New Lead", which is not an outcome: the dropdown displayed the
        // first option but submitted "New Lead".)
        setOutcome('' as CallOutcome);
        setNotes('');
        setNextFollowUpDate(lead.nextFollowUpDate ? toDatetimeLocalValue(lead.nextFollowUpDate) : '');
      }
    }
  }, [isOpen, lead]);

  async function loadSalesmen() {
    try {
      const res = await api.get<User[]>('/users', { role: 'SALESMAN', isActive: true });
      if (res.success && res.data) {
        setSalesmen(res.data);
        if (res.data.length > 0) {
          setSelectedSalesmanId(res.data[0].id);
        }
      }
    } catch {
      // ignore
    }
  }

  if (!lead) return null;

  const outcomeRule = outcomeRules.getRule(outcome);
  const isFollowUpOutcome = outcomeRule.requiresDateTime || outcomeRule.requiresNextFollowUp;
  const outcomeList = Array.from(
    new Set([
      ...(outcomeRules.loaded ? outcomeRules.names : [...TELECALLER_CALL_OUTCOMES]),
      ...customOutcomes,
    ])
  ).filter((o) => o && !o.toLowerCase().includes('special inquiry'));
  const isAssignSalesman = outcome === 'Assign to Salesman';

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!lead) return;
    setError('');

    if (!outcome) {
      setError('Please select the call outcome.');
      return;
    }

    // Follow-up date validation
    if (isFollowUpOutcome) {
      if (!nextFollowUpDate) {
        setError(`Please select a Date and Time for ${outcome}.`);
        return;
      }
      const selectedTime = new Date(nextFollowUpDate).getTime();
      if (isNaN(selectedTime) || selectedTime < Date.now() - 60000) {
        setError('Follow-up date and time cannot be in the past.');
        return;
      }
    }

    if (isAssignSalesman && !selectedSalesmanId && !lead.assignedSalesmanId) {
      setError('Please select an active Sales Closer to assign.');
      return;
    }

    setLoading(true);

    try {
      const payload: any = {
        outcome,
        notes,
        durationSeconds: parseInt(durationSeconds, 10) || 0,
        nextFollowUpDate: isFollowUpOutcome ? toIsoFromDatetimeLocal(nextFollowUpDate) : undefined,
        assignedSalesmanId: isAssignSalesman ? selectedSalesmanId : undefined,
      };

      const res = await api.post<{ callLog: any; lead: Lead }>(`/calls/lead/${lead.id}`, payload);
      if (res.success && res.data) {
        onSuccess(res.data.lead);
        onClose();
      }
    } catch (err: any) {
      setError(err.message || 'Failed to log call');
    } finally {
      setLoading(false);
    }
  }

  const nowString = getMinDatetimeLocal();

  return (
    <Modal
      isOpen={isOpen}
      onClose={onClose}
      title={`Log Manual Call: ${lead.companyName}`}
      description={`Contact: ${lead.contactPerson || '-'} (${lead.phone})`}
      maxWidth="md"
    >
      <form onSubmit={handleSubmit} className="space-y-4">
        {error && (
          <div className="p-3 bg-rose-50 border border-rose-200 text-rose-700 text-xs rounded-lg font-medium">
            {error}
          </div>
        )}

        {/* Call Outcome Dropdown - 13 Standard Options + Custom Options */}
        <div className="space-y-1.5">
          <label className="text-xs font-bold text-slate-700">Call Outcome <span className="text-rose-500">*</span></label>
          <select
            value={outcome}
            onChange={(e) => {
              setOutcome(e.target.value as CallOutcome);
              setError('');
            }}
            className="w-full text-xs bg-white border border-slate-300 rounded-xl p-2.5 font-semibold text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary-500/20 focus:border-primary-500"
          >
            <option value="" disabled>
              -- Select call outcome --
            </option>
            {outcomeList.map((opt) => (
              <option key={opt} value={opt}>
                {opt}
              </option>
            ))}
          </select>
        </div>

        {outcome === 'Interested' && (
          <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl text-xs text-emerald-900 flex items-center gap-2">
            <Clock className="h-4 w-4 text-emerald-600 shrink-0" />
            <span>Automatic Rule: Selecting <strong>Interested</strong> will automatically schedule a follow-up for 3 days later.</span>
          </div>
        )}

        {/* WhatsApp Auto-Prompt when Details Requested is chosen */}
        {outcome === 'Details Requested' && (
          <div className="p-3.5 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2 animate-fade-in">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full bg-emerald-100 text-emerald-600 flex items-center justify-center shrink-0">
                  <WhatsAppIcon className="h-4 w-4" />
                </div>
                <div>
                  <h4 className="text-xs font-bold text-emerald-900">Open WhatsApp now?</h4>
                  <p className="text-[11px] text-emerald-700">Prospect requested details. Share info & decks via WhatsApp.</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  openWhatsAppChat({
                    phone: lead.phone,
                    leadId: lead.id,
                    callerName: user?.name,
                  });
                }}
                className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white font-bold text-xs rounded-lg shadow-soft-xs flex items-center justify-center gap-1.5 cursor-pointer shrink-0 min-h-[36px]"
              >
                <WhatsAppIcon className="h-3.5 w-3.5" />
                <span>Open WhatsApp</span>
              </button>
            </div>
          </div>
        )}

        {/* Required Date & Time Picker for Callback Requested and Demo Requested */}
        {isFollowUpOutcome && (
          <div className="p-3.5 bg-sky-50/70 rounded-xl border border-sky-200/80 space-y-2 animate-fade-in">
            {isDemoBookingOutcome(outcome) ? (
              <DemoSlotPicker
                key={lead.id}
                leadId={lead.id}
                value={nextFollowUpDate && new Date(nextFollowUpDate).getTime() > Date.now() ? new Date(nextFollowUpDate).toISOString() : null}
                onChange={(iso) => setNextFollowUpDate(iso || '')}
              />
            ) : (
              <DateTimePicker
                label="Follow-up Date & Time"
                required
                value={nextFollowUpDate}
                onChange={(val) => setNextFollowUpDate(val)}
              />
            )}
            <p className="text-[11px] text-sky-700">
              This lead will automatically be scheduled in your Follow-ups and Today&apos;s Work queue for this date.
            </p>
          </div>
        )}

        {/* Assign to Closer selector */}
        {isAssignSalesman && (
          <div className="p-3.5 bg-teal-50/70 rounded-xl border border-teal-200/80 space-y-2 animate-fade-in">
            <div className="flex items-center gap-1.5 text-xs font-bold text-teal-900">
              <UserCheck className="h-4 w-4 text-teal-600" />
              <span>Select Sales Closer to Handover (Required)</span>
            </div>
            <select
              value={selectedSalesmanId}
              onChange={(e) => setSelectedSalesmanId(e.target.value)}
              className="w-full bg-white border border-teal-300 rounded-lg text-xs text-slate-800 p-2.5 font-semibold focus:outline-none focus:ring-2 focus:ring-teal-500/20"
            >
              {salesmen.length === 0 ? (
                <option value="">No active sales closers found</option>
              ) : (
                salesmen.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name} ({s.email})
                  </option>
                ))
              )}
            </select>
            <p className="text-[11px] text-teal-700">
              The lead will appear on the Closer&apos;s dashboard with Sales Stage &quot;ASSIGNED&quot;.
            </p>
          </div>
        )}

        <div className="space-y-1.5">
          <Input
            label="Call Duration (seconds)"
            type="number"
            value={durationSeconds}
            onChange={(e) => setDurationSeconds(e.target.value)}
            placeholder="e.g. 180"
          />
        </div>

        <div className="space-y-1.5">
          <label className="block text-xs font-semibold text-slate-700">Call Notes & Conversation Details</label>
          <textarea
            rows={3}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder="Key discussion points, procurement requirements, timeline, budget..."
            className="w-full bg-white border border-slate-300 rounded-lg text-xs text-slate-900 p-2.5 focus:outline-none focus:ring-2 focus:ring-sky-500/20 focus:border-sky-600"
          />
        </div>

        <div className="flex items-center justify-end gap-2 pt-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            Cancel
          </Button>
          <Button
            type="submit"
            size="sm"
            loading={loading}
            icon={<PhoneCall className="h-4 w-4" />}
          >
            Submit Call Record
          </Button>
        </div>
      </form>
    </Modal>
  );
}
