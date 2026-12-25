import type { AgentOfferedValue } from '@ovh/core/contracts';
import { Check, ChevronDown } from 'lucide-react';
import { useId, useRef, useState, type KeyboardEvent } from 'react';
import { useMenuLayer } from './layers';
import { Skeleton } from './skeleton';

/** Every word of the search has to appear in the name or the ID. */
function matching(options: AgentOfferedValue[], search: string) {
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  return options.filter(({ value, name }) => {
    const text = `${name} ${value}`.toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

interface Props {
  /** '' stands for the agent's default. */
  value: string;
  valueLabel: string;
  options: AgentOfferedValue[];
  change: (option: AgentOfferedValue) => void;
  /** The list is still loading: the field dims and keeps its value. */
  loading: boolean;
  disabled: boolean;
}

function useSearch({ options, change }: Pick<Props, 'options' | 'change'>) {
  const { open, onOpenChange } = useMenuLayer();
  const [search, setSearch] = useState('');
  const [active, setActive] = useState(0);
  const trigger = useRef<HTMLButtonElement>(null);
  const shown = matching(options, search);
  const close = () => {
    onOpenChange(false);
    trigger.current?.focus();
  };
  const choose = (option: AgentOfferedValue | undefined) => {
    if (!option) return;
    close();
    change(option);
  };
  const keyDown = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step) setActive(Math.min(Math.max(active + step, 0), shown.length - 1));
    else if (event.key === 'Enter') choose(shown[active]);
    else if (event.key === 'Escape') close();
    else return;
    event.preventDefault();
    event.stopPropagation();
  };
  return {
    open,
    search,
    active,
    shown,
    trigger,
    choose,
    keyDown,
    toggle() {
      setSearch('');
      setActive(0);
      onOpenChange(!open);
    },
    type(next: string) {
      setSearch(next);
      setActive(0);
    },
  };
}

/** A model field with a search, for lists with hundreds of entries. */
export function ModelSearch(props: Props) {
  const { value, valueLabel, loading, disabled } = props;
  const id = useId();
  const state = useSearch(props);
  return (
    <div className="space-y-2">
      <p id={`${id}-label`} className="text-sm font-medium">
        Model
      </p>
      <button
        type="button"
        ref={state.trigger}
        aria-expanded={state.open}
        aria-labelledby={`${id}-label ${id}-value`}
        aria-busy={loading || undefined}
        // Not `disabled`: the focus stays on the field while its choice is saved.
        aria-disabled={disabled || undefined}
        data-value={value}
        onClick={() => {
          if (!disabled) state.toggle();
        }}
        className={`flex h-11 w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border border-line bg-raise px-3 text-left text-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset aria-disabled:opacity-50 ${loading ? 'opacity-50' : ''}`}
      >
        <span id={`${id}-value`} className="truncate">
          {valueLabel || <Skeleton />}
        </span>
        <ChevronDown aria-hidden="true" className="size-4 shrink-0 text-muted" />
      </button>
      {state.open && <SearchList id={id} value={value} state={state} />}
    </div>
  );
}

function SearchList({
  id,
  value,
  state,
}: {
  id: string;
  value: string;
  state: ReturnType<typeof useSearch>;
}) {
  const { shown, active } = state;
  return (
    <div className="overflow-hidden rounded-xl border border-line bg-raise">
      <input
        role="combobox"
        aria-label="Search models"
        aria-expanded="true"
        aria-controls={`${id}-list`}
        aria-activedescendant={shown[active] ? `${id}-${active}` : undefined}
        autoFocus
        autoComplete="off"
        spellCheck={false}
        placeholder="Search models"
        value={state.search}
        onChange={(event) => {
          state.type(event.currentTarget.value);
        }}
        onKeyDown={state.keyDown}
        className="h-11 w-full min-w-0 border-b border-line bg-transparent px-3 text-base text-ink outline-none"
      />
      <ul
        id={`${id}-list`}
        role="listbox"
        aria-label="Models"
        className="max-h-72 overflow-y-auto p-1"
      >
        {shown.map((option, at) => (
          <li
            key={option.value}
            id={`${id}-${at}`}
            role="option"
            aria-selected={option.value === value}
            data-value={option.value}
            ref={at === active ? (node) => node?.scrollIntoView?.({ block: 'nearest' }) : undefined}
            onClick={() => state.choose(option)}
            className={`flex min-h-11 cursor-pointer items-center justify-between gap-2 rounded-lg px-3 py-2 text-sm hover:bg-soft ${at === active ? 'bg-soft' : ''}`}
          >
            <span className="min-w-0 wrap-anywhere">{option.name || option.value}</span>
            {option.value === value && <Check aria-hidden="true" className="size-4 shrink-0" />}
          </li>
        ))}
      </ul>
      {!shown.length && (
        <p role="status" className="px-4 pb-3 text-sm text-muted">
          No model matches.
        </p>
      )}
    </div>
  );
}
