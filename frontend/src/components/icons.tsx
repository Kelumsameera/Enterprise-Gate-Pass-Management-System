import { TbDeviceDesktop, TbDeviceMobile, TbDownload, TbWorld, TbAlertTriangle, TbArrowRight, TbBarrierBlock, TbBell, TbBook2, TbBrandGoogle, TbBuilding, TbBuildingCottage, TbCalendar, TbCamera, TbCar, TbChartBar, TbCheck, TbChevronLeft, TbChevronRight, TbClipboardList, TbClock, TbEye, TbEyeOff, TbId, TbKey, TbLanguage, TbLayoutDashboard, TbLock, TbLogin2, TbLogout, TbMenu2, TbMoon, TbPackage, TbPlus, TbRepeat, TbScale, TbScan, TbSearch, TbSettings, TbShip, TbSitemap, TbTicket, TbTrash, TbTruck, TbUser, TbUserPlus, TbUsers, TbX } from 'react-icons/tb';

/** All icons come from one set (Tabler), so they share the same line. */
const ICONS = {
  home: TbLayoutDashboard, pass: TbTicket, check: TbCheck, x: TbX, scan: TbScan, eye: TbEye, alert: TbAlertTriangle, users: TbUsers, building: TbBuilding, gate: TbBarrierBlock,
  key: TbKey, flow: TbSitemap, chart: TbChartBar, log: TbClipboardList, gear: TbSettings, bell: TbBell, menu: TbMenu2, moon: TbMoon, user: TbUser, out: TbLogout, plus: TbPlus,
  truck: TbTruck, loop: TbRepeat, box: TbPackage, scale: TbScale, ship: TbShip, badge: TbId, booth: TbBuildingCottage, camera: TbCamera, search: TbSearch, clock: TbClock,
  language: TbLanguage, trash: TbTrash, google: TbBrandGoogle, join: TbUserPlus, car: TbCar, book: TbBook2, lock: TbLock, hide: TbEyeOff, in: TbLogin2, next: TbArrowRight, calendar: TbCalendar, back: TbChevronLeft, download: TbDownload, desktop: TbDeviceDesktop, phone: TbDeviceMobile, globe: TbWorld, forward: TbChevronRight,
};
export type IconName = keyof typeof ICONS;
/** SmartInnovate, who made the system: a gate pass with its notch, and the spark of an idea in it. */
export const Maker = () => <div className="maker" lang="en"><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" d="M7 3h10a4 4 0 0 1 4 4v2.2a2.8 2.8 0 0 0 0 5.6V17a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4v-2.2a2.8 2.8 0 0 0 0-5.6V7a4 4 0 0 1 4-4Z" /><path fill="#fff" d="M12 6.6c.5 3.3 2.1 4.9 5.4 5.4-3.3.5-4.9 2.1-5.4 5.4-.5-3.3-2.1-4.9-5.4-5.4 3.3-.5 4.9-2.1 5.4-5.4Z" /></svg><span className="label">Smart<b>Innovate</b></span></div>;
/** One picture for each gate pass type, used everywhere the type is shown. */
export const TYPE_ICON: Record<string, IconName> = { EMPLOYEE: 'user', VEHICLE: 'truck', RETURNABLE: 'loop', NON_RETURNABLE: 'box', SCRAP_SELLING: 'scale', SHIPMENT: 'ship', VISITOR: 'badge', TEMPORARY_GUARDROOM: 'booth', MATERIAL: 'box', ASSET: 'box' };
export const Icon = ({ name, size = 18 }: { name: IconName; size?: number }) => {
  const Shape = ICONS[name];
  return <Shape size={size} aria-hidden="true" />;
};
