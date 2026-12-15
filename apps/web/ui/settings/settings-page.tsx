import { ArrowLeft, ChevronLeft, ChevronRight, Folder } from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { narrowQuery, type BrowserEnv } from '../../platform/browser';
import { signInPath } from '../../platform/network';
import { Button } from '../button';
import { cn } from '../cn';
import { useMedia } from '../hooks';
import type { LivePreferences } from '../live-preferences';
import { reasoningTiming } from '../reasoning-controls';
import { LiveContent, PageContent, type ContentProps } from './content';
import { groups, pageOf, pathOf, root, type PageId } from './pages';
import { CostWarningSettings } from './cost-warnings';

function Workspace({ folder }: { folder: string | undefined }) {
  const name = folder?.split('/').filter(Boolean).at(-1);
  return (
    <div className="flex flex-wrap items-center gap-x-5 gap-y-1 rounded-xl border border-line bg-raise p-3 text-sm">
      <p className="flex min-w-0 items-center gap-2 font-medium" title={folder}>
        <Folder className="size-4 shrink-0 text-muted" aria-hidden="true" />
        <span className="sr-only">Folder:</span>
        <span className="truncate">{name ?? folder ?? 'Folder unknown'}</span>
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

function PageHead({
  page,
  title,
  heading,
  reasoning,
}: {
  page: PageId;
  title: boolean;
  heading: Ref<HTMLHeadingElement>;
  reasoning: boolean;
}) {
  const { label, description, chips } = pageOf(page);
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
      {(chips.length > 0 || reasoning) && (
        <ul aria-label="Applies to" className="flex flex-wrap gap-2">
          {(reasoning ? [...chips, 'Reasoning: next answer'] : chips).map((chip) => (
            <li key={chip} className="rounded-full bg-soft px-2.5 py-0.5 text-xs text-muted">
              {chip}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function useConfiguration(ports: ContentProps['ports']) {
  const [configuration, setConfiguration] = useState<ContentProps['configuration']>();
  useEffect(() => {
    let current = true;
    void ports.api.effectiveConfig().then(
      (config) => current && setConfiguration(config),
      () => {},
    );
    return () => {
      current = false;
    };
  }, [ports]);
  return configuration;
}

type Props = Omit<ContentProps, 'configuration'> & {
  page: PageId | '';
  folder: string | undefined;
  livePreferences: LivePreferences;
  /** What the user must not miss while the conversation is out of view. */
  status: ReactNode;
};

function PhoneBar({
  env,
  page,
  heading,
}: {
  env: BrowserEnv;
  page: PageId | '';
  heading: Ref<HTMLHeadingElement>;
}) {
  const { route } = env;
  return (
    <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line px-3">
      <Button
        variant="ghost"
        size="sm"
        className="px-2"
        onClick={() => (page ? route.back(root) : route.home())}
      >
        <ChevronLeft className="size-5" aria-hidden="true" /> Back
      </Button>
      <h1
        ref={heading}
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
        <Button variant="ghost" size="sm" onClick={route.home}>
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

/** Keep focus on controls that survive resizing. Focus the heading if their view goes away. */
function useSettingsFocus({ later }: BrowserEnv, page: PageId | '', phone: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const main = useRef<HTMLElement>(null);
  const previous = useRef<PageId | '' | undefined>(undefined);
  useEffect(() => {
    const changed = previous.current !== page;
    previous.current = page;
    if (changed && main.current) main.current.scrollTop = 0;
    return later(() => {
      const current = container.current;
      if (changed || !current?.contains(current.ownerDocument.activeElement))
        heading.current?.focus({ preventScroll: true });
    });
  }, [later, page, phone]);
  return { container, heading, main };
}

/** One tree for both widths, including the default Models view behind the phone list. */
export function SettingsPage({ page, folder, status, livePreferences, ...content }: Props) {
  const { env } = content.ports;
  const phone = useMedia(content.ports, narrowQuery);
  const configuration = useConfiguration(content.ports);
  const shown = page || 'models';
  const list = phone && !page;
  const { container, heading, main } = useSettingsFocus(env, list ? '' : shown, phone);
  const workspace = <Workspace folder={folder} />;
  return (
    <div
      ref={container}
      className={cn('fixed inset-0 z-20 flex bg-bg text-ink', phone && 'flex-col')}
    >
      {phone ? (
        <PhoneBar env={env} page={page} heading={heading} />
      ) : (
        <SideBar env={env} page={shown} />
      )}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {status}
        <main ref={main} className="min-h-0 flex-1 overflow-y-auto">
          <div
            className={phone ? cn('py-4', list ? 'px-3' : 'px-4') : 'mx-auto max-w-3xl px-8 py-8'}
          >
            {!phone && shown !== 'cost-warnings' && <div className="mb-7">{workspace}</div>}
            {list && (
              <div className="space-y-3">
                {workspace}
                <Nav page="" phone select={(next) => env.route.go(pathOf(next))} />
              </div>
            )}
            <div hidden={list}>
              <PageHead
                page={shown}
                title={!phone}
                heading={phone ? null : heading}
                reasoning={
                  shown === 'models' &&
                  reasoningTiming(livePreferences.settings).applies === 'next-response'
                }
              />
              <LiveContent preferences={livePreferences} env={env} page={shown} folder={folder} />
              {!list && <SettingsContent {...content} page={shown} configuration={configuration} />}
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}

function SettingsContent(props: ContentProps & { page: PageId }) {
  const { page, ports } = props;
  if (page === 'cost-warnings')
    return <CostWarningSettings ports={ports} signIn={signInPath(ports.env.route.path())} />;
  return <PageContent key={page} {...props} page={page} />;
}
