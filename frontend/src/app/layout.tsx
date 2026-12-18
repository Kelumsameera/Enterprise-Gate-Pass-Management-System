import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { LanguageProvider } from '@/i18n';
import '@/styles/globals.css';

export const metadata: Metadata = { title: 'Gate Pass Management System', description: 'Secure. Smart. Seamless.', icons: '/api/v1/branding/logo' };
const theme = `try{var t=localStorage.getItem('gpms-theme');document.documentElement.dataset.theme=t||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}`;

// Asks who is signed in while the page's scripts are still downloading; services/api.ts picks the answers up once.
const early = `try{if(!/^\\/(login|register|set-password)/.test(location.pathname)){var h={headers:{'Accept-Language':document.documentElement.lang}};window.gpmsEarly={};['/auth/me'].concat(location.pathname==='/'?['/dashboard']:[]).forEach(function(p){(gpmsEarly[p]=fetch('/api/v1'+p,h)).catch(function(){})})}}catch(e){}`;

export default async function Root({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const lang = (await cookies()).get('gpms-lang')?.value === 'si' ? 'si' : 'en';
  return <html lang={lang} suppressHydrationWarning><head><script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: theme + early }} /></head><body><LanguageProvider initial={lang}>{children}</LanguageProvider></body></html>;
}
