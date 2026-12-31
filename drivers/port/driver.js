'use strict';

const HubDriver = require('../../lib/HubDriver');

class PortDriver extends HubDriver {

  async onPair(session) {
    await this.startPairing(session, 'list_devices');
  }

  /** Only offers the ports of hubs that were added to Homey. */
  async findHubs() {
    const added = this.homey.drivers.getDriver('hub').getDevices();
    if (!added.length) return { found: [], status: 'hub_first' };
    const macs = added.map((device) => device.getData().hub);
    const found = await /** @type {any} */ (this.homey.app).hubs.identifyConnected(macs);
    return { found, status: found.length ? 'ports_added' : 'hub_offline' };
  }

  createDevices({ mac, hub, ports }, multipleHubs) {
    return ports.map(({ number, name }) => {
      const portName = this.homey.__('pair.port', { number });
      const label = name ? `${name} – ${portName}` : portName;
      return {
        name: multipleHubs ? `${hub.name} – ${label}` : label,
        data: { id: `${mac}-${number}`, hub: mac, port: number },
      };
    });
  }

}

module.exports = PortDriver;
