import type { SearchHttp } from '@ovh/core/contracts';

export const searchHttp: SearchHttp = (url, init) => fetch(url, { ...init, redirect: 'error' });
