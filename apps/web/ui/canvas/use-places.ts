import type { CanvasCommand, CanvasResult } from '@ovh/core/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { Ports } from '../hooks';
import type { Tile } from './tiles';

const placesKey = ['canvas-places'] as const;

type Item = CanvasResult['items'][number];

const movedTo = (item: Item, place: NonNullable<Tile['place']>) => ({
  ...item,
  views: item.views.map((view) => (view.class === 'desk' ? { ...view, ...place } : view)),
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

  /** Lets two windows of one topic trade their places. */
  function swap(first: Tile, second: Tile) {
    const moves = new Map([
      [first.item, second.place],
      [second.item, first.place],
    ]);
    // The windows stand where they were dropped while the server takes the command.
    client.setQueryData<CanvasResult>(
      placesKey,
      (all) =>
        all && {
          ...all,
          items: all.items.map((one) => {
            const place = moves.get(one.number);
            return place ? movedTo(one, place) : one;
          }),
        },
    );
    void send({ action: 'swap', items: [first.item!, second.item!] });
  }

  /** Runs a command whose refusal the user reads. */
  async function hand(command: CanvasCommand): Promise<string | undefined> {
    try {
      await api.canvasCommand(command).catch(() => api.canvasCommand(command));
    } catch (error) {
      return error instanceof Error ? error.message : 'That didn’t work.';
    } finally {
      await client.invalidateQueries({ queryKey: placesKey });
    }
    return undefined;
  }

  return {
    canvas: query.data,
    hand,
    swap,
    /** Takes back the last arrangement of the user. */
    undo: () => void send({ action: 'undo', by: 'user' }),
  };
}
