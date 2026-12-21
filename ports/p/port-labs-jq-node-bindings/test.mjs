// @test-platforms: linux,darwin,openharmony
// @test-platform-reason: Upstream jq-node-bindings has no Windows native build in its npm tarball (configure is skipped and libjq.lib is absent), so the upstream baseline cannot install or run on win32.
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@port-labs/jq-node-bindings';
const portPackage = '@ohos-npm-ports/port-labs-jq-node-bindings';

export default async function test({ requirePackage, resolvePackage, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  const jq = requirePackage(upstream);
  for (const name of [
    'exec',
    'execAsync',
    'setCacheSize',
    'renderRecursively',
    'renderRecursivelyAsync',
  ]) {
    assert.equal(typeof jq[name], 'function', `missing export: ${name}`);
  }
  assert.equal(typeof jq.JqExecError, 'function');
  assert.equal(typeof jq.JqExecCompileError, 'function');
  assert.ok(jq.JqExecCompileError.prototype instanceof jq.JqExecError);

  if (mode === 'overrides' && process.platform === 'openharmony') {
    const packageDir = dirname(manifestPath);
    const prebuild = join(packageDir, 'prebuilds', 'openharmony-arm64', 'jq-node-bindings.node');
    assert.ok(existsSync(prebuild), 'missing OpenHarmony arm64 prebuild');
    const header = readFileSync(prebuild).subarray(0, 20);
    assert.equal(header.subarray(0, 4).toString('hex'), '7f454c46');
    assert.equal(header[4], 2);
    assert.equal(header[5], 1);
    assert.equal(header.readUInt16LE(18), 183);
    const native = requirePackage(prebuild);
    assert.equal(typeof native.execSync, 'function');
    assert.equal(jq.setCacheSize, native.setCacheSize);
    const shared = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      shared.some((file) => file.endsWith('/prebuilds/openharmony-arm64/jq-node-bindings.node')),
      `OpenHarmony prebuild was not loaded: ${shared.join(', ')}`,
    );
  }

  assert.deepEqual(
    jq.exec({ foo: 'bar', nums: [1, 2, 3] }, '{foo, sum: (.nums | add)}'),
    { foo: 'bar', sum: 6 },
  );
  assert.equal(jq.exec({ name: 'svc-1' }, '.name | gsub("[0-9]"; "#")'), 'svc-#');
  assert.equal(
    jq.exec({ name: 'svc-1' }, '.name | capture("(?<p>[a-z]+)-(?<n>[0-9]+)") | .n'),
    '1',
  );
  assert.equal(jq.exec({ foo: 'com' }, "'https://url.' + .foo"), 'https://url.com');
  assert.equal(jq.exec({ foo: 'bar' }, '.missing'), null);
  assert.deepEqual(jq.exec({}, 'env'), {});
  assert.notDeepEqual(jq.exec({}, 'env', { enableEnv: true }), {});
  assert.equal(jq.exec({ foo2: 'bar' }, 123), null);

  assert.throws(
    () => jq.exec({}, 'foo', { throwOnError: true }),
    (error) => error instanceof jq.JqExecCompileError && /foo\/0 is not defined/.test(error.message),
  );
  assert.throws(
    () => jq.exec({}, '1/0', { throwOnError: true }),
    (error) => error instanceof jq.JqExecError
      && !(error instanceof jq.JqExecCompileError)
      && /divisor is zero/.test(error.message),
  );

  assert.deepEqual(await jq.execAsync({ items: [1, 2, 3] }, '.items | map(. * 2)'), [2, 4, 6]);
  assert.equal(await jq.execAsync({ foo2: 'bar' }, 'foo'), null);
  assert.equal(await jq.execAsync('foo', '.foo'), null);
  assert.deepEqual(
    await Promise.all(Array.from({ length: 8 }, (_, index) => jq.execAsync({ value: index }, '.value * 2'))),
    [0, 2, 4, 6, 8, 10, 12, 14],
  );
  await assert.rejects(
    jq.execAsync({}, 'foo', { throwOnError: true }),
    (error) => error instanceof jq.JqExecCompileError && /foo\/0 is not defined/.test(error.message),
  );
  await assert.rejects(
    jq.execAsync({}, '[range(infinite)]', { timeoutSec: 1, throwOnError: true }),
    /timeout/,
  );

  jq.setCacheSize(64);
  assert.equal(jq.exec({ foo: 'bar' }, '.foo'), 'bar');

  assert.deepEqual(
    jq.renderRecursively(
      { foo: 'bar', bar: 'foo', nested: { n: 2 } },
      {
        '{{.foo}}': ['{{.bar}}{{.foo}}', '{{.nested.n + 1}}'],
        '{{spreadValue()}}': { spread: '{{.foo}}' },
        '{{empty}}': 'ignored',
      },
    ),
    { bar: ['foobar', 3], spread: 'bar' },
  );
  assert.throws(
    () => jq.renderRecursively({}, { '{{1}}': 'bar' }),
    /Evaluated object key should be undefined, null or string/,
  );
  assert.deepEqual(
    await jq.renderRecursivelyAsync(
      { foo: 'bar' },
      { a: '{{.foo}}', b: ['{{.foo | ascii_upcase}}'] },
    ),
    { a: 'bar', b: ['BAR'] },
  );

  return {
    result: {
      name: pkg.name,
      version: pkg.version,
      regex: true,
      errorClasses: true,
      async: true,
      concurrency: true,
      timeout: true,
      templates: true,
      nativeLoader: process.platform === 'openharmony' ? 'prebuild' : 'bindings',
    },
    assets: [],
  };
}
