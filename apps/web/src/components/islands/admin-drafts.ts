/**
 * What is typed in the admin forms and not saved yet. Leaving it asks first, and a draft in this tab's
 * sessionStorage brings it back after a reload, the back button or an expired session. A draft is
 * forgotten when the form is saved, left on purpose, or the board signs out. Files are never kept.
 */
import { useEffect, useLayoutEffect, useState } from 'preact/hooks';

const KEY = 'zurichjs-admin-draft:';
const LEAVE = 'Leave without saving? Your changes will be lost.';

/** The forms with unsaved changes; a form with a draft is named like it. */
const unsaved = new Set<string>();

export function clearDraft(form: string) {
  try {
    sessionStorage.removeItem(KEY + form);
  } catch {
    // Nothing was kept.
  }
}

export function clearDrafts() {
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(KEY)) sessionStorage.removeItem(k);
  } catch {
    // Nothing was kept.
  }
}

/** A form that is done: its draft is gone and leaving asks nothing. */
export function forget(form: string) {
  unsaved.delete(form);
  clearDraft(form);
}

/** Asks before unsaved changes are left; true to stay. Leaving forgets them. */
export function stay(): boolean {
  if (unsaved.size > 0 && !window.confirm(LEAVE)) return true;
  for (const form of unsaved) clearDraft(form);
  unsaved.clear();
  return false;
}

/** Marks a form as having unsaved changes while it is open. */
export function useUnsaved(form: string, is: boolean) {
  useEffect(() => {
    if (is) unsaved.add(form);
    else unsaved.delete(form);
    return () => void unsaved.delete(form);
  }, [form, is]);
}

/** Closing the tab or reloading asks too, while anything is unsaved. */
export function useUnloadWarning() {
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (unsaved.size > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);
}

/** A draft of another shape (an older form) is not restored. */
function fits(like: unknown, v: unknown): boolean {
  if (Array.isArray(like)) return Array.isArray(v);
  if (typeof like !== 'object' || like === null) return typeof v === typeof like;
  return typeof v === 'object' && v !== null && Object.keys(like).every((k) => fits((like as Record<string, unknown>)[k], (v as Record<string, unknown>)[k]));
}

export function readDraft<T>(form: string, like: T): T | null {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(KEY + form) ?? 'null');
    return fits(like, v) ? (v as T) : null;
  } catch {
    return null;
  }
}

export function keepDraft(form: string, value: unknown) {
  try {
    sessionStorage.setItem(KEY + form, JSON.stringify(value));
  } catch {
    // Full or blocked storage: the form works, without a draft.
  }
}

export const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The fields that differ. */
export const changedKeys = <T extends object>(a: T, b: T) => (Object.keys(a) as (keyof T)[]).filter((k) => !same(a[k], b[k]));

/** What was typed over `was`, over `now` instead: a field that was not touched follows. */
export const rebase = <T extends object>(typed: T, was: T, now: T): T => Object.assign({ ...now }, Object.fromEntries(changedKeys(typed, was).map((k) => [k, typed[k]])));

/** The state of a form that adds something, with its draft. `restored` until the form is started again. */
export function useDraft<T extends object>(form: string, empty: T) {
  const [draft] = useState(() => readDraft(form, empty));
  const [f, setF] = useState<T>(draft ?? empty);
  const [restored, setRestored] = useState(!!draft);
  const changed = !same(f, empty);
  useUnsaved(form, changed);
  // Before the browser paints: an answer that signs the board out comes after it.
  useLayoutEffect(() => {
    if (changed) keepDraft(form, f);
    else clearDraft(form);
  }, [f, changed, form]);
  return {
    f,
    setF,
    changed,
    restored,
    restart: () => {
      setRestored(false);
      setF(empty);
    },
  };
}
