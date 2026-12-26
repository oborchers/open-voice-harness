import { useQuery } from '@tanstack/react-query';
import type { LiveVoiceList } from '@ovh/core/contracts';
import { Check, ChevronDown } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { Button } from './button';
import { useMenuLayer } from './layers';
import { PanelField } from './panel-field';
import { SettingSelect } from './setting-select';
import type { settingsQueries } from './settings-queries';
import {
  languageName,
  listLanguage,
  providerDefault,
  voiceDetail,
  voiceGroups,
  voiceSummary,
  type VoiceOption,
} from './voice-options';

export type VoiceQuery = (
  language: string | undefined,
) => ReturnType<typeof settingsQueries.voices>;

interface Props {
  /** The chosen voice ID, or undefined without a choice. */
  value: string | undefined;
  /** The voices known without asking, shown until the list arrives and when it fails. */
  listed: readonly VoiceOption[];
  /** The voice that a cleared choice returns to because the profile names it. */
  profileVoice: string | undefined;
  /** The call language, which the list starts with. */
  callLanguage: string | undefined;
  query: VoiceQuery;
  /** A voice ID that the list does not name can be entered. */
  custom: boolean;
  disabled: boolean;
  /** Undefined clears the choice. */
  change: (value: string | undefined) => void;
  /** In the call panel: its small grey names, and a full row for the open list. */
  compact?: boolean;
}

interface Row {
  value: string;
  name: string;
  detail?: string;
}
interface Section {
  heading?: string;
  empty?: string;
  rows: Row[];
}

/** The label of the closed field and of the entry that clears the choice. */
function useVoiceNames({ value, listed, profileVoice, callLanguage, query }: Props) {
  const { data } = useQuery(query(callLanguage));
  const known = [...(data?.voices ?? []), ...listed];
  // A library voice of another language is named by the list of its own.
  const unnamed = data && !known.some((voice) => voice.value === value);
  const own = unnamed ? /^([a-z]{2,3})-([a-z]{2})-/.exec(value ?? '') : null;
  const other = useQuery(query(own ? `${own[1]}-${own[2]!.toUpperCase()}` : callLanguage));
  const voices = [...known, ...(other.data?.voices ?? [])];
  const named = (id: string) => voices.find((voice) => voice.value === id)?.label ?? id;
  const standard = data?.defaultVoice ? `Default (${named(data.defaultVoice)})` : 'Default';
  const inherited = profileVoice ? `Profile default (${named(profileVoice)})` : standard;
  return { inherited, shown: voiceSummary(voices, value) ?? inherited, data };
}

function useVoiceList(props: Props, call: LiveVoiceList | undefined) {
  const [picked, setPicked] = useState<string>();
  const [search, setSearch] = useState('');
  const read = useQuery(props.query(picked ?? props.callLanguage));
  const data = read.data;
  const initial = call ? listLanguage(call.languages, call.language) : props.callLanguage;
  const language = picked ?? initial ?? 'en';
  return {
    language,
    languages: data?.languages ?? call?.languages ?? [language],
    voices: data?.voices ?? props.listed,
    loading: read.isFetching && !data,
    failed: read.isError || data?.catalog === 'unavailable',
    retry: () => void read.refetch(),
    pick: setPicked,
    search,
    setSearch,
  };
}

function sections(
  list: ReturnType<typeof useVoiceList>,
  inherited: string,
  custom: boolean,
): Section[] {
  const search = list.search.trim();
  const { recommended, others } = voiceGroups(list.voices, list.language, search);
  const row = (voice: VoiceOption): Row => ({
    value: voice.value,
    name: voice.label,
    detail: voiceDetail(voice, list.language),
  });
  const name = languageName(list.language);
  const known = list.voices.some((voice) => voice.value === search);
  const entered = custom && search && !known && !/\s/.test(search);
  const all: Section[] = [
    { rows: search ? [] : [{ value: providerDefault, name: inherited }] },
    {
      heading: `Recommended for ${name}`,
      ...(list.loading || search ? {} : { empty: `No voice is documented for ${name}.` }),
      rows: recommended.map(row),
    },
    { heading: 'Other voices', rows: others.map(row) },
    { rows: entered ? [{ value: search, name: `Use voice ID “${search}”` }] : [] },
  ];
  return all.filter((section) => section.rows.length || section.empty);
}

/** A voice field that opens a list by language, with a search for the hundreds of voices. */
export function VoicePicker(props: Props) {
  const { value, disabled, compact = false } = props;
  const id = useId();
  const { open, onOpenChange } = useMenuLayer();
  const trigger = useRef<HTMLButtonElement>(null);
  const names = useVoiceNames(props);
  const close = () => {
    onOpenChange(false);
    trigger.current?.focus();
  };
  return (
    <>
      <div className="min-w-0">
        <Titled title="Voice" compact={compact}>
          <button
            type="button"
            ref={trigger}
            aria-expanded={open}
            aria-label="Voice"
            aria-describedby={`${id}-value`}
            // Not `disabled`: the focus stays on the field while its choice is saved.
            aria-disabled={disabled || undefined}
            data-value={value ?? providerDefault}
            onClick={() => {
              if (!disabled) onOpenChange(!open);
            }}
            className="flex h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-line bg-raise px-3 text-left text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset aria-disabled:opacity-50"
          >
            <span id={`${id}-value`} className="truncate">
              {names.shown}
            </span>
            <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted" />
          </button>
        </Titled>
      </div>
      {open && !disabled && (
        <div ref={intoView} className={`min-w-0 ${compact ? 'order-last col-span-full' : ''}`}>
          <VoicePanel {...props} inherited={names.inherited} call={names.data} close={close} />
        </div>
      )}
    </>
  );
}

// A stable function, so the list is brought into view once when it opens.
const intoView = (node: HTMLElement | null) => node?.scrollIntoView?.({ block: 'nearest' });

function Titled({
  title,
  compact,
  children,
}: {
  title: string;
  compact: boolean;
  children: ReactNode;
}) {
  if (compact) return <PanelField title={title}>{children}</PanelField>;
  return (
    <div className="space-y-2">
      <p aria-hidden="true" className="text-sm font-medium">
        {title}
      </p>
      {children}
    </div>
  );
}

/** Arrow keys move through the rows while the focus stays in the search field. */
function useRowKeys(rows: Row[], choose: (row: Row | undefined) => void, close: () => void) {
  const [active, setActive] = useState(0);
  const keyDown = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step) setActive(Math.min(Math.max(active + step, 0), rows.length - 1));
    else if (event.key === 'Enter') choose(rows[active]);
    else if (event.key === 'Escape') close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return { active, setActive, keyDown };
}

function VoicePanel(
  props: Props & { inherited: string; call: LiveVoiceList | undefined; close: () => void },
) {
  const { value = providerDefault, change, close, inherited, custom } = props;
  const id = useId();
  const list = useVoiceList(props, props.call);
  const shown = sections(list, inherited, custom);
  const rows = shown.flatMap((section) => section.rows);
  const choose = (row: Row | undefined) => {
    if (!row) return;
    close();
    // Choosing what is already chosen saves nothing.
    if (row.value !== value) change(row.value === providerDefault ? undefined : row.value);
  };
  const { active, setActive, keyDown } = useRowKeys(rows, choose, close);
  const options = [...new Set([...list.languages, list.language])]
    .map((code) => ({ value: code, label: languageName(code) }))
    .sort((a, b) => a.label.localeCompare(b.label));
  return (
    <div className="space-y-2">
      <Titled title="Voices for" compact={props.compact ?? false}>
        <SettingSelect
          label="Voices for"
          hideLabel
          value={list.language}
          options={options}
          change={(language) => {
            list.pick(language);
            setActive(0);
          }}
        />
      </Titled>
      <div className="overflow-hidden rounded-xl border border-line bg-raise">
        <input
          role="combobox"
          aria-label="Search voices"
          aria-expanded="true"
          aria-controls={`${id}-list`}
          aria-activedescendant={rows[active] ? `${id}-${active}` : undefined}
          autoFocus
          autoComplete="off"
          spellCheck={false}
          placeholder="Search voices"
          value={list.search}
          onChange={(event) => {
            list.setSearch(event.currentTarget.value);
            setActive(0);
          }}
          onKeyDown={keyDown}
          className="h-11 w-full min-w-0 border-b border-line bg-transparent px-3 text-base text-ink outline-none"
        />
        <VoiceRows id={id} sections={shown} value={value} active={active} choose={choose} />
        <ListNote loading={list.loading} failed={list.failed} retry={list.retry}>
          {!rows.length && !list.loading ? 'No voice matches.' : undefined}
        </ListNote>
      </div>
    </div>
  );
}

function ListNote({
  loading,
  failed,
  retry,
  children,
}: {
  loading: boolean;
  failed: boolean;
  retry: () => void;
  children: ReactNode;
}) {
  if (loading)
    return (
      <p role="status" className="px-3 py-2 text-sm text-muted">
        Loading voices…
      </p>
    );
  if (failed)
    return (
      <div className="space-y-2 border-t border-line p-3">
        <p role="status" className="text-sm text-muted">
          Couldn’t load the voice list. Your current choice stays in effect.
        </p>
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  return children ? (
    <p role="status" className="px-3 py-2 text-sm text-muted">
      {children}
    </p>
  ) : null;
}

function VoiceRows({
  id,
  sections,
  value,
  active,
  choose,
}: {
  id: string;
  sections: Section[];
  value: string;
  active: number;
  choose: (row: Row) => void;
}) {
  const rows = sections.flatMap((section) => section.rows);
  return (
    <div
      id={`${id}-list`}
      role="listbox"
      aria-label="Voices"
      className="max-h-72 overflow-y-auto p-1"
    >
      {sections.map((section, at) => (
        <div
          key={section.heading ?? at}
          role="group"
          {...(section.heading ? { 'aria-labelledby': `${id}-group-${at}` } : {})}
        >
          {section.heading && (
            <p id={`${id}-group-${at}`} className="px-3 pt-2 pb-1 text-xs font-medium text-muted">
              {section.heading}
            </p>
          )}
          {!section.rows.length && <p className="px-3 py-1 text-sm text-muted">{section.empty}</p>}
          {section.rows.map((row) => {
            const position = rows.indexOf(row);
            return (
              <VoiceRow
                key={row.value}
                id={`${id}-${position}`}
                row={row}
                chosen={row.value === value}
                active={position === active}
                choose={choose}
              />
            );
          })}
        </div>
      ))}
    </div>
  );
}

function VoiceRow({
  id,
  row,
  chosen,
  active,
  choose,
}: {
  id: string;
  row: Row;
  chosen: boolean;
  active: boolean;
  choose: (row: Row) => void;
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={chosen}
      data-value={row.value}
      ref={active ? (node) => node?.scrollIntoView?.({ block: 'nearest' }) : undefined}
      onClick={() => choose(row)}
      className={`flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-1.5 hover:bg-soft ${active ? 'bg-soft' : ''}`}
    >
      <span className="min-w-0">
        <span className="block text-sm wrap-anywhere">{row.name}</span>
        {row.detail && <span className="line-clamp-2 text-xs text-muted">{row.detail}</span>}
      </span>
      {chosen && <Check aria-hidden="true" className="size-4 shrink-0" />}
    </div>
  );
}
