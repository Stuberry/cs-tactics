import {
  X, Search, Plus, Minus, Check, ChevronDown, ChevronUp, ChevronRight, ChevronLeft, Pin, Pencil, Eye, Trash2, Layers,
  Folder, Moon, Sun, SlidersHorizontal, Image, LocateFixed, Maximize, CircleAlert, CircleCheck, Info, LoaderCircle,
  Circle, GripHorizontal, Copy, Play, Keyboard, Palette, Undo2, Ellipsis, ClipboardPaste, type LucideIcon,
} from 'lucide-react';

// P0-T4: every UI icon goes through this map; add an entry here to use a new icon.
export const ICONS = {
  close: X, search: Search, plus: Plus, minus: Minus, check: Check,
  chevronDown: ChevronDown, chevronUp: ChevronUp, chevronRight: ChevronRight, chevronLeft: ChevronLeft,
  pin: Pin, edit: Pencil, eye: Eye, trash: Trash2, layers: Layers, folder: Folder, moon: Moon, sun: Sun,
  filter: SlidersHorizontal, image: Image, locate: LocateFixed, fit: Maximize, alert: CircleAlert,
  success: CircleCheck, info: Info, spinner: LoaderCircle, circle: Circle, grip: GripHorizontal,
  copy: Copy, play: Play, keyboard: Keyboard, palette: Palette, undo: Undo2, more: Ellipsis, paste: ClipboardPaste,
} satisfies Record<string, LucideIcon>;

export type IconName = keyof typeof ICONS;

export interface IconProps { name: IconName; size?: number | undefined; className?: string | undefined }

export function Icon({ name, size = 16, className }: IconProps) {
  const C = ICONS[name];
  return <C size={size} strokeWidth={1.8} className={className} aria-hidden="true" focusable="false" />;
}
