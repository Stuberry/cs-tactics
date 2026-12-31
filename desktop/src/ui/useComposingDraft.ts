import { useState } from 'react';

/**
 * P0-T5: during IME composition the typed text is kept locally and onChange is not called,
 * so no filtering/commit/hotkey side effect sees half-composed input.
 */
export function useComposingDraft(value: string, onChange: (v: string) => void) {
  const [draft, setDraft] = useState<string | null>(null);
  return {
    value: draft ?? value,
    onChange: (v: string, composing: boolean) => { if (composing) setDraft(v); else { setDraft(null); onChange(v); } },
    onCompositionStart: (v: string) => setDraft(v),
    onCompositionEnd: (v: string) => { setDraft(null); onChange(v); },
  };
}
