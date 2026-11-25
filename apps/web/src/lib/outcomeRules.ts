'use client';

import { useMemo } from 'react';
import { TELECALLER_CALL_OUTCOMES } from '@crm/shared';
import { useSWRData } from '@/lib/apiCache';

/**
 * Behaviour of a call outcome. Built-in outcomes have fixed rules; outcomes added by the admin
 * in Settings → Pipeline & Outcomes (e.g. "Second Call Attempt") carry their own flags.
 * Previously only the built-in names were checked in the UI, so picking a custom outcome that
 * the admin marked "requires date & time" was rejected by the server and the dropdown snapped back.
 */
export interface OutcomeRule {
  name: string;
  requiresDateTime: boolean;
  requiresNextFollowUp: boolean;
  closesLead: boolean;
  suggestedPipelineStage?: string | null;
}

const BUILT_IN: Record<string, Omit<OutcomeRule, 'name'>> = {
  'call back later': { requiresDateTime: true, requiresNextFollowUp: false, closesLead: false },
  'demo scheduled': { requiresDateTime: true, requiresNextFollowUp: false, closesLead: false },
  'demo interested': { requiresDateTime: false, requiresNextFollowUp: true, closesLead: false },
  'details requested': { requiresDateTime: false, requiresNextFollowUp: true, closesLead: false },
  'demo completed': { requiresDateTime: false, requiresNextFollowUp: true, closesLead: false },
  'decision pending': { requiresDateTime: false, requiresNextFollowUp: true, closesLead: false },
  'not interested': { requiresDateTime: false, requiresNextFollowUp: false, closesLead: true },
  'wrong number': { requiresDateTime: false, requiresNextFollowUp: false, closesLead: true },
};

interface OptionsResponse {
  callOutcomes?: {
    name: string;
    isActive: boolean;
    order?: number;
    suggestedPipelineStage?: string | null;
    flags?: { requiresDateTime?: boolean; requiresNextFollowUp?: boolean; closesLead?: boolean };
  }[];
}

export function useOutcomeRules() {
  const { data } = useSWRData<OptionsResponse>('/options');

  return useMemo(() => {
    const rules = new Map<string, OutcomeRule>();
    Object.entries(BUILT_IN).forEach(([key, r]) => {
      const name = TELECALLER_CALL_OUTCOMES.find((o) => o.toLowerCase() === key) || key;
      rules.set(key, { name, ...r });
    });

    const configured = (data?.callOutcomes || [])
      .slice()
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    configured.forEach((o) => {
      const key = o.name.trim().toLowerCase();
      const builtIn = BUILT_IN[key];
      rules.set(key, {
        name: o.name,
        requiresDateTime: Boolean(o.flags?.requiresDateTime) || Boolean(builtIn?.requiresDateTime),
        requiresNextFollowUp: Boolean(o.flags?.requiresNextFollowUp) || Boolean(builtIn?.requiresNextFollowUp),
        closesLead: Boolean(o.flags?.closesLead) || Boolean(builtIn?.closesLead),
        suggestedPipelineStage: o.suggestedPipelineStage ?? null,
      });
    });

    /** Active outcome names in admin order (falls back to the built-in list). */
    const activeNames = configured.filter((o) => o.isActive).map((o) => o.name);
    const names = activeNames.length > 0 ? activeNames : [...TELECALLER_CALL_OUTCOMES];

    function getRule(name: string | null | undefined): OutcomeRule {
      const key = (name || '').trim().toLowerCase();
      return (
        rules.get(key) || {
          name: name || '',
          requiresDateTime: false,
          requiresNextFollowUp: false,
          closesLead: false,
        }
      );
    }

    return { names, getRule, loaded: Boolean(data) };
  }, [data]);
}
