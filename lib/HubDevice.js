'use strict';

const Homey = require('homey');

const { withTranslatedErrors } = require('./translateError');

/**
 * Shared behaviour of the hub device and the port devices.
 */
class HubDevice extends Homey.Device {

  async onInit() {
    /** @type {import('./HubManager')} */
    this.hubs = /** @type {any} */ (this.homey.app).hubs;
    this.hub = this.hubs.attach(this);

    this.onHubUpdate = () => {
      this.applyState().catch(this.error);
    };
    this.onHubOnline = () => {
      this.setAvailable().catch(this.error);
    };
    this.onHubOffline = () => {
      this.setUnavailable(this.homey.__('device.offline')).catch(this.error);
    };
    this.onHubUpdating = (progress) => {
      this.setUnavailable(this.homey.__('device.updating', { progress })).catch(this.error);
    };
    this.disconnected = false;
    this.hub.on('updating', this.onHubUpdating);
    this.hub.on('update', this.onHubUpdate);
    this.hub.on('online', this.onHubOnline);
    this.hub.on('offline', this.onHubOffline);

    // Another device of this hub may have connected before this one.
    if (this.hub.online === true) this.onHubOnline();
    if (this.hub.online === false) this.onHubOffline();
    if (this.hub.hub && this.hub.ports) this.onHubUpdate();
  }

  /** Updates the capabilities from `this.hub`. */
  async applyState() {
    throw new Error('Not implemented');
  }

  /**
   * Shows a warning when the ports have no power to give, even though they are turned on.
   */
  async applyPowerWarning() {
    if (this.disconnected) return;
    const missing = !this.hub.hub.powered;
    if (missing === this.powerWarning) return;
    this.powerWarning = missing;
    if (missing) await this.setWarning(this.homey.__('device.no_power'));
    else await this.unsetWarning();
  }

  /**
   * @param {Record<string, unknown>} values `null` means that there is no reading.
   */
  async setValues(values) {
    for (const [capability, value] of Object.entries(values)) {
      if (this.disconnected) return;
      if (this.hasCapability(capability) && this.getCapabilityValue(capability) !== value) {
        // In order, and one at a time: each one goes through Homey.

        await this.setCapabilityValue(capability, value).catch(this.error);
      }
    }
  }

  async onSettings({ newSettings, changedKeys }) {
    await withTranslatedErrors(this.homey, () => {
      return this.hubs.changeSettings(this, newSettings, changedKeys);
    })();
  }

  async onUninit() {
    this.disconnect();
  }

  async onDeleted() {
    this.disconnect();
  }

  disconnect() {
    if (!this.hub || this.disconnected) return;
    this.disconnected = true;
    this.hub.off('updating', this.onHubUpdating);
    this.hub.off('update', this.onHubUpdate);
    this.hub.off('online', this.onHubOnline);
    this.hub.off('offline', this.onHubOffline);
    this.hubs.detach(this);
  }

}

module.exports = HubDevice;
