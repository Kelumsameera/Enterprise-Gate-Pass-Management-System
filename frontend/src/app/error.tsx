'use client';
import { t } from '@/i18n';
import { Button, Empty } from '@/components/ui';
export default function Error({ reset }: { error: Error; reset: () => void }) {
  return <Empty action={<Button onClick={reset}>{t('Try again')}</Button>}>{t('This page could not be displayed.')}</Empty>;
}
