'use strict';

const { isNewer } = require('./FirmwareReleases');
const HubError = require('./HubError');
const { translateError } = require('./translateError');

const MINUTE = 60 * 1000;
const CHECK_INTERVAL_MS = 24 * 60 * MINUTE;
const RETRY_MS = 60 * MINUTE;

/**
 * Checks for, and installs, new firmware for one hub device.
 *
 * Installing only happens from a button, and only for the version the user was told about.
 */
class FirmwareUpdater {

  #timer = null;

  /**
   * @param {any} device
   * @param {import('./FirmwareReleases').FirmwareReleases} releases
   */
  constructor(device, releases) {
    this.device = device;
    this.homey = device.homey;
    this.releases = releases;
    /** @type {Promise<void> | null} */
    this.installing = null;
  }

  // Checking

  start() {
    const checkedAt = Number(this.device.getStoreValue('firmware_checked_at')) || 0;
    // Wait at least a minute, so the app has read the hub first.
    this.#schedule(Math.min(Math.max(checkedAt + CHECK_INTERVAL_MS - Date.now(), MINUTE), CHECK_INTERVAL_MS));
  }

  stop() {
    this.homey.clearTimeout(this.#timer);
    this.#timer = null;
  }

  /**
   * @param {number} delay
   */
  #schedule(delay) {
    this.stop();
    const timer = this.homey.setTimeout(async () => {
      let next = CHECK_INTERVAL_MS;
      try {
        await this.check();
      } catch (err) {
        this.device.log('Could not check for new firmware:', err.code ?? err.message);
        next = RETRY_MS;
      }
      if (this.#timer === timer) this.#schedule(next);
    }, delay);
    this.#timer = timer;
  }

  #installedVersion() {
    if (!this.device.hub.hub) throw new HubError('unreachable');
    return this.device.hub.hub.firmware;
  }

  /**
   * @param {{ manual?: boolean }} [options] A manual check always reports a result.
   */
  async check({ manual = false } = {}) {
    const installed = this.#installedVersion();
    const { version } = await this.releases.getLatest();
    const available = isNewer(version, installed);

    await this.device.setSettings({ info_firmware_latest: version });
    await this.device.setStoreValue('firmware_checked_at', Date.now());
    await this.device.setStoreValue('firmware_offered', available ? version : null);

    const isNews = available && this.device.getStoreValue('firmware_announced') !== version;
    if (available && (manual || isNews)) this.#notify('firmware_available', { version });
    if (!available && manual) this.#notify('firmware_up_to_date', { version: installed });
    if (isNews) {
      await this.device.setStoreValue('firmware_announced', version);
      await this.homey.flow.getDeviceTriggerCard('hub_firmware_available').trigger(this.device, { version });
    }
  }

  // Installing

  /**
   * Starts the installation, which continues in the background and reports its result.
   */
  async install() {
    if (this.installing !== null) throw new HubError('update_running');
    const offered = this.device.getStoreValue('firmware_offered');
    if (!offered) throw new HubError('firmware_check_first');

    const release = await this.releases.getLatest();
    if (release.version !== offered || !isNewer(release.version, this.#installedVersion())) {
      await this.device.setStoreValue('firmware_offered', null);
      throw new HubError('firmware_check_first');
    }
    if (this.installing !== null) throw new HubError('update_running');
    this.installing = this.#install(release).finally(() => {
      this.installing = null;
    });
  }

  /**
   * @param {import('./FirmwareReleases').Release} release
   */
  async #install(release) {
    const { version } = release;
    try {
      const image = await this.releases.download(release);
      this.device.log(`Installing firmware ${version}`);
      await this.device.hub.updateFirmware(image, version);
      this.device.log(`Installed firmware ${version}`);
      this.#notify('firmware_installed', { version });
      await this.device.setStoreValue('firmware_offered', null);
    } catch (err) {
      this.device.error(`Could not install firmware ${version}:`, err);
      this.#notify('firmware_failed', { version, reason: translateError(this.homey, err).message });
    }
  }

  /**
   * @param {string} key
   * @param {Record<string, string>} tags
   */
  #notify(key, tags) {
    const excerpt = this.homey.__(`notifications.${key}`, { name: this.device.getName(), ...tags });
    this.homey.notifications.createNotification({ excerpt }).catch(this.device.error);
  }

}

module.exports = FirmwareUpdater;
