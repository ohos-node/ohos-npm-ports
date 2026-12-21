// @test-platforms: darwin,win32,openharmony
// @test-platform-reason: Upstream publishes no Linux arm64 native package. The test matrix filters by OS rather than architecture, so Linux is excluded explicitly.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const upstream = '@recappi/sdk';
const portPackage = '@ohos-npm-ports/recappi-sdk';
const nativeBinary = 'recording.openharmony-arm64.node';

function readAscii(view, offset, length) {
  let result = '';
  for (let index = 0; index < length; index += 1) {
    result += String.fromCharCode(view.getUint8(offset + index));
  }
  return result;
}

export default async function test({ projectDir, requirePackage, resolvePackage, importPackage, mode, version, revision }) {
  const manifestPath = join(dirname(resolvePackage(upstream)), 'package.json');
  const pkg = JSON.parse(readFileSync(manifestPath, 'utf8'));
  assert.equal(pkg.name, mode === 'overrides' ? portPackage : upstream);
  assert.equal(pkg.version, mode === 'overrides' ? `${version}-${revision}` : version);

  if (mode === 'overrides') {
    const binaryPath = join(dirname(manifestPath), nativeBinary);
    assert.ok(Array.isArray(pkg.files) && pkg.files.includes(nativeBinary), 'published manifest must include the OpenHarmony binding');
    assert.ok(existsSync(binaryPath), 'installed port package is missing its OpenHarmony binding');
    const header = readFileSync(binaryPath).subarray(0, 20);
    assert.deepEqual([...header.subarray(0, 4)], [0x7f, 0x45, 0x4c, 0x46], 'OpenHarmony binding is not an ELF file');
    assert.equal(header[4], 2, 'OpenHarmony binding must be a 64-bit ELF');
    assert.equal(header.readUInt16LE(18), 183, 'OpenHarmony binding must target AArch64');
  }

  const api = requirePackage(upstream);
  for (const name of [
    'decodeAudio',
    'decodeAudioSync',
    'getPlatformCapabilities',
    'ApplicationInfo',
    'ApplicationListChangedSubscriber',
    'ApplicationStateChangedSubscriber',
    'AudioCaptureSession',
    'ShareableContent',
  ]) {
    assert.equal(typeof api[name], 'function', `missing public export ${name}`);
  }
  for (const name of [
    'applications',
    'applicationWithProcessId',
    'onApplicationListChanged',
    'onAppStateChanged',
    'isUsingMicrophone',
    'tapAudio',
    'tapGlobalAudio',
  ]) {
    assert.equal(typeof api.ShareableContent[name], 'function', `missing ShareableContent.${name}`);
  }

  const capabilities = api.getPlatformCapabilities();
  assert.equal(capabilities.platform, process.platform);
  assert.equal(capabilities.arch, process.arch);
  assert.equal(capabilities.decodeAudio, true);
  assert.equal(capabilities.decodeAudioSync, true);
  for (const key of [
    'applicationListing',
    'applicationLookup',
    'applicationListEvents',
    'applicationStateEvents',
    'microphoneState',
    'tapAudio',
    'tapGlobalAudio',
  ]) {
    assert.equal(typeof capabilities[key], 'boolean', `capabilities.${key} must be boolean`);
  }

  if (process.platform === 'openharmony' && mode === 'overrides') {
    assert.equal(capabilities.platform, 'openharmony');
    assert.equal(capabilities.arch, 'arm64');
    const projectRequire = createRequire(join(projectDir, 'package.json'));
    const loaded = Object.keys(projectRequire.cache).filter((file) => file.endsWith('.node'));
    assert.ok(
      loaded.some((file) => file.endsWith(`/${nativeBinary}`)),
      `OpenHarmony loader did not select the packaged binding: ${loaded.join(', ')}`,
    );

    if (capabilities.applicationListing) {
      const applications = api.ShareableContent.applications();
      assert.ok(Array.isArray(applications), 'applications() must return an array');
      assert.ok(
        applications.some((application) => application.processId === process.pid),
        'applications() must include the current process',
      );
      const current = api.ShareableContent.applicationWithProcessId(process.pid);
      assert.ok(current, 'applicationWithProcessId() must find the current process');
      assert.equal(current.processId, process.pid);
      assert.equal(typeof current.name, 'string');
      assert.ok(current.name.length > 0);
      assert.ok(current.objectId > 0);
    }

    const info = new api.ApplicationInfo(process.pid, 'recappi-port-test', process.pid);
    assert.equal(info.processId, process.pid);
    assert.equal(info.name, 'recappi-port-test');
    assert.equal(info.objectId, process.pid);
    assert.equal(typeof info.processGroupId, 'number');
    assert.equal(typeof info.bundleIdentifier, 'string');
    assert.equal(info.icon.length, 0);

    if (!capabilities.tapGlobalAudio) {
      assert.throws(
        () => api.ShareableContent.tapGlobalAudio([], () => {}),
        /requires PulseAudio-compatible tooling on OpenHarmony/,
      );
    }
    if (!capabilities.tapAudio) {
      assert.throws(
        () => api.ShareableContent.tapAudio(process.pid, () => {}),
        /requires PulseAudio-compatible tooling on OpenHarmony/,
      );
    }
  }

  const { createWavBuffer } = await importPackage(`${upstream}/encode-wav`);
  assert.equal(typeof createWavBuffer, 'function');

  const wavSamples = new Float32Array([0, 1, -1, 0.5, -0.5, 1.5, -1.5, 0.25]);
  const wav = createWavBuffer(wavSamples, { sampleRate: 48000, numChannels: 2 });
  assert.ok(wav instanceof ArrayBuffer);
  const wavView = new DataView(wav);
  const expectedDataSize = wavSamples.length * 2;
  assert.equal(wav.byteLength, 44 + expectedDataSize);
  assert.equal(readAscii(wavView, 0, 4), 'RIFF');
  assert.equal(wavView.getUint32(4, true), 36 + expectedDataSize);
  assert.equal(readAscii(wavView, 8, 4), 'WAVE');
  assert.equal(readAscii(wavView, 12, 4), 'fmt ');
  assert.equal(wavView.getUint32(16, true), 16);
  assert.equal(wavView.getUint16(20, true), 1);
  assert.equal(wavView.getUint16(22, true), 2);
  assert.equal(wavView.getUint32(24, true), 48000);
  assert.equal(wavView.getUint32(28, true), 48000 * 4);
  assert.equal(wavView.getUint16(32, true), 4);
  assert.equal(wavView.getUint16(34, true), 16);
  assert.equal(readAscii(wavView, 36, 4), 'data');
  assert.equal(wavView.getUint32(40, true), expectedDataSize);
  const encodedSamples = Array.from(
    { length: wavSamples.length },
    (_, index) => wavView.getInt16(44 + index * 2, true),
  );
  assert.deepEqual(encodedSamples, [0, 32767, -32768, 16383, -16384, 32767, -32768, 8191]);

  const sampleRate = 48000;
  const monoInput = new Float32Array(480);
  for (let index = 0; index < monoInput.length; index += 1) {
    monoInput[index] = Math.sin((2 * Math.PI * 440 * index) / sampleRate) * 0.25;
  }
  const monoWav = new Uint8Array(
    createWavBuffer(monoInput, { sampleRate, numChannels: 1 }),
  );

  const decoded = api.decodeAudioSync(monoWav, undefined, 'fixture.wav');
  assert.ok(decoded instanceof Float32Array);
  assert.equal(decoded.length, monoInput.length);
  for (let index = 0; index < decoded.length; index += 1) {
    assert.ok(decoded[index] > -1 && decoded[index] < 1, `sample ${index} is out of range`);
    assert.ok(Math.abs(decoded[index] - monoInput[index]) < 0.001, `sample ${index} differs from input`);
  }

  const stereoInput = new Float32Array([0.25, 0.25, 0.5, 0, 0, 0]);
  const stereoWav = new Uint8Array(
    createWavBuffer(stereoInput, { sampleRate, numChannels: 2 }),
  );
  const stereoDecoded = api.decodeAudioSync(stereoWav, undefined, 'stereo.wav');
  assert.equal(stereoDecoded.length, 3);
  for (const [index, expected] of [0.25, 0.25, 0].entries()) {
    assert.ok(Math.abs(stereoDecoded[index] - expected) < 0.001, `stereo mix mismatch at ${index}`);
  }

  const resampled = api.decodeAudioSync(monoWav, 24000, 'fixture.wav');
  assert.ok(Math.abs(resampled.length - 240) <= 2, `unexpected resampled length ${resampled.length}`);
  for (const sample of resampled) {
    assert.ok(Number.isFinite(sample), 'resampled sample must be finite');
  }
  assert.ok(Math.max(...resampled.map((sample) => Math.abs(sample))) > 0.1, 'resampled signal is silent');

  const asyncDecoded = await api.decodeAudio(monoWav, undefined, 'fixture.wav');
  assert.ok(asyncDecoded instanceof Float32Array);
  assert.equal(asyncDecoded.length, decoded.length);
  for (let index = 0; index < asyncDecoded.length; index += 1) {
    assert.ok(Math.abs(asyncDecoded[index] - decoded[index]) < 1e-6, `async sample ${index} differs from sync decode`);
  }
  const asyncResampled = await api.decodeAudio(monoWav, 24000, 'fixture.wav');
  assert.ok(Math.abs(asyncResampled.length - 240) <= 2, `unexpected async resampled length ${asyncResampled.length}`);

  const invalid = new Uint8Array([1, 2, 3, 4]);
  assert.throws(
    () => api.decodeAudioSync(invalid, undefined, 'broken.wav'),
    /Decode audio into Float32Array failed/,
  );
  await assert.rejects(
    api.decodeAudio(invalid, undefined, 'broken.wav'),
    /Decode audio into Float32Array failed/,
  );
  assert.throws(
    () => api.decodeAudioSync(monoWav.subarray(0, 30), undefined, 'truncated.wav'),
    /Decode audio into Float32Array failed/,
  );

  return {
    result: {
      apiSurface: true,
      wavHeader: true,
      pcmClamping: true,
      decodedMonoFrames: decoded.length,
      decodedStereoFrames: stereoDecoded.length,
      resampledFrames: resampled.length,
      asyncDecodeFrames: asyncDecoded.length,
      asyncResampleFrames: asyncResampled.length,
      invalidInputRejected: true,
      platformCapabilitiesVerified: true,
    },
    assets: [],
  };
}
