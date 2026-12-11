import type { LiveAdapter, TaskText } from '@ovh/core/contracts';
declare const live: LiveAdapter;
declare const task: TaskText;
live.connect({ instructions: task, providerGen: 1 });
live.inject(task, 'silent');
