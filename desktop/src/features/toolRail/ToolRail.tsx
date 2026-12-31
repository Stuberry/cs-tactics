import type { JSX, ReactNode } from 'react';
import type { MapSection } from '../mapTools/useMapTools';
import { zhRail as t } from '../../text/zhRail';
import { RailIcon } from './icons';
import './ToolRail.css';

type BtnProps = { label: string; pressed?: boolean; className?: string; onClick: () => void; children: ReactNode };

// The tooltip is a real (aria-hidden) element so it can carry its own arrow pseudo-element.
const Btn = ({ label, pressed, className, onClick, children }: BtnProps) => (
  <button type="button" className={`rail-btn${className ? ` ${className}` : ''}`} aria-label={label} aria-pressed={pressed} onClick={onClick}>
    {children}<span className="rail-tip" aria-hidden="true">{label}</span>
  </button>
);

/** Left column switching the map section; names appear only as hover/focus tooltips. */
export function ToolRail({ section, onSection, onCollapse }: { section: MapSection; onSection: (s: MapSection) => void; onCollapse: () => void }) {
  const sec = (s: MapSection, Icon: () => JSX.Element) =>
    <Btn label={t[s]} pressed={section === s} onClick={() => onSection(s)}><Icon /></Btn>;
  return (
    <nav className="rail" aria-label={t.label}>
      {sec('lineups', RailIcon.lineups)}
      <span className="rail-sep" aria-hidden="true" />
      {sec('wallbangs', RailIcon.wallbangs)}
      {sec('notes', RailIcon.notes)}
      <span className="rail-spacer" />
      <Btn label={t.collapse} onClick={onCollapse}><RailIcon.collapse /></Btn>
    </nav>
  );
}

/** Rendered inside `.ws-map` while collapsed, so the map keeps the full width. */
export const ToolRailHandle = ({ onExpand }: { onExpand: () => void }) =>
  <Btn label={t.expand} className="rail-handle" onClick={onExpand}><RailIcon.expand /></Btn>;
