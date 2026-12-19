'use strict';

const HubDevice = require('../../lib/HubDevice');

class SmartHubDevice extends HubDevice {

  async onInit() {
    await super.onInit();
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
    this.hub?.off('online', this.onConnected);
    this.hub?.off('offline', this.onDisconnected);
    super.disconnect();
  }

}

module.exports = SmartHubDevice;
