// MapLibre 6 has no script build; this MIT-licensed bridge copies its immutable namespace so apps can replace global members.
import * as maplibregl from './maplibre-gl.mjs';

globalThis.maplibregl = {...maplibregl};