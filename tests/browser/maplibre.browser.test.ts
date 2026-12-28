import { describe, it, expect } from 'vitest';
import maplibregl from 'maplibre-gl';
import { DeckMaplibrePane } from '../../src/deck/maplibre-pane.js';
import { DeckProgramPane } from '../../src/deck/program-pane.js';

/**
 * The map panes on a real MapLibre map. The other tests pass a stand-in `MapLike`, which accepts
 * any control: deck 10's `MapboxOverlay` throws only when it is added to an actual MapLibre map,
 * and nothing but the demo noticed.
 */
describe('deck’s overlay on a real MapLibre map', () => {
  for (const [name, attach] of [
    ['DeckMaplibrePane', (map: maplibregl.Map) => new DeckMaplibrePane(map)],
    ['DeckProgramPane', (map: maplibregl.Map) => new DeckProgramPane(map)],
  ] as const) {
    it(`${name} attaches, starts deck and detaches`, async () => {
      const container = document.createElement('div');
      container.style.cssText = 'width:256px;height:256px';
      document.body.append(container);
      const map = new maplibregl.Map({ container, style: { version: 8, sources: {}, layers: [] } });
      await new Promise((r) => map.once('load', r));
      const canvases = () => container.querySelectorAll('canvas').length;
      const before = canvases();
      const pane = attach(map as never);
      await expect.poll(canvases).toBeGreaterThan(before);
      // deck starts its loop asynchronously, and throws if it is torn down first.
      for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r));
      pane.destroy();
      map.remove();
      container.remove();
    });
  }
});
