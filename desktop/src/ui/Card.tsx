import type { CSSProperties, ReactNode } from 'react';
import './Card.css';

export interface CardProps {
  title?: ReactNode;
  headerExtra?: ReactNode;
  actions?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
  style?: CSSProperties | undefined;
  label?: string | undefined;
}

// Appearance + header slot only; position comes from features/cards.
export function Card({ title, headerExtra, actions, footer, children, style, label }: CardProps) {
  return (
    <section className="card" style={style} aria-label={label}>
      {(title !== undefined || actions !== undefined) && (
        <header className="card-header">
          <div className="card-title">{title}{headerExtra}</div>
          <div className="card-actions">{actions}</div>
        </header>
      )}
      <div className="card-body">{children}</div>
      {footer !== undefined && <footer className="card-footer">{footer}</footer>}
    </section>
  );
}
