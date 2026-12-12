import type { Request } from '@ovh/core/contracts';
import { fields, list, text } from './json';

export interface ApprovalChoice {
  label: string;
  /** Absent for a refusal, which the runtime maps to the single-use rejection. */
  optionId?: string;
  scope?: 'once' | 'task' | 'session';
}
export interface ApprovalView {
  id: string;
  taskId?: string;
  kind: 'permission' | 'input';
  question: string;
  detail: string;
  /** What "This task" and "This session" additionally allow. */
  grant?: string;
  choices: ApprovalChoice[];
}
/** Scoped grants need an exact approval target; other requests are single-use. */
function ownWording(input: Record<string, unknown>): boolean {
  return (
    text(input['source']) === 'approval_mode' || text(input['correlationId']).startsWith('cancel:')
  );
}
function permissionChoices(input: Record<string, unknown>): ApprovalChoice[] {
  if (ownWording(input)) return inputChoices(input);
  const allow = list(input['options']).find((option) => option['kind'] === 'allow_once');
  if (!allow) return [];
  const optionId = text(allow['id']);
  const scoped = Object.keys(fields(input['approval'])).length > 0;
  const choices: ApprovalChoice[] = [{ label: 'Allow once', optionId, scope: 'once' }];
  if (scoped && input['taskId']) choices.push({ label: 'This task', optionId, scope: 'task' });
  if (scoped) choices.push({ label: 'This session', optionId, scope: 'session' });
  return [...choices, { label: 'Deny' }];
}
function grant(input: Record<string, unknown>, choices: ApprovalChoice[]) {
  const wider = choices.some((choice) => choice.scope && choice.scope !== 'once');
  const target = text(fields(input['approval'])['target']);
  return wider && target ? { grant: target } : {};
}
function inputChoices(input: Record<string, unknown>): ApprovalChoice[] {
  return list(input['options']).map((option) => ({
    label: text(option['label']),
    optionId: text(option['id']),
  }));
}
/** The exact pending action, never the broader pattern that a repeated grant uses. */
function action(input: Record<string, unknown>): string {
  const raw = fields(fields(input['details'])['rawInput']);
  const command = text(raw['command']);
  if (command) return text(raw['cwd']) ? `${command}\nin ${text(raw['cwd'])}` : command;
  if (Object.keys(raw).length) return JSON.stringify(raw, null, 2);
  if (ownWording(input)) return '';
  const shown = text(fields(input['presentation'])['details']);
  return shown === '{}' ? '' : shown;
}
export function approvalView(request: Request): ApprovalView | undefined {
  if (request.state !== 'open') return undefined;
  const input = fields(fields(request.data)['input']);
  const presentation = fields(input['presentation']);
  const taskId = text(input['taskId']);
  const choices = request.kind === 'permission' ? permissionChoices(input) : inputChoices(input);
  return {
    id: request.id,
    ...(taskId ? { taskId } : {}),
    kind: request.kind,
    question: text(presentation['question']) || text(input['question']) || 'Input needed',
    detail: action(input),
    ...grant(input, choices),
    choices,
  };
}
