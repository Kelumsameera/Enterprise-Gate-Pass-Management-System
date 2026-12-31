// Required reference data (not demonstration data). Values listed as "proposed" in docs/SRS.md need business confirmation.
import { ALL_TYPES, PASS_TYPES, type PassType } from '../../../shared/domain.ts';

export const PERMISSIONS: Record<string, string> = {
  'pass.create.employee': 'Request employee gate passes', 'pass.create.visitor': 'Request visitor gate passes', 'pass.create.vehicle': 'Request vehicle gate passes',
  'pass.create.returnable': 'Request returnable gate passes', 'pass.create.non_returnable': 'Request non-returnable gate passes', 'pass.create.scrap_selling': 'Request scrap selling gate passes', 'pass.create.shipment': 'Request shipment gate passes',
  'pass.create.temporary_guardroom': 'Create temporary guardroom records', 'pass.extend': 'Extend return dates and close passes with missing items', 'scrap.finance': 'View scrap selling rates and values',
  'vehicle.manage': 'Manage the vehicle list', 'vehicle.correct': 'Correct meter readings and record odometer resets', 'pass.create.on_behalf': 'Request employee passes for another employee',
  'pass.view.department': 'View passes of permitted departments', 'pass.view.all': 'View all passes', 'pass.revoke': 'Revoke issued passes',
  'approval.decide': 'Approve or reject assigned requests', 'gate.record': 'Verify passes and record movements at assigned gates', 'gate.monitor': 'Monitor activity at all gates',
  'incident.report': 'Report security incidents', 'incident.manage': 'View and resolve all security incidents', 'employee.view': 'View employee records',
  'employee.manage': 'Create, edit and import employees', 'department.manage': 'Manage departments and their approvers', 'gate.manage': 'Manage gates and officer assignments',
  'report.view': 'View reports', 'report.export': 'Export reports', 'user.manage': 'Manage user accounts', 'role.manage': 'Manage roles and permissions',
  'workflow.manage': 'Manage approval workflows and pass reasons', 'settings.manage': 'Manage system settings', 'audit.view': 'View audit logs', 'system.health': 'View system health',
  'registration.approve': 'Approve new accounts',
  'limit.manage': 'Set gate pass limits for departments',
  'retention.manage': 'Manage data retention and legal holds',
};
const all = Object.keys(PERMISSIONS), create = all.filter((p) => /^pass\.create\.(?!on_behalf|temporary)/.test(p));
export const ROLES: [key: string, name: string, description: string, permissions: string[]][] = [
  ['SUPER_ADMIN', 'Super Admin', 'System administration. Holds no approval or gate-recording authority.', all.filter((p) => !['approval.decide', 'gate.record', 'pass.create.on_behalf', 'pass.create.temporary_guardroom'].includes(p))],
  ['HR_ADMIN', 'Admin / HR', 'Employees, departments, visitors and reports', ['pass.create.employee', 'pass.create.visitor', 'pass.create.on_behalf', 'pass.view.all', 'gate.monitor', 'employee.view', 'employee.manage', 'department.manage', 'report.view', 'report.export', 'incident.report', 'vehicle.manage', 'limit.manage', 'registration.approve']],
  ['GENERAL_MANAGER', 'General Manager', 'Final approval of goods leaving the factory', [...create, 'pass.view.all', 'pass.revoke', 'pass.extend', 'scrap.finance', 'vehicle.correct', 'approval.decide', 'report.view', 'report.export', 'incident.report', 'limit.manage']],
  ['MANAGER', 'Manager', 'Second-level approver', [...create, 'pass.view.department', 'pass.revoke', 'pass.extend', 'scrap.finance', 'vehicle.correct', 'approval.decide', 'report.view', 'report.export', 'incident.report', 'limit.manage']],
  ['EXECUTIVE', 'Executive', 'First-level approver', [...create, 'pass.view.department', 'approval.decide', 'incident.report']],
  ['SECURITY', 'Security Officer', 'Gate verification and movement recording', ['gate.record', 'incident.report', 'pass.create.visitor', 'pass.create.temporary_guardroom']],
  ['EMPLOYEE', 'Employee', 'Own gate pass requests', create],
];
export const REASONS: [type: string, name: string, nameSi: string, returns: boolean][] = [
  ['EMPLOYEE', 'Official duty', 'රාජකාරි කටයුතු', true], ['EMPLOYEE', 'Personal', 'පෞද්ගලික', true], ['EMPLOYEE', 'Medical', 'වෛද්‍ය කටයුතු', true],
  ['EMPLOYEE', 'Temporary exit', 'තාවකාලික පිටවීම', true], ['EMPLOYEE', 'Early departure', 'කලින් පිටවීම', false], ['EMPLOYEE', 'Other', 'වෙනත්', true],
  ['VISITOR', 'Meeting', 'රැස්වීම', true], ['VISITOR', 'Maintenance or service', 'නඩත්තු හෝ සේවා කටයුතු', true], ['VISITOR', 'Interview', 'සම්මුඛ පරීක්ෂණය', true],
  ['VISITOR', 'Audit or inspection', 'විගණනය හෝ පරීක්ෂාව', true], ['VISITOR', 'Other', 'වෙනත්', true],
  ['RETURNABLE', 'External repair', 'බාහිර අලුත්වැඩියාව', true], ['RETURNABLE', 'External maintenance', 'බාහිර නඩත්තුව', true], ['RETURNABLE', 'Calibration', 'ක්‍රමාංකනය', true],
  ['RETURNABLE', 'External processing', 'බාහිර සැකසුම්', true], ['RETURNABLE', 'Temporary transfer', 'තාවකාලික මාරුව', true], ['RETURNABLE', 'Temporary loan', 'තාවකාලිකව ලබා දීම', true], ['RETURNABLE', 'Testing', 'පරීක්ෂා කිරීම', true], ['RETURNABLE', 'Other', 'වෙනත්', true],
  ['NON_RETURNABLE', 'Permanent material issue', 'ද්‍රව්‍ය ස්ථිරව නිකුත් කිරීම', false], ['NON_RETURNABLE', 'Authorized disposal', 'අනුමත බැහැර කිරීම', false], ['NON_RETURNABLE', 'Permanent transfer', 'ස්ථිර මාරුව', false],
  ['NON_RETURNABLE', 'Supplier return', 'සැපයුම්කරුට ආපසු යැවීම', false], ['NON_RETURNABLE', 'Authorized donation', 'අනුමත පරිත්‍යාගය', false], ['NON_RETURNABLE', 'Other', 'වෙනත්', false],
  ['SCRAP_SELLING', 'Scrap sale', 'ඉවතලන ද්‍රව්‍ය විකිණීම', false],
  ['SHIPMENT', 'Customer order', 'පාරිභෝගික ඇණවුම', false], ['SHIPMENT', 'Sample dispatch', 'සාම්පල යැවීම', false], ['SHIPMENT', 'Other', 'වෙනත්', false],
  ['TEMPORARY_GUARDROOM', 'Urgent short exit', 'හදිසි කෙටි පිටවීම', false], ['TEMPORARY_GUARDROOM', 'Late arrival', 'ප්‍රමාද වී පැමිණීම', false], ['TEMPORARY_GUARDROOM', 'Unplanned delivery', 'සැලසුම් නොකළ භාරදීම', false], ['TEMPORARY_GUARDROOM', 'Other', 'වෙනත්', false],
  ['VEHICLE', 'Delivery', 'භාරදීම', true], ['VEHICLE', 'Collection', 'භාරගැනීම', true], ['VEHICLE', 'Staff transport', 'සේවක ප්‍රවාහනය', true], ['VEHICLE', 'Official duty', 'රාජකාරි කටයුතු', true], ['VEHICLE', 'Other', 'වෙනත්', true],
];
export const TEMPLATES: [type: string, title: string, body: string, titleSi: string, bodySi: string][] = [
  ['APPROVAL_REQUIRED', 'Approval required: {passNo}', '{requester} submitted a {type} gate pass that needs your decision.', 'අනුමැතිය අවශ්‍යයි: {passNo}', '{requester} ඉදිරිපත් කළ {type} ගේට් පාස් ඉල්ලීමට ඔබේ තීරණය අවශ්‍යයි.'],
  ['PASS_SUBMITTED', 'Request submitted: {passNo}', 'Your {type} gate pass request was submitted for approval.', 'ඉල්ලීම ඉදිරිපත් කළා: {passNo}', 'ඔබේ {type} ගේට් පාස් ඉල්ලීම අනුමැතිය සඳහා ඉදිරිපත් කළා.'],
  ['PASS_STEP_APPROVED', 'Approved at one level: {passNo}', '{step} was completed. The request has moved to the next level.', 'එක් මට්ටමක අනුමැතිය ලැබුණා: {passNo}', '{step} සම්පූර්ණයි. ඉල්ලීම ඊළඟ මට්ටමට යොමු කළා.'],
  ['PASS_SENT_BACK', 'Please correct your request: {passNo}', 'What to change: {note}\nEdit the request and submit it again.', 'ඔබේ ඉල්ලීම නිවැරදි කරන්න: {passNo}', 'වෙනස් කළ යුතු දේ: {note}\nඉල්ලීම සංස්කරණය කර නැවත ඉදිරිපත් කරන්න.'],
  ['PASS_REJECTED', 'Request rejected: {passNo}', 'Reason: {note}', 'ඉල්ලීම ප්‍රතික්ෂේප කළා: {passNo}', 'හේතුව: {note}'],
  ['PASS_ISSUED', 'Gate pass issued: {passNo}', 'The digital gate pass is ready to use at the gate.', 'ගේට් පාස් නිකුත් කළා: {passNo}', 'ඩිජිටල් ගේට් පාස් දැන් ගේට්ටුවේදී භාවිත කළ හැකියි.'],
  ['PASS_REVOKED', 'Gate pass revoked: {passNo}', 'Reason: {note}', 'ගේට් පාස් අවසරය අවලංගු කළා: {passNo}', 'හේතුව: {note}'],
  ['PASS_EXPIRED', 'Gate pass expired: {passNo}', 'The pass was not used within its validity period.', 'ගේට් පාස් වලංගු කාලය අවසන්: {passNo}', 'වලංගු කාලය තුළ ගේට් පාස් භාවිත කළේ නැහැ.'],
  ['RETURN_DUE_SOON', 'Return due soon: {passNo}', 'The expected return time is approaching.', 'ආපසු පැමිණිය යුතු වේලාව ළඟයි: {passNo}', 'අපේක්ෂිත ආපසු පැමිණීමේ වේලාව ළඟ වෙමින් පවතී.'],
  ['RETURN_OVERDUE', 'Return overdue: {passNo}', 'The expected return time has passed and no return is recorded.', 'ආපසු පැමිණීම ප්‍රමාදයි: {passNo}', 'අපේක්ෂිත වේලාව පසු වී ඇති අතර ආපසු පැමිණීමක් සටහන් වී නැහැ.'],
  ['SECURITY_INCIDENT', 'Security incident: {title}', 'Severity {severity}. Open the incident for details.', 'ආරක්ෂක සිද්ධිය: {title}', 'බරපතලකම: {severity}. විස්තර සඳහා සිද්ධිය විවෘත කරන්න.'],
  ['GATE_MOVEMENT', '{movement}: {passNo}', '{person} passed {gate} at {at}.', '{movement}: {passNo}', '{person}, {gate}, {at}.'],
  ['VISITOR_ARRIVED', 'Your visitor has arrived: {person}', '{person} entered through {gate} at {at}.', 'ඔබේ අමුත්තා පැමිණ ඇත: {person}', '{person}, {gate}, {at}.'],
  ['GUARDROOM_RECORD', 'Temporary Guardroom Record Created', 'Reference: {passNo}\nPerson: {person}\nDepartment: {department}\nReason: {reason}\nRecorded By: {officer}\nRecorded At: {at}\n\nThis is an informational notification.\nNo approval is required.',
    'තාවකාලික ආරක්ෂක කුටි වාර්තාවක් සටහන් කර ඇත.', 'යොමු අංකය: {passNo}\nපුද්ගලයාගේ නම: {person}\nදෙපාර්තමේන්තුව: {department}\nහේතුව: {reason}\nසටහන් කළ නිලධාරියා: {officer}\nදිනය සහ වේලාව: {at}\n\nමෙය දැනුවත් කිරීමක් පමණි.\nඅනුමැතියක් අවශ්‍ය නොවේ.'],
  ['ACCOUNT_REQUEST', 'New account request: {person}', '{person} (employee no. {employeeNo}) asked for an account. Check who they are, then approve or reject.', 'නව ගිණුම් ඉල්ලීම: {person}', '{person} (සේවක අංකය {employeeNo}) ගිණුමක් ඉල්ලා ඇත. අනන්‍යතාව පරීක්ෂා කර අනුමත කරන්න හෝ ප්‍රතික්ෂේප කරන්න.'],
  ['ACCOUNT_SECURITY', 'Account security notice', '{note}', 'ගිණුම් ආරක්ෂණ දැනුම්දීම', '{note}'],
];
export const STEP_NAMES: Record<string, [string, string]> = { EXECUTIVE: ['Executive approval', 'විධායක අනුමැතිය'], MANAGER: ['Manager approval', 'කළමනාකරු අනුමැතිය'], HOST: ['Host approval', 'සත්කාරක අනුමැතිය'], GENERAL_MANAGER: ['General Manager approval', 'සාමාන්‍යාධිකාරී අනුමැතිය'] };
/** Goods leave the factory only after the General Manager's final approval. */
export const GM_TYPES: PassType[] = ['RETURNABLE', 'NON_RETURNABLE', 'SCRAP_SELLING', 'SHIPMENT'];
/** Proposed reference prefixes. */
export const PREFIXES: Record<PassType, string> = { EMPLOYEE: 'EMP', VEHICLE: 'VEH', RETURNABLE: 'RET', NON_RETURNABLE: 'NRT', SCRAP_SELLING: 'SCP', SHIPMENT: 'SHP', VISITOR: 'VIS', TEMPORARY_GUARDROOM: 'TGP' };
const LATE: Record<PassType, number> = { EMPLOYEE: 240, VEHICLE: 480, RETURNABLE: 1440, NON_RETURNABLE: 1440, SCRAP_SELLING: 1440, SHIPMENT: 1440, VISITOR: 480, TEMPORARY_GUARDROOM: 720 };
const each = (key: string, value: (t: PassType) => unknown) => Object.fromEntries(PASS_TYPES.map((t) => [`${key}.${t.toLowerCase()}`, value(t)]));
export const SETTINGS: Record<string, unknown> = {
  'branding.company_name': 'Flexicare Lanka (Pvt) Ltd', 'branding.accent': '#0f766e', 'branding.contact': '', 'branding.logo': null,
  ...each('modules', () => true), ...each('prefix', (t) => PREFIXES[t]), 'pass.early_minutes': 60, ...each('pass.late_minutes', (t) => LATE[t]),
  'fields.required': [], 'return.max_days': 0,
  'lists.vehicle_types': 'Car\nVan\nBus\nTruck\nLorry\nMotorcycle\nThree-wheeler\nOther', 'lists.scrap_categories': 'Metal scrap\nPlastic scrap\nPaper and cardboard\nElectronic scrap\nRubber scrap\nPackaging waste\nOther',
  'lists.units': 'pcs\nkg\nbox\nroll\nset\nlitre\nmetre', 'vehicle.require_meter_photo': false, 'gate.scrap_tolerance_percent': 0,
  'guardroom.rules': [], 'guardroom.procedure': '',
  'pass.due_soon_minutes': 30, 'approval.distinct_approvers': true,
  'gate.min_seconds_between_movements': 15, 'gate.enforce_operating_hours': false, 'gate.allow_manual_lookup': true,
  'auth.registration': true, 'auth.require_admin_mfa': false, 'auth.session_idle_minutes': 60, 'auth.session_max_hours': 12,
  'language.default': 'en', 'language.report': 'user', 'language.terms': '',
};
export const RETENTION = ['visitor_details', 'attachments', ...ALL_TYPES.map((t) => `movements_${t.toLowerCase()}`), 'passes', 'notifications', 'sessions', 'audit_logs'];
/** Workflows ready to be chosen for single employees: name and who decides. They do nothing until someone chooses one. */
export const READY_WORKFLOWS = [['Executive approval only', 'EXECUTIVE'], ['Manager approval only', 'MANAGER']] as const;
