/** Reading and writing Sanity drafts, shared by the event tools (tools.ts) and the programme tools (programme.ts). */
import { draftIdOf, isDraftId, publishedIdOf, type ContentStore, type SanityDoc } from './store.ts';

export interface FieldChange {
  field: string;
  before: unknown;
  after: unknown;
}
export interface DraftChange {
  /** Published id (without `drafts.`). */
  id: string;
  /** The Sanity document type (events, siteSettings, talk, talkSubmission, speaker, …). */
  type: string;
  slug?: string;
  title: string;
  created: boolean;
  /** Unpublished changes the draft already held before this turn: Publish and Discard cover them too. */
  earlier?: EarlierChanges;
  fields: FieldChange[];
}
export type EarlierChanges = { kind: 'never-published' } | { kind: 'fields'; fields: string[] };

export class ChangeLog {
  readonly changes = new Map<string, DraftChange>();
  record(c: Omit<DraftChange, 'fields'>, fields: FieldChange[]) {
    const prev = this.changes.get(c.id);
    if (!prev) return void this.changes.set(c.id, { ...c, fields });
    for (const f of fields) {
      const i = prev.fields.findIndex((p) => p.field === f.field);
      if (i === -1) prev.fields.push(f);
      else prev.fields[i] = { ...f, before: prev.fields[i]!.before };
    }
    prev.title = c.title;
  }
  list = () => [...this.changes.values()];
}

export type Current<T extends SanityDoc = SanityDoc> = T & { hasDraft: boolean };

export const key = () => Math.random().toString(36).slice(2, 10);
export const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** A real time of day, HH:MM. */
export const HHMM = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

/** Without Sanity's own fields and our `hasDraft` mark, which must never be stored. */
const content = ({ _rev, _createdAt, _updatedAt, hasDraft: _hasDraft, ...rest }: SanityDoc) => rest as SanityDoc;

/** Draft wins over published for the same document, like in the Studio. */
export function preferDrafts<T extends { _id: string }>(docs: T[]): (T & { hasDraft: boolean })[] {
  const byId = new Map<string, T & { hasDraft: boolean }>();
  for (const d of docs) {
    const id = publishedIdOf(d._id);
    const isDraft = isDraftId(d._id);
    const prev = byId.get(id);
    if (!prev || isDraft) byId.set(id, { ...d, hasDraft: isDraft || !!prev?.hasDraft });
  }
  return [...byId.values()];
}

export async function eventBySlug<T extends SanityDoc>(store: ContentStore, slug: string): Promise<Current<T> | null> {
  const found = preferDrafts(await store.query<T[]>(`*[_type == "events" && id.current == $slug]`, { slug }))[0];
  if (!found || found.hasDraft) return found ?? null;
  // The draft can have another slug than the live event; it is still the version to edit.
  const draft = (await store.getDocument(draftIdOf(found._id))) as T | null;
  return draft ? { ...draft, hasDraft: true } : found;
}

async function earlierChanges(store: ContentStore, draft: SanityDoc): Promise<EarlierChanges | undefined> {
  const live = await store.getDocument(publishedIdOf(draft._id));
  if (!live) return { kind: 'never-published' };
  const [a, b] = [content(draft), content(live)];
  const fields = [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((f) => !f.startsWith('_') && !same(a[f], b[f]));
  return fields.length ? { kind: 'fields', fields } : undefined;
}

/**
 * Writes `set` to the document's draft (made from the published one if there is none) and logs
 * what changed, with readable before/after values from `shown` when given. Returns the fields that
 * changed (empty when nothing did).
 */
export async function writeDraft(
  store: ContentStore,
  log: ChangeLog,
  doc: Current,
  type: string,
  title: string,
  set: Record<string, unknown>,
  shown: Record<string, { before: unknown; after: unknown }> = {},
  slug?: string,
): Promise<string[]> {
  const changed = Object.entries(set).filter(([f, v]) => !same(doc[f], v));
  if (!changed.length) return [];
  const id = publishedIdOf(doc._id);
  const draftId = draftIdOf(id);
  const patch = Object.fromEntries(changed);
  const earlier = doc.hasDraft && !log.changes.has(id) ? await earlierChanges(store, doc) : undefined;
  if (doc.hasDraft) await store.patchDraft(draftId, patch, typeof doc._rev === 'string' ? doc._rev : undefined);
  else await store.saveDraft({ ...content(doc), _id: draftId, ...patch });
  const fields: FieldChange[] = changed.map(([field, after]) => ({ field, before: shown[field]?.before ?? doc[field] ?? null, after: shown[field]?.after ?? after }));
  log.record({ id, type, title, created: false, ...(slug ? { slug } : {}), ...(earlier ? { earlier } : {}) }, fields);
  return changed.map(([f]) => f);
}
