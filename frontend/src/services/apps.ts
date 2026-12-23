// The installed forms of this system: the Windows and Android apps (folder "apps"), and the web app installed by the browser.
export type Platform = 'windows' | 'android' | 'ios' | 'other';
/** True inside our own Windows or Android app. */
export const inApp = () => typeof navigator !== 'undefined' && /GatePass(Windows|Android)\//.test(navigator.userAgent);
/** True when the page runs as an app of any kind, so there is nothing left to install. */
export const installed = () => inApp() || (typeof window !== 'undefined' && (window.matchMedia('(display-mode: standalone)').matches || (navigator as any).standalone === true));
export function platform(): Platform {
  const ua = navigator.userAgent;
  if (/android/i.test(ua)) return 'android';
  // An iPad says it is a Mac, but no Mac has a touch screen.
  if (/iphone|ipad|ipod/i.test(ua) || (/macintosh/i.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  return /windows/i.test(ua) ? 'windows' : 'other';
}
export interface AppFile { file: string; size: number; sha256: string }
export interface AppList { version: string; windows?: AppFile; android?: AppFile }
/** The files this server offers. A server without them answers 404; then only the browser's own installation is shown. */
export const appList = (): Promise<AppList | null> => fetch('/downloads/apps.json', { cache: 'no-cache' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
