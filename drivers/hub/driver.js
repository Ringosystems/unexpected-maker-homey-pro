'use strict';

const HubDriver = require('../../lib/HubDriver');

class SmartHubDriver extends HubDriver {

  createDevices({ mac, hub }) {
    return [{ name: hub.name, data: { id: mac, hub: mac } }];
  }

}

module.exports = SmartHubDriver;
