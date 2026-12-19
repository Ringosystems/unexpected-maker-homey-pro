'use strict';

const HubDevice = require('../../lib/HubDevice');
const { withTranslatedErrors } = require('../../lib/translateError');

class PortDevice extends HubDevice {

  async onInit() {
    this.port = this.getData().port;
    this.registerCapabilityListener('onoff', withTranslatedErrors(this.homey, async (value) => {
      await this.hub.setPort(this.port, value);
    }));
    this.registerCapabilityListener('button.identify', withTranslatedErrors(this.homey, async () => {
      await this.hub.identifyPort(this.port);
    }));
    await super.onInit();
  }

  async applyState() {
    const port = this.hub.ports[this.port - 1];
    const wasOccupied = this.getCapabilityValue('port_occupied');

    await this.setValues({
      onoff: port.on,
      port_occupied: port.occupied,
      alarm_problem: port.fault,
      measure_power: port.power,
      measure_current: port.current,
      measure_voltage: port.voltage,
      port_next_schedule: this.formatSchedule(port.next),
    });
    await this.applyPowerWarning();

    // There is no change to report when this is the very first reading.
    if (this.disconnected) return;
    if (typeof wasOccupied === 'boolean' && wasOccupied !== port.occupied) {
      const card = port.occupied ? 'port_plugged_in' : 'port_unplugged';
      await this.homey.flow.getDeviceTriggerCard(card).trigger(this);
    }
  }

  /**
   * @param {{ at: string, on: boolean } | null} next
   */
  formatSchedule(next) {
    if (!next) return this.homey.__('device.schedule_none');
    return this.homey.__(next.on ? 'device.schedule_on' : 'device.schedule_off', { time: next.at });
  }

}

module.exports = PortDevice;
