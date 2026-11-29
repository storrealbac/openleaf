// @lib/testing: the self-test harness (bin/selftest.mjs) and its layer table.
// Fakes and port contract suites live in @core/application/testing, beside the ports.
export { LAYERS, formatTable, selectLayers } from './layers';
export type { Layer, LayerName, LayerResult, Step } from './layers';
