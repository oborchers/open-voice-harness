import type { RegisteredLiveAdapter, RuntimeConfig } from '@ovh/core/contracts';
import type { liveModels } from '../live-models';
import type { SummaryAccess } from '../summary-access';

export type Profile = RuntimeConfig['profile'];
export type ModelList = ReturnType<typeof liveModels> & {
  summaryAccess?: (base: Profile, profile: Profile) => Promise<SummaryAccess>;
};
export type DefinitionMap = ReadonlyMap<string, RegisteredLiveAdapter>;
