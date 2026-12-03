import { Suspense, type ReactNode } from 'react';
import { Shell } from '@/components/shell';
import { Loading } from '@/components/ui';
import { SessionProvider } from '@/providers/session';

export default function Layout({ children }: { children: ReactNode }) {
  return <SessionProvider><Shell><Suspense fallback={<Loading />}>{children}</Suspense></Shell></SessionProvider>;
}
