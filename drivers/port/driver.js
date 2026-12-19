'use strict';

const HubDriver = require('../../lib/HubDriver');

class PortDriver extends HubDriver {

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
