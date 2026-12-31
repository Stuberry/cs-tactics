import type { ReactNode } from 'react';
import './Badge.css';
export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'accent' | 'danger' | 'warn' | undefined; children: ReactNode }) {
  return <span className="badge" data-tone={tone}>{children}</span>;
}
