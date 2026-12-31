'use strict';

const FirmwareUpdater = require('../../lib/FirmwareUpdater');
const HubDevice = require('../../lib/HubDevice');
const { withTranslatedErrors } = require('../../lib/translateError');

const FIRMWARE_CAPABILITIES = [
  'hub_firmware', 'hub_update_available', 'button.check_firmware', 'button.install_firmware',
];

class SmartHubDevice extends HubDevice {

  async onInit() {
    await this.addFirmwareCapabilities();
    this.updater = new FirmwareUpdater(this, /** @type {any} */ (this.homey.app).firmware);
    await super.onInit();
    this.registerCapabilityListener('button.check_firmware', withTranslatedErrors(this.homey, async () => {
      await this.updater.check({ manual: true });
    }));
    this.registerCapabilityListener('button.install_firmware', withTranslatedErrors(this.homey, async () => {
      await this.updater.install();
    }));
    if (this.getSetting('firmware_check') !== false) this.updater.start();

    this.onConnected = () => {
      this.setValues({ alarm_connectivity: false }).catch(this.error);
    };
    this.onDisconnected = () => {
      this.setValues({ alarm_connectivity: true }).catch(this.error);
    };
    this.hub.on('online', this.onConnected);
    this.hub.on('offline', this.onDisconnected);
    if (this.hub.online === true) this.onConnected();
    if (this.hub.online === false) this.onDisconnected();
  }

  /** Hubs that were added before version 1.2.0 do not have all of these yet. */
  async addFirmwareCapabilities() {
    const options = this.driver.manifest.capabilitiesOptions;
    for (const id of FIRMWARE_CAPABILITIES.filter((capability) => !this.hasCapability(capability))) {
      await this.addCapability(id);
      if (options[id]) await this.setCapabilityOptions(id, options[id]);
    }
    // In version 1.1.0 this button was a maintenance action, hidden in the device settings.
    const button = 'button.install_firmware';
    if (this.getCapabilityOptions(button).maintenanceAction) await this.setCapabilityOptions(button, options[button]);
  }

  async onSettings(event) {
    await super.onSettings(event);
    if (!event.changedKeys.includes('firmware_check')) return;
    if (event.newSettings.firmware_check) this.updater.start();
    else this.updater.stop();
  }

  async applyState() {
    const { hub, ports, address } = this.hub;
    await this.setValues({
      hub_total_power: hub.power,
      measure_current: hub.current,
      measure_temperature: hub.temperature,
      measure_humidity: hub.humidity,
      measure_signal_strength: hub.signal,
      hub_ports_on: ports.filter((port) => port.on).length,
      hub_uptime: hub.uptime,
      ...this.updater.getStatus(),
    });
    await this.applyPowerWarning();
    await this.updateInformation({
      info_address: address,
      info_mac: this.getData().hub.toUpperCase().match(/../g).join(':'),
      info_firmware: hub.firmware,
    });
  }

  /**
   * @param {Record<string, string>} information
   */
  async updateInformation(information) {
    if (this.disconnected) return;
    const changed = Object.entries(information).filter(([key, value]) => this.getSetting(key) !== value);
    if (changed.length) await this.setSettings(Object.fromEntries(changed));
  }

  disconnect() {
    this.updater?.stop();
    this.hub?.off('online', this.onConnected);
    this.hub?.off('offline', this.onDisconnected);
    super.disconnect();
  }

}

module.exports = SmartHubDevice;
