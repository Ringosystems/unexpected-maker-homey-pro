'use strict';

const Homey = require('homey');

const { normalizeAddress } = require('./HubClient');
const { withTranslatedErrors } = require('./translateError');

/**
 * Shared pairing flow: search for hubs, and only ask for an address when nothing is found.
 */
class HubDriver extends Homey.Driver {

  /**
   * The devices a hub offers for this driver.
   * @param {import('./HubManager').FoundHub} found
   * @param {boolean} multipleHubs
   * @returns {{ name: string, data: object }[]}
   */
  createDevices(found, multipleHubs) {
    throw new Error('Not implemented');
  }

  async onPair(session) {
    const { hubs } = /** @type {any} */ (this.homey.app);
    /** @type {Map<string, import('./HubManager').FoundHub>} */
    const found = new Map();

    const listDevices = () => {
      const paired = new Set(this.getDevices().map((device) => device.getData().id));
      return [...found.values()]
        .flatMap((item) => this.createDevices(item, found.size > 1).map((device) => ({
          ...device,
          store: { address: item.address },
          settings: hubs.getSharedSettings(item.mac),
        })))
        .filter((device) => !paired.has(device.data.id));
    };
    const result = () => ({ available: listDevices().length, hubs: found.size });

    session.setHandler('search', withTranslatedErrors(this.homey, async () => {
      found.clear();
      for (const item of await hubs.discover()) found.set(item.mac, item);
      return result();
    }));

    session.setHandler('add_address', withTranslatedErrors(this.homey, async (address) => {
      const item = await hubs.identify(normalizeAddress(address));
      found.set(item.mac, item);
      return result();
    }));

    session.setHandler('list_devices', async () => listDevices());
  }

}

module.exports = HubDriver;
