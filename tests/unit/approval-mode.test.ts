import { expect, test } from 'bun:test';
import { PendingInputs, StateAttention, voiceApprovalMode } from '@ovh/core';
import { parseId } from '@ovh/core/contracts';
import type { ApprovalMode, PendingInput, RequestAnswer } from '@ovh/core/contracts';
import { harness, clock } from './helpers';
import { timers, flush } from './agent-helper';

function setup(guard?: (input: PendingInput) => Promise<{ allowed: boolean; reason: string }>) {
  const h = harness();
  const sessionId = h.store.resume('/work').id;
  const attention = new StateAttention(() => ({ count: 0, summary: '' }));
  const notices: string[] = [];
  attention.subscribe((value) => notices.push(value));
  const inputs = new PendingInputs({
    store: h.store,
    sessionId,
    clock,
    scheduler: timers().scheduler,
    attention,
    mode: () => h.store.approvals.get('/work'),
    automaticText: 'automatisch erlaubt: {source}: {question}',
    ...(guard ? { beforePermission: guard } : {}),
  });
  const unsubscribe = h.store.approvals.subscribe(() => inputs.modeChanged());
  const answers: RequestAnswer[] = [];
  const add = (overrides: Partial<PendingInput> = {}, agent = true) => {
    const input: PendingInput = {
      requestId: parseId('req', h.ids.next('req')),
      source: 'worker',
      correlationId: 'original',
      kind: 'permission',
      question: 'Run tests?',
      details: { kind: 'execute' },
      options: [
        { id: 'yes', label: 'Yes', kind: 'allow_once' },
        { id: 'forever', label: 'Always', kind: 'allow_always' },
        { id: 'no', label: 'No', kind: 'reject_once' },
      ],
      ...overrides,
    };
    inputs.add(
      input,
      (answer) => {
        answers.push(answer);
        return Promise.resolve();
      },
      agent,
    );
    return input;
  };
  const mode = (value: ApprovalMode) => h.store.approvals.set(h.store, sessionId, value);
  return {
    ...h,
    sessionId,
    notices,
    inputs,
    answers,
    add,
    mode,
    close() {
      unsubscribe();
      inputs.close();
      h.store.close();
    },
  };
}

test('ask defaults, switching auto drains real permissions once, and audit stays silent', async () => {
  const s = setup();
  try {
    expect(s.store.approvals.get('/work')).toBe('ask');
    expect(s.store.approvals.get('/else', 'auto')).toBe('auto');
    const pending = s.add();
    s.add({ correlationId: 'cancel:task' }, false);
    s.add({ kind: 'input' });
    s.add({ options: [{ id: 'forever', label: 'Always', kind: 'allow_always' }] });
    expect(s.answers).toEqual([]);
    s.mode('auto');
    await flush();
    expect(s.answers).toEqual([
      { requestId: pending.requestId, outcome: 'answered', optionId: 'yes', scope: 'once' },
    ]);
    s.mode('auto');
    const next = s.add();
    await flush();
    expect(s.answers.at(-1)?.requestId).toBe(next.requestId);
    expect(s.notices).toHaveLength(4);
    const entries = s.store.conversations.history(s.sessionId);
    expect(entries).toHaveLength(2);
    expect(entries[0]).toMatchObject({
      kind: 'input_request',
      requestId: pending.requestId,
      text: 'automatisch erlaubt: worker: Run tests?',
    });
    expect(s.store.events(0).filter((event) => event.type === 'request.auto_allowed')).toHaveLength(
      2,
    );
    s.mode('ask');
    s.add();
    expect(s.inputs.list()).toHaveLength(4);
    expect(s.store.approvals.get('/else')).toBe('ask');
  } finally {
    s.close();
  }
});

test('denying hook wins with reject_once or cancellation, and ask never retracts an in-flight grant', async () => {
  for (const rejection of [true, false]) {
    let release!: (value: { allowed: boolean; reason: string }) => void;
    const s = setup(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    try {
      s.mode('auto');
      s.add(rejection ? {} : { options: [{ id: 'yes', label: 'Yes', kind: 'allow_once' }] });
      s.mode('ask');
      release({ allowed: false, reason: 'Policy denied' });
      await flush();
      expect(s.answers[0]).toMatchObject(
        rejection ? { outcome: 'answered', optionId: 'no' } : { outcome: 'declined' },
      );
      expect(s.store.events(0).some((event) => event.type === 'request.denied')).toBe(true);
      expect(s.store.events(0).some((event) => event.type === 'request.auto_allowed')).toBe(false);
    } finally {
      s.close();
    }
  }
  let release!: () => void;
  const s = setup(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ allowed: true, reason: '' });
      }),
  );
  try {
    s.mode('auto');
    s.add();
    s.mode('ask');
    release();
    await flush();
    expect(s.answers[0]?.optionId).toBe('yes');
    s.add();
    expect(s.inputs.list()).toHaveLength(1);
  } finally {
    s.close();
  }
});

test('voice requires its exact yes after readback and cannot auto-answer its own mode confirmation', async () => {
  const s = setup();
  const ports = {
    store: s.store,
    sessionId: s.sessionId,
    inputs: s.inputs,
    ids: s.ids,
    clock,
    fallback: 'ask' as const,
    strings: {
      approval_auto_question: 'Switch automatically? Do you agree?',
      approval_auto_confirm: 'Yes',
      approval_auto_decline: 'No',
    },
  };
  const prepare = () =>
    JSON.parse(JSON.stringify(voiceApprovalMode(ports, 'auto'))) as { request: PendingInput };
  try {
    expect(voiceApprovalMode(ports, 'get')).toEqual({ mode: 'ask' });
    const no = prepare();
    expect(prepare()).toEqual(no);
    expect(s.store.approvals.get('/work')).toBe('ask');
    await s.inputs.answer({
      requestId: no.request.requestId,
      outcome: 'answered',
      optionId: 'keep-ask',
    });
    expect(s.store.approvals.get('/work')).toBe('ask');
    const yes = prepare();
    expect(
      s.inputs.answer({ requestId: yes.request.requestId, outcome: 'answered', text: 'yes' }),
    ).rejects.toThrow('Unknown option');
    await s.inputs.answer({
      requestId: yes.request.requestId,
      outcome: 'answered',
      optionId: 'confirm-auto',
    });
    expect(voiceApprovalMode(ports, 'get')).toEqual({ mode: 'auto' });
    expect(voiceApprovalMode(ports, 'auto')).toEqual({ mode: 'auto' });
    expect(voiceApprovalMode(ports, 'ask')).toEqual({ mode: 'ask' });
  } finally {
    s.close();
  }
});

test('task ending during a hook cancels approval, and explicit rejections never become automatic grants', async () => {
  let release!: () => void;
  const s = setup(
    () =>
      new Promise((resolve) => {
        release = () => resolve({ allowed: true, reason: '' });
      }),
  );
  try {
    const taskId = parseId('task', s.ids.next('task'));
    s.mode('auto');
    s.add({ taskId });
    s.inputs.expireTask(taskId);
    release();
    await flush();
    expect(s.answers[0]?.outcome).toBe('timeout');
    expect(s.store.events(0).some((event) => event.type === 'request.auto_allowed')).toBe(false);
    s.mode('ask');
    const rejected = s.add();
    await s.inputs.answer({ requestId: rejected.requestId, outcome: 'declined' });
    expect(s.answers.at(-1)?.optionId).toBe('no');
  } finally {
    s.close();
  }
});

test('voice cannot confirm its own switch without a newer received user transcript, and confirmation expires', async () => {
  const s = setup();
  const ports = {
    store: s.store,
    sessionId: s.sessionId,
    inputs: s.inputs,
    ids: s.ids,
    clock,
    fallback: 'ask' as const,
    strings: {
      approval_auto_question: 'Read this question and wait for yes.',
      approval_auto_confirm: 'Yes',
      approval_auto_decline: 'No',
    },
  };
  try {
    s.store.transcript(s.sessionId, {
      role: 'user',
      origin: 'voice',
      hearing: 'received',
      text: 'Switch mode',
    });
    const prepared = voiceApprovalMode(ports, 'auto') as unknown as { request: PendingInput };
    expect(prepared.request.expiresAt).toBe('2026-12-10T12:01:00.000Z');
    const answer: RequestAnswer = {
      requestId: prepared.request.requestId,
      outcome: 'answered',
      optionId: 'confirm-auto',
    };
    expect(s.inputs.answerVoice(answer)).rejects.toThrow('new user response');
    s.store.transcript(s.sessionId, {
      role: 'user',
      origin: 'voice',
      hearing: 'received',
      text: 'Late fragment of the initial request',
    });
    expect(s.inputs.answerVoice(answer)).rejects.toThrow('new user response');
    s.store.transcript(s.sessionId, {
      role: 'agent',
      origin: 'agent',
      hearing: 'received',
      text: 'Yes',
    });
    s.store.transcript(s.sessionId, {
      role: 'user',
      origin: 'voice',
      hearing: 'uncertain',
      text: 'Yes',
    });
    expect(s.inputs.answerVoice(answer)).rejects.toThrow('new user response');
    expect(s.store.approvals.get('/work')).toBe('ask');
    s.store.transcript(s.sessionId, {
      role: 'assistant',
      origin: 'voice',
      hearing: 'uncertain',
      text: 'Enable automatic approval for all agents? Do you agree?',
    });
    expect(s.inputs.answerVoice(answer)).rejects.toThrow('new user response');
    s.store.transcript(s.sessionId, {
      role: 'user',
      origin: 'voice',
      hearing: 'received',
      text: 'Yes, enable it',
    });
    await s.inputs.answerVoice(answer);
    expect(s.store.approvals.get('/work')).toBe('auto');
    voiceApprovalMode(ports, 'ask');
    const expired = voiceApprovalMode(
      { ...ports, clock: { now: () => '2026-12-10T11:58:00.000Z' } },
      'auto',
    ) as unknown as { request: PendingInput };
    s.store.transcript(s.sessionId, {
      role: 'assistant',
      origin: 'voice',
      hearing: 'uncertain',
      text: 'Enable automatic approval?',
    });
    s.store.transcript(s.sessionId, {
      role: 'user',
      origin: 'voice',
      hearing: 'received',
      text: 'Yes',
    });
    expect(
      s.inputs.answerVoice({ ...answer, requestId: expired.request.requestId }),
    ).rejects.toThrow('expired');
    expect(s.store.approvals.get('/work')).toBe('ask');
  } finally {
    s.close();
  }
});
