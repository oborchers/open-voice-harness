import { ArrowLeft, ChevronLeft, ChevronRight, Folder, UserRound } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { narrowQuery, type BrowserEnv } from '../../platform/browser';
import { Button } from '../button';
import { cn } from '../cn';
import { useMedia } from '../hooks';
import { PageContent, type ContentProps } from './content';
import { groups, pageOf, pathOf, root, type PageId } from './pages';

/** The folder comes with the conversation, the profile with the effective configuration. */
function Workspace({
  folder,
  profile,
}: {
  folder: string | undefined;
  profile?: string | undefined;
}) {
  const name = folder?.split('/').filter(Boolean).at(-1);
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-xl border border-line bg-raise p-3 text-sm">
      <p className="flex min-w-0 items-center gap-2 font-medium" title={folder}>
        <Folder className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="sr-only">Folder:</span>
        <span className="truncate">{name ?? folder ?? 'Folder unknown'}</span>
      </p>
      <p className="flex items-center gap-2 text-muted">
        <UserRound className="size-4 shrink-0" aria-hidden="true" />
        Profile: {profile ?? '…'}
      </p>
    </div>
  );
}

function Nav({
  page,
  phone,
  select,
}: {
  page: PageId | '';
  phone: boolean;
  select: (page: PageId) => void;
}) {
  return (
    <nav aria-label="Settings category" className="space-y-4">
      {groups.map((group) => (
        <div key={group.title}>
          <h2 className="px-3 pb-1 text-xs font-semibold text-muted">{group.title}</h2>
          <ul>
            {group.pages.map(({ id, label, icon: Icon }) => (
              <li key={id}>
                <a
                  href={pathOf(id)}
                  aria-current={page === id ? 'page' : undefined}
                  onClick={(event) => {
                    if (event.metaKey || event.ctrlKey || event.shiftKey) return;
                    event.preventDefault();
                    select(id);
                  }}
                  className={cn(
                    'flex items-center gap-3 rounded-lg px-3 text-sm',
                    phone ? 'min-h-11 text-ink' : 'min-h-8 text-muted hover:text-ink',
                    page === id && 'bg-soft font-medium text-ink',
                  )}
                >
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span className="flex-1">{label}</span>
                  {phone && <ChevronRight className="size-4 text-muted" aria-hidden="true" />}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

/** Moves focus to the heading of the view that appeared, after a closing menu has let go of it. */
function useHeadingFocus({ later }: BrowserEnv, key: string) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => later(() => heading.current?.focus({ preventScroll: true })), [later, key]);
  return heading;
}

function PageHead({ env, page, title }: { env: BrowserEnv; page: PageId; title: boolean }) {
  const { label, description, chips } = pageOf(page);
  const heading = useHeadingFocus(env, page);
  return (
    <div className="mb-6 space-y-2">
      <h2
        ref={heading}
        tabIndex={-1}
        className={title ? 'text-lg font-semibold outline-none' : 'sr-only'}
      >
        {label}
      </h2>
      <p className="text-sm text-muted">{description}</p>
      <ul aria-label="Applies to" className="flex flex-wrap gap-2">
        {chips.map((chip) => (
          <li key={chip} className="rounded-full bg-soft px-2.5 py-0.5 text-xs text-muted">
            {chip}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Undefined until the server has said which profile runs; a guess could name the wrong file. */
function useProfile(ports: ContentProps['ports']) {
  const [profile, setProfile] = useState<string>();
  useEffect(() => {
    let current = true;
    void ports.api.effectiveConfig().then(
      (config) => current && setProfile(config.profile),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [ports]);
  return profile;
}

type Props = Omit<ContentProps, 'profile'> & {
  page: PageId | '';
  folder: string | undefined;
  /** What the user must not miss while the conversation is out of view. */
  status: ReactNode;
};

function PhoneBar({ env, page }: { env: BrowserEnv; page: PageId | '' }) {
  const list = useHeadingFocus(env, page);
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line px-3">
      <Button
        variant="ghost"
        size="sm"
        className="px-2"
        onClick={() => env.route.back(page ? root : '/')}
      >
        <ChevronLeft className="size-5" aria-hidden="true" /> Back
      </Button>
      <h1
        ref={page ? undefined : list}
        tabIndex={-1}
        className="flex-1 truncate pr-16 text-center text-base font-semibold outline-none"
      >
        {page ? pageOf(page).label : 'Settings'}
      </h1>
    </div>
  );
}

function SideBar({ env, page }: { env: BrowserEnv; page: PageId }) {
  const { route } = env;
  return (
    <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-side">
      <div className="px-3 pt-3">
        <Button variant="ghost" size="sm" onClick={() => route.back('/')}>
          <ArrowLeft className="size-4" aria-hidden="true" /> Back to app
        </Button>
      </div>
      <h1 className="px-6 pt-2 pb-3 text-lg font-semibold">Settings</h1>
      <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
        {/* Switching pages replaces the address, so Back leaves settings. */}
        <Nav page={page} phone={false} select={(next) => route.replace(pathOf(next))} />
      </div>
    </aside>
  );
}

/**
 * One tree for both widths: resizing keeps the page mounted, with what was typed into it and a
 * token that is shown only once.
 */
export function SettingsPage({ page, folder, status, ...content }: Props) {
  const { env } = content.ports;
  const phone = useMedia(content.ports, narrowQuery);
  const profile = useProfile(content.ports);
  const shown = page || (phone ? '' : 'models');
  const workspace = <Workspace folder={folder} profile={profile} />;
  return (
    <div className={cn('fixed inset-0 z-20 flex bg-bg text-ink', phone && 'flex-col')}>
      {phone ? <PhoneBar env={env} page={page} /> : <SideBar env={env} page={shown || 'models'} />}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {status}
        <main key={shown} className="min-h-0 flex-1 overflow-y-auto">
          <div
            className={phone ? cn('py-4', shown ? 'px-4' : 'px-3') : 'mx-auto max-w-3xl px-8 py-8'}
          >
            {!phone && <div className="mb-7">{workspace}</div>}
            {shown ? (
              <>
                <PageHead env={env} page={shown} title={!phone} />
                <PageContent {...content} page={shown} profile={profile} />
              </>
            ) : (
              <div className="space-y-3">
                {workspace}
                <Nav page="" phone select={(next) => env.route.go(pathOf(next))} />
              </div>
            )}
          </div>
        </main>
      </div>
    </div>
  );
}
