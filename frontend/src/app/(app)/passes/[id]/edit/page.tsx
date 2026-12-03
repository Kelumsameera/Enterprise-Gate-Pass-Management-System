import { EditPass } from '@/features/pass-form';
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <EditPass id={(await params).id} />;
}
