import { useQueries } from '@tanstack/react-query';
import type { Ports } from '../hooks';
import { artifactQuery } from './refs';
import type { Tile } from './tiles';

/**
 * Loads the texts that the windows show before they are first looked at, so that each window is
 * made as tall as its words.
 */
export function usePreloaded(ports: Ports, tiles: readonly Tile[]) {
  const ids = tiles.flatMap((tile) => (tile.older ? [] : tile.basis.refs));
  const texts = [...new Set(ids)].filter((id) => id.startsWith('art_'));
  useQueries({ queries: texts.map((id) => artifactQuery(ports, id)) });
}
