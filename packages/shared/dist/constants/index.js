"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.IMPORT_TEMPLATE_COLUMNS = exports.DEFAULT_LEAD_SOURCE_LIST = exports.DEFAULT_LEAD_SOURCES = exports.ACTIVITY_TYPES = exports.LOST_REASONS = exports.TASK_STATUSES = exports.TASK_TYPES = exports.NOT_CONNECTED_OUTCOMES = exports.TELECALLER_KANBAN_COLUMNS = exports.SALES_STAGE_OPTIONS = exports.SALES_STAGES = exports.PRIORITIES = exports.CALL_OUTCOME_LIST = exports.TELECALLER_CALL_OUTCOMES = exports.CALL_OUTCOMES = exports.PIPELINE_STAGE_LIST = exports.PIPELINE_STAGES = exports.USER_ROLES = void 0;
exports.getSuggestedPipelineForOutcome = getSuggestedPipelineForOutcome;
exports.normalizeCallOutcome = normalizeCallOutcome;
exports.normalizePipelineStage = normalizePipelineStage;
exports.isLeadClosedWon = isLeadClosedWon;
exports.isRunningPipelineStage = isRunningPipelineStage;
exports.isDemoBookingOutcome = isDemoBookingOutcome;
exports.getOutcomeConnection = getOutcomeConnection;
exports.isLeadOutOfQueue = isLeadOutOfQueue;
exports.USER_ROLES = {
    SUPER_ADMIN: 'SUPER_ADMIN',
    TELECALLER: 'TELECALLER',
    SALESMAN: 'SALESMAN',
};
exports.PIPELINE_STAGES = {
    NEW_LEAD: 'New Lead',
    ATTEMPTING_CONTACT: 'Attempting Contact',
    CONNECTED: 'Connected',
    FOLLOW_UP: 'Follow-up',
    DEMO: 'Demo',
    CLOSED: 'Closed',
    CLOSED_WON: 'Closed Won',
};
exports.PIPELINE_STAGE_LIST = Object.values(exports.PIPELINE_STAGES);
exports.CALL_OUTCOMES = {
    NO_ANSWER: 'No Answer',
    BUSY: 'Busy',
    CALL_CUT: 'Call Cut',
    CALL_BACK_LATER: 'Call Back Later',
    CONNECTED_DISCUSSED: 'Connected – Discussed',
    DETAILS_REQUESTED: 'Details Requested',
    DEMO_INTERESTED: 'Demo Interested',
    DEMO_SCHEDULED: 'Demo Scheduled',
    DEMO_COMPLETED: 'Demo Completed',
    DECISION_PENDING: 'Decision Pending',
    NOT_INTERESTED: 'Not Interested',
    WRONG_NUMBER: 'Wrong Number',
    // Backward-compatible aliases
    NEW_LEAD: 'New Lead',
    CALLBACK_REQUESTED: 'Call Back Later',
    DETAILS_ON_WHATSAPP: 'Details Requested',
    DEMO_REQUESTED: 'Demo Interested',
    INTERESTED: 'Connected – Discussed',
    DISCUSSING: 'Connected – Discussed',
    INVALID_NUMBER: 'Wrong Number',
    DO_NOT_CONTACT: 'Not Interested',
    CLOSED: 'Closed',
    ASSIGN_TO_SALESMAN: 'Assign to Salesman',
};
exports.TELECALLER_CALL_OUTCOMES = [
    'No Answer',
    'Busy',
    'Call Cut',
    'Call Back Later',
    'Connected – Discussed',
    'Details Requested',
    'Demo Interested',
    'Demo Scheduled',
    'Demo Completed',
    'Decision Pending',
    'Not Interested',
    'Wrong Number',
];
exports.CALL_OUTCOME_LIST = Object.values(exports.CALL_OUTCOMES);
exports.PRIORITIES = {
    LOW: 'LOW',
    MEDIUM: 'MEDIUM',
    HIGH: 'HIGH',
    URGENT: 'URGENT',
};
exports.SALES_STAGES = {
    ASSIGNED: 'ASSIGNED',
    DEMO_SCHEDULED: 'DEMO_SCHEDULED',
    DEMO_COMPLETED: 'DEMO_COMPLETED',
    FOLLOW_UP_REQUIRED: 'FOLLOW_UP_REQUIRED',
    QUALIFIED: 'QUALIFIED',
    NEGOTIATION: 'NEGOTIATION',
    CONVERTED: 'CONVERTED',
    LOST: 'LOST',
    ON_HOLD: 'ON_HOLD',
};
exports.SALES_STAGE_OPTIONS = [
    { value: 'ASSIGNED', label: 'Assigned', color: 'blue' },
    { value: 'DEMO_SCHEDULED', label: 'Demo Scheduled', color: 'purple' },
    { value: 'DEMO_COMPLETED', label: 'Demo Completed', color: 'indigo' },
    { value: 'FOLLOW_UP_REQUIRED', label: 'Follow-up Required', color: 'amber' },
    { value: 'QUALIFIED', label: 'Qualified', color: 'teal' },
    { value: 'NEGOTIATION', label: 'Negotiation', color: 'cyan' },
    { value: 'CONVERTED', label: 'Converted', color: 'emerald' },
    { value: 'LOST', label: 'Lost', color: 'rose' },
    { value: 'ON_HOLD', label: 'On Hold', color: 'slate' },
];
exports.TELECALLER_KANBAN_COLUMNS = [
    { id: 'New Lead', title: 'New Lead', color: 'blue', description: 'Lead added, no contact attempt yet' },
    { id: 'Attempting Contact', title: 'Attempting Contact', color: 'amber', description: 'Trying to reach, no meaningful conversation yet' },
    { id: 'Connected', title: 'Connected', color: 'sky', description: 'Spoke to prospect, need or next step not clear yet' },
    { id: 'Follow-up', title: 'Follow-up', color: 'purple', description: 'Need to contact again for call, feedback, details, or decision' },
    { id: 'Demo', title: 'Demo', color: 'indigo', description: 'Demo process started (scheduled, confirmation, or post-demo)' },
    { id: 'Closed', title: 'Closed', color: 'slate', description: 'Active process ended (Not Interested, Invalid, Nurture)' },
    { id: 'Closed Won', title: 'Closed Won', color: 'emerald', description: 'Converted deal / Won contract' },
];
function getSuggestedPipelineForOutcome(outcome) {
    if (!outcome)
        return 'New Lead';
    const norm = normalizeCallOutcome(outcome);
    switch (norm) {
        case 'No Answer':
        case 'Call Cut':
            return 'Attempting Contact';
        case 'Busy':
        case 'Call Back Later':
        case 'Details Requested':
        case 'Demo Interested':
        case 'Demo Completed':
        case 'Decision Pending':
            return 'Follow-up';
        case 'Connected – Discussed':
            return 'Connected';
        case 'Demo Scheduled':
            return 'Demo';
        case 'Not Interested':
        case 'Wrong Number':
            return 'Closed';
        default:
            return 'Follow-up';
    }
}
function normalizeCallOutcome(raw) {
    if (!raw)
        return '';
    const val = raw.trim();
    if (exports.TELECALLER_CALL_OUTCOMES.includes(val)) {
        return val;
    }
    const lower = val.toLowerCase().replace(/[\/\-_]/g, ' ').replace(/\s+/g, ' ');
    // Admin-defined outcomes such as "Second Call Attempt" or "Not Connected – 2nd try" must be kept
    // exactly as configured. Fuzzy keyword matching used to rewrite them (e.g. "Not Connected…" became
    // "Connected – Discussed"), so the selected value never stuck.
    if (lower.includes('attempt') || lower.includes('not connected'))
        return val;
    if (lower.includes('no answer') || lower.includes('ringing'))
        return 'No Answer';
    if (lower.includes('busy') || lower.includes('declined'))
        return 'Busy';
    if (lower.includes('cut'))
        return 'Call Cut';
    if (lower.includes('callback') || lower.includes('call back'))
        return 'Call Back Later';
    if (lower.includes('whatsapp') || lower.includes('details requested') || lower.includes('brochure'))
        return 'Details Requested';
    if (lower.includes('demo scheduled'))
        return 'Demo Scheduled';
    if (lower.includes('demo completed'))
        return 'Demo Completed';
    if (lower.includes('demo requested') || lower.includes('demo interested'))
        return 'Demo Interested';
    if (lower.includes('decision pending'))
        return 'Decision Pending';
    if (lower.includes('connected') || lower.includes('discussing') || lower.includes('interested'))
        return 'Connected – Discussed';
    if (lower.includes('not interested') || lower.includes('dnc') || lower.includes('do not contact'))
        return 'Not Interested';
    if (lower.includes('invalid') || lower.includes('wrong number'))
        return 'Wrong Number';
    if (lower === 'closed')
        return 'Closed';
    return val;
}
function normalizePipelineStage(raw) {
    if (!raw)
        return 'New Lead';
    const val = raw.trim();
    const lower = val.toLowerCase();
    if (lower === 'closed won' || lower === 'converted' || lower === 'won')
        return 'Closed Won';
    if (val === 'Connected – Discussed' || lower === 'connected')
        return 'Connected';
    if (lower === 'new' || lower === 'new lead')
        return 'New Lead';
    if (lower === 'attempting contact')
        return 'Attempting Contact';
    if (lower === 'follow-up' || lower === 'follow up')
        return 'Follow-up';
    if (lower === 'demo')
        return 'Demo';
    if (lower === 'closed')
        return 'Closed';
    return val;
}
/**
 * Checks if a lead is strictly Closed Won / Converted across sales and telecalling pipelines.
 */
function isLeadClosedWon(lead) {
    if (!lead)
        return false;
    if (lead.pipelineStage === 'Closed Won' || lead.pipelineStage === 'CONVERTED')
        return true;
    if (lead.salesStage === 'CONVERTED')
        return true;
    if (Boolean(lead.convertedAt))
        return true;
    if (lead.pipelineStage === 'Closed' &&
        lead.lastCallOutcome &&
        (lead.lastCallOutcome.toLowerCase().includes('won') || lead.lastCallOutcome.toLowerCase().includes('converted'))) {
        return true;
    }
    return false;
}
/**
 * Checks if a given stage is an active running pipeline stage.
 */
function isRunningPipelineStage(stage) {
    if (!stage)
        return false;
    const s = stage.trim().toLowerCase();
    if (s === 'all' || s === 'closed' || s === 'closed won' || s === 'converted' || s === 'lost') {
        return false;
    }
    return true;
}
/**
 * Outcomes where the telecaller could NOT speak with the prospect.
 * Everything else that is a real call outcome counts as "connected"
 * (the prospect picked up and a conversation happened, even if negative).
 */
exports.NOT_CONNECTED_OUTCOMES = ['No Answer', 'Busy', 'Call Cut', 'Wrong Number'];
/**
 * True for any outcome that BOOKS a demo, whatever the admin named it:
 * "Demo Scheduled", "Demo Schedule", "Schedule Demo", "Demo Booked", "Demo Fixed", "Demo Confirmed"...
 * ("Demo Interested" / "Demo Completed" / "Demo Requested" are NOT bookings.)
 */
function isDemoBookingOutcome(raw) {
    if (!raw)
        return false;
    const v = String(raw).toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
    if (!v.includes('demo'))
        return false;
    if (/(interest|complet|done|request|cancel|reschedule request|not )/.test(v))
        return false;
    return /(schedul|book|fix|confirm|slot)/.test(v);
}
/** Classifies a call outcome for performance tracking. */
function getOutcomeConnection(raw) {
    if (!raw)
        return 'UNKNOWN';
    const lowerRaw = raw.toLowerCase();
    if (lowerRaw.includes('attempt') ||
        lowerRaw.includes('not connected') ||
        lowerRaw.includes('not reachable') ||
        lowerRaw.includes('unreachable') ||
        lowerRaw.includes('switched off') ||
        lowerRaw.includes('no response')) {
        return 'NOT_CONNECTED';
    }
    const norm = normalizeCallOutcome(raw);
    if (!norm || norm === 'New Lead')
        return 'UNKNOWN';
    if (exports.NOT_CONNECTED_OUTCOMES.includes(norm))
        return 'NOT_CONNECTED';
    return 'CONNECTED';
}
/** True when a lead is no longer in the running follow-up queue (closed, won, dead outcome). */
function isLeadOutOfQueue(lead) {
    if (isLeadClosedWon(lead))
        return true;
    const stage = normalizePipelineStage(lead.pipelineStage);
    if (stage === 'Closed' || stage === 'Closed Won')
        return true;
    const oc = normalizeCallOutcome(lead.lastCallOutcome);
    return oc === 'Not Interested' || oc === 'Wrong Number';
}
exports.TASK_TYPES = {
    CALL: 'CALL',
    FOLLOW_UP: 'FOLLOW_UP',
    DEMO: 'DEMO',
    MEETING: 'MEETING',
    OTHER: 'OTHER',
};
exports.TASK_STATUSES = {
    PENDING: 'PENDING',
    COMPLETED: 'COMPLETED',
    CANCELLED: 'CANCELLED',
};
exports.LOST_REASONS = {
    PRICE_TOO_HIGH: 'Price too high / Budget limitation',
    CHOSE_COMPETITOR: 'Chose competitor product',
    FEATURE_MISSING: 'Missing required feature or scope',
    NO_BUDGET: 'No active project budget',
    NOT_READY: 'Timing not right / Delayed to next quarter',
    UNRESPONSIVE: 'Unresponsive after multiple attempts',
    OTHER: 'Other reason',
};
exports.ACTIVITY_TYPES = {
    LEAD_CREATED: 'LEAD_CREATED',
    LEAD_IMPORTED: 'LEAD_IMPORTED',
    LEAD_ASSIGNED: 'LEAD_ASSIGNED',
    LEAD_REASSIGNED: 'LEAD_REASSIGNED',
    STAGE_CHANGED: 'STAGE_CHANGED',
    CALL_LOGGED: 'CALL_LOGGED',
    NOTE_ADDED: 'NOTE_ADDED',
    FOLLOW_UP_SCHEDULED: 'FOLLOW_UP_SCHEDULED',
    FOLLOW_UP_COMPLETED: 'FOLLOW_UP_COMPLETED',
    DEMO_SCHEDULED: 'DEMO_SCHEDULED',
    DEMO_COMPLETED: 'DEMO_COMPLETED',
    LEAD_CONVERTED: 'LEAD_CONVERTED',
    LEAD_LOST: 'LEAD_LOST',
};
exports.DEFAULT_LEAD_SOURCES = [
    'Website',
    'Referral',
    'Cold Call',
    'WhatsApp',
    'Social Media (Facebook / LinkedIn / Instagram)',
    'Exhibition / Event',
    'Tender Portal',
    'Existing Customer',
    'Other',
];
exports.DEFAULT_LEAD_SOURCE_LIST = Object.values(exports.DEFAULT_LEAD_SOURCES);
exports.IMPORT_TEMPLATE_COLUMNS = [
    'Company',
    'Service / Product',
    'Contact Person',
    'Phone',
    'Email',
    'Lead Source',
    'Priority',
    'Pipeline Stage',
    'Call Attempts',
    'Last Call Outcome',
    'Last Contact Date',
    'Next Follow-Up Date',
    'Next Action',
    'Notes/Objection',
];
