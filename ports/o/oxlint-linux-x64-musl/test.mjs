// @test-platforms: openharmony
// @test-platform-reason: Upstream ships only a Linux x64 musl N-API binary and marks the package linux/x64/musl-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@oxlint/linux-x64-musl';
const portPackage = '@ohos-npm-ports/oxlint-linux-x64-musl';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const legacyBinary = 'oxlint.linux-x64-musl.node';

function assertAarch64Elf(binaryPath) {
  const stat = lstatSync(binaryPath);
  assert.ok(stat.isFile() && !stat.isSymbolicLink(), 'OpenHarmony binding must be a regular file');
  assert.ok(stat.size > 0, 'OpenHarmony binding must not be empty');
  assert.equal(stat.mode & 0o111, 0, 'OpenHarmony binding must not be executable');
  const header = Buffer.alloc(20);
  const fd = openSync(binaryPath, 'r');
  try {
    assert.equal(readSync(fd, header, 0, header.length, 0), header.length);
  } finally {
    closeSync(fd);
  }
  assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'binding is not ELF');
  assert.equal(header[4], 2, 'binding is not 64-bit ELF');
  assert.equal(header[5], 1, 'binding is not little-endian ELF');
  assert.equal(header.readUInt16LE(18), 183, 'binding is not AArch64 ELF');
  assert.ok(
    readFileSync(binaryPath).includes(Buffer.from('napi_register_module_v1')),
    'binding does not register an N-API module',
  );
}

const childScript = `
const assert = require('node:assert/strict');
const addon = require(process.env.OXLINT_PORT_PACKAGE);

const calls = {
  destroyWorkspace: 0,
  createWorkspace: 0,
  lintFile: 0,
  loadJsConfigs: 0,
  loadPlugin: 0,
  setupRuleConfigs: 0,
};
let workspace = null;

(async () => {
  const ok = await addon.lint(
    JSON.parse(process.env.OXLINT_PORT_ARGS),
    async () => {
      calls.loadPlugin += 1;
      return '{}';
    },
    () => {
      calls.setupRuleConfigs += 1;
      return null;
    },
    () => {
      calls.lintFile += 1;
      return null;
    },
    async (value) => {
      calls.createWorkspace += 1;
      workspace = value;
    },
    () => {
      calls.destroyWorkspace += 1;
    },
    async () => {
      calls.loadJsConfigs += 1;
      return JSON.stringify({ Success: [] });
    },
  );
  process.stdout.write('\\n__OXLINT_PORT_RESULT__' + JSON.stringify({ ok, calls, workspace }) + '\\n');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;

function runLint(run, packageDir, cwd, args) {
  const output = run(process.execPath, ['-e', childScript], {
    cwd,
    capture: true,
    timeout: 60000,
    env: {
      OXLINT_PORT_PACKAGE: packageDir,
      OXLINT_PORT_ARGS: JSON.stringify(args),
    },
  });
  const marker = output.stdout.split('\n').find((line) => line.startsWith('__OXLINT_PORT_RESULT__'));
  assert.ok(marker, `missing lint result marker in output:\n${output.stdout}\n${output.stderr}`);
  return {
    stdout: output.stdout,
    result: JSON.parse(marker.slice('__OXLINT_PORT_RESULT__'.length)),
  };
}

export default async function test({ requirePackage, resolvePackage, run, mode, version, revision }) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.equal(pkg.type, 'commonjs');
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.libc, undefined);
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include LICENSE');
    assert.ok(!pkg.files.includes(legacyBinary), 'Linux x64 musl binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'Linux x64 musl binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  for (const name of ['lint', 'parseRawSync', 'getBufferOffset', 'rawTransferSupported']) {
    assert.equal(typeof addon[name], 'function', `missing native export ${name}`);
  }
  assert.equal(addon.rawTransferSupported(), true);
  const offset = addon.getBufferOffset(new Uint8Array(256));
  assert.ok(Number.isInteger(offset) && offset >= 0 && offset <= 0xffffffff, `unexpected buffer offset ${offset}`);

  if (mode === 'overrides') {
    const loaded = process.report.getReport().sharedObjects.map((file) => file.replaceAll('\\', '/'));
    assert.ok(
      loaded.some((file) => file === binaryPath || file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony binding was not loaded: ${loaded.join(', ')}`,
    );
  }

  const workDir = mkdtempSync(join(tmpdir(), 'oxlint-port-'));
  try {
    const cleanDir = join(workDir, 'clean');
    const badDir = join(workDir, 'bad');
    const configDir = join(workDir, 'config');
    mkdirSync(cleanDir);
    mkdirSync(badDir);
    mkdirSync(configDir);
    writeFileSync(join(cleanDir, 'clean.js'), 'const answer = 40 + 2;\nconsole.log(answer);\n');
    writeFileSync(join(badDir, 'bad.js'), 'debugger;\nexport const value = 1;\n');
    writeFileSync(join(configDir, 'console.js'), 'console.log("hello");\n');
    writeFileSync(
      join(configDir, '.oxlintrc.json'),
      `${JSON.stringify({ rules: { 'no-console': 'error' } }, null, 2)}\n`,
    );

    const expectedCalls = {
      destroyWorkspace: 0,
      createWorkspace: 1,
      lintFile: 0,
      loadJsConfigs: 0,
      loadPlugin: 0,
      setupRuleConfigs: 0,
    };

    const clean = runLint(run, packageDir, cleanDir, ['--deny', 'no-debugger', '--format', 'json', 'clean.js']);
    assert.equal(clean.result.ok, true, 'clean file lint must succeed');
    assert.deepEqual(clean.result.calls, expectedCalls);
    assert.equal(clean.result.workspace, cleanDir);
    assert.deepEqual(JSON.parse(clean.stdout.slice(0, clean.stdout.indexOf('__OXLINT_PORT_RESULT__')).trim()).diagnostics, []);

    const bad = runLint(run, packageDir, badDir, ['--deny', 'no-debugger', '--format', 'json', 'bad.js']);
    assert.equal(bad.result.ok, false, 'lint diagnostics must report failure');
    assert.deepEqual(bad.result.calls, expectedCalls);
    assert.match(bad.stdout, /no-debugger/);

    const config = runLint(run, packageDir, configDir, [
      '--config',
      '.oxlintrc.json',
      '--format',
      'json',
      'console.js',
    ]);
    assert.equal(config.result.ok, false, 'config-driven lint diagnostics must report failure');
    assert.deepEqual(config.result.calls, expectedCalls);
    assert.match(config.stdout, /no-console/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        binding: nativeBinary,
        exports: ['lint', 'parseRawSync', 'getBufferOffset', 'rawTransferSupported'],
        lint: true,
        config: true,
        rawTransfer: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
