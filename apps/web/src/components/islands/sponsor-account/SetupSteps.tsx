/** What is done and what is left until the sponsorship runs. It shows progress only; the form below does the work. */
import { Tag } from '@zurichjs/design/islands/Tag';
import type { TagTone } from '@zurichjs/design/recipes';
import type { Step } from './status.ts';

const STATE: Record<Step['state'], { label: string; tone: TagTone }> = {
  done: { label: 'Done', tone: 'success' },
  now: { label: 'Now', tone: 'black' },
  later: { label: 'Later', tone: 'grey' },
};

export function SetupSteps({ steps }: { steps: Step[] }) {
  return (
    <ol aria-label="Steps" class="m-0 flex list-none flex-col gap-3 p-0">
      {steps.map((s, i) => (
        <li key={s.id} aria-current={s.state === 'now' ? 'step' : undefined} class="flex flex-wrap items-center gap-3 text-body">
          <span class={s.state === 'now' ? 'font-bold' : undefined}>
            {i + 1}. {s.label}
          </span>
          <Tag tone={STATE[s.state].tone}>{STATE[s.state].label}</Tag>
        </li>
      ))}
    </ol>
  );
}
