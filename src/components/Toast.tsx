import { AlertCircle, CheckCircle2, Info } from 'lucide-react';
import { useAppStore } from '../store/useAppStore';

export default function Toast() {
  const toast = useAppStore((s) => s.toast);
  if (!toast) return null;
  const Icon = toast.kind === 'error' ? AlertCircle : toast.kind === 'success' ? CheckCircle2 : Info;
  return (
    <div className={`toast ${toast.kind}`} key={toast.id}>
      <Icon size={15} />
      <span>{toast.message}</span>
    </div>
  );
}
