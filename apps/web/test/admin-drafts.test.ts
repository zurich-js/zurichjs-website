/** What the admin forms keep of unsaved changes (components/islands/admin-drafts.ts). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { changedKeys, clearDraft, clearDrafts, keepDraft, readDraft, rebase } from '../src/components/islands/admin-drafts.ts';

describe('drafts', () => {
  const kept: Record<string, string> = {};
  beforeEach(() =>
    vi.stubGlobal(
      'sessionStorage',
      Object.defineProperties(kept, {
        getItem: { value: (k: string) => kept[k] ?? null, configurable: true },
        setItem: { value: (k: string, v: string) => void (kept[k] = v), configurable: true },
        removeItem: { value: (k: string) => void delete kept[k], configurable: true },
      }),
    ),
  );
  afterEach(() => {
    vi.unstubAllGlobals();
    for (const k of Object.keys(kept)) delete kept[k];
  });

  it('come back only into the form they are from', () => {
    const empty = { name: '', kinds: [] as string[], email: true };
    keepDraft('partner', { name: 'FIN', kinds: ['sponsor'], email: false });
    expect(readDraft('partner', empty)).toEqual({ name: 'FIN', kinds: ['sponsor'], email: false });
    expect(readDraft('sponsor', empty)).toBeNull();
    // Another shape under the same name: from before the form changed.
    expect(readDraft('partner', { ...empty, url: '' })).toBeNull();
    expect(readDraft('partner', { ...empty, kinds: '' })).toBeNull();
    kept['zurichjs-admin-draft:partner'] = 'not JSON';
    expect(readDraft('partner', empty)).toBeNull();
  });

  it('are cleared one by one, or all when the board signs out, and nothing else is', () => {
    kept.other = 'x';
    keepDraft('a', {});
    keepDraft('b', {});
    clearDraft('a');
    expect(Object.keys(kept).sort()).toEqual(['other', 'zurichjs-admin-draft:b']);
    clearDrafts();
    expect(Object.keys(kept)).toEqual(['other']);
  });

  it('do without a storage', () => {
    vi.stubGlobal('sessionStorage', undefined);
    keepDraft('a', {});
    clearDraft('a');
    clearDrafts();
    expect(readDraft('a', {})).toBeNull();
  });
});

describe('typing over a partner that someone else saved', () => {
  it('keeps what was typed, and the rest follows', () => {
    const was = { name: 'FIN', url: '', kinds: ['sponsor'] };
    expect(rebase({ ...was, url: 'fin.ch' }, was, { ...was, name: 'FIN AG' })).toEqual({ name: 'FIN AG', url: 'fin.ch', kinds: ['sponsor'] });
    expect(changedKeys({ ...was, kinds: ['sponsor', 'venue'] }, was)).toEqual(['kinds']);
  });
});
