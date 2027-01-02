import type { CanvasCommand, CanvasResult } from '@ovh/core/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Ports } from '../hooks';
import { placeOf } from './fields';
import type { Tile } from './tiles';

const placesKey = ['canvas-places'] as const;

const movedTo = (item: CanvasResult['items'][number], slot: number) => ({
  ...item,
  views: item.views.map((view) => (view.class === 'desk' ? { ...view, ...placeOf(slot) } : view)),
});

/** The places of the canvas, and the two ways the user changes them: a drag and its undo. */
export function usePlaces({ api, env }: Ports, enabled: boolean) {
  const query = useQuery({
    queryKey: placesKey,
    queryFn: () => api.canvasItems(),
    enabled,
    refetchOnMount: 'always',
  });
  const client = useQueryClient();

  /** A lost answer is asked for once more under the same key, so the command runs only once. */
  async function send(command: CanvasCommand) {
    const named = { ...command, request_id: env.uuid() };
    try {
      await api.canvasCommand(named).catch(() => api.canvasCommand(named));
    } catch {
      // A refused command leaves things as the server has them, which the read below shows.
    }
    await client.invalidateQueries({ queryKey: placesKey });
  }

  /**
   * Lays a tile of the slot `from` into the slot `to` of its lane. Another tile there takes the
   * place that it leaves.
   */
  function lay(tile: Tile, { from, to }: { from: number; to: number }, there: Tile | undefined) {
    const item = tile.item!;
    const other = there?.item;
    const moves = new Map([[item, to]]);
    if (other !== undefined) moves.set(other, from);
    // The tiles stand where they were dropped while the server takes the command.
    client.setQueryData<CanvasResult>(
      placesKey,
      (all) =>
        all && {
          ...all,
          items: all.items.map((one) => {
            const slot = one.number === undefined ? undefined : moves.get(one.number);
            return slot === undefined ? one : movedTo(one, slot);
          }),
        },
    );
    void send(
      other === undefined
        ? { action: 'move', item, ...placeOf(to) }
        : { action: 'swap', items: [item, other] },
    );
  }

  return {
    canvas: query.data,
    lay,
    /** Takes back the last arrangement of the user. */
    undo: () => void send({ action: 'undo', by: 'user' }),
  };
}
