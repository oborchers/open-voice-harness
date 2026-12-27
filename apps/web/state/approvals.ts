import type { Request, UserRequestAnswer } from '@ovh/core/contracts';
import { formFields } from './forms';
import type { FormField } from './forms';
import { fields, list, text } from './json';

/** A written answer, as free text or as the one field the question's form asks for. */
export function written(question: ApprovalView, value: string): UserRequestAnswer {
  const field = question.reply!.field;
  return {
    requestId: question.id as UserRequestAnswer['requestId'],
    outcome: 'answered',
    ...(field ? { content: { [field]: value } } : { text: value }),
  };
}
export interface ApprovalChoice {
  label: string;
  /** Absent for a refusal, which the runtime maps to the single-use rejection. */
  optionId?: string;
  scope?: 'once' | 'task' | 'session';
}
export interface ApprovalView {
  id: string;
  source?: string;
  taskId?: string;
  kind: 'permission' | 'input';
  question: string;
  detail: string;
  /** What "This task" and "This session" additionally allow. */
  grant?: string;
  choices: ApprovalChoice[];
  /** An open question that can be answered in writing, as text or as its one form field. */
  reply?: { field?: string };
  /** An open question with a selection, answered in its own fields. */
  form?: FormField[];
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
/** Forms with several fields are left to the voice, which can ask for each. */
function reply(input: Record<string, unknown>): ApprovalView['reply'] {
  const schema = fields(input['details'])['requestedSchema'];
  if (!schema) return {};
  const [only, ...more] = Object.entries(fields(fields(schema)['properties']));
  return only && !more.length && fields(only[1])['type'] === 'string'
    ? { field: only[0] }
    : undefined;
}
/** The exact pending action, never the broader pattern that a repeated grant uses. */
function action(input: Record<string, unknown>): string {
  const raw = fields(fields(input['details'])['rawInput']);
  const command = text(raw['command']);
  if (command) return text(raw['cwd']) ? `${command}\nin ${text(raw['cwd'])}` : command;
  if (Object.keys(raw).length) return JSON.stringify(raw, null, 2);
  if (ownWording(input)) return '';
  // A question sent as a message carries only its own ID, which says nothing to the reader.
  const shown = JSON.stringify(fields(input['details']));
  return shown === '{}' || /^\{"messageId":"[^"]*"\}$/.test(shown) ? '' : shown;
}
function detail(input: Record<string, unknown>, shown: boolean): string {
  const folder = text(input['workingFolder']);
  // A form that is on screen is not repeated as its raw schema.
  const operation = shown ? '' : action(input);
  return folder ? [`Working folder: ${folder}`, operation].filter(Boolean).join('\n') : operation;
}
export function approvalView(request: Request): ApprovalView | undefined {
  if (request.state !== 'open') return undefined;
  const input = fields(fields(request.data)['input']);
  const taskId = text(input['taskId']);
  const source = text(input['source']);
  const choices = request.kind === 'permission' ? permissionChoices(input) : inputChoices(input);
  const open = request.kind === 'input' && !choices.length;
  const form = open ? formFields(fields(input['details'])['requestedSchema']) : undefined;
  // One field stays answerable in the input row, also when the card shows its choices.
  const written = open ? reply(input) : undefined;
  return {
    ...(written ? { reply: written } : {}),
    ...(form ? { form } : {}),
    id: request.id,
    ...(source ? { source } : {}),
    ...(taskId ? { taskId } : {}),
    kind: request.kind,
    question: text(input['question']) || 'Input needed',
    detail: detail(input, !!form),
    ...grant(input, choices),
    choices,
  };
}
