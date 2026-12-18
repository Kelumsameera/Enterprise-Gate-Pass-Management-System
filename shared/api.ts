// What the API answers, written once. The server's handlers promise these shapes and the pages read them, so a renamed
// field is found by the type check. Dates travel as text: pages use Json<...>.
import type { EventType, PassStatus, PassType } from './domain.ts';

/** The same answer after it has travelled as JSON. */
export type Json<T> = T extends Date ? string : T extends (infer U)[] ? Json<U>[] : T extends object ? { [K in keyof T]: Json<T[K]> } : T;

export type NextStepKind = 'OVERDUE' | 'SENT_BACK' | 'DUE_SOON' | 'ACKNOWLEDGE' | 'DRAFT' | 'UNFINISHED' | 'APPROVER_LATE';
export interface NextStep { kind: NextStepKind; type: string; passId: number | null; passNo: string | null; title: string | null; at: Date | null; note: string | null }
export interface Dashboard {
  next: NextStep[];
  mine: Record<'pending' | 'issued' | 'active' | 'drafts', number>;
  approvals: { pending: number };
  passes: Record<'pending' | 'issued' | 'outside' | 'visitors' | 'overdue' | 'approved30d' | 'rejected30d', number> | null;
  trend: { day: string; entries: number; exits: number }[] | null;
  byType: { type: string; n: number }[] | null;
  admin: Record<'users' | 'employees' | 'departments' | 'gates' | 'openIncidents', number> | null;
  security: { id: number; action: string; createdAt: Date; ip: string | null; actorName?: string | null }[] | null;
  /** scrapValue only for people who may see money. */
  flow: (Record<'companyOut' | 'hiredOut' | 'journeysDone' | 'companyKm' | 'hiredKm' | 'itemsOut' | 'returnsLate' | 'nonReturnable' | 'scrap' | 'shipments', number> & { scrapValue?: number }) | null;
  guardroom: { id: number; passNo: string; title: string; status: PassStatus; createdAt: Date; gateName?: string | null; seen: boolean; mine: boolean }[];
}
export interface ApprovalRoute { steps: { name: string; people: string[] }[] }
export interface SavedItem { id: number; type: string; name: string; version: number; updatedAt: Date; data: Record<string, any> }
export interface PushInfo { available: boolean; key: string | null; devices: string[] }
export interface ReportInfo { key: string; group: string; title: string; filters: string[] }
export interface QuarantinedFile { id: number; filename: string; passId: number | null; passNo: string | null; virus: string; foundAt: Date }
export interface Preferences { emailAvailable: boolean; items: { eventType: EventType; mandatory: boolean; email: boolean }[] }
export interface Health {
  databaseBytes: number; queuedEvents: number; failedDeliveries: number; unsealedAudit: number; failures: { id: number; title: string; status: string; lastError: string | null; attempts: number }[];
  databaseMs: number; uptimeSeconds: number; memoryMb: number; dbConnections: number; liveClients: number; emailConfigured: boolean; virusScanner: boolean; pushConfigured: boolean; notScanned: number; quarantined: number;
  deploymentMode: 'local' | 'cloud'; gateMovements: boolean; lastBackupAt: Date | null; backupLate: boolean; auditCheck: { at: Date; ok: boolean; checked: number; brokenAtLogId?: number | null } | null;
}
/** A request in the approval inbox. */
export interface ApprovalItem {
  id: number; passId: number; passNo: string; type: PassType; passStatus: PassStatus; stepName: string; status: string; round: number; activatedAt: Date | null; escalatedAt: Date | null; dueAt?: Date | null; decidedAt: Date | null;
  comment: string | null; purpose: string; startsAt: Date; returnDueAt: Date | null; title: string; requesterName?: string; departmentName?: string; reasonName?: string;
}
