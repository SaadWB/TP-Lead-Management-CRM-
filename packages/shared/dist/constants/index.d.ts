export declare const USER_ROLES: {
    readonly SUPER_ADMIN: "SUPER_ADMIN";
    readonly TELECALLER: "TELECALLER";
    readonly SALESMAN: "SALESMAN";
};
export type UserRole = (typeof USER_ROLES)[keyof typeof USER_ROLES];
export declare const PIPELINE_STAGES: {
    readonly NEW_LEAD: "New Lead";
    readonly ATTEMPTING_CONTACT: "Attempting Contact";
    readonly CONNECTED: "Connected";
    readonly FOLLOW_UP: "Follow-up";
    readonly DEMO: "Demo";
    readonly CLOSED: "Closed";
    readonly CLOSED_WON: "Closed Won";
};
export type PipelineStage = (typeof PIPELINE_STAGES)[keyof typeof PIPELINE_STAGES] | string;
export declare const PIPELINE_STAGE_LIST: ("New Lead" | "Attempting Contact" | "Connected" | "Follow-up" | "Demo" | "Closed" | "Closed Won")[];
export declare const CALL_OUTCOMES: {
    readonly NO_ANSWER: "No Answer";
    readonly BUSY: "Busy";
    readonly CALL_CUT: "Call Cut";
    readonly CALL_BACK_LATER: "Call Back Later";
    readonly CONNECTED_DISCUSSED: "Connected – Discussed";
    readonly DETAILS_REQUESTED: "Details Requested";
    readonly DEMO_INTERESTED: "Demo Interested";
    readonly DEMO_SCHEDULED: "Demo Scheduled";
    readonly DEMO_COMPLETED: "Demo Completed";
    readonly DECISION_PENDING: "Decision Pending";
    readonly NOT_INTERESTED: "Not Interested";
    readonly WRONG_NUMBER: "Wrong Number";
    readonly NEW_LEAD: "New Lead";
    readonly CALLBACK_REQUESTED: "Call Back Later";
    readonly DETAILS_ON_WHATSAPP: "Details Requested";
    readonly DEMO_REQUESTED: "Demo Interested";
    readonly INTERESTED: "Connected – Discussed";
    readonly DISCUSSING: "Connected – Discussed";
    readonly INVALID_NUMBER: "Wrong Number";
    readonly DO_NOT_CONTACT: "Not Interested";
    readonly CLOSED: "Closed";
    readonly ASSIGN_TO_SALESMAN: "Assign to Salesman";
};
export declare const TELECALLER_CALL_OUTCOMES: readonly ["No Answer", "Busy", "Call Cut", "Call Back Later", "Connected – Discussed", "Details Requested", "Demo Interested", "Demo Scheduled", "Demo Completed", "Decision Pending", "Not Interested", "Wrong Number"];
export type TelecallerCallOutcome = (typeof TELECALLER_CALL_OUTCOMES)[number];
export type CallOutcome = (typeof CALL_OUTCOMES)[keyof typeof CALL_OUTCOMES] | string;
export declare const CALL_OUTCOME_LIST: ("New Lead" | "Closed" | "No Answer" | "Busy" | "Call Cut" | "Call Back Later" | "Connected – Discussed" | "Details Requested" | "Demo Interested" | "Demo Scheduled" | "Demo Completed" | "Decision Pending" | "Not Interested" | "Wrong Number" | "Assign to Salesman")[];
export declare const PRIORITIES: {
    readonly LOW: "LOW";
    readonly MEDIUM: "MEDIUM";
    readonly HIGH: "HIGH";
    readonly URGENT: "URGENT";
};
export type Priority = (typeof PRIORITIES)[keyof typeof PRIORITIES] | string;
export declare const SALES_STAGES: {
    readonly ASSIGNED: "ASSIGNED";
    readonly DEMO_SCHEDULED: "DEMO_SCHEDULED";
    readonly DEMO_COMPLETED: "DEMO_COMPLETED";
    readonly FOLLOW_UP_REQUIRED: "FOLLOW_UP_REQUIRED";
    readonly QUALIFIED: "QUALIFIED";
    readonly NEGOTIATION: "NEGOTIATION";
    readonly CONVERTED: "CONVERTED";
    readonly LOST: "LOST";
    readonly ON_HOLD: "ON_HOLD";
};
export type SalesStage = (typeof SALES_STAGES)[keyof typeof SALES_STAGES];
export declare const SALES_STAGE_OPTIONS: {
    value: SalesStage;
    label: string;
    color: string;
}[];
export declare const TELECALLER_KANBAN_COLUMNS: {
    id: string;
    title: string;
    color: string;
    description: string;
}[];
export declare function getSuggestedPipelineForOutcome(outcome: string | null | undefined): string;
export declare function normalizeCallOutcome(raw: string | null | undefined): string;
export declare function normalizePipelineStage(raw: string | null | undefined): string;
/**
 * Checks if a lead is strictly Closed Won / Converted across sales and telecalling pipelines.
 */
export declare function isLeadClosedWon(lead: {
    pipelineStage?: string | null;
    salesStage?: string | null;
    convertedAt?: string | null | Date;
    lastCallOutcome?: string | null;
} | null | undefined): boolean;
/**
 * Checks if a given stage is an active running pipeline stage.
 */
export declare function isRunningPipelineStage(stage: string | null | undefined): boolean;
/**
 * Outcomes where the telecaller could NOT speak with the prospect.
 * Everything else that is a real call outcome counts as "connected"
 * (the prospect picked up and a conversation happened, even if negative).
 */
export declare const NOT_CONNECTED_OUTCOMES: readonly ["No Answer", "Busy", "Call Cut", "Wrong Number"];
/**
 * True for any outcome that BOOKS a demo, whatever the admin named it:
 * "Demo Scheduled", "Demo Schedule", "Schedule Demo", "Demo Booked", "Demo Fixed", "Demo Confirmed"...
 * ("Demo Interested" / "Demo Completed" / "Demo Requested" are NOT bookings.)
 */
export declare function isDemoBookingOutcome(raw: string | null | undefined): boolean;
/** Classifies a call outcome for performance tracking. */
export declare function getOutcomeConnection(raw: string | null | undefined): 'CONNECTED' | 'NOT_CONNECTED' | 'UNKNOWN';
/** True when a lead is no longer in the running follow-up queue (closed, won, dead outcome). */
export declare function isLeadOutOfQueue(lead: {
    pipelineStage?: string | null;
    salesStage?: string | null;
    convertedAt?: string | null | Date;
    lastCallOutcome?: string | null;
}): boolean;
export declare const TASK_TYPES: {
    readonly CALL: "CALL";
    readonly FOLLOW_UP: "FOLLOW_UP";
    readonly DEMO: "DEMO";
    readonly MEETING: "MEETING";
    readonly OTHER: "OTHER";
};
export type TaskType = (typeof TASK_TYPES)[keyof typeof TASK_TYPES];
export declare const TASK_STATUSES: {
    readonly PENDING: "PENDING";
    readonly COMPLETED: "COMPLETED";
    readonly CANCELLED: "CANCELLED";
};
export type TaskStatus = (typeof TASK_STATUSES)[keyof typeof TASK_STATUSES];
export declare const LOST_REASONS: {
    readonly PRICE_TOO_HIGH: "Price too high / Budget limitation";
    readonly CHOSE_COMPETITOR: "Chose competitor product";
    readonly FEATURE_MISSING: "Missing required feature or scope";
    readonly NO_BUDGET: "No active project budget";
    readonly NOT_READY: "Timing not right / Delayed to next quarter";
    readonly UNRESPONSIVE: "Unresponsive after multiple attempts";
    readonly OTHER: "Other reason";
};
export type LostReason = keyof typeof LOST_REASONS;
export declare const ACTIVITY_TYPES: {
    readonly LEAD_CREATED: "LEAD_CREATED";
    readonly LEAD_IMPORTED: "LEAD_IMPORTED";
    readonly LEAD_ASSIGNED: "LEAD_ASSIGNED";
    readonly LEAD_REASSIGNED: "LEAD_REASSIGNED";
    readonly STAGE_CHANGED: "STAGE_CHANGED";
    readonly CALL_LOGGED: "CALL_LOGGED";
    readonly NOTE_ADDED: "NOTE_ADDED";
    readonly FOLLOW_UP_SCHEDULED: "FOLLOW_UP_SCHEDULED";
    readonly FOLLOW_UP_COMPLETED: "FOLLOW_UP_COMPLETED";
    readonly DEMO_SCHEDULED: "DEMO_SCHEDULED";
    readonly DEMO_COMPLETED: "DEMO_COMPLETED";
    readonly LEAD_CONVERTED: "LEAD_CONVERTED";
    readonly LEAD_LOST: "LEAD_LOST";
};
export type ActivityType = (typeof ACTIVITY_TYPES)[keyof typeof ACTIVITY_TYPES];
export declare const DEFAULT_LEAD_SOURCES: readonly ["Website", "Referral", "Cold Call", "WhatsApp", "Social Media (Facebook / LinkedIn / Instagram)", "Exhibition / Event", "Tender Portal", "Existing Customer", "Other"];
export type LeadSource = (typeof DEFAULT_LEAD_SOURCES)[number] | string;
export declare const DEFAULT_LEAD_SOURCE_LIST: ("Website" | "Referral" | "Cold Call" | "WhatsApp" | "Social Media (Facebook / LinkedIn / Instagram)" | "Exhibition / Event" | "Tender Portal" | "Existing Customer" | "Other")[];
export declare const IMPORT_TEMPLATE_COLUMNS: readonly ["Company", "Service / Product", "Contact Person", "Phone", "Email", "Lead Source", "Priority", "Pipeline Stage", "Call Attempts", "Last Call Outcome", "Last Contact Date", "Next Follow-Up Date", "Next Action", "Notes/Objection"];
