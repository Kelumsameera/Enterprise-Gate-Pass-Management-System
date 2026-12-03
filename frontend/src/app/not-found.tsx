'use client';
import Link from 'next/link';
import { LanguageSwitch, t } from '@/i18n';
export default function NotFound() {
  return <main className="empty"><LanguageSwitch /><h1>{t('Page not found')}</h1><Link href="/">{t('Go to the dashboard')}</Link></main>;
}
