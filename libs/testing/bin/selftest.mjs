#!/usr/bin/env node
// bun run selftest [layer ...] [--full] [--stories=project,...]
//
// Runs the self-test layers in order (static, core, adapters, components, e2e;
// corpus only with --full), streams each command's output, prints one table
// with layer, status and duration, and exits 1 if any layer failed.
// --stories= keeps only the named browser projects of the components layer.
// Layers are defined in ../src/layers.ts. Each step runs in its own folder
// (step.cwd, relative to the repository root) or at the root.
import { spawn } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { TEST_CONCURRENCY, formatTable, selectLayers } from '../src/layers.ts';

const root = resolve(import.meta.dirname, '..', '..', '..');

// Nothing phones home during a self-test.
const env = {
  ...process.env,
  DO_NOT_TRACK: '1',
  TURBO_TELEMETRY_DISABLED: '1',
  STORYBOOK_DISABLE_TELEMETRY: '1',
  NEXT_TELEMETRY_DISABLED: '1',
};

function run(step) {
  return new Promise((resolveRun) => {
    console.log(`\n$ ${step.label}`);
    const child = spawn(step.command, step.args, { cwd: join(root, step.cwd ?? '.'), env: { ...env, ...step.env }, stdio: 'inherit' });
    child.on('error', (error) => {
      console.error(error);
      resolveRun(1);
    });
    child.on('exit', (code, signal) => resolveRun(code ?? (signal ? 1 : 0)));
  });
}

function corpusSize() {
  try {
    return readdirSync(join(root, 'tests', 'corpus'), { withFileTypes: true }).filter((d) => d.isDirectory()).length;
  } catch {
    return 0;
  }
}

let layers;
try {
  layers = selectLayers(process.argv.slice(2));
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exit(2);
}

// The two relays run the relay contract suite in a real runtime (workerd, and Node with
// real sockets), so they run with the adapters. relay-core itself runs in the core layer.
const relayTests = {
  label: 'turbo run test --filter=@app/relay --filter=@app/relay-node',
  command: 'bun',
  args: ['x', 'turbo', 'run', 'test', '--filter=@app/relay', '--filter=@app/relay-node', `--concurrency=${TEST_CONCURRENCY}`, '--output-logs=errors-only'],
};
layers = layers.map((layer) => (layer.name === 'adapters' ? { ...layer, steps: [...layer.steps, relayTests] } : layer));

const results = [];
for (const layer of layers) {
  console.log(`\n=== ${layer.name}: ${layer.what}`);
  if (layer.name === 'corpus' && corpusSize() === 0) {
    results.push({ name: layer.name, status: 'SKIP', ms: 0, note: 'tests/corpus has no documents yet' });
    continue;
  }
  const started = performance.now();
  let failedStep = null;
  for (const step of layer.steps) {
    if ((await run(step)) !== 0) {
      failedStep = step.label;
      break;
    }
  }
  results.push({
    name: layer.name,
    status: failedStep ? 'FAIL' : 'PASS',
    ms: performance.now() - started,
    ...(failedStep ? { note: `failed: ${failedStep}` } : {}),
  });
}

console.log(`\nSelf-test\n${formatTable(results)}`);
process.exit(results.some((r) => r.status === 'FAIL') ? 1 : 0);
