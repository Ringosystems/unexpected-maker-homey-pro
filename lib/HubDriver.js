'use strict';

const Homey = require('homey');

const { normalizeAddress } = require('./HubClient');
const { withTranslatedErrors } = require('./translateError');

/**
 * Shared pairing flow. The hub is added first, and then its ports.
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

  /**
   * @returns {Promise<{ found: import('./HubManager').FoundHub[], status: string }>} The status says
   * what to tell the user when there is nothing to add.
   */
  async findHubs() {
    throw new Error('Not implemented');
  }

  /**
   * @param {any} session
   * @param {string} nextView The view that adds the devices that were found.
   */
  async startPairing(session, nextView) {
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
    const result = (status) => (listDevices().length ? { status: 'found', view: nextView } : { status });

    session.setHandler('search', withTranslatedErrors(this.homey, async () => {
      found.clear();
      const { found: items, status } = await this.findHubs();
      for (const item of items) found.set(item.mac, item);
      return result(status);
    }));

    session.setHandler('add_address', withTranslatedErrors(this.homey, async (address) => {
      const item = await hubs.identify(normalizeAddress(address));
      found.set(item.mac, item);
      return result('all_added');
    }));

    session.setHandler('list_devices', async () => listDevices());
  }

}

module.exports = HubDriver;
