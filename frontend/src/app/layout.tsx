import type { Metadata } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { LanguageProvider } from '@/i18n';
import '@/styles/globals.css';

export const metadata: Metadata = { title: 'Gate Pass Management System', description: 'Secure. Smart. Seamless.', icons: '/api/v1/branding/logo' };
const theme = `try{var t=localStorage.getItem('gpms-theme');document.documentElement.dataset.theme=t||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light')}catch(e){}`;

export default async function Root({ children }: { children: ReactNode }) {
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const lang = (await cookies()).get('gpms-lang')?.value === 'si' ? 'si' : 'en';
  return <html lang={lang} suppressHydrationWarning><head><script nonce={nonce} suppressHydrationWarning dangerouslySetInnerHTML={{ __html: theme }} /></head><body><LanguageProvider initial={lang}>{children}</LanguageProvider></body></html>;
}
