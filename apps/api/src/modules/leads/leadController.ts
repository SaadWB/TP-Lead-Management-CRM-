import { Request, Response, NextFunction } from 'express';
import {
  createLeadSchema,
  updateLeadSchema,
  updateStageSchema,
  updateSalesStageSchema,
  bulkPrioritySchema,
  bulkDeleteSchema,
  Priority,
  PipelineStage,
  USER_ROLES,
  normalizeCallOutcome,
  normalizePipelineStage,
  getSuggestedPipelineForOutcome,
  TELECALLER_CALL_OUTCOMES,
  isDemoBookingOutcome,
} from '@crm/shared';
import { leadRepository, LeadFilterOptions } from '../../repositories/leadRepository';
import { userRepository, areUserIdsEquivalent } from '../../repositories/userRepository';
import { activityRepository } from '../../repositories/activityRepository';
import { notificationService } from '../../services/notificationService';
import { assignmentHistoryRepository } from '../../repositories/assignmentHistoryRepository';
import { prisma } from '../../config/prisma';
import { auditLogRepository } from '../../repositories/auditLogRepository';
import { ForbiddenError, NotFoundError, BadRequestError } from '../../utils/errors';
import { sendSuccess } from '../../utils/response';
import { resolveCallOutcome } from '../../utils/outcomes';
import { getTzOffsetMinutes, localDateKey, addDaysToKey, localDateTimeToUtc, isValidDateKey, localTimeHHmm } from '../../utils/timezone';
import { scheduleFollowUpTask } from '../../services/followUpScheduler';
import { assertDemoSlotFree, isDemoBooking, getDemoSlotsForDay } from '../../services/demoSlots';

/**
 * Enforces role-based lead isolation.
 * Throws ForbiddenError if user is not authorized to access lead.
 */
function assertLeadAccess(user: Express.Request['user'], lead: { assignedTelecallerId?: string | null; assignedSalesmanId?: string | null }): void {
  if (!user) {
    throw new ForbiddenError('Unauthorized');
  }
  if (user.role === USER_ROLES.SUPER_ADMIN) {
    return; // Super Admin has global access
  }
  if (user.role === USER_ROLES.TELECALLER) {
    if (!areUserIdsEquivalent(lead.assignedTelecallerId, user.id)) {
      throw new ForbiddenError('You are not authorized to access this lead.');
    }
    return;
  }
  if (user.role === USER_ROLES.SALESMAN) {
    if (!areUserIdsEquivalent(lead.assignedSalesmanId, user.id)) {
      throw new ForbiddenError('You are not authorized to access this lead.');
    }
    return;
  }
  throw new ForbiddenError('Unauthorized role');
}

export async function listLeads(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const user = req.user!;
    const filter: LeadFilterOptions = {
      search: req.query.search as string | undefined,
      pipelineStage: req.query.pipelineStage as string | undefined,
      lastCallOutcome: req.query.lastCallOutcome as string | undefined,
      salesStage: req.query.salesStage as string | undefined,
      priority: req.query.priority as Priority | undefined,
      leadSource: req.query.leadSource as string | undefined,
      excludeWebsiteLeads: req.query.excludeWebsiteLeads === 'true',
      followUpStatus: req.query.followUpStatus as any,
      kpi: req.query.kpi as string | undefined,
      dateField: req.query.dateField as any,
      fromDate: req.query.fromDate as string | undefined,
      toDate: req.query.toDate as string | undefined,
      sortBy: req.query.sortBy as any,
      sortOrder: req.query.sortOrder as any,
      page: req.query.page ? parseInt(req.query.page as string, 10) : 1,
      // Hard cap protects the DB from unbounded requests (limit=0 used to mean "everything")
      limit: Math.min(5000, Math.max(1, req.query.limit ? parseInt(req.query.limit as string, 10) || 150 : 150)),
      hasFollowUp: req.query.hasFollowUp === 'true',
      slim: req.query.view === 'table',
      tzOffsetMinutes: getTzOffsetMinutes(req),
    };

    // Strict role-based query enforcement
    if (user.role === USER_ROLES.TELECALLER) {
      filter.assignedTelecallerId = user.id;
    } else if (user.role === USER_ROLES.SALESMAN) {
      filter.assignedSalesmanId = user.id;
    } else if (user.role === USER_ROLES.SUPER_ADMIN) {
      // Super Admin can filter by any telecaller or salesman
      if (req.query.assignedTelecallerId) {
        filter.assignedTelecallerId = req.query.assignedTelecallerId as string;
      }
      if (req.query.assignedSalesmanId) {
        filter.assignedSalesmanId = req.query.assignedSalesmanId as string;
      }
      if (req.query.isUnassigned === 'true') {
        filter.isUnassigned = true;
      }
    }

    const { leads, total } = await leadRepository.findMany(filter);
    sendSuccess(res, leads, undefined, 200, {
      page: filter.page,
      limit: filter.limit,
      total,
      totalPages: Math.ceil(total / (filter.limit || 50)),
    });
  } catch (error) {
    next(error);
  }
}

export async function getLeadById(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const lead = await leadRepository.findById(req.params.id);
    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    assertLeadAccess(req.user, lead);
    sendSuccess(res, lead);
  } catch (error) {
    next(error);
  }
}

export async function createLead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    // Only Super Admin is permitted to create new leads
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN) {
      throw new ForbiddenError('Lead creation is restricted to Super Admin users only.');
    }

    const data = createLeadSchema.parse(req.body);

    const newLead = await leadRepository.create({
      companyName: data.companyName,
      serviceProduct: data.serviceProduct || '',
      contactPerson: data.contactPerson || '',
      alternateName: data.alternateName || null,
      phone: data.phone,
      email: data.email || null,
      alternatePhone: data.alternatePhone || null,
      website: data.website || null,
      city: null, // Removed from single-lead creation
      state: null, // Removed from single-lead creation
      priority: data.priority as Priority,
      pipelineStage: (data.pipelineStage || 'New Lead') as PipelineStage,
      notes: data.notes || null,
      leadSource: data.leadSource || null,
      leadSourceOther: data.leadSourceOther || null,
      assignedTelecallerId: data.assignedTelecallerId || null,
      assignedSalesmanId: data.assignedSalesmanId || null,
      createdById: req.user!.id,
      callAttempts: 0,
    });

    // Record activity with lead source in history
    let sourceNote = '';
    if (data.leadSource) {
      sourceNote = data.leadSourceOther
        ? ` with Lead Source set to "${data.leadSource}" (${data.leadSourceOther})`
        : ` with Lead Source set to "${data.leadSource}"`;
    }

    await activityRepository.create({
      leadId: newLead.id,
      userId: req.user!.id,
      type: 'LEAD_CREATED',
      description: `Lead created by ${req.user!.name}${sourceNote}`,
    });

    // Record assignment history and notify if assigned
    if (data.assignedTelecallerId) {
      await assignmentHistoryRepository.create({
        leadId: newLead.id,
        assignedById: req.user!.id,
        previousUserId: null,
        newUserId: data.assignedTelecallerId,
        roleType: 'TELECALLER',
        handoverSummary: 'Assigned during lead creation',
      });

      if (data.assignedTelecallerId !== req.user!.id) {
        await notificationService.notifyLeadAssignment(
          data.assignedTelecallerId,
          newLead.id,
          newLead.companyName,
          newLead.contactPerson || '-',
          req.user!.name
        );
      }
    } else if (data.assignedSalesmanId) {
      await assignmentHistoryRepository.create({
        leadId: newLead.id,
        assignedById: req.user!.id,
        previousUserId: null,
        newUserId: data.assignedSalesmanId,
        roleType: 'SALESMAN',
        handoverSummary: 'Assigned during lead creation',
      });
    }

    sendSuccess(res, newLead, 'Lead created successfully', 201);
  } catch (error) {
    next(error);
  }
}

export async function updateLead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const lead = await leadRepository.findById(req.params.id, { includeRelations: false });
    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    assertLeadAccess(req.user, lead);

    const data = updateLeadSchema.parse(req.body);

    // Mass assignment prevention: only Super Admin can reassign; Super Admin and Telecaller can update priority
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN && req.user!.role !== USER_ROLES.TELECALLER) {
      if (data.priority !== undefined) {
        throw new ForbiddenError('You do not have permission to update lead priority.');
      }
    }
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN) {
      if (data.assignedTelecallerId !== undefined || data.assignedSalesmanId !== undefined) {
        throw new ForbiddenError('Only Super Admin can reassign leads.');
      }
    }

    const patchData: any = {};
    for (const [key, val] of Object.entries(data)) {
      if (val !== undefined) {
        patchData[key] = val;
      }
    }
    if (patchData.pipelineStage && patchData.pipelineStage !== lead.pipelineStage) {
      patchData.lastStatusUpdatedAt = new Date().toISOString();
      const normStage = normalizePipelineStage(patchData.pipelineStage);
      if (
        normStage === 'Closed' ||
        normStage === 'Closed Won' ||
        patchData.pipelineStage === 'Closed' ||
        patchData.pipelineStage === 'Closed Won'
      ) {
        patchData.nextFollowUpDate = null;
        try {
          await prisma.followUpTask.updateMany({
            where: { leadId: lead.id, status: 'PENDING' },
            data: { status: 'COMPLETED', completedAt: new Date() },
          });
        } catch (taskErr) {
          console.warn('[updateLead] Task completion notice:', taskErr);
        }
      }
    }

    // Rescheduling a demo (or turning a lead into a demo) must not double-book a slot
    {
      const finalOutcome = data.lastCallOutcome !== undefined ? data.lastCallOutcome : lead.lastCallOutcome;
      const finalDate = data.nextFollowUpDate !== undefined ? data.nextFollowUpDate : lead.nextFollowUpDate;
      const finalStage = data.pipelineStage !== undefined ? data.pipelineStage : lead.pipelineStage;
      const finalSales = (data as any).salesStage !== undefined ? (data as any).salesStage : lead.salesStage;
      const dateChanged =
        data.nextFollowUpDate !== undefined &&
        (lead.nextFollowUpDate ? new Date(lead.nextFollowUpDate).getTime() : null) !==
          (data.nextFollowUpDate ? new Date(data.nextFollowUpDate).getTime() : null);
      const becameDemo = data.lastCallOutcome !== undefined && data.lastCallOutcome !== lead.lastCallOutcome;
      if (
        finalDate &&
        (dateChanged || becameDemo) &&
        isDemoBooking({ lastCallOutcome: finalOutcome, salesStage: finalSales, pipelineStage: finalStage })
      ) {
        await assertDemoSlotFree(new Date(finalDate), lead.id, getTzOffsetMinutes(req));
      }
    }

    const updated = await leadRepository.update(req.params.id, patchData);

    // Keep the follow-up task list in sync with the lead's single next follow-up date
    if (data.nextFollowUpDate !== undefined) {
      const prevIso = lead.nextFollowUpDate ? new Date(lead.nextFollowUpDate).toISOString() : null;
      const nextIso = data.nextFollowUpDate ? new Date(data.nextFollowUpDate).toISOString() : null;
      if (prevIso !== nextIso) {
        try {
          if (nextIso) {
            await scheduleFollowUpTask({
              leadId: lead.id,
              assignedUserId: lead.assignedTelecallerId || req.user!.id,
              followUpIso: nextIso,
              taskType: 'FOLLOW_UP',
              notes: data.nextAction || lead.nextAction || 'Follow-up scheduled',
              tzOffsetMinutes: getTzOffsetMinutes(req),
            });
            await activityRepository.create({
              leadId: lead.id,
              userId: req.user!.id,
              type: 'FOLLOW_UP_SCHEDULED',
              description: `Next follow-up set by ${req.user!.name}`,
              metadata: { followUpDate: nextIso, previousFollowUpDate: prevIso },
            });
          } else {
            await prisma.followUpTask.updateMany({
              where: { leadId: lead.id, status: 'PENDING' },
              data: { status: 'CANCELLED' },
            });
          }
        } catch (taskErr) {
          console.warn('[updateLead] Follow-up task sync notice:', taskErr);
        }
      }
    }

    // Track telecaller assignment change
    if (data.assignedTelecallerId !== undefined && data.assignedTelecallerId !== lead.assignedTelecallerId) {
      const prevId = lead.assignedTelecallerId;
      const newId = data.assignedTelecallerId;
      if (newId) {
        await assignmentHistoryRepository.create({
          leadId: lead.id,
          assignedById: req.user!.id,
          previousUserId: prevId || null,
          newUserId: newId,
          roleType: 'TELECALLER',
          handoverSummary: 'Assigned by Super Admin',
        });
      }

      if (newId) {
        const targetUser = await userRepository.findById(newId);
        await activityRepository.create({
          leadId: lead.id,
          userId: req.user!.id,
          type: prevId ? 'LEAD_REASSIGNED' : 'LEAD_ASSIGNED',
          description: `Telecaller changed to ${targetUser?.name || 'Assigned'} by ${req.user!.name}`,
        });
        if (targetUser) {
          notificationService.notifyLeadAssignment(
            targetUser.id,
            lead.id,
            lead.companyName,
            lead.contactPerson || '-',
            req.user!.name
          ).catch(console.error);
        }
      } else {
        await activityRepository.create({
          leadId: lead.id,
          userId: req.user!.id,
          type: 'LEAD_REASSIGNED',
          description: `Lead unassigned from telecaller by ${req.user!.name}`,
        });
      }
    }

    // Track sales closer assignment change
    if (data.assignedSalesmanId !== undefined && data.assignedSalesmanId !== lead.assignedSalesmanId) {
      const prevId = lead.assignedSalesmanId;
      const newId = data.assignedSalesmanId;
      if (newId) {
        await assignmentHistoryRepository.create({
          leadId: lead.id,
          assignedById: req.user!.id,
          previousUserId: prevId || null,
          newUserId: newId,
          roleType: 'SALESMAN',
          handoverSummary: 'Assigned to Sales Closer by Super Admin',
        });
      }

      if (newId) {
        const targetUser = await userRepository.findById(newId);
        await activityRepository.create({
          leadId: lead.id,
          userId: req.user!.id,
          type: prevId ? 'LEAD_REASSIGNED' : 'LEAD_ASSIGNED',
          description: `Sales Closer assigned to ${targetUser?.name || 'Sales Closer'} by ${req.user!.name}`,
        });
      }
    }

    // Track lead source change in lead history
    try {
      if (data.leadSource !== undefined && data.leadSource !== lead.leadSource) {
        const detail = data.leadSourceOther ? ` (${data.leadSourceOther})` : '';
        await activityRepository.create({
          leadId: lead.id,
          userId: req.user!.id,
          type: 'NOTE_ADDED',
          description: `Lead Source set to "${data.leadSource || '-'}"${detail} by ${req.user!.name}`,
        });
      } else if (data.assignedTelecallerId === undefined && data.assignedSalesmanId === undefined) {
        await activityRepository.create({
          leadId: lead.id,
          userId: req.user!.id,
          type: 'NOTE_ADDED',
          description: `Lead details updated by ${req.user!.name}`,
        });
      }
    } catch (actErr) {
      console.warn('[updateLead] Activity log notice:', actErr);
    }

    sendSuccess(res, updated, 'Lead updated successfully');
  } catch (error) {
    next(error);
  }
}

export async function restoreLead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN) {
      throw new ForbiddenError('Only Super Admin can restore leads.');
    }
    const lead = await leadRepository.findById(req.params.id, { includeRelations: false });
    if (!lead) throw new NotFoundError('Lead not found');

    await leadRepository.restore(req.params.id);
    await activityRepository.create({
      leadId: lead.id,
      userId: req.user!.id,
      type: 'NOTE_ADDED',
      description: `Lead restored by ${req.user!.name}`,
    });

    await auditLogRepository.create({
      userId: req.user!.id,
      action: 'LEAD_RESTORED',
      entity: 'LEAD',
      entityId: lead.id,
      details: { companyName: lead.companyName },
    });

    sendSuccess(res, { id: req.params.id }, 'Lead restored successfully');
  } catch (error) {
    next(error);
  }
}

export async function updateLeadPriority(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN && req.user!.role !== USER_ROLES.TELECALLER) {
      throw new ForbiddenError('You do not have permission to update lead priority.');
    }
    const lead = await leadRepository.findById(req.params.id, { includeRelations: false });
    if (!lead) throw new NotFoundError('Lead not found');

    assertLeadAccess(req.user, lead);

    const { priority } = req.body;
    if (!priority || !['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(priority)) {
      throw new BadRequestError('Invalid priority value. Must be LOW, MEDIUM, HIGH, or URGENT.');
    }

    const updated = await leadRepository.update(req.params.id, { priority });
    await activityRepository.create({
      leadId: lead.id,
      userId: req.user!.id,
      type: 'NOTE_ADDED',
      description: `Priority updated to ${priority} by ${req.user!.name}`,
    });

    sendSuccess(res, updated, 'Priority updated successfully');
  } catch (error) {
    next(error);
  }
}

export async function bulkUpdatePriority(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN && req.user!.role !== USER_ROLES.TELECALLER) {
      throw new ForbiddenError('You do not have permission to bulk update lead priorities.');
    }
    const data = bulkPrioritySchema.parse(req.body);
    const updatedCount = await leadRepository.bulkUpdatePriority(data.leadIds, data.priority as Priority);

    for (const leadId of data.leadIds) {
      await activityRepository.create({
        leadId,
        userId: req.user!.id,
        type: 'NOTE_ADDED',
        description: `Priority bulk updated to ${data.priority} by ${req.user!.name}`,
      });
    }

    sendSuccess(res, { updatedCount }, `Successfully updated priority for ${updatedCount} leads`);
  } catch (error) {
    next(error);
  }
}

export async function deleteLead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN) {
      throw new ForbiddenError('Only Super Admin can delete leads.');
    }
    const lead = await leadRepository.findById(req.params.id, { includeRelations: false });
    if (!lead) throw new NotFoundError('Lead not found');

    await leadRepository.delete(req.params.id);
    await activityRepository.create({
      leadId: lead.id,
      userId: req.user!.id,
      type: 'NOTE_ADDED',
      description: `Lead deleted by ${req.user!.name}`,
    });

    await auditLogRepository.create({
      userId: req.user!.id,
      action: 'LEAD_DELETED',
      entity: 'LEAD',
      entityId: lead.id,
      details: { companyName: lead.companyName },
    });

    sendSuccess(res, { id: req.params.id }, 'Lead deleted successfully');
  } catch (error) {
    next(error);
  }
}

export async function bulkDeleteLeads(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.user!.role !== USER_ROLES.SUPER_ADMIN) {
      throw new ForbiddenError('Only Super Admin can bulk delete leads.');
    }
    const data = bulkDeleteSchema.parse(req.body);
    const deletedCount = await leadRepository.bulkDelete(data.leadIds);

    for (const leadId of data.leadIds) {
      await activityRepository.create({
        leadId,
        userId: req.user!.id,
        type: 'NOTE_ADDED',
        description: `Lead deleted in bulk by ${req.user!.name}`,
      });
    }

    sendSuccess(res, { deletedCount }, `Successfully deleted ${deletedCount} leads`);
  } catch (error) {
    next(error);
  }
}

/**
 * Core of a pipeline / call-outcome update for ONE lead. Shared by the single update endpoint and
 * the bulk endpoint so both follow exactly the same rules (access, required dates, demo slots,
 * follow-up tasks, activity log).
 */
export async function performLeadStageUpdate(req: Request, leadId: string, body: any): Promise<{ updated: any; targetPipeline: string | undefined }> {
    // ?view=table: the caller only needs the row, so skip returning the full history
    const slim = req.query?.view === 'table';
    const lead = await leadRepository.findById(leadId, { includeRelations: false });
    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    // Role check: Closer cannot change the Telecaller's Call Outcome
    if (req.user!.role === USER_ROLES.SALESMAN) {
      throw new ForbiddenError("Closer cannot change the Telecaller's Call Outcome.");
    }

    assertLeadAccess(req.user, lead);

    const data = updateStageSchema.parse(body);
    const oldStage = lead.pipelineStage;
    const oldOutcome = lead.lastCallOutcome;

    let targetOutcome: string | null | undefined = data.lastCallOutcome !== undefined ? data.lastCallOutcome : undefined;
    let targetPipeline: string | undefined = data.pipelineStage;

    // If outcome is provided, keep configured outcomes exactly; normalize only legacy names
    if (targetOutcome) {
      targetOutcome = await resolveCallOutcome(targetOutcome);
    }

    // Pipeline status must stay as selected/current; do not automatically overwrite when selecting call outcome
    if (data.pipelineStage) {
      targetPipeline = data.pipelineStage;
    } else {
      targetPipeline = oldStage;
    }

    // Validation rules for specific stage transitions
    if (
      (targetPipeline === 'Assign to Salesman' || targetPipeline === 'ASSIGNED_TO_SALESMAN') &&
      !data.assignedSalesmanId &&
      !lead.assignedSalesmanId
    ) {
      throw new BadRequestError('Assigning to Salesman requires selecting an active Sales Closer.');
    }

    // Check if target pipeline is closing the lead
    const isClosingPipeline =
      targetPipeline === 'Closed' ||
      targetPipeline === 'Closed Won' ||
      targetPipeline?.toLowerCase() === 'closed' ||
      targetPipeline?.toLowerCase() === 'closed won' ||
      targetPipeline?.toLowerCase() === 'lost' ||
      normalizePipelineStage(targetPipeline) === 'Closed' ||
      normalizePipelineStage(targetPipeline) === 'Closed Won';

    const isOutcomeChanged =
      data.lastCallOutcome !== undefined &&
      data.lastCallOutcome !== null &&
      targetOutcome !== oldOutcome;

    // Dynamic & Fallback Rules for outcome flags:
    let followUpDate: string | undefined = data.nextFollowUpDate || (data as any).meetingDate || (body as any)?.followUpDate;
    const outcomeOption = targetOutcome
      ? await prisma.callOutcomeOption.findFirst({ where: { name: targetOutcome } })
      : null;

    const requiresDateTime =
      outcomeOption?.requiresDateTime ||
      targetOutcome === 'Call Back Later' ||
      targetOutcome === 'Demo Scheduled';

    const requiresNextFollowUp =
      outcomeOption?.requiresNextFollowUp ||
      targetOutcome === 'Demo Interested' ||
      targetOutcome === 'Details Requested' ||
      targetOutcome === 'Demo Completed' ||
      targetOutcome === 'Decision Pending';

    const closesLead =
      isClosingPipeline ||
      outcomeOption?.closesLead ||
      targetOutcome === 'Not Interested' ||
      targetOutcome === 'Wrong Number';

    // Outcome date validation only applies if outcome is being actively changed and lead is NOT being closed
    if (!isClosingPipeline && isOutcomeChanged) {
      if (requiresDateTime) {
        if (!followUpDate) {
          throw new BadRequestError(`Date and time are required when selecting "${targetOutcome}".`);
        }
        const parsedTime = new Date(followUpDate).getTime();
        if (isNaN(parsedTime) || parsedTime < Date.now() - 60000) {
          throw new BadRequestError('Date and time cannot be in the past.');
        }
      } else if (requiresNextFollowUp) {
        if (!followUpDate && !lead.nextFollowUpDate) {
          throw new BadRequestError(`Next follow-up date is required for "${targetOutcome}".`);
        }
      }
    }

    if (closesLead) {
      followUpDate = undefined;
    }

    // One demo per slot across the team: block double booking
    const finalOutcome = targetOutcome !== undefined ? targetOutcome : oldOutcome;
    if (
      !closesLead &&
      followUpDate &&
      isDemoBooking({ lastCallOutcome: finalOutcome, salesStage: lead.salesStage, pipelineStage: targetPipeline })
    ) {
      const demoAt = new Date(followUpDate);
      const previousAt = lead.nextFollowUpDate ? new Date(lead.nextFollowUpDate).getTime() : null;
      if (!isNaN(demoAt.getTime()) && previousAt !== demoAt.getTime()) {
        await assertDemoSlotFree(demoAt, lead.id, getTzOffsetMinutes(req));
      }
    }


    const now = new Date();
    const updatePayload: any = {
      lastStatusUpdatedAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
    };

    if (targetPipeline) {
      updatePayload.pipelineStage = targetPipeline;
    }
    if (targetOutcome !== undefined) {
      updatePayload.lastCallOutcome = targetOutcome;
    }

    if (
      targetOutcome === 'No Answer' ||
      targetOutcome === 'Busy' ||
      targetOutcome === 'Call Cut' ||
      targetOutcome === 'Connected – Discussed'
    ) {
      updatePayload.lastContactDate = now.toISOString();
      updatePayload.callAttempts = (lead.callAttempts || 0) + 1;
    }

    if (isClosingPipeline || closesLead || targetPipeline === 'Closed') {
      updatePayload.nextFollowUpDate = null;
      try {
        await prisma.followUpTask.updateMany({
          where: { leadId: lead.id, status: 'PENDING' },
          data: { status: 'COMPLETED', completedAt: now },
        });
      } catch (taskErr) {
        console.warn('[updateLeadStage] Follow-up task completion notice:', taskErr);
      }
    } else if (followUpDate) {
      updatePayload.nextFollowUpDate = followUpDate;
    }

    if (data.nextAction !== undefined) {
      updatePayload.nextAction = data.nextAction;
    }

    if (data.notes) {
      updatePayload.notes = lead.notes
        ? `${lead.notes}\n[${localDateKey(now, getTzOffsetMinutes(req))}]: ${data.notes}`
        : data.notes;
    }

    // Handover to Sales Closer
    if (data.assignedSalesmanId) {
      const salesman = await userRepository.findById(data.assignedSalesmanId);
      if (!salesman || salesman.role !== USER_ROLES.SALESMAN || !salesman.isActive) {
        throw new BadRequestError('Invalid or inactive salesman selected');
      }

      updatePayload.assignedSalesmanId = data.assignedSalesmanId;
      updatePayload.salesStage = 'ASSIGNED'; // Automatically set Sales Stage to ASSIGNED

      // Create Assignment History record
      await assignmentHistoryRepository.create({
        leadId: lead.id,
        assignedById: req.user!.id,
        previousUserId: lead.assignedSalesmanId || lead.assignedTelecallerId,
        newUserId: data.assignedSalesmanId,
        roleType: 'SALESMAN',
        handoverSummary: data.handoverSummary || null,
      });

      // Notify Salesman
      await notificationService.notifyLeadAssignment(
        data.assignedSalesmanId,
        lead.id,
        lead.companyName,
        lead.contactPerson || '-',
        req.user!.name
      );
    } else if (
      (targetPipeline === 'Assign to Salesman' || targetOutcome === 'Assign to Salesman') &&
      lead.assignedSalesmanId
    ) {
      updatePayload.salesStage = lead.salesStage || 'ASSIGNED';
    }

    // Schedule task if follow-up date was set (safely wrapped so task failures never block status updates).
    // Only one pending task per lead: older pending tasks are superseded.
    if (followUpDate && !closesLead) {
      try {
        await scheduleFollowUpTask({
          leadId: lead.id,
          assignedUserId: req.user!.id,
          followUpIso: followUpDate,
          taskType:
            isDemoBookingOutcome(targetOutcome) || targetOutcome === 'Demo Interested' || targetPipeline === 'Demo'
              ? 'DEMO'
              : 'CALL',
          notes: data.notes || `Scheduled follow-up for ${targetOutcome || targetPipeline}`,
          tzOffsetMinutes: getTzOffsetMinutes(req),
        });
      } catch (err) {
        console.warn('[updateLeadStage] Follow-up task creation notice:', err);
      }
    }

    // Won / Converted
    if (
      (targetPipeline === 'Closed' && targetOutcome === 'Converted') ||
      targetPipeline === 'Closed Won' ||
      targetOutcome === 'Won' ||
      targetOutcome === 'Converted'
    ) {
      updatePayload.pipelineStage = 'Closed Won';
      updatePayload.salesStage = 'CONVERTED';
      updatePayload.convertedAt = new Date().toISOString();
      updatePayload.nextFollowUpDate = null;
      if (data.dealValue) updatePayload.dealValue = data.dealValue;
    }

    // Lost / Reason
    if (data.lostReason) {
      updatePayload.lostReason = data.lostReason;
      updatePayload.lostNotes = data.lostNotes || null;
    }

    const updated = await leadRepository.update(lead.id, updatePayload, { slim });

    // Record stage transition activity (safely wrapped so activity failures never block status updates)
    try {
      const activityDesc = `Pipeline set to "${targetPipeline}"${targetOutcome ? `, Outcome: "${targetOutcome}"` : ''} by ${req.user!.name}.${
        data.notes ? ` Notes: ${data.notes}` : ''
      }${data.handoverSummary ? ` (Summary: ${data.handoverSummary})` : ''}${followUpDate ? ` (Follow-up: ${followUpDate})` : ''}`;

      const rawMetadata = {
        oldStage,
        oldOutcome,
        newPipeline: targetPipeline,
        newOutcome: targetOutcome,
        handoverSummary: data.handoverSummary || null,
        followUpDate: followUpDate || null,
        notes: data.notes || null,
      };

      await activityRepository.create({
        leadId: lead.id,
        userId: req.user!.id,
        type: 'STAGE_CHANGED',
        description: activityDesc,
        metadata: JSON.parse(JSON.stringify(rawMetadata)),
      });
    } catch (actErr) {
      console.warn('[updateLeadStage] Activity recording notice:', actErr);
    }

    return { updated, targetPipeline };
}

export async function updateLeadStage(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { updated, targetPipeline } = await performLeadStageUpdate(req, req.params.id, req.body);
    sendSuccess(res, updated, `Pipeline updated to ${targetPipeline}`);
  } catch (error) {
    next(error);
  }
}

/**
 * POST /leads/bulk-stage  { leadIds: string[], pipelineStage?, lastCallOutcome?, nextFollowUpDate?, nextAction? }
 *
 * Fast path for updating many leads at once. The previous version ran the full single-lead update
 * for every lead in turn (~10 queries each), so 50 leads took 10-25 s and could hit Vercel's
 * function time limit. Now:
 *   1. all leads are loaded in ONE query and every rule is checked in memory,
 *   2. all valid leads are written in ONE transaction (a few updateMany/createMany statements),
 *   3. the saved rows are read back in ONE query and returned.
 * Leads that break a rule are reported individually; the rest are saved together.
 */
export async function bulkUpdateLeadStage(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const startedAt = Date.now();
    const leadIds: string[] = Array.isArray(req.body?.leadIds)
      ? Array.from(new Set((req.body.leadIds as unknown[]).filter((id): id is string => typeof id === 'string' && id.length > 0)))
      : [];
    if (leadIds.length === 0) throw new BadRequestError('Select at least one lead.');
    if (leadIds.length > 500) throw new BadRequestError('You can update at most 500 leads at once.');
    if (req.user!.role === USER_ROLES.SALESMAN) {
      throw new ForbiddenError("Closer cannot change the Telecaller's Call Outcome.");
    }

    const { leadIds: _ignored, ...payload } = req.body || {};
    const data = updateStageSchema.parse(payload);
    if (!data.pipelineStage && !data.lastCallOutcome) {
      throw new BadRequestError('Choose a pipeline stage or call outcome to apply.');
    }
    if (data.assignedSalesmanId) {
      throw new BadRequestError('Hand leads over to a closer one at a time.');
    }

    const tz = getTzOffsetMinutes(req);
    const now = new Date();

    // ---- rules that are the same for every lead: resolved ONCE ----
    const targetOutcome = data.lastCallOutcome ? await resolveCallOutcome(data.lastCallOutcome) : undefined;
    if (targetOutcome && isDemoBooking({ lastCallOutcome: targetOutcome })) {
      throw new BadRequestError('Demos must be booked one lead at a time so each gets its own free slot.');
    }
    const outcomeOption = targetOutcome
      ? await prisma.callOutcomeOption.findFirst({ where: { name: targetOutcome } })
      : null;
    const requiresDateTime = Boolean(outcomeOption?.requiresDateTime) || targetOutcome === 'Call Back Later';
    const requiresNextFollowUp =
      Boolean(outcomeOption?.requiresNextFollowUp) ||
      ['Demo Interested', 'Details Requested', 'Demo Completed', 'Decision Pending'].includes(targetOutcome || '');
    const outcomeCloses =
      Boolean(outcomeOption?.closesLead) || targetOutcome === 'Not Interested' || targetOutcome === 'Wrong Number';
    const outcomeWins = targetOutcome === 'Converted' || targetOutcome === 'Won';
    const countsAsAttempt = ['No Answer', 'Busy', 'Call Cut', 'Connected – Discussed'].includes(targetOutcome || '');

    let followUpDate: Date | null = null;
    const rawFollowUp = data.nextFollowUpDate || (data as any).meetingDate;
    if (rawFollowUp) {
      followUpDate = new Date(rawFollowUp);
      if (isNaN(followUpDate.getTime()) || followUpDate.getTime() < Date.now() - 60000) {
        throw new BadRequestError('Date and time cannot be in the past.');
      }
    }

    const isClosingStage = (stage?: string | null) => {
      if (!stage) return false;
      const low = stage.toLowerCase();
      const norm = normalizePipelineStage(stage);
      return low === 'closed' || low === 'closed won' || low === 'lost' || norm === 'Closed' || norm === 'Closed Won';
    };

    // ---- load every lead in ONE query and validate in memory ----
    const rows = await prisma.lead.findMany({
      where: { id: { in: leadIds }, isDeleted: false },
      select: {
        id: true,
        companyName: true,
        pipelineStage: true,
        lastCallOutcome: true,
        nextFollowUpDate: true,
        salesStage: true,
        assignedTelecallerId: true,
        assignedSalesmanId: true,
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));

    const failed: { id: string; companyName?: string; message: string }[] = [];
    type Group = { ids: string[]; closes: boolean; wins: boolean };
    const groups = new Map<string, Group>();
    const okLeads: typeof rows = [];

    for (const id of leadIds) {
      const lead = byId.get(id);
      if (!lead) {
        failed.push({ id, message: 'Lead not found (it may have been deleted).' });
        continue;
      }
      try {
        assertLeadAccess(req.user, lead);
      } catch {
        failed.push({ id, companyName: lead.companyName, message: 'This lead is not assigned to you.' });
        continue;
      }
      const targetPipeline = data.pipelineStage || lead.pipelineStage;
      const closingPipeline = isClosingStage(targetPipeline);
      const outcomeChanged = targetOutcome !== undefined && targetOutcome !== lead.lastCallOutcome;
      if (!closingPipeline && outcomeChanged) {
        if (requiresDateTime && !followUpDate) {
          failed.push({ id, companyName: lead.companyName, message: `"${targetOutcome}" needs a date & time.` });
          continue;
        }
        if (requiresNextFollowUp && !followUpDate && !lead.nextFollowUpDate) {
          failed.push({ id, companyName: lead.companyName, message: `"${targetOutcome}" needs a next follow-up date.` });
          continue;
        }
      }
      const closes = closingPipeline || outcomeCloses;
      const finalOutcome = targetOutcome !== undefined ? targetOutcome : lead.lastCallOutcome;
      if (!closes && followUpDate && isDemoBooking({ lastCallOutcome: finalOutcome, salesStage: lead.salesStage, pipelineStage: targetPipeline })) {
        failed.push({ id, companyName: lead.companyName, message: 'Has a demo booked: reschedule demos one at a time.' });
        continue;
      }
      const wins = outcomeWins || targetPipeline === 'Closed Won';
      const key = `${closes}|${wins}`;
      const g = groups.get(key) || { ids: [], closes, wins };
      g.ids.push(id);
      groups.set(key, g);
      okLeads.push(lead);
    }

    // ---- write everything in ONE transaction ----
    if (okLeads.length > 0) {
      // Prisma query promises can be awaited only once, so the batch is rebuilt for every attempt
      const buildOps = (): any[] => {
      const ops: any[] = [];
      groups.forEach((g) => {
        const set: any = { lastStatusUpdatedAt: now, lastActivityAt: now };
        if (data.pipelineStage) set.pipelineStage = data.pipelineStage;
        if (targetOutcome !== undefined) set.lastCallOutcome = targetOutcome;
        if (countsAsAttempt) {
          set.lastContactDate = now;
          set.callAttempts = { increment: 1 };
        }
        if (data.nextAction !== undefined) set.nextAction = data.nextAction;
        if (g.closes) set.nextFollowUpDate = null;
        else if (followUpDate) set.nextFollowUpDate = followUpDate;
        if (g.wins) {
          set.pipelineStage = 'Closed Won';
          set.salesStage = 'CONVERTED';
          set.convertedAt = now;
          set.nextFollowUpDate = null;
        }
        ops.push(prisma.lead.updateMany({ where: { id: { in: g.ids } }, data: set }));
        if (g.closes || g.wins) {
          ops.push(
            prisma.followUpTask.updateMany({
              where: { leadId: { in: g.ids }, status: 'PENDING' },
              data: { status: 'COMPLETED', completedAt: now },
            })
          );
        }
      });

      const followUpIds = Array.from(groups.values())
        .filter((g) => !g.closes && !g.wins)
        .flatMap((g) => g.ids);
      if (followUpDate && followUpIds.length > 0) {
        // one pending task per lead: supersede old ones, then create the new ones
        ops.push(
          prisma.followUpTask.updateMany({
            where: { leadId: { in: followUpIds }, status: 'PENDING' },
            data: { status: 'CANCELLED' },
          })
        );
        ops.push(
          prisma.followUpTask.createMany({
            data: followUpIds.map((leadId) => ({
              leadId,
              assignedUserId: req.user!.id,
              taskType: data.pipelineStage === 'Demo' || targetOutcome === 'Demo Interested' ? 'DEMO' : 'CALL',
              dueDate: followUpDate!,
              dueTime: localTimeHHmm(followUpDate!, tz),
              notes: `Scheduled follow-up for ${targetOutcome || data.pipelineStage} (bulk update)`,
            })),
          })
        );
      }

      ops.push(
        prisma.leadActivity.createMany({
          data: okLeads.map((lead) => {
            const newPipeline = data.pipelineStage || lead.pipelineStage;
            return {
              leadId: lead.id,
              userId: req.user!.id,
              type: 'STAGE_CHANGED' as const,
              description: `Pipeline set to "${newPipeline}"${targetOutcome ? `, Outcome: "${targetOutcome}"` : ''} by ${req.user!.name} (bulk update of ${okLeads.length}).${followUpDate ? ` (Follow-up: ${followUpDate.toISOString()})` : ''}`,
              metadata: {
                oldStage: lead.pipelineStage,
                oldOutcome: lead.lastCallOutcome,
                newPipeline,
                newOutcome: targetOutcome ?? null,
                followUpDate: followUpDate ? followUpDate.toISOString() : null,
                bulk: true,
              },
            };
          }),
        })
      );

      return ops;
      };

      // All-or-nothing transaction, retried on a dropped connection (nothing is ever half-saved)
      for (let attempt = 1; ; attempt++) {
        try {
          await prisma.$transaction(buildOps());
          break;
        } catch (err: any) {
          const transient =
            ['P1001', 'P1017', 'P2024', 'P2034'].includes(err?.code) ||
            /closed the connection|Can't reach database|Timed out fetching|Too many connections|ECONNRESET|deadlock/i.test(String(err?.message || ''));
          if (!transient || attempt >= 3) throw err;
          await new Promise((r) => setTimeout(r, 400 * attempt));
        }
      }
    }

    // ---- read the saved rows back in ONE query ----
    const okIds = okLeads.map((l) => l.id);
    const updated = okIds.length
      ? await prisma.lead.findMany({
          where: { id: { in: okIds } },
          include: {
            assignedTelecaller: { select: { id: true, name: true, email: true } },
            assignedSalesman: { select: { id: true, name: true, email: true } },
          },
        })
      : [];

    console.log(`[bulkUpdateLeadStage] ${okIds.length} saved, ${failed.length} skipped in ${Date.now() - startedAt} ms`);
    sendSuccess(
      res,
      { updated, failed, total: leadIds.length },
      failed.length === 0 ? `All ${okIds.length} leads updated` : `${okIds.length} updated, ${failed.length} not updated`
    );
  } catch (error) {
    next(error);
  }
}

/** GET /leads/demo-slots?date=YYYY-MM-DD[&excludeLeadId=] : free / booked demo slots for a day */
export async function getDemoSlots(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const tz = getTzOffsetMinutes(req);
    const date = isValidDateKey(req.query.date) ? (req.query.date as string) : localDateKey(new Date(), tz);
    const result = await getDemoSlotsForDay(
      date,
      tz,
      { id: req.user!.id, isAdmin: req.user!.role === USER_ROLES.SUPER_ADMIN },
      typeof req.query.excludeLeadId === 'string' ? req.query.excludeLeadId : undefined
    );
    sendSuccess(res, result);
  } catch (error) {
    next(error);
  }
}

export async function updateSalesStage(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const lead = await leadRepository.findById(req.params.id, { includeRelations: false });
    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    // C3: Role-Based Access
    // Closer can update Sales Stage only for leads assigned to them.
    if (req.user!.role === USER_ROLES.SALESMAN) {
      if (lead.assignedSalesmanId !== req.user!.id) {
        throw new ForbiddenError('A Closer can update the Sales Stage only for leads assigned to them.');
      }
    } else if (req.user!.role !== USER_ROLES.SUPER_ADMIN && req.user!.role !== USER_ROLES.TELECALLER) {
      throw new ForbiddenError('Unauthorized to update sales stage.');
    }

    const data = updateSalesStageSchema.parse(req.body);
    const oldStage = lead.salesStage || 'ASSIGNED';
    const newStage = data.salesStage;

    // C2: If DEMO_SCHEDULED or FOLLOW_UP_REQUIRED, require Date and Time picker (past dates not allowed)
    if (newStage === 'DEMO_SCHEDULED' || newStage === 'FOLLOW_UP_REQUIRED') {
      if (!data.followUpDate) {
        throw new BadRequestError(`Date and time are required when selecting "${newStage}".`);
      }
      const parsedTime = new Date(data.followUpDate).getTime();
      if (isNaN(parsedTime) || parsedTime < Date.now() - 60000) {
        throw new BadRequestError('Date and time cannot be in the past.');
      }
      if (newStage === 'DEMO_SCHEDULED') {
        await assertDemoSlotFree(new Date(data.followUpDate), lead.id, getTzOffsetMinutes(req));
      }
    }

    const updatePayload: any = {
      salesStage: newStage,
      lastActivityAt: new Date().toISOString(),
    };

    if (data.followUpDate) {
      updatePayload.nextFollowUpDate = data.followUpDate;

      // Schedule follow-up task for Closer (supersedes older pending tasks, local due time)
      await scheduleFollowUpTask({
        leadId: lead.id,
        assignedUserId: lead.assignedSalesmanId || req.user!.id,
        followUpIso: data.followUpDate,
        taskType: newStage === 'DEMO_SCHEDULED' ? 'DEMO' : 'FOLLOW_UP',
        notes: data.notes || `Sales follow-up for stage: ${newStage}`,
        tzOffsetMinutes: getTzOffsetMinutes(req),
      });
    }

    if (data.notes) {
      updatePayload.notes = lead.notes
        ? `${lead.notes}\n[${localDateKey(new Date(), getTzOffsetMinutes(req))} - ${newStage}]: ${data.notes}`
        : data.notes;
    }

    if (newStage === 'CONVERTED') {
      updatePayload.convertedAt = new Date().toISOString();
      if (data.dealValue) updatePayload.dealValue = data.dealValue;
    }

    if (newStage === 'LOST') {
      if (data.lostReason) updatePayload.lostReason = data.lostReason;
      if (data.lostNotes) updatePayload.lostNotes = data.lostNotes;
    }

    // Closer CANNOT change Telecaller's Call Outcome (pipelineStage is untouched!)
    const updated = await leadRepository.update(lead.id, updatePayload);

    // Record in lead's history: timestamp, old stage, new stage, who changed it, remarks
    await activityRepository.create({
      leadId: lead.id,
      userId: req.user!.id,
      type: newStage === 'CONVERTED' ? 'LEAD_CONVERTED' : newStage === 'LOST' ? 'LEAD_LOST' : 'STAGE_CHANGED',
      description: `Sales stage changed from "${oldStage}" to "${newStage}" by ${req.user!.name}.${
        data.notes ? ` Remarks: ${data.notes}` : ''
      }${data.followUpDate ? ` (Follow-up: ${data.followUpDate})` : ''}`,
      metadata: {
        oldStage,
        newStage,
        changedBy: req.user!.name,
        notes: data.notes,
        followUpDate: data.followUpDate,
        dealValue: data.dealValue,
      },
    });

    sendSuccess(res, updated, `Sales stage moved to ${newStage}`);
  } catch (error) {
    next(error);
  }
}

export async function checkDuplicates(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const phone = req.query.phone as string;
    const email = req.query.email as string | undefined;
    const companyName = req.query.companyName as string | undefined;

    if (!phone && !email && !companyName) {
      throw new BadRequestError('Must provide phone, email, or companyName to check duplicates');
    }

    const matches = await leadRepository.findDuplicates(phone || '', email, companyName);
    sendSuccess(res, {
      hasDuplicates: matches.length > 0,
      matches,
    });
  } catch (error) {
    next(error);
  }
}

/**
 * Requirement 5: Follow-up completion flow
 * Closed: lead moves to Closed list and leaves follow-up list.
 * Not Closed: asks for note, then lead is automatically added to Follow-ups again after 3 days.
 */
export async function completeFollowUp(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const { id } = req.params;
    const { action, notes } = req.body; // 'CLOSED' | 'NOT_CLOSED'
    const lead = await leadRepository.findById(id);
    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    assertLeadAccess(req.user, lead);

    const now = new Date();
    const updatePayload: any = {
      lastStatusUpdatedAt: now.toISOString(),
      lastActivityAt: now.toISOString(),
    };

    if (action === 'CLOSED') {
      updatePayload.pipelineStage = 'Closed';
      updatePayload.lastCallOutcome = 'Closed';
      updatePayload.nextFollowUpDate = null;
      updatePayload.nextAction = 'Follow-up Closed';

      // Complete all pending follow-up tasks for this lead
      await prisma.followUpTask.updateMany({
        where: { leadId: lead.id, status: 'PENDING' },
        data: { status: 'COMPLETED', completedAt: now },
      });

      await activityRepository.create({
        leadId: lead.id,
        userId: req.user!.id,
        type: 'STAGE_CHANGED',
        description: `Follow-up completed: Lead marked as Closed by ${req.user!.name}.${notes ? ` Notes: ${notes}` : ''}`,
        metadata: { action: 'CLOSED', notes },
      });
    } else if (action === 'NOT_CLOSED') {
      if (!notes || !notes.trim()) {
        throw new BadRequestError('A note is required explaining why the follow-up was not closed.');
      }

      // Automatically added to Follow-ups again after 3 days at 10:00 AM in the USER's timezone
      // (server runs in UTC, so setHours(10) used to produce 3:30 PM IST).
      // The client may also send an explicit future date.
      const tz = getTzOffsetMinutes(req);
      const requested = req.body?.nextFollowUpDate ? new Date(req.body.nextFollowUpDate) : null;
      const nextDate =
        requested && !isNaN(requested.getTime()) && requested.getTime() > Date.now()
          ? requested
          : localDateTimeToUtc(addDaysToKey(localDateKey(now, tz), 3), '10:00', tz);
      const nextDateIso = nextDate.toISOString();

      updatePayload.nextFollowUpDate = nextDateIso;
      updatePayload.nextAction = `Follow-up retry: ${notes.trim()}`;
      if (notes) {
        updatePayload.notes = lead.notes
          ? `${lead.notes}\n[${localDateKey(now, tz)} - Not Closed]: ${notes.trim()}`
          : `[${localDateKey(now, tz)} - Not Closed]: ${notes.trim()}`;
      }

      // Complete current pending tasks and create new task for the rescheduled date
      await prisma.followUpTask.updateMany({
        where: { leadId: lead.id, status: 'PENDING' },
        data: { status: 'COMPLETED', completedAt: now },
      });

      await scheduleFollowUpTask({
        leadId: lead.id,
        assignedUserId: lead.assignedTelecallerId || req.user!.id,
        followUpIso: nextDateIso,
        taskType: 'FOLLOW_UP',
        notes: `Follow-up rescheduled (Not Closed): ${notes.trim()}`,
        tzOffsetMinutes: tz,
      });

      await activityRepository.create({
        leadId: lead.id,
        userId: req.user!.id,
        type: 'NOTE_ADDED',
        description: `Follow-up completed: Not Closed - "${notes.trim()}". Rescheduled follow-up for ${localDateKey(nextDate, tz)} by ${req.user!.name}.`,
        metadata: { action: 'NOT_CLOSED', notes: notes.trim(), nextFollowUpDate: nextDateIso },
      });
    } else {
      throw new BadRequestError('Invalid action. Must be CLOSED or NOT_CLOSED.');
    }

    const updated = await leadRepository.update(lead.id, updatePayload);
    sendSuccess(res, updated, `Follow-up marked as ${action === 'CLOSED' ? 'Closed' : 'Not Closed (rescheduled in 3 days)'}`);
  } catch (error) {
    next(error);
  }
}

/**
 * Requirement 4 & Round 10: Dynamic Options for Pipeline and Call Outcome
 */
export async function getCustomOptions(_req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const [stages, outcomes] = await Promise.all([
      prisma.pipelineStageOption.findMany({ where: { isActive: true }, orderBy: { order: 'asc' } }),
      prisma.callOutcomeOption.findMany({ where: { isActive: true }, orderBy: { order: 'asc' } }),
    ]);

    const opts = {
      priorities: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'],
      callOutcomes: outcomes.map((o) => o.name),
      pipelineStages: stages.map((s) => s.name),
    };
    sendSuccess(res, opts);
  } catch (error) {
    next(error);
  }
}

export async function addCustomOption(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const type = req.body.type;
    const name = req.body.name || req.body.option;
    if (!name || typeof name !== 'string' || !name.trim()) {
      throw new BadRequestError('Option name cannot be empty.');
    }
    const cleanName = name.trim();

    // Round 5: "Special Inquiry" option is permanently removed and cannot be added
    if (cleanName.toLowerCase().includes('special inquiry')) {
      throw new BadRequestError('"Special Inquiry" has been permanently removed and cannot be added.');
    }

    if (type === 'PRIORITY') {
      sendSuccess(res, { priorities: ['LOW', 'MEDIUM', 'HIGH', 'URGENT'] }, `Priority "${cleanName}" added successfully.`);
    } else if (type === 'CALL_OUTCOME') {
      const existing = await prisma.callOutcomeOption.findFirst({
        where: { name: cleanName },
      });
      if (existing) {
        throw new BadRequestError(`Call Outcome "${cleanName}" already exists.`);
      }
      const maxOrderAggregate = await prisma.callOutcomeOption.aggregate({ _max: { order: true } });
      const maxOrder = maxOrderAggregate._max.order ?? -1;
      await prisma.callOutcomeOption.create({
        data: {
          name: cleanName,
          color: 'indigo',
          suggestedPipelineStage: 'Follow-up',
          order: maxOrder + 1,
        },
      });
      const allOutcomes = await prisma.callOutcomeOption.findMany({ where: { isActive: true }, orderBy: { order: 'asc' } });
      sendSuccess(res, { callOutcomes: allOutcomes.map((o) => o.name) }, `Call Outcome "${cleanName}" added successfully.`);
    } else {
      throw new BadRequestError('Invalid option type. Must be PRIORITY or CALL_OUTCOME.');
    }
  } catch (error) {
    next(error);
  }
}

export async function logWhatsAppActivity(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const lead = await leadRepository.findById(req.params.id, { includeRelations: false });
    if (!lead) throw new NotFoundError('Lead not found');

    assertLeadAccess(req.user, lead);

    await activityRepository.create({
      leadId: lead.id,
      userId: req.user!.id,
      type: 'NOTE_ADDED',
      description: `WhatsApp opened by ${req.user!.name}`,
      metadata: { action: 'WHATSAPP_OPENED' },
    });

    await leadRepository.update(lead.id, { lastActivityAt: new Date().toISOString() });

    sendSuccess(res, { success: true }, 'WhatsApp interaction recorded');
  } catch (error) {
    next(error);
  }
}


