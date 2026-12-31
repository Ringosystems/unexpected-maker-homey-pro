'use strict';

const HubDriver = require('../../lib/HubDriver');

class SmartHubDriver extends HubDriver {

  async onPair(session) {
    await this.startPairing(session, 'add_hub');
  }

  async findHubs() {
    const found = await /** @type {any} */ (this.homey.app).hubs.discover();
    return { found, status: found.length ? 'all_added' : 'not_found' };
  }

  createDevices({ mac, hub }) {
    return [{ name: hub.name, data: { id: mac, hub: mac } }];
  }

}

module.exports = SmartHubDriver;
