// What each gate pass type asks for. The form, the server's checks, the details page, the gate screen and the PDF all read this list.
import type { PassType } from './domain.ts';

export interface Field {
  key: string; label: string;
  /** private: stored encrypted, shown only to people who need it. list: choices the administrator maintains. */
  kind?: 'area' | 'number' | 'employee' | 'vehicle' | 'select' | 'list' | 'private';
  required?: true;
  /** Asked for in the form, but older clients may leave it out. */
  expected?: true;
  options?: readonly (readonly [value: string, label: string])[];
  list?: 'vehicle_types' | 'scrap_categories' | 'units';
  /** Only when another field has one of these values. */
  when?: readonly [key: string, ...values: string[]];
  /** Business information the gate does not need. */
  commercial?: true;
}
const remarks: Field = { key: 'remarks', label: 'Remarks', kind: 'area' };
const responsible: Field = { key: 'responsibleEmployeeId', label: 'Responsible employee', kind: 'employee', required: true };
const vehicleNo: Field = { key: 'vehicleNo', label: 'Vehicle registration number', kind: 'vehicle' };
const driver: Field = { key: 'driverName', label: 'Driver name' };
const direction: Field = { key: 'direction', label: 'Direction', kind: 'select', expected: true, options: [['OUT', 'Leaving the factory'], ['IN', 'Coming in']] };
const goods: Field[] = [direction, { key: 'party', label: 'Receiving person or company', required: true }, { key: 'destination', label: 'Destination' }, responsible,
  { key: 'referenceNo', label: 'Document reference' }, vehicleNo, remarks];
const hired = ['ownership', 'HIRED_VEHICLE'] as const, company = ['ownership', 'COMPANY_VEHICLE'] as const, exporting = ['shipmentType', 'EXPORT'] as const;

export const FIELDS: Record<PassType, Field[]> = {
  EMPLOYEE: [{ key: 'movement', label: 'Type of movement', kind: 'select', expected: true, options: [['OFFICIAL', 'Official'], ['PERSONAL', 'Personal']] }, { key: 'destination', label: 'Destination' }, remarks],
  VEHICLE: [
    { key: 'ownership', label: 'Vehicle Ownership Type', kind: 'select', required: true, options: [['COMPANY_VEHICLE', 'Company Vehicle'], ['HIRED_VEHICLE', 'Hired Vehicle']] },
    { ...vehicleNo, required: true }, { key: 'vehicleType', label: 'Vehicle type', kind: 'list', list: 'vehicle_types', required: true },
    { key: 'trip', label: 'Journey', kind: 'select', required: true, options: [['RETURNS', 'Leaves and comes back'], ['ONE_WAY', 'Leaves and does not come back'], ['ARRIVES_FIRST', 'Arrives first, then leaves']] },
    { key: 'assetRef', label: 'Vehicle ID or asset reference', when: company }, { key: 'hiringCompany', label: 'Vehicle owner or hiring company', required: true, when: hired },
    { key: 'provider', label: 'Transport service provider', when: hired }, { key: 'hireRef', label: 'Hire reference', when: hired },
    { ...driver, required: true }, { key: 'driverNo', label: 'Driver employee number', when: company }, { key: 'driverContact', label: 'Driver contact number', kind: 'private', when: hired },
    responsible, { key: 'destination', label: 'Destination', required: true }, { key: 'passengers', label: 'Passengers' }, remarks,
  ],
  RETURNABLE: goods, NON_RETURNABLE: goods,
  SCRAP_SELLING: [
    { key: 'category', label: 'Scrap category', kind: 'list', list: 'scrap_categories', required: true }, { key: 'buyer', label: 'Buyer name', required: true }, { key: 'buyerCompany', label: 'Purchasing company' },
    { key: 'buyerContact', label: 'Buyer contact details', kind: 'private' }, { key: 'saleRef', label: 'Scrap sale reference', commercial: true }, { key: 'invoiceNo', label: 'Invoice or receipt reference', commercial: true },
    { ...vehicleNo, required: true }, { ...driver, required: true }, responsible, remarks,
  ],
  SHIPMENT: [
    { key: 'shipmentType', label: 'Shipment type', kind: 'select', required: true, options: [['DOMESTIC', 'Domestic shipment'], ['EXPORT', 'Export shipment']] }, { key: 'shipmentNo', label: 'Shipment number', required: true },
    { key: 'customer', label: 'Customer name', required: true }, { key: 'destination', label: 'Destination', required: true }, responsible, { key: 'deliveryNote', label: 'Delivery note number', required: true }, { key: 'dispatchRef', label: 'Dispatch reference' },
    { key: 'packingList', label: 'Packing list reference' }, { key: 'invoiceNo', label: 'Invoice reference', commercial: true }, { key: 'poNo', label: 'Purchase order reference', commercial: true },
    { key: 'transportCompany', label: 'Transport company' }, vehicleNo, driver,
    { key: 'containerNo', label: 'Container number', when: exporting }, { key: 'sealNo', label: 'Container seal number', when: exporting }, { key: 'bookingRef', label: 'Booking reference', when: exporting }, { key: 'shippingLine', label: 'Shipping line', when: exporting },
    { key: 'forwarder', label: 'Freight forwarder', when: exporting }, { key: 'port', label: 'Destination port', when: exporting }, { key: 'exportRef', label: 'Export reference number', when: exporting }, remarks,
  ],
  VISITOR: [{ key: 'groupSize', label: 'Number of visitors', kind: 'number' }, { key: 'idRef', label: 'Identification reference', kind: 'private' }, remarks],
  TEMPORARY_GUARDROOM: [
    { key: 'person', label: 'Person\'s name', required: true }, { key: 'employeeNo', label: 'Employee number' }, { key: 'company', label: 'Company' }, { ...direction, required: true, expected: undefined },
    vehicleNo, { key: 'itemsNote', label: 'Items carried' }, { key: 'remarks', label: 'Security remarks', kind: 'area' },
  ],
};

const base: Field[] = [{ key: 'code', label: 'Item code', required: true }, { key: 'description', label: 'Description', required: true }];
const amount: Field[] = [{ key: 'quantity', label: 'Quantity', kind: 'number', required: true }, { key: 'uom', label: 'Unit', kind: 'list', list: 'units', required: true }];
const note: Field = { key: 'remarks', label: 'Item remarks' }, weights: Field[] = [{ key: 'grossWeight', label: 'Gross weight', kind: 'number' }];
const things: Field[] = [...base, ...amount, { key: 'assetNo', label: 'Asset number' }, { key: 'serialNo', label: 'Serial number' }, { key: 'condition', label: 'Condition' }, note];
export const ITEM_FIELDS: Partial<Record<PassType, Field[]>> = {
  RETURNABLE: things, NON_RETURNABLE: things,
  SCRAP_SELLING: [...base, ...weights, { key: 'tareWeight', label: 'Tare weight', kind: 'number' }, ...amount, { key: 'rate', label: 'Selling rate', kind: 'number', commercial: true }, note],
  SHIPMENT: [...base, ...amount, { key: 'batchNo', label: 'Batch or lot number' }, { key: 'cartons', label: 'Cartons', kind: 'number' }, { key: 'pallets', label: 'Pallets', kind: 'number' }, ...weights, { key: 'netWeight', label: 'Net weight', kind: 'number' }, note],
};
export const applies = (f: Field, v: Record<string, unknown>) => !f.when || f.when.slice(1).includes(v[f.when[0]] as string);
/** Scrap sold by weight: the quantity is the net weight. Returns the quantity and the value of the sale. */
export function scrapLine(i: { grossWeight?: number | null; tareWeight?: number | null; quantity?: number | null; rate?: number | null }) {
  const round = (n: number, f: number) => Math.round((n + Number.EPSILON) * f) / f;
  const quantity = i.grossWeight ? round(i.grossWeight - (i.tareWeight ?? 0), 1000) : i.quantity ?? 0;
  return { quantity, value: i.rate == null ? null : round(quantity * i.rate, 100) };
}
