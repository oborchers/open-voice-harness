import { ArrowLeft, ChevronLeft, ChevronRight, Folder, UserRound } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { narrowQuery } from '../../platform/browser';
import { Button } from '../button';
import { cn } from '../cn';
import { useMedia } from '../hooks';
import { PageContent, type ContentProps } from './content';
import { groups, pageOf, pathOf, root, type PageId } from './pages';

/** The folder comes with the conversation, the profile with the effective configuration. */
function Workspace({ folder, profile }: { folder: string | undefined; profile: string }) {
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
        Profile: {profile}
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

function PageHead({ page, title }: { page: PageId; title: boolean }) {
  const { label, description, chips } = pageOf(page);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus({ preventScroll: true }), [page]);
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
  return profile ?? 'default';
}

type Props = Omit<ContentProps, 'profile'> & {
  page: PageId | '';
  folder: string | undefined;
  /** What the user must not miss while the conversation is out of view. */
  status: ReactNode;
};

function Phone({ page, folder, status, profile, ...content }: Props & { profile: string }) {
  const { route } = content.ports.env;
  return (
    <>
      <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line px-3">
        <Button
          variant="ghost"
          size="sm"
          className="px-2"
          onClick={() => route.back(page ? root : '/')}
        >
          <ChevronLeft className="size-5" aria-hidden="true" /> Back
        </Button>
        <h1 className="flex-1 truncate pr-16 text-center text-base font-semibold">
          {page ? pageOf(page).label : 'Settings'}
        </h1>
      </div>
      {status}
      <main
        key={page}
        className={cn('min-h-0 flex-1 overflow-y-auto py-4', page ? 'px-4' : 'px-3')}
      >
        {page ? (
          <>
            <PageHead page={page} title={false} />
            <PageContent {...content} page={page} profile={profile} />
          </>
        ) : (
          <div className="space-y-3">
            <Workspace folder={folder} profile={profile} />
            <Nav page="" phone select={(next) => route.go(pathOf(next))} />
          </div>
        )}
      </main>
    </>
  );
}

function Desktop({ page, folder, status, profile, ...content }: Props & { profile: string }) {
  const { route } = content.ports.env;
  const shown = page || 'models';
  return (
    <>
      <aside className="flex w-72 shrink-0 flex-col border-r border-line bg-side">
        <div className="px-3 pt-3">
          <Button variant="ghost" size="sm" onClick={() => route.back('/')}>
            <ArrowLeft className="size-4" aria-hidden="true" /> Back to app
          </Button>
        </div>
        <h1 className="px-6 pt-2 pb-3 text-lg font-semibold">Settings</h1>
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pb-3">
          {/* Switching pages replaces the address, so Back leaves settings. */}
          <Nav page={shown} phone={false} select={(next) => route.replace(pathOf(next))} />
        </div>
      </aside>
      <div className="flex min-w-0 flex-1 flex-col">
        {status}
        <main key={shown} className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto max-w-3xl px-8 py-8">
            <div className="mb-7">
              <Workspace folder={folder} profile={profile} />
            </div>
            <PageHead page={shown} title />
            <PageContent {...content} page={shown} profile={profile} />
          </div>
        </main>
      </div>
    </>
  );
}

export function SettingsPage(props: Props) {
  const phone = useMedia(props.ports, narrowQuery);
  const profile = useProfile(props.ports);
  const Layout = phone ? Phone : Desktop;
  return (
    <div className={cn('fixed inset-0 z-20 flex bg-bg text-ink', phone && 'flex-col')}>
      <Layout {...props} profile={profile} />
    </div>
  );
}
