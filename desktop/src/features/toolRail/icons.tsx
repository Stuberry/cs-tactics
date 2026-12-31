// Ported from docs/design/tool-rail/icons.mjs; keep paths in sync with the mockup.
import type { ReactNode } from 'react';

const Svg = ({ children }: { children: ReactNode }) => (
  <svg width={20} height={20} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.75}
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{children}</svg>
);

export const RailIcon = {
  lineups: () => <Svg><circle cx="6" cy="18" r="3.2" /><circle cx="6" cy="18" r="1" fill="currentColor" /><path d="M8.6 15.4C10 11.4 12.4 9 14.6 8.2" strokeDasharray="2.2 2.6" /><rect x="14.4" y="2.8" width="7" height="7" rx="1.8" /></Svg>,
  wallbangs: () => <Svg><rect x="2.8" y="3.2" width="6" height="17.6" rx="1.2" /><path d="M2.8 9.1h6M2.8 14.9h6M5.8 9.1v5.8" /><path d="M8.8 12h3.2" /><circle cx="16.6" cy="12" r="4.6" /><circle cx="16.6" cy="12" r=".9" fill="currentColor" /><path d="M16.6 5.2v1.8M16.6 17v1.8M23 12h-1.8" /></Svg>,
  notes: () => <Svg><path d="M9 4.2 3.5 6.1v13.7L9 17.9l6 1.9 1.8-.6" /><path d="M9 4.2v13.7" /><path d="M9 4.2l6 1.9 5.5-1.9v6.3" /><path d="M15 6.1v5.2" /><path d="M20.9 13.2a1.45 1.45 0 0 1 2.05 2.05l-5.1 5.1-2.7.65.65-2.7z" /></Svg>,
  collapse: () => <Svg><rect x="3.5" y="4" width="17" height="16" rx="2.5" /><path d="M9 4v16" /><path d="M15.5 9.5 13 12l2.5 2.5" /></Svg>,
  expand: () => <Svg><path d="m9.5 7 5 5-5 5" /></Svg>,
};
