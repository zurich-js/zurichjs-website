/** The page of /partners/account: the status first, then the contents beside the groups (under the status on small screens). */
import type { ComponentChildren } from 'preact';
import { Contents, type ContentsItem } from '@zurichjs/design/islands/Contents';
import { Heading } from '@zurichjs/design/islands/Heading';
import { TextButton } from '../forms/shared.tsx';

export interface Account {
  email: string;
  signOut: () => void;
}

/** Who is signed in, on one quiet line. */
function SignedIn({ account }: { account: Account }) {
  return (
    <div class="flex min-w-0 flex-wrap items-center gap-x-4">
      <p class="m-0 min-w-0 text-meta break-words text-grey-text">
        Signed in as <span class="break-all">{account.email}</span>
      </p>
      <div class="flex min-h-chip items-center">
        <TextButton size="meta" onClick={account.signOut}>
          Sign out
        </TextButton>
      </div>
    </div>
  );
}

export function AccountPage({
  status,
  notice,
  account,
  contents,
  children,
}: {
  status: ComponentChildren;
  /** The result of what the reader just did. */
  notice?: ComponentChildren;
  account?: Account;
  contents?: ContentsItem[];
  children?: ComponentChildren;
}) {
  if (!contents)
    return (
      <div class="flex flex-col gap-6 md:gap-8">
        {status}
        {notice}
        {account && <SignedIn account={account} />}
        {children}
      </div>
    );
  return (
    <div class="flex flex-col gap-6 md:gap-8">
      {status}
      {notice}
      <div class="grid grid-cols-1 gap-8 lg:grid-cols-[16rem_minmax(0,1fr)] lg:gap-16 lg:pt-4">
        <div class="flex flex-col gap-3 md:flex-row md:items-center md:justify-between lg:sticky lg:top-24 lg:flex-col lg:items-stretch lg:justify-start lg:gap-6 lg:self-start">
          <Contents label="On this page" items={contents} />
          {account && (
            <div class="lg:px-4">
              <SignedIn account={account} />
            </div>
          )}
        </div>
        <div class="flex min-w-0 flex-col gap-16">{children}</div>
      </div>
    </div>
  );
}

/** One group of the page, under its name in the contents. */
export function Group({ id, title, children }: { id: string; title: string; children: ComponentChildren }) {
  return (
    <section aria-labelledby={id} class="flex flex-col gap-5">
      <Heading id={id} size="subsection" focus class="scroll-mt-header">
        {title}
      </Heading>
      {children}
    </section>
  );
}
