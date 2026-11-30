/**
 * The meetups a partner supported (/admin/partners), chosen from the published ones and added with a
 * button, so the list can be browsed with the keyboard. A choice that is not added yet is the form's
 * (`pick`), which does not save without it. A role has no default. A meetup with its own supporters in
 * Sanity shows none of these, so it is not offered.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { ROLE_LABEL, type SupporterRole } from '@zurichjs/events';
import { Button } from '@zurichjs/design/islands/Button';
import { SelectField } from '@zurichjs/design/islands/Field';
import { SUPPORTER_ROLES } from '@zurichjs/sponsorship';
import { longDate } from '../../server/dates.ts';
import type { PublishedMeetup } from '../../server/sponsor-meetups.ts';
import { api } from './admin-api.ts';
import { ChoiceGroup, TextButton } from './forms/shared.tsx';
import { inputValue } from './sponsors-admin/shared.tsx';

export interface Supported {
  event: string;
  role: SupporterRole | '';
}

const isRole = (v: string): v is SupporterRole => (SUPPORTER_ROLES as readonly string[]).includes(v);

/** The published meetups, loaded once, with what to do when they did not load. */
export interface Published {
  meetups: PublishedMeetup[] | null;
  failed: boolean;
  load: () => Promise<void>;
}

export function usePublishedMeetups(onSignedOut: () => void): Published {
  const [meetups, setMeetups] = useState<PublishedMeetup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setFailed(false);
    const { status, body } = await api<{ meetups: PublishedMeetup[] }>('/api/membership/admin/meetups');
    if (status === 401) return onSignedOut();
    if (status === 200) setMeetups(body.meetups);
    else setFailed(true);
  };
  useEffect(() => {
    void load();
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- on arrival only
  }, []);
  return { meetups, failed, load };
}

export function SupportedMeetups({
  value,
  pick,
  onChange,
  onPick,
  error,
  pickError,
  published,
}: {
  value: Supported[];
  /** The meetup chosen in the list and not added yet. */
  pick: string;
  onChange: (v: Supported[]) => void;
  onPick: (slug: string) => void;
  error?: string;
  pickError?: string;
  published: Published;
}) {
  const { meetups, failed, load } = published;
  const root = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    if (focus === null) return;
    root.current?.querySelector<HTMLSelectElement>(focus ? `select[name="role-${focus}"]` : 'select[name="supportedEvent"]')?.focus();
    setFocus(null);
  }, [focus]);

  const label = (slug: string) => {
    const m = meetups?.find((x) => x.slug === slug);
    return m ? `${m.title}${m.date ? `, ${longDate(m.date)}` : ''}` : slug;
  };
  const missing = (slug: string) => !!meetups && !meetups.some((m) => m.slug === slug);
  const own = (slug: string) => !!meetups?.some((m) => m.slug === slug && m.ownSupporters);
  const rest = meetups?.filter((m) => !value.some((s) => s.event === m.slug)) ?? [];
  const left = rest.filter((m) => !m.ownSupporters);

  return (
    <ChoiceGroup legend="Meetups they supported" hint="The meetup’s page thanks them. A host found by name needs no entry here." error={error}>
      <div ref={root} class="flex flex-col gap-4">
        {value.length > 0 && (
          <ul class="m-0 flex list-none flex-col gap-4 p-0">
            {value.map((s) => (
              <li key={s.event} class="flex flex-col gap-2 rounded-card bg-grey p-4 md:flex-row md:items-center md:justify-between md:gap-6">
                <span class="min-w-0 flex-1 text-compact font-bold break-words">
                  {label(s.event)}
                  {missing(s.event) && <span class="block font-normal text-danger">This meetup is not published. Publish it or remove it here.</span>}
                  {own(s.event) && <span class="block font-normal">This meetup has its own supporters in Sanity. It does not show this one.</span>}
                </span>
                <SelectField
                  label={<span class="sr-only">Role at {label(s.event)}</span>}
                  name={`role-${s.event}`}
                  class="-mt-1.5 md:w-60"
                  value={s.role}
                  invalid={!!error && !s.role}
                  onChange={(e) => {
                    const role = inputValue(e);
                    onChange(value.map((x) => (x.event === s.event ? { ...x, role: isRole(role) ? role : '' } : x)));
                  }}
                >
                  <option value="">Choose a role</option>
                  {SUPPORTER_ROLES.map((r) => (
                    <option key={r} value={r}>
                      {ROLE_LABEL[r]}
                    </option>
                  ))}
                </SelectField>
                <TextButton
                  class="self-start md:self-center"
                  onClick={() => {
                    onChange(value.filter((x) => x.event !== s.event));
                    setFocus('');
                  }}
                >
                  Remove<span class="sr-only"> {label(s.event)}</span>
                </TextButton>
              </li>
            ))}
          </ul>
        )}
        {failed ? (
          <p class="m-0 flex flex-wrap items-center gap-3 text-compact text-ink-2">
            The meetups did not load. <TextButton onClick={() => void load()}>Try again</TextButton>
          </p>
        ) : (
          <div class="flex flex-col gap-3 md:flex-row md:items-start">
            <SelectField
              label="Add a meetup"
              name="supportedEvent"
              class="min-w-0 flex-1"
              value={pick}
              disabled={left.length === 0}
              invalid={!!pickError}
              error={pickError ?? ''}
              onChange={(e) => onPick(inputValue(e))}
            >
              <option value="">{!meetups ? 'Loading the meetups…' : left.length ? 'Choose a meetup' : 'No meetup left to add'}</option>
              {left.map((m) => (
                <option key={m.slug} value={m.slug}>
                  {label(m.slug)}
                </option>
              ))}
            </SelectField>
            <Button
              variant="secondary"
              grow
              class="md:mt-7"
              disabled={!pick}
              onClick={() => {
                onChange([...value, { event: pick, role: '' }]);
                onPick('');
                setFocus(pick);
              }}
            >
              Add this meetup
            </Button>
          </div>
        )}
        {rest.length > left.length && <p class="m-0 text-compact text-ink-2">Meetups with their own supporters in Sanity are not in this list.</p>}
      </div>
    </ChoiceGroup>
  );
}
