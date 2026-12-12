import { expect, test } from 'bun:test';
import { liveRegistry } from '../../packages/server/src/bootstrap/live-registry';
import { conformLive } from '../conformance/live';
import { requireLiveCapabilities } from '../conformance/live-capability-coverage';
import { matrixRows, verifyLiveMatrix } from '../conformance/live-matrix';
import { requireLiveConformance, suite } from '../conformance/live-suite';

const matrix = Bun.file('docs/live-capabilities.md');
const registry = liveRegistry();
const descriptors = registry.definitions.map(({ descriptor }) => descriptor);
registry.close();
test('every registered Live adapter supplies a conformance suite', () =>
  requireLiveConformance(descriptors.map(({ id }) => id)));

test('the Live capability matrix matches the registered descriptors', async () => {
  const markdown = await matrix.text();
  verifyLiveMatrix(markdown, descriptors);
});

for (const descriptor of descriptors) {
  test(descriptor.id + ' conforms on every declared transport and capability', async () => {
    const verified = [];
    for (const scenario of suite.get(descriptor.id) ?? []) {
      try {
        verified.push(await conformLive(descriptor.id, scenario));
      } catch (cause) {
        throw new Error('Live conformance failed with ' + JSON.stringify(scenario.settings), {
          cause,
        });
      }
    }
    requireLiveCapabilities(descriptor, verified);
    const endpoint = matrixRows(await matrix.text(), descriptor.id).get('Endpoint');
    expect(endpoint).toBe([...new Set(verified.map((scenario) => scenario.endpoint))].join(', '));
  });
}
