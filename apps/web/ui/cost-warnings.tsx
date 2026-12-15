import { useCallback, useEffect, useRef, useState } from 'react';
import type { CostWarningPeriod, CostWarnings } from '@ovh/core/contracts';
import { ApiError } from '../platform/api';
import type { Ports } from './hooks';
import { pathOf } from './settings/pages';

type Reading = {
  data?: { value: CostWarnings };
  failed?: { status: number | undefined };
};

export function useCostWarnings({ api, env }: Ports, enabled: boolean, includeDisabled = false) {
  const [reading, setReading] = useState<Reading>({});
  const [attempt, setAttempt] = useState(0);
  const saved = useRef(0);
  const replace = useCallback((value: CostWarnings) => {
    saved.current++;
    setReading({ data: { value } });
  }, []);

  useEffect(() => {
    if (!enabled) {
      setReading({});
      return;
    }
    const controller = new AbortController();
    let pending = false;
    const refresh = async () => {
      if (pending || !env.pageVisible()) return;
      pending = true;
      const revision = saved.current;
      try {
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]);
        const value = await api.costWarnings(includeDisabled, signal);
        if (!controller.signal.aborted && revision === saved.current)
          setReading({ data: { value } });
      } catch (error) {
        if (!controller.signal.aborted && revision === saved.current) {
          const status = error instanceof ApiError ? error.status : undefined;
          setReading(({ data }) => ({
            ...(data && status !== 401 && status !== 403 ? { data } : {}),
            failed: { status },
          }));
        }
      } finally {
        pending = false;
      }
    };
    const update = () => void refresh();
    update();
    const unwatch = env.watchPage(update);
    const stop = env.every(10000, update);
    return () => {
      controller.abort();
      stop();
      unwatch();
    };
  }, [api, env, enabled, includeDisabled, attempt]);

  return { ...(enabled ? reading : {}), reload: () => setAttempt((value) => value + 1), replace };
}

export const warningLabel = { day: 'Daily', month: 'Monthly' };

function missingPrice({ missing }: CostWarningPeriod) {
  return Object.keys(missing).some((reason) => !reason.endsWith('_unconfirmed'));
}

export function costWarningNotice(reading: ReturnType<typeof useCostWarnings>) {
  const periods = reading.failed ? [] : (reading.data?.value.periods ?? []);
  return {
    reached: periods.filter((period) => period.reached),
    gap: periods.some(missingPrice),
  };
}

export function CostWarningNotice({
  reading,
  open,
  className = '',
}: {
  reading: ReturnType<typeof costWarningNotice>;
  open?: (path: string) => void;
  className?: string;
}) {
  const { reached, gap } = reading;
  const visible = reached.length > 0 || gap;
  return (
    <div
      className={
        visible ? `flex flex-wrap items-center gap-x-3 text-sm text-warn ${className}` : 'sr-only'
      }
    >
      <div role="status">
        {reached.length > 0 && (
          <p>
            {reached.length === 2
              ? 'Daily and monthly cost warning thresholds reached.'
              : `${warningLabel[reached[0]!.period]} cost warning threshold reached.`}
          </p>
        )}
        {gap && <p>Some usage is missing cost evidence.</p>}
      </div>
      {visible && open && (
        <button
          type="button"
          className="min-h-11 cursor-pointer underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => open(pathOf('cost-warnings'))}
        >
          View cost warnings
        </button>
      )}
    </div>
  );
}
