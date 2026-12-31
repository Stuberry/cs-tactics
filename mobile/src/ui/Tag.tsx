import type { ReactNode } from 'react';
import './Tag.css';
export type TagTone = 't' | 'ct' | 'variant' | 'combo' | 'neutral';
export function Tag({ tone = 'neutral', children }: { tone?: TagTone | undefined; children: ReactNode }) {
  return <span className="tag" data-tone={tone}>{children}</span>;
}
