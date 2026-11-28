import { Request, Response, NextFunction } from 'express';
import { logCallSchema, USER_ROLES, normalizeCallOutcome, getSuggestedPipelineForOutcome } from '@crm/shared';
import { leadRepository } from '../../repositories/leadRepository';
import { callLogRepository } from '../../repositories/callLogRepository';
import { activityRepository } from '../../repositories/activityRepository';
import { resolveCallOutcome } from '../../utils/outcomes';
import { scheduleFollowUpTask } from '../../services/followUpScheduler';
import { assertDemoSlotFree, isDemoBooking } from '../../services/demoSlots';
import { getTzOffsetMinutes, localDateKey, addDaysToKey, localDateTimeToUtc } from '../../utils/timezone';
import { assignmentHistoryRepository } from '../../repositories/assignmentHistoryRepository';
import { userRepository } from '../../repositories/userRepository';
import { notificationService } from '../../services/notificationService';
import { prisma } from '../../config/prisma';
import { NotFoundError, ForbiddenError, BadRequestError } from '../../utils/errors';
import { sendSuccess } from '../../utils/response';

export async function logCall(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const leadId = req.params.leadId;
    const lead = await leadRepository.findById(leadId);
    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    // Role check
    if (
      req.user!.role !== USER_ROLES.SUPER_ADMIN &&
      lead.assignedTelecallerId !== req.user!.id &&
      lead.assignedSalesmanId !== req.user!.id
    ) {
      throw new ForbiddenError('You can only log calls for leads assigned to you');
    }

    const data = logCallSchema.parse(req.body);
    const outcome = (await resolveCallOutcome(data.outcome)) || normalizeCallOutcome(data.outcome);

    const matchedOutcome = await prisma.callOutcomeOption.findFirst({
      where: {
        OR: [
          { name: outcome },
          { name: data.outcome || '' },
        ],
      },
    });

    // Validate follow-up date and time
    let followUpDate: string | undefined = undefined;
    const requiresDateTime =
      matchedOutcome?.requiresDateTime ||
      outcome === 'Callback Requested' ||
      outcome === 'Demo Requested' ||
      outcome === 'Call Back Later' ||
      outcome === 'Demo Scheduled';

    if (requiresDateTime) {
      if (!data.nextFollowUpDate) {
        throw new BadRequestError(`Date and time are required when selecting "${outcome}".`);
      }
      const parsedTime = new Date(data.nextFollowUpDate).getTime();
      if (isNaN(parsedTime) || parsedTime < Date.now() - 60000) {
        throw new BadRequestError('Follow-up date and time cannot be in the past.');
      }
      followUpDate = data.nextFollowUpDate;
    } else if (outcome === 'Interested') {
      // Rule 5: Interested lead is automatically added to Follow-ups after 3 days
      const tz = getTzOffsetMinutes(req);
      followUpDate = localDateTimeToUtc(addDaysToKey(localDateKey(new Date(), tz), 3), '10:00', tz).toISOString();
    } else if (data.nextFollowUpDate) {
      const parsedTime = new Date(data.nextFollowUpDate).getTime();
      if (!isNaN(parsedTime) && parsedTime >= Date.now() - 60000) {
        followUpDate = data.nextFollowUpDate;
      }
    }

    // 1. Create CallLog entry
    const callLog = await callLogRepository.create({
      leadId: lead.id,
      userId: req.user!.id,
      outcome,
      notes: data.notes,
      contactDate: data.contactDate,
      followUpNeeded: !!followUpDate,
      nextFollowUpDate: followUpDate || null,
      nextAction: data.nextAction || null,
      durationSeconds: data.durationSeconds,
    });

    // 2. Increment call attempts & update lead status to the suggested pipeline stage
    const targetPipelineStage =
      matchedOutcome?.suggestedPipelineStage ||
      getSuggestedPipelineForOutcome(outcome) ||
      lead.pipelineStage;

    const updateLeadData: any = {
      callAttempts: (lead.callAttempts || 0) + 1,
      lastCallOutcome: outcome,
      pipelineStage: targetPipelineStage, // Maintain valid sales pipeline stage in Kanban
      lastContactDate: data.contactDate,
      lastStatusUpdatedAt: new Date().toISOString(),
      lastActivityAt: new Date().toISOString(),
    };

    if (followUpDate) {
      updateLeadData.nextFollowUpDate = followUpDate;
      if (isDemoBooking({ lastCallOutcome: outcome, salesStage: lead.salesStage, pipelineStage: lead.pipelineStage })) {
        await assertDemoSlotFree(new Date(followUpDate), lead.id, getTzOffsetMinutes(req));
      }
    }
    if (data.nextAction) {
      updateLeadData.nextAction = data.nextAction;
    }

    // Assign to Salesman handoff
    if (outcome === 'Assign to Salesman' && data.assignedSalesmanId) {
      const salesman = await userRepository.findById(data.assignedSalesmanId);
      if (!salesman || salesman.role !== USER_ROLES.SALESMAN || !salesman.isActive) {
        throw new BadRequestError('Invalid or inactive Salesman selected for assignment');
      }
      updateLeadData.assignedSalesmanId = data.assignedSalesmanId;
      updateLeadData.salesStage = 'ASSIGNED';

      // Record assignment history in database
      await assignmentHistoryRepository.create({
        leadId: lead.id,
        assignedById: req.user!.id,
        previousUserId: lead.assignedSalesmanId || lead.assignedTelecallerId,
        newUserId: data.assignedSalesmanId,
        roleType: 'SALESMAN',
        handoverSummary: data.notes || 'Handed over from call logging',
      });

      // Notify Salesman
      await notificationService.notifyLeadAssignment(
        data.assignedSalesmanId,
        lead.id,
        lead.companyName,
        lead.contactPerson || '-',
        req.user!.name
      );
    }

    const updatedLead = await leadRepository.update(lead.id, updateLeadData);

    // 3. Create FollowUpTask if follow-up date was set
    if (followUpDate) {
      await scheduleFollowUpTask({
        leadId: lead.id,
        assignedUserId: req.user!.id,
        followUpIso: followUpDate,
        taskType: outcome === 'Demo Scheduled' || outcome === 'Demo Interested' ? 'DEMO' : 'CALL',
        notes: data.nextAction || `${outcome} follow-up scheduled`,
        tzOffsetMinutes: getTzOffsetMinutes(req),
      });
    }

    // 4. Create LeadActivity record
    await activityRepository.create({
      leadId: lead.id,
      userId: req.user!.id,
      type: 'CALL_LOGGED',
      description: `Call logged by ${req.user!.name}. Outcome: ${outcome}.${
        data.notes ? ` Notes: ${data.notes}` : ''
      }${followUpDate ? ` Scheduled for: ${followUpDate}` : ''}`,
      metadata: { outcome, durationSeconds: data.durationSeconds, followUpDate },
    });

    sendSuccess(res, { callLog, lead: updatedLead }, 'Call logged successfully', 201);
  } catch (error) {
    next(error);
  }
}

export async function getCallLogsByLead(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    const leadId = req.params.leadId;
    const lead = await leadRepository.findById(leadId);
    if (!lead) {
      throw new NotFoundError('Lead not found');
    }

    const logs = await callLogRepository.findByLeadId(leadId);
    sendSuccess(res, logs);
  } catch (error) {
    next(error);
  }
}
