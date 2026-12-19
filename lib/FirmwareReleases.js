'use strict';

const { createHash } = require('node:crypto');

const HubError = require('./HubError');
const { extractApp } = require('./firmwareImage');

// The official repository, UnexpectedMaker/um_smart_usb_hub_6, by its permanent number. Nobody
// else can get this number, while a name becomes free when its owner renames or leaves.
const REPOSITORY = 'https://api.github.com/repositories/1404912866';
const TIMEOUT_MS = 10000;
const DOWNLOAD_TIMEOUT_MS = 60000;
const MAX_SIZE = 4 * 1024 * 1024;

// Releases that existed when this app was made. These may never change.
/** @type {Record<string, string>} */
const KNOWN_HASHES = {
  '1.1.0': '03b406b876c532fb1ea7ce827449b967408792956aff58da4ad640d4fd55f27c',
  '2.0.0': '13394af4cc9a7eec89bf50c2cbc92069332657c11c7421c02a36603f6d917bc8',
  '2.1.0': '365e25d1ca9f78383dfcfd8798a53d8eba08365f6edc7b50d3b4cc9ed0b07faf',
  '2.2.0': '9fd8fbeaaa73ba792dc3b6240c314251136deecc534f329d60a7476c44b6c76e',
  '2.3.0': '780875cddf4be0bf46130784fd7db1fc8e7a368b7c6ff155f3408749b42d5f56',
};

/**
 * @typedef {object} Release
 * @property {string} version
 * @property {number} id
 * @property {number} size
 * @property {string | null} sha256 The published hash. Null when there is none.
 */

/**
 * @param {string} version
 * @returns {number[] | null}
 */
function parseVersion(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version);
  return match ? match.slice(1).map(Number) : null;
}

/**
 * @param {string} version
 * @param {string} other
 */
function isNewer(version, other) {
  const [a, b] = [parseVersion(version), parseVersion(other)];
  if (!a || !b) throw new HubError('firmware_unknown');
  const index = a.findIndex((part, i) => part !== b[i]);
  return index >= 0 && a[index] > b[index];
}

/**
 * The firmware that Unexpected Maker publishes on GitHub.
 */
class FirmwareReleases {

  /**
   * @param {object} [options]
   * @param {(url: string, init: object) => Promise<any>} [options.fetch]
   * @param {Record<string, string>} [options.knownHashes]
   */
  constructor({ fetch = globalThis.fetch, knownHashes = KNOWN_HASHES } = {}) {
    this.fetch = fetch;
    this.knownHashes = knownHashes;
  }

  /**
   * @param {string} path
   * @param {string} accept
   * @param {number} timeout
   */
  async #get(path, accept, timeout) {
    const { fetch } = this;
    const response = await fetch(`${REPOSITORY}${path}`, {
      headers: { Accept: accept, 'User-Agent': 'Homey' },
      signal: AbortSignal.timeout(timeout),
    });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return response;
  }

  /**
   * @returns {Promise<Release>} The newest release that has a firmware file.
   */
  async getLatest() {
    let list;
    try {
      list = await (await this.#get('/releases?per_page=30', 'application/vnd.github+json', TIMEOUT_MS)).json();
    } catch (err) {
      throw new HubError('firmware_check_failed', {}, err);
    }
    if (!Array.isArray(list)) throw new HubError('firmware_check_failed');

    /** @type {Release | null} */
    let latest = null;
    for (const release of list) {
      const version = /^firmware-v(\d+\.\d+\.\d+)$/.exec(String(release.tag_name))?.[1];
      const asset = Array.isArray(release.assets)
        && release.assets.find(({ name }) => name === `smart-usb-hub-${version}.bin`);
      const isFinal = !release.draft && !release.prerelease;
      if (version && asset && isFinal && (!latest || isNewer(version, latest.version))) {
        latest = {
          version,
          id: Number(asset.id),
          size: Number(asset.size),
          sha256: /^sha256:([0-9a-f]{64})$/.exec(String(asset.digest))?.[1] ?? null,
        };
      }
    }
    if (!latest) throw new HubError('firmware_check_failed');
    return latest;
  }

  /**
   * Downloads a release. Only returns it when it is exactly the file that was published.
   * @param {Release} release
   * @returns {Promise<Buffer>} What the hub accepts over Wi-Fi.
   */
  async download({
    version, id, size, sha256,
  }) {
    const known = this.knownHashes[version] ?? sha256;
    if (!sha256 || sha256 !== known || !(size > 0 && size <= MAX_SIZE)) throw new HubError('firmware_not_verified');

    let file;
    try {
      const response = await this.#get(`/releases/assets/${id}`, 'application/octet-stream', DOWNLOAD_TIMEOUT_MS);
      file = Buffer.from(await response.arrayBuffer());
    } catch (err) {
      throw new HubError('firmware_download_failed', {}, err);
    }
    const hash = createHash('sha256').update(file).digest('hex');
    if (file.length !== size || hash !== sha256) throw new HubError('firmware_not_verified');
    return extractApp(file, version);
  }

}

module.exports = { FirmwareReleases, isNewer };
