import { useEffect, useState } from 'preact/hooks';
import { contentsLinkClass, type TagTone } from '../recipes.ts';
import { Menu } from './Menu.tsx';
import { Tag } from './Tag.tsx';

export interface ContentsItem {
  /** The id of the section's heading. */
  id: string;
  label: string;
  /** A short word about the section ("Missing", "2 people"). */
  word?: string;
  tone?: TagTone;
}

/** Just under where a jump puts a heading (the scroll padding and the heading's own margin, for the sticky header). */
const LINE = 200;

/** The section being read: the last heading above the line. At the end of the page, the one just jumped to, else the last. */
function reading(ids: string[]): string | undefined {
  const tops = ids.map((id) => [id, document.getElementById(id)?.getBoundingClientRect().top ?? Infinity] as const);
  const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2 && window.scrollY > 0;
  if (atEnd) {
    const target = location.hash.slice(1);
    const onScreen = tops.filter(([, top]) => top >= 0 && top < window.innerHeight).map(([id]) => id);
    return onScreen.includes(target) ? target : (onScreen.at(-1) ?? ids.at(-1));
  }
  return tops.filter(([, top]) => top <= LINE).at(-1)?.[0] ?? ids[0];
}

/**
 * The contents of a long page: plain links to its headings. From lg a list that stays in view beside the page, with the
 * section being read marked; below lg one button that opens the same links.
 */
export function Contents({ label, items }: { label: string; items: ContentsItem[] }) {
  const ids = items.map((i) => i.id).join(' ');
  const [current, setCurrent] = useState<string | undefined>(items[0]?.id);

  useEffect(() => {
    let frame = 0;
    const update = () => {
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        setCurrent(reading(ids.split(' ')));
      });
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    window.addEventListener('resize', update);
    window.addEventListener('hashchange', update);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('scroll', update);
      window.removeEventListener('resize', update);
      window.removeEventListener('hashchange', update);
    };
  }, [ids]);

  return (
    <nav aria-label={label}>
      <ul class="m-0 hidden list-none flex-col gap-1 p-0 lg:flex">
        {items.map((i) => (
          <li key={i.id}>
            <a href={`#${i.id}`} aria-current={i.id === current ? 'location' : undefined} class={contentsLinkClass(i.id === current)}>
              <span>{i.label}</span>
              {i.word && <Tag tone={i.tone ?? 'white'}>{i.word}</Tag>}
            </a>
          </li>
        ))}
      </ul>
      <div class="lg:hidden">
        <Menu label={label} items={items.map((i) => ({ label: i.word ? `${i.label}: ${i.word}` : i.label, href: `#${i.id}` }))} />
      </div>
    </nav>
  );
}
