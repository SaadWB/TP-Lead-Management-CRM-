import { normalizeCallOutcome, normalizePipelineStage } from '@crm/shared';
import { prisma } from '../config/prisma';
import { ConflictError } from '../utils/errors';
import { localDateTimeToUtc, localDateKey, localTimeHHmm } from '../utils/timezone';

/**
 * One demo at a time across the whole team.
 * A demo occupies DEMO_DURATION_MINUTES; another demo may not START inside that window.
 * Slots are offered every DEMO_STEP_MINUTES between DEMO_FIRST_SLOT and DEMO_LAST_SLOT (local time).
 */
export const DEMO_DURATION_MINUTES = Math.max(15, parseInt(process.env.DEMO_DURATION_MINUTES || '60', 10) || 60);
export const DEMO_STEP_MINUTES = 30;
const DEMO_FIRST_SLOT = process.env.DEMO_FIRST_SLOT || '09:00';
const DEMO_LAST_SLOT = process.env.DEMO_LAST_SLOT || '20:00';

const DEMO_OUTCOME = 'Demo Scheduled';

export interface BookedDemo {
  leadId: string;
  companyName: string;
  at: Date;
  telecallerId: string | null;
  telecallerName: string | null;
}

/** Is this lead (after an update) holding a demo slot? */
export function isDemoBooking(lead: {
  lastCallOutcome?: string | null;
  salesStage?: string | null;
  pipelineStage?: string | null;
}): boolean {
  const stage = normalizePipelineStage(lead.pipelineStage);
  if (stage === 'Closed' || stage === 'Closed Won') return false;
  return normalizeCallOutcome(lead.lastCallOutcome) === DEMO_OUTCOME || lead.salesStage === 'DEMO_SCHEDULED';
}

/** All open demo bookings whose start time lies in [from, to]. */
export async function findBookedDemos(from: Date, to: Date, excludeLeadId?: string): Promise<BookedDemo[]> {
  const rows = await prisma.lead.findMany({
    where: {
      isDeleted: false,
      archivedAt: null,
      convertedAt: null,
      nextFollowUpDate: { gte: from, lte: to },
      ...(excludeLeadId ? { id: { not: excludeLeadId } } : {}),
      OR: [{ lastCallOutcome: { in: [DEMO_OUTCOME, 'Demo Requested', 'Demo Booked'] } }, { salesStage: 'DEMO_SCHEDULED' }],
    },
    select: {
      id: true,
      companyName: true,
      nextFollowUpDate: true,
      pipelineStage: true,
      lastCallOutcome: true,
      salesStage: true,
      assignedTelecaller: { select: { id: true, name: true } },
    },
    orderBy: { nextFollowUpDate: 'asc' },
  });

  return rows
    .filter((r) => r.nextFollowUpDate && isDemoBooking(r))
    .map((r) => ({
      leadId: r.id,
      companyName: r.companyName,
      at: r.nextFollowUpDate as Date,
      telecallerId: r.assignedTelecaller?.id || null,
      telecallerName: r.assignedTelecaller?.name || null,
    }));
}

/** Throws 409 when another lead already has a demo overlapping `at`. */
export async function assertDemoSlotFree(at: Date, leadId: string, tzOffsetMinutes: number): Promise<void> {
  const windowMs = (DEMO_DURATION_MINUTES - 1) * 60000;
  const clashes = await findBookedDemos(new Date(at.getTime() - windowMs), new Date(at.getTime() + windowMs), leadId);
  if (clashes.length === 0) return;
  const c = clashes[0];
  const when = `${localDateKey(c.at, tzOffsetMinutes)} ${localTimeHHmm(c.at, tzOffsetMinutes)}`;
  throw new ConflictError(
    `This demo slot is not available: "${c.companyName}" already has a demo at ${when}. ` +
      `Demos are ${DEMO_DURATION_MINUTES} minutes long; please choose another date or time.`,
    [{ field: 'nextFollowUpDate', code: 'DEMO_SLOT_TAKEN', leadId: c.leadId, at: c.at.toISOString() }]
  );
}

export interface DemoSlot {
  time: string; // HH:mm local
  iso: string; // UTC instant
  status: 'available' | 'booked' | 'blocked' | 'past';
  bookedBy?: { leadId: string; companyName: string; telecallerName: string | null; isMine: boolean };
}

/** Slot grid for one local day, with booked / blocked / past markers. */
export async function getDemoSlotsForDay(
  dateKey: string,
  tzOffsetMinutes: number,
  viewer: { id: string; isAdmin: boolean },
  excludeLeadId?: string
): Promise<{ date: string; durationMinutes: number; stepMinutes: number; slots: DemoSlot[] }> {
  const first = localDateTimeToUtc(dateKey, DEMO_FIRST_SLOT, tzOffsetMinutes);
  const last = localDateTimeToUtc(dateKey, DEMO_LAST_SLOT, tzOffsetMinutes);
  const windowMs = (DEMO_DURATION_MINUTES - 1) * 60000;
  const booked = await findBookedDemos(new Date(first.getTime() - windowMs), new Date(last.getTime() + windowMs), excludeLeadId);
  const now = Date.now();

  const slots: DemoSlot[] = [];
  for (let t = first.getTime(); t <= last.getTime(); t += DEMO_STEP_MINUTES * 60000) {
    const at = new Date(t);
    const exact = booked.find((b) => Math.abs(b.at.getTime() - t) < 60000);
    const overlapping = exact || booked.find((b) => Math.abs(b.at.getTime() - t) <= windowMs);
    let status: DemoSlot['status'] = 'available';
    if (t < now) status = 'past';
    else if (exact) status = 'booked';
    else if (overlapping) status = 'blocked';

    const owner = exact || overlapping;
    const isMine = Boolean(owner && owner.telecallerId === viewer.id);
    slots.push({
      time: localTimeHHmm(at, tzOffsetMinutes),
      iso: at.toISOString(),
      status,
      ...(owner && status !== 'past'
        ? {
            bookedBy: {
              leadId: owner.leadId,
              // Other telecallers' company names stay private; admins see everything
              companyName: isMine || viewer.isAdmin ? owner.companyName : 'Another lead',
              telecallerName: owner.telecallerName,
              isMine,
            },
          }
        : {}),
    });
  }
  return { date: dateKey, durationMinutes: DEMO_DURATION_MINUTES, stepMinutes: DEMO_STEP_MINUTES, slots };
}
