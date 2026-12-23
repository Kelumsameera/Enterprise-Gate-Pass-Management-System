import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import icon192 from '@/assets/icon-192.png';
import { LanguageProvider } from '@/i18n';
import '@/styles/globals.css';

export const metadata: Metadata = { title: 'Gate Pass Management System', description: 'Secure. Smart. Seamless.', icons: { icon: '/api/v1/branding/logo', apple: icon192.src } };
const theme = `try{var t=localStorage.getItem('gpms-theme');document.documentElement.dataset.theme=t||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}`;

// Asks who is signed in while the page's scripts are still downloading; services/api.ts picks the answers up once.
const early = `try{if(!/^\\/(login|register|set-password|download)/.test(location.pathname)){var h={headers:{'Accept-Language':document.documentElement.lang}};window.gpmsEarly={};['/auth/me'].concat(location.pathname==='/'?['/dashboard']:[]).forEach(function(p){(gpmsEarly[p]=fetch('/api/v1'+p,h)).catch(function(){})})}}catch(e){}`;

// The browser offers installation once, often before the page is ready. It waits here for the page "Get the app".
const install = `addEventListener('beforeinstallprompt',function(e){e.preventDefault();window.gpmsInstall=e;dispatchEvent(new Event('gpms-install'))});`;

export default async function Root({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const lang = (await cookies()).get('gpms-lang')?.value === 'si' ? 'si' : 'en';
  return <html lang={lang} suppressHydrationWarning><head><script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: install + theme + early }} /></head><body><LanguageProvider initial={lang}>{children}</LanguageProvider></body></html>;
}
