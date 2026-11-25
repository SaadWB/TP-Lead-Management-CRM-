import { normalizeCallOutcome } from '@crm/shared';
import { prisma } from '../config/prisma';

/**
 * Turns the outcome the user picked into the value we store.
 * An outcome configured by the admin (e.g. "Second Call Attempt") is kept exactly as configured;
 * only unknown / legacy names go through the fuzzy normalizer.
 */
export async function resolveCallOutcome(raw: string | null | undefined): Promise<string | null | undefined> {
  if (raw === undefined || raw === null) return raw;
  const trimmed = String(raw).trim();
  if (!trimmed) return null;
  try {
    // MySQL default collation is case-insensitive, so "second call attempt" matches too
    const option = await prisma.callOutcomeOption.findFirst({ where: { name: trimmed } });
    if (option) return option.name;
  } catch (err) {
    console.warn('[resolveCallOutcome] option lookup failed, using normalizer:', (err as Error).message);
  }
  return normalizeCallOutcome(trimmed);
}
