import type { CapabilitySettings } from '@ovh/core/contracts';
import type { AgentModelControl, CapabilityControl } from '../ingress/capabilities';
import type { Announced } from './config-audit';

/** A saved model changes the agent pages on every device. */
export function announcedAgentModels(
  control: AgentModelControl,
  announced: Announced,
): AgentModelControl {
  return {
    list: () => control.list(),
    options: (input, abandoned) => control.options(input, abandoned),
    set: (change) =>
      announced(
        'agent-models',
        () => JSON.stringify(control.list()),
        () => control.set(change),
      ),
  };
}

/** Saved choices, the preferred agent and tokens change the pages without a new configuration. */
export function announcedCapabilities(
  control: CapabilityControl,
  announced: Announced,
): CapabilityControl {
  const view = () => {
    // Running work only postpones an apply; it is no setting.
    const shown: CapabilitySettings = { ...control.get() };
    delete shown.busy;
    return JSON.stringify(shown);
  };
  const report = <T>(write: () => T) => announced('capabilities', view, write);
  return {
    get: () => control.get(),
    check: (name) => control.check(name),
    set: (change) => report(() => control.set(change)),
    forget: (change) => control.forget(change),
    apply: () => report(() => control.apply()),
    select: (name) => report(() => control.select(name)),
    token: (change) => report(() => control.token(change)),
  };
}
