import { version as sourceVersion } from '../../../package.json';

declare const OVH_RELEASE_VERSION: string | undefined;

// The injected build version is exercised by the native archive smoke test.
export let version = sourceVersion;
/* istanbul ignore if */
if (typeof OVH_RELEASE_VERSION !== 'undefined') version = OVH_RELEASE_VERSION;
