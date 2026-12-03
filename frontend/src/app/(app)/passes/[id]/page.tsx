import { PassView } from '@/features/passes';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <PassView id={(await params).id} />;
}
