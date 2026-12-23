'use client';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Icon, type IconName } from '@/components/icons';
import { Alert, Badge, Button } from '@/components/ui';
import { t } from '@/i18n';
import { appList, installed, platform, type AppFile, type AppList } from '@/services/apps';
import { Frame } from './auth';

/** The browser's offer to install, kept by the script in the page's head because it can come before this page is ready. */
const offer = () => (typeof window === 'undefined' ? null : ((window as any).gpmsInstall ?? null));
const onOffer = (f: () => void) => { window.addEventListener('gpms-install', f); return () => window.removeEventListener('gpms-install', f); };

function Choice({ icon, title, mine, children }: { icon: IconName; title: string; mine: boolean; children: ReactNode }) {
  return <section className="app-choice" aria-label={title}><h2><Icon name={icon} size={24} />{title}{mine && <Badge tone="ok">{t('For this device')}</Badge>}</h2>{children}</section>;
}
const File = ({ of, label, mine }: { of: AppFile; label: string; mine: boolean }) => <a className={`btn ${mine ? 'primary' : ''}`} href={`/downloads/${of.file}`} download>
  <Icon name="download" />{label}<span className="small">{of.size < 1048576 ? `${Math.ceil(of.size / 1024)} KB` : `${(of.size / 1048576).toFixed(1)} MB`}</span></a>;

export function Download() {
  return <Frame long title={t('Get the app')}><Choices /></Frame>;
}
/** Frame shows this only in the browser, so the device can be read while rendering. */
function Choices() {
  const [list, setList] = useState<AppList | null>(null), here = platform(), prompt = useSyncExternalStore(onOffer, offer, () => null), [done, setDone] = useState(installed);
  useEffect(() => { void appList().then(setList); }, []);
  const install = async () => {
    await prompt.prompt();
    if ((await prompt.userChoice).outcome === 'accepted') setDone(true);
    (window as any).gpmsInstall = null; // a browser lets each offer be used once
    window.dispatchEvent(new Event('gpms-install'));
  };
  const web = here === 'ios' || here === 'other' || (here === 'windows' ? !list?.windows : !list?.android);
  const parts = [
    { key: 'windows', mine: here === 'windows', show: !!list?.windows, node: list?.windows && <Choice key="windows" icon="desktop" title="Windows" mine={here === 'windows'}>
      <File of={list.windows} label={t('Download for Windows')} mine={here === 'windows'} />
      <p className="muted small">{t('Open the downloaded file to install. If Windows says the publisher is unknown, choose More info, then Run anyway.')}</p></Choice> },
    { key: 'android', mine: here === 'android', show: !!list?.android, node: list?.android && <Choice key="android" icon="phone" title="Android" mine={here === 'android'}>
      <File of={list.android} label={t('Download for Android')} mine={here === 'android'} />
      <p className="muted small">{t('Open the downloaded file. If the phone asks, allow this browser to install apps, then go back and choose Install. Android 8 or newer.')}</p></Choice> },
    { key: 'web', mine: web, show: true, node: <Choice key="web" icon="globe" title={t('iPhone, iPad, Mac and others')} mine={web}>
      {prompt && !done ? <Button variant={web ? 'primary' : ''} icon="download" onClick={() => void install()}>{t('Install from this browser')}</Button>
        : here === 'ios' ? <ol className="app-steps"><li>{t('Open this page in Safari.')}</li><li>{t('Tap the Share button.')}</li><li>{t('Choose Add to Home Screen, then Add.')}</li></ol>
          : <p>{t('iPhone or iPad: open this page in Safari, tap Share, then Add to Home Screen. Computer: open this page in Chrome or Edge and choose Install in the address bar. On a Mac, Safari has File, then Add to Dock.')}</p>}</Choice> },
  ].filter((p) => p.show).sort((a, b) => Number(b.mine) - Number(a.mine));
  return <>{done && <Alert tone="ok">{t('The app is installed on this device.')}</Alert>}{parts.map((p) => p.node)}<a className="btn plain" href="/login">{t('Back to sign in')}</a></>;
}
