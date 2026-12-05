// Shared bridge/layer level expressions for roads and railways.
// A feature's own tags decide its level: a tunnel and a negative `layer` always
// stay below decks; otherwise any bridge kind or positive `layer` puts it above.
// `layer` arrives as an integer or its string form; the style has no tunnel-specific
// drawing, so a tunnel gets the same look as its kind. These expressions are pure
// MapLibre filter expressions and have no runtime dependencies.

export const roadLayerLevel = ['to-number', ['get', 'layer'], 0];
export const hasBridgeTag = ['all', ['has', 'bridge'], ['!=', ['get', 'bridge'], 'no']];
export const hasNegativeLayer = ['<', roadLayerLevel, 0];
export const isAboveGround = ['>', roadLayerLevel, 0];
export const isTunnel = ['all', ['has', 'tunnel'], ['!=', ['get', 'tunnel'], 'no']];
export const isOnBridge = [
  'all',
  ['!', isTunnel],
  ['!', hasNegativeLayer],
  ['any', hasBridgeTag, isAboveGround]
];
export const isUnderDeck = ['!', isOnBridge];

export function withLevel(filter, level) {
  return filter ? ['all', filter, level] : level;
}