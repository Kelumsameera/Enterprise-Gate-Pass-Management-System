// Domain constants used by both the API and the web app.

/** The official gate pass types, in the order people see them. */
export const PASS_TYPES = ['EMPLOYEE', 'VEHICLE', 'RETURNABLE', 'NON_RETURNABLE', 'SCRAP_SELLING', 'SHIPMENT', 'VISITOR', 'TEMPORARY_GUARDROOM'] as const;
export type PassType = (typeof PASS_TYPES)[number];
/** Types of old records only. New passes never use them. */
export const OLD_TYPES = ['MATERIAL', 'ASSET'] as const;
export const ALL_TYPES = [...PASS_TYPES, ...OLD_TYPES];
/** Guardroom records inform people. They are never approved and never authorise anything. */
export const workflowMode = (t: string) => (t === 'TEMPORARY_GUARDROOM' ? 'NOTIFICATION_ONLY' : 'APPROVAL_REQUIRED');
export const APPROVAL_TYPES = PASS_TYPES.filter((t) => workflowMode(t) === 'APPROVAL_REQUIRED');
export const TYPE_NAMES: Record<PassType, string> = {
  EMPLOYEE: 'Employee Gate Pass', VEHICLE: 'Vehicle Gate Pass', RETURNABLE: 'Returnable Gate Pass', NON_RETURNABLE: 'Non-Returnable Gate Pass',
  SCRAP_SELLING: 'Scrap Selling Gate Pass', SHIPMENT: 'Shipment Gate Pass', VISITOR: 'Visitor Gate Pass', TEMPORARY_GUARDROOM: 'Temporary Guardroom Gate Pass',
};

export const PASS_STATUSES = [
  'DRAFT', 'PENDING_EXECUTIVE', 'PENDING_MANAGER', 'PENDING_APPROVAL', 'APPROVED', 'ISSUED', 'ACTIVE',
  'COMPLETED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'REVOKED', 'RECORDED',
] as const;
export type PassStatus = (typeof PASS_STATUSES)[number];

/** A request sent back for correction becomes a draft again; its earlier decisions stay on the pass.
 * PENDING_APPROVAL covers workflow steps that are neither executive nor manager (host, role, named user). */
export const PENDING_STATUSES: PassStatus[] = ['PENDING_EXECUTIVE', 'PENDING_MANAGER', 'PENDING_APPROVAL'];

const pendingNext: PassStatus[] = [...PENDING_STATUSES, 'APPROVED', 'REJECTED', 'CANCELLED', 'EXPIRED', 'DRAFT'];
export const TRANSITIONS: Record<PassStatus, PassStatus[]> = {
  DRAFT: [...PENDING_STATUSES, 'CANCELLED', 'RECORDED'],
  // Guardroom records only.
  RECORDED: ['ACTIVE', 'COMPLETED', 'CANCELLED', 'EXPIRED'],
  PENDING_EXECUTIVE: pendingNext,
  PENDING_MANAGER: pendingNext,
  PENDING_APPROVAL: pendingNext,
  APPROVED: ['ISSUED'],
  ISSUED: ['ACTIVE', 'COMPLETED', 'CANCELLED', 'EXPIRED', 'REVOKED'],
  ACTIVE: ['COMPLETED', 'REVOKED'],
  COMPLETED: [],
  REJECTED: [],
  CANCELLED: [],
  EXPIRED: [],
  REVOKED: [],
};

export type Direction = 'IN' | 'OUT';
export const opposite = (d: Direction): Direction => (d === 'IN' ? 'OUT' : 'IN');

export const EVENT_TYPES = [
  'APPROVAL_REQUIRED', 'PASS_SUBMITTED', 'PASS_STEP_APPROVED', 'PASS_SENT_BACK', 'PASS_REJECTED', 'PASS_ISSUED', 'PASS_REVOKED',
  'PASS_EXPIRED', 'RETURN_DUE_SOON', 'RETURN_OVERDUE', 'SECURITY_INCIDENT', 'ACCOUNT_SECURITY',
  'GATE_MOVEMENT', 'VISITOR_ARRIVED', 'GUARDROOM_RECORD', 'ACCOUNT_REQUEST',
] as const;
export type EventType = (typeof EVENT_TYPES)[number];
/** Groups for the notification centre. Every event type is in exactly one. */
export const NOTIFICATION_CATEGORIES = {
  approvals: ['APPROVAL_REQUIRED', 'PASS_SUBMITTED', 'PASS_STEP_APPROVED', 'PASS_SENT_BACK', 'PASS_REJECTED', 'PASS_ISSUED', 'PASS_REVOKED', 'PASS_EXPIRED'],
  returns: ['RETURN_DUE_SOON', 'RETURN_OVERDUE'],
  gate: ['GATE_MOVEMENT', 'VISITOR_ARRIVED', 'GUARDROOM_RECORD'],
  security: ['SECURITY_INCIDENT', 'ACCOUNT_SECURITY', 'ACCOUNT_REQUEST'],
} as const satisfies Record<string, readonly EventType[]>;
export type NotificationCategory = keyof typeof NOTIFICATION_CATEGORIES;
/** People always receive these by email when email works, whatever they prefer. */
export const MANDATORY_EVENTS: string[] = ['APPROVAL_REQUIRED', 'ACCOUNT_SECURITY', 'SECURITY_INCIDENT'];

export const TIME_ZONE = 'Asia/Colombo';

/** PENDING_EXECUTIVE -> Pending executive. The result is also the translation key. */
export const words = (s: string) => s === 'NON_RETURNABLE' ? 'Non-returnable' : s === 'QR' ? s : s.charAt(0).toUpperCase() + s.slice(1).toLowerCase().replace(/_/g, ' ');

/** Vehicle numbers are compared without spaces and dashes: "CAB-1234" and "cab 1234" are the same vehicle. */
export const vehicleKey = (s: string) => s.toUpperCase().replace(/[^\p{L}\p{M}\p{N}]/gu, '');
/** Meter readings have one decimal, as on an odometer. */
export const distance = (m: { start: number; end: number; reset?: { before: number; after: number } | null }) =>
  Math.round((m.reset ? m.reset.before - m.start + m.end - m.reset.after : m.end - m.start) * 10) / 10;
