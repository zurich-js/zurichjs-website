/** Asks before something that cannot be taken back. The safe choice comes first, so it has the focus: Enter twice changes nothing. */
import type { ComponentChildren } from 'preact';
import { useId } from 'preact/hooks';
import { Button } from '@zurichjs/design/islands/Button';
import { Heading } from '@zurichjs/design/islands/Heading';
import { Modal } from '@zurichjs/design/islands/Modal';
import { Appear } from '../forms/shared.tsx';

interface Props {
  open: boolean;
  title: string;
  children: ComponentChildren;
  keep: string;
  /** What the button that does it says, and says while it runs. */
  act: string;
  acting: string;
  busy: boolean;
  error: string;
  onAct: () => void;
  onClose: () => void;
}

export function Confirm({ open, title, children, keep, act, acting, busy, error, onAct, onClose }: Props) {
  const id = useId();
  return (
    <Modal open={open} onClose={onClose} labelledBy={id}>
      <Heading id={id} size="subsection">
        {title}
      </Heading>
      <p class="m-0 text-body text-ink-2 text-pretty">{children}</p>
      <span role="alert" class="text-meta text-danger empty:hidden">
        <Appear text={error} />
      </span>
      <div class="flex flex-wrap gap-3">
        <Button variant="primary" disabled={busy} onClick={onClose}>
          {keep}
        </Button>
        <Button variant="secondary" disabled={busy} onClick={onAct}>
          {busy ? acting : act}
        </Button>
      </div>
    </Modal>
  );
}
