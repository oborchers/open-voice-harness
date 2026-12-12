import { test } from 'bun:test';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { conformLive } from '../conformance/live';
import { requireLiveConformance, suite } from '../conformance/live-suite';

const registry = liveRegistry();
const ids = registry.definitions.map(({ descriptor }) => descriptor.id);
registry.close();
test('every registered Live adapter supplies a conformance suite', () =>
  requireLiveConformance(ids));

for (const [id, scenarios] of suite) {
  for (const scenario of scenarios)
    test(id + ' conforms with ' + JSON.stringify(scenario.settings), () =>
      conformLive(id, scenario),
    );
}
