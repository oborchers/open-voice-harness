import type { AgentToolService } from '@ovh/agents';
import type { ProfileText, TaskId } from '@ovh/core/contracts';
declare const tasks: AgentToolService;
declare const prompt: ProfileText;
declare const task: TaskId;
tasks.submit('agent', prompt, 'submit-key');
tasks.steer(task, prompt);
