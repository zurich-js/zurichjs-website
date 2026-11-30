/**
 * The meetups a partner supported (/admin/partners), chosen from the published ones. Choosing a meetup
 * adds it at once, so a choice cannot be lost by saving without adding it; its role has no default.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { ROLE_LABEL, type SupporterRole } from '@zurichjs/events';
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

export function SupportedMeetups({ value, onChange, error, published }: { value: Supported[]; onChange: (v: Supported[]) => void; error?: string; published: Published }) {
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
  const left = meetups?.filter((m) => !value.some((s) => s.event === m.slug)) ?? [];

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
          <SelectField
            label="Add a meetup"
            name="supportedEvent"
            value=""
            disabled={left.length === 0}
            onChange={(e) => {
              const event = inputValue(e);
              if (!event) return;
              onChange([...value, { event, role: '' }]);
              setFocus(event);
            }}
          >
            <option value="">{!meetups ? 'Loading the meetups…' : left.length ? 'Choose a meetup' : 'Every published meetup is added'}</option>
            {left.map((m) => (
              <option key={m.slug} value={m.slug}>
                {label(m.slug)}
              </option>
            ))}
          </SelectField>
        )}
      </div>
    </ChoiceGroup>
  );
}
