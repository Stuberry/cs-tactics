import { Circle } from 'lucide-react';
import type { KindKey } from '../text/zh';

/**
 * 投掷物图标 —— 实心裁剪风格（经典游戏 HUD 素材的观感）。
 * P0-T4: ported verbatim from the first version's KindIcons.tsx; path data must not change.
 */
interface KindIconInnerProps { size?: number | string }

function svgProps(size: number | string) {
  return { width: size, height: size, viewBox: '0 0 24 24', fill: 'currentColor', 'aria-hidden': true } as const;
}

function SmokeGrenadeIcon({ size = 24 }: KindIconInnerProps) {
  return (
    <svg {...svgProps(size)}>
      <path
        fillRule="evenodd"
        d="M7.4 9.2h9.2v10.4c0 .9-.7 1.6-1.6 1.6H9c-.9 0-1.6-.7-1.6-1.6V9.2Zm.5 4.3h8.2v1.1H7.9v-1.1Z"
      />
      <path d="M9.6 6h4.8v3.2H9.6V6Z" />
      <path d="M11.1 3.9h1.8v2.1h-1.8V3.9Z" />
    </svg>
  );
}

function FlashbangIcon({ size = 24 }: KindIconInnerProps) {
  return (
    <svg {...svgProps(size)}>
      <path
        fillRule="evenodd"
        d="M8.3 7.6h7.4v11.8c0 .9-.7 1.6-1.6 1.6h-4.2c-.9 0-1.6-.7-1.6-1.6V7.6Zm1.3 2.9h1.5v1.5H9.6V10.5Zm3.5 0h1.5v1.5h-1.5V10.5Zm-3.5 2.8h1.5v1.5H9.6v-1.5Zm3.5 0h1.5v1.5h-1.5v-1.5Zm-3.5 2.8h1.5v1.5H9.6v-1.5Zm3.5 0h1.5v1.5h-1.5v-1.5Z"
      />
      <path d="M10.2 5.8h3.6v1.8h-3.6V5.8Z" />
      <path d="M16 5.4h1.3v9.6H16V5.4Z" />
    </svg>
  );
}

function MolotovIcon({ size = 24 }: KindIconInnerProps) {
  return (
    <svg {...svgProps(size)}>
      <path d="M10.4 6.2h3.2v4h-3.2V6.2Z" />
      <path d="M9.2 10.2h5.6l1.8 3.1H7.4l1.8-3.1Z" />
      <path
        fillRule="evenodd"
        d="M7.4 13.3h9.2v5.9c0 1-.8 1.8-1.8 1.8H9.2c-1 0-1.8-.8-1.8-1.8v-5.9Zm.5 2.1h8.2v1.1H7.9v-1.1Z"
      />
      <path d="M12 1.3l1.7 2.6-1.7-.6-1.7.6L12 1.3Z" />
    </svg>
  );
}

function HeGrenadeIcon({ size = 24 }: KindIconInnerProps) {
  return (
    <svg {...svgProps(size)}>
      <path
        fillRule="evenodd"
        d="M12 6.4c-2.8 0-5 2.6-5 6s1.6 6.5 5 6.5 5-3.1 5-6.5-2.2-6-5-6Zm-.35 1.1h.7v10.8h-.7V7.5Zm-4.4 4.3h8.8v.7H7.25v-.7Zm.2 3.3h8.4v.7h-8.4v-.7Z"
      />
      <path d="M10.3 6.4V4.9c0-.7.5-1.2 1.2-1.2h1c.7 0 1.2.5 1.2 1.2v1.5h-3.4Z" />
      <path d="M15.2 3.2h1.7v1.5h-1.7V3.2Z" />
      <circle cx="18.1" cy="4" r="1.9" fill="none" stroke="currentColor" strokeWidth="1.3" />
    </svg>
  );
}

function DecoyIcon({ size = 24 }: KindIconInnerProps) {
  return (
    <svg {...svgProps(size)}>
      <path
        fillRule="evenodd"
        d="M6.5 10.4h11v8c0 1-.8 1.8-1.8 1.8H8.3c-1 0-1.8-.8-1.8-1.8v-8Zm2 3.5h7v1.2h-7v-1.2Zm0 2.7h4.6v1.2H8.5v-1.2Z"
      />
      <path d="M11.4 6.6h1.2v3.8h-1.2V6.6Z" />
      <path d="M12 2.9a2.3 2.3 0 1 1 0 4.6 2.3 2.3 0 0 1 0-4.6Z" />
    </svg>
  );
}

export interface KindIconProps { kind: KindKey; size?: number | undefined }

export function KindIcon({ kind, size = 16 }: KindIconProps) {
  switch (kind) {
    case 'smoke': return <SmokeGrenadeIcon size={size} />;
    case 'flash': return <FlashbangIcon size={size} />;
    case 'molotov': return <MolotovIcon size={size} />;
    case 'he': return <HeGrenadeIcon size={size} />;
    case 'decoy': return <DecoyIcon size={size} />;
    case 'other': return <Circle size={size} strokeWidth={1.8} aria-hidden="true" />;
  }
}
