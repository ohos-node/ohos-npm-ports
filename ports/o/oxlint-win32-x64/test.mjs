// @test-platforms: openharmony
// @test-platform-reason: Upstream publishes only a Windows x64 N-API binary and marks the package win32/x64-only; this port replaces it with a source-built OpenHarmony arm64 binding, so functional verification targets OpenHarmony.
import assert from 'node:assert/strict';
import {
  closeSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const upstream = '@oxlint/win32-x64';
const portPackage = '@ohos-npm-ports/oxlint-win32-x64';
const nativeBinary = 'oxlint.openharmony-arm64.node';
const legacyBinary = 'oxlint.win32-x64.node';
const bufferSize = 2147483616;
const bufferAlign = 4294967296;
const activeSize = 2147483552;
const dataPointerPos32 = 536870902;
const expectedExports = ['Severity', 'getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported'];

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

function runLint(projectDir, run, args) {
  const script = `
const addon = require(${JSON.stringify(upstream)});
const callbacks = [
  async () => '{}',
  () => null,
  () => null,
  async () => {},
  () => {},
  async () => '{}',
];
(async () => {
  const ok = await addon.lint(${JSON.stringify(args)}, ...callbacks);
  process.stdout.write('\\n__OXLINT_RESULT__' + JSON.stringify({ ok }) + '\\n');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
`;
  const child = run(process.execPath, ['-e', script], {
    cwd: projectDir,
    capture: true,
    timeout: 60000,
  });
  const marker = '__OXLINT_RESULT__';
  const line = child.stdout.split('\n').find((entry) => entry.startsWith(marker));
  assert.ok(line, `lint child did not report a result: ${child.stdout}\n${child.stderr}`);
  return {
    ok: JSON.parse(line.slice(marker.length)).ok,
    output: `${child.stdout}\n${child.stderr}`,
  };
}

export default async function test({
  projectDir,
  requirePackage,
  resolvePackage,
  run,
  mode,
  version,
  revision,
}) {
  const manifestPath = resolvePackage(`${upstream}/package.json`);
  const packageDir = dirname(manifestPath);
  const binaryPath = join(packageDir, nativeBinary);
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    assert.equal(pkg.main, nativeBinary);
    assert.deepEqual(pkg.os, ['openharmony']);
    assert.deepEqual(pkg.cpu, ['arm64']);
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.type, 'commonjs');
    assert.ok(Array.isArray(pkg.files), 'published files must be an array');
    assert.ok(pkg.files.includes(nativeBinary), 'published files must include the OpenHarmony binding');
    assert.ok(pkg.files.includes('LICENSE'), 'published files must include LICENSE');
    assert.ok(!pkg.files.includes(legacyBinary), 'Windows binary must not be published');
    assert.equal(existsSync(join(packageDir, legacyBinary)), false, 'Windows binary must not be installed');
    assertAarch64Elf(binaryPath);
  }

  const addon = requirePackage(upstream);
  assert.deepEqual(Object.keys(addon).sort(), expectedExports);
  for (const name of ['getBufferOffset', 'lint', 'parseRawSync', 'rawTransferSupported']) {
    assert.equal(typeof addon[name], 'function', `${name} must be exported as a function`);
  }
  if (mode === 'overrides') {
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loadedBindings = Object.keys(projectRequire.cache)
      .filter((file) => file.endsWith('.node'))
      .map((file) => realpathSync(file));
    assert.ok(
      loadedBindings.includes(realpathSync(binaryPath)),
      `OpenHarmony binding was not loaded: ${loadedBindings.join(', ')}`,
    );
  }

  assert.equal(addon.rawTransferSupported(), true);
  const arrayBuffer = new ArrayBuffer(bufferSize + bufferAlign);
  const offset = addon.getBufferOffset(new Uint8Array(arrayBuffer));
  assert.ok(Number.isInteger(offset) && offset >= 0 && offset < bufferAlign);
  const buffer = new Uint8Array(arrayBuffer, offset, bufferSize);
  const source = Buffer.from('const answer: number = 42;\nexport { answer };\n');
  const sourceStart = activeSize - 1024;
  assert.ok(source.length < activeSize - sourceStart, 'test source must fit in the active region');
  buffer.set(source, sourceStart);
  addon.parseRawSync('/virtual/port-test.ts', buffer, sourceStart, source.length, {
    lang: 'ts',
    sourceType: 'module',
  });
  const programOffset = new Uint32Array(arrayBuffer, offset, bufferSize / 4)[dataPointerPos32];
  assert.ok(programOffset > 0 && programOffset < bufferSize, 'parseRawSync must produce a program');
  const metadata = new Uint8Array(arrayBuffer, offset + bufferSize - 16, 16);
  assert.equal(metadata[12], 1, 'parseRawSync must mark the TypeScript AST');
  assert.equal(metadata[13], 0, 'parseRawSync must not set JSX without JSX syntax');
  assert.equal(metadata[14], 0, 'parseRawSync must not set the BOM flag');

  const workDir = mkdtempSync(join(tmpdir(), 'oxlint-win32-x64-port-'));
  try {
    const configPath = join(workDir, '.oxlintrc.json');
    writeFileSync(configPath, `${JSON.stringify({ rules: { 'no-debugger': 'error' } })}\n`);
    const cleanPath = join(workDir, 'clean.ts');
    writeFileSync(cleanPath, 'const value: number = 1;\nexport { value };\n');
    const badPath = join(workDir, 'bad.js');
    writeFileSync(badPath, 'debugger;\n');

    const versionResult = runLint(projectDir, run, ['--version']);
    assert.equal(versionResult.ok, true);
    assert.ok(versionResult.output.includes(`Version: ${version}`), versionResult.output);

    const cleanResult = runLint(projectDir, run, ['--config', configPath, cleanPath]);
    assert.equal(cleanResult.ok, true);
    assert.match(cleanResult.output, /Found 0 warnings and 0 errors/);

    const badResult = runLint(projectDir, run, ['--config', configPath, badPath]);
    assert.equal(badResult.ok, false);
    assert.match(badResult.output, /eslint\(no-debugger\)/);
    assert.match(badResult.output, /Found 0 warnings and 1 error/);

    return {
      result: {
        name: pkg.name,
        version: pkg.version,
        native: true,
        exports: expectedExports.length,
        rawTransfer: true,
        parseRawSync: true,
        lint: true,
      },
      assets: [],
    };
  } finally {
    rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
