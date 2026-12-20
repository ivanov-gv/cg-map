// MapLibre 6 has no script build; this MIT-licensed bridge preserves the app global when loaded before its modules.
import * as maplibregl from './maplibre-gl.mjs';

globalThis.maplibregl = maplibregl;