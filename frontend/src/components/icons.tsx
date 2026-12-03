import { TbAlertTriangle, TbArrowRight, TbBarrierBlock, TbBell, TbBook2, TbBrandGoogle, TbBuilding, TbBuildingCottage, TbCamera, TbCar, TbChartBar, TbCheck, TbClipboardList, TbClock, TbEye, TbEyeOff, TbId, TbKey, TbLanguage, TbLayoutDashboard, TbLock, TbLogin2, TbLogout, TbMenu2, TbMoon, TbPackage, TbPlus, TbRepeat, TbScale, TbScan, TbSearch, TbSettings, TbShip, TbSitemap, TbTicket, TbTrash, TbTruck, TbUser, TbUserPlus, TbUsers, TbX } from 'react-icons/tb';

/** All icons come from one set (Tabler), so they share the same line. */
const ICONS = {
  home: TbLayoutDashboard, pass: TbTicket, check: TbCheck, x: TbX, scan: TbScan, eye: TbEye, alert: TbAlertTriangle, users: TbUsers, building: TbBuilding, gate: TbBarrierBlock,
  key: TbKey, flow: TbSitemap, chart: TbChartBar, log: TbClipboardList, gear: TbSettings, bell: TbBell, menu: TbMenu2, moon: TbMoon, user: TbUser, out: TbLogout, plus: TbPlus,
  truck: TbTruck, loop: TbRepeat, box: TbPackage, scale: TbScale, ship: TbShip, badge: TbId, booth: TbBuildingCottage, camera: TbCamera, search: TbSearch, clock: TbClock,
  language: TbLanguage, trash: TbTrash, google: TbBrandGoogle, join: TbUserPlus, car: TbCar, book: TbBook2, lock: TbLock, hide: TbEyeOff, in: TbLogin2, next: TbArrowRight,
};
export type IconName = keyof typeof ICONS;
/** One picture for each gate pass type, used everywhere the type is shown. */
export const TYPE_ICON: Record<string, IconName> = { EMPLOYEE: 'user', VEHICLE: 'truck', RETURNABLE: 'loop', NON_RETURNABLE: 'box', SCRAP_SELLING: 'scale', SHIPMENT: 'ship', VISITOR: 'badge', TEMPORARY_GUARDROOM: 'booth', MATERIAL: 'box', ASSET: 'box' };
export const Icon = ({ name, size = 18 }: { name: IconName; size?: number }) => {
  const Shape = ICONS[name];
  return <Shape size={size} aria-hidden="true" />;
};
