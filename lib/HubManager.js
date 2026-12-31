'use strict';

const dns = require('node:dns/promises');
const net = require('node:net');

const { HubClient, normalizeAddress } = require('./HubClient');
const HubConnection = require('./HubConnection');
const HubError = require('./HubError');
const { normalizeMac } = require('./parse');

const DISCOVERY_STRATEGY = 'smart_usb_hub';
const DEFAULT_HOSTNAME = 'usb-hub.local';
const DISCOVERY_WAIT_MS = 6000;
const PENDING_KEY = 'pending_restores';
const PENDING_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * @typedef {object} FoundHub
 * @property {string} mac
 * @property {string} address
 * @property {import('./parse').HubState} hub
 * @property {import('./parse').PortState[]} ports
 */

/**
 * Finds hubs and owns one shared connection per hub.
 *
 * Hubs are identified by MAC address, never by name or IP address, because both can change.
 */
class HubManager {

  /** @type {Map<string, { connection: HubConnection, devices: Set<any> }>} */
  #hubs = new Map();

  /**
   * @param {object} options
   * @param {any} options.homey
   * @param {(...args: any[]) => void} options.log
   * @param {(...args: any[]) => void} options.error
   * @param {number} [options.port]
   * @param {number} [options.updatePort]
   * @param {object} [options.timing]
   * @param {number} [options.discoveryWait]
   */
  constructor({
    homey, log, error, port = 80, updatePort = 3232, timing = {}, discoveryWait = DISCOVERY_WAIT_MS,
  }) {
    this.homey = homey;
    this.log = log;
    this.error = error;
    this.port = port;
    this.updatePort = updatePort;
    this.timing = timing;
    this.discoveryWait = discoveryWait;
    this.strategy = homey.discovery.getStrategy(DISCOVERY_STRATEGY);
    // Reconnect right away when an offline hub shows up on the network again.
    this.strategy.on('result', () => {
      for (const { connection } of this.#hubs.values()) {
        if (connection.online === false) connection.schedulePoll();
      }
    });
  }

  // Finding hubs

  #discoveredAddresses() {
    return Object.values(this.strategy.getDiscoveryResults())
      .map((result) => result.address)
      .filter((address) => net.isIPv4(address));
  }

  /**
   * Checks that there is a supported hub at an address, and which one.
   * @param {string} address
   * @returns {Promise<FoundHub>}
   */
  async identify(address) {
    const client = new HubClient(address, { port: this.port });
    const hub = await client.getHub();
    const ports = await client.getPorts();
    const mac = hub.mac || await this.#lookupMac(client.address);
    if (!mac) throw new HubError('firmware_too_old');
    return {
      mac, address: client.address, hub, ports,
    };
  }

  /**
   * Before firmware 2.3.0 the hub doesn't tell its MAC address, but the network does.
   * @param {string} address
   */
  async #lookupMac(address) {
    try {
      const ip = net.isIPv4(address) ? address : (await dns.lookup(address, { family: 4 })).address;
      return normalizeMac(await this.homey.arp.getMAC(ip));
    } catch {
      return null;
    }
  }

  /**
   * @param {string[]} addresses
   * @returns {Promise<FoundHub[]>}
   */
  async #identifyAll(addresses) {
    const results = await Promise.allSettled([...new Set(addresses)].map((address) => this.identify(address)));
    const found = new Map();
    for (const result of results) {
      if (result.status === 'fulfilled' && !found.has(result.value.mac)) found.set(result.value.mac, result.value);
    }
    return [...found.values()];
  }

  /**
   * Finds all hubs, including those already added to Homey.
   * @returns {Promise<FoundHub[]>}
   */
  async discover() {
    const known = [...this.#hubs.values()].map(({ connection }) => connection.address);
    const deadline = Date.now() + this.discoveryWait;
    // Right after installing the app, Homey needs a moment to collect the first results.
    while (!this.#discoveredAddresses().length && !known.length && Date.now() < deadline) {
      await new Promise((resolve) => {
        this.homey.setTimeout(resolve, Math.min(500, this.discoveryWait));
      });
    }
    const found = await this.#identifyAll([...known, ...this.#discoveredAddresses()]);
    return found.length ? found : this.#identifyAll([DEFAULT_HOSTNAME]);
  }

  /**
   * The hubs that are in use and answer right now.
   * @param {string[]} macs
   * @returns {Promise<FoundHub[]>}
   */
  async identifyConnected(macs) {
    const addresses = macs.flatMap((mac) => this.#hubs.get(mac)?.connection.address ?? []);
    return (await this.#identifyAll(addresses)).filter(({ mac }) => macs.includes(mac));
  }

  /**
   * Looks for a hub that stopped answering, for example because its IP address changed.
   * @param {HubConnection} connection
   */
  async #locate(connection) {
    if (connection.fixedAddress) return null;
    const hostname = connection.hub?.hostname;
    const addresses = this.#discoveredAddresses();
    if (hostname) addresses.push(`${hostname}.local`);
    const found = await this.#identifyAll(addresses.filter((address) => address !== connection.address));
    return found.find(({ mac }) => mac === connection.mac)?.address ?? null;
  }

  // Connections

  /**
   * Connects a device to its hub. Devices of the same hub share one connection.
   * @param {any} device
   * @returns {HubConnection}
   */
  attach(device) {
    const { hub: mac } = device.getData();
    let entry = this.#hubs.get(mac);
    if (!entry) {
      entry = { connection: this.#connect(mac, device), devices: new Set() };
      this.#hubs.set(mac, entry);
    }
    entry.devices.add(device);
    return entry.connection;
  }

  /**
   * @param {any} device
   */
  detach(device) {
    const { hub: mac } = device.getData();
    const entry = this.#hubs.get(mac);
    if (!entry || !entry.devices.delete(device) || entry.devices.size) return;

    const closeWhenIdle = () => {
      if (entry.devices.size || Object.keys(entry.connection.pending).length) return;
      entry.connection.destroy();
      if (this.#hubs.get(mac) === entry) this.#hubs.delete(mac);
    };
    // A port that is being power-cycled still has to be turned back on.
    entry.connection.on('pending', closeWhenIdle);
    closeWhenIdle();
  }

  /**
   * @param {string} mac
   * @param {any} device
   */
  #connect(mac, device) {
    const settings = this.readSettings(device.getSettings());
    const connection = new HubConnection({
      homey: this.homey,
      mac,
      address: device.getStoreValue('address') || DEFAULT_HOSTNAME,
      fixedAddress: settings.fixedAddress,
      interval: settings.interval,
      locate: (item) => this.#locate(item),
      pending: this.#loadPending(mac),
      port: this.port,
      updatePort: this.updatePort,
      timing: this.timing,
    });

    connection.on('online', () => this.log(`Hub ${mac} is online at ${connection.address}`));
    connection.on('offline', () => this.log(`Hub ${mac} is offline, last seen at ${connection.address}`));
    connection.on('address', (address) => {
      for (const item of this.#devices(mac)) item.setStoreValue('address', address).catch(this.error);
    });
    connection.on('pending', () => this.#savePending(mac, connection.pending));
    connection.on('restore_failed', (number) => {
      this.homey.notifications.createNotification({
        excerpt: this.homey.__('notifications.restore_failed', { port: number }),
      }).catch(this.error);
    });
    connection.schedulePoll();
    return connection;
  }

  #devices(mac) {
    return [...this.#hubs.get(mac)?.devices ?? []];
  }

  // Settings

  /**
   * Never throws: a device must always be able to start, whatever its settings contain.
   * @param {Record<string, any>} settings
   */
  readSettings(settings) {
    let fixedAddress = null;
    try {
      fixedAddress = settings.address ? normalizeAddress(settings.address) : null;
    } catch {
      this.error('Ignoring an invalid fixed address');
    }
    const interval = Math.min(Math.max(Number(settings.poll_seconds) || 10, 5), 300);
    return { fixedAddress, interval };
  }

  /**
   * Applies new settings to the hub and to all of its other devices.
   * @param {any} device
   * @param {Record<string, any>} newSettings
   * @param {string[]} changedKeys
   */
  async changeSettings(device, newSettings, changedKeys) {
    const { hub: mac } = device.getData();
    const entry = this.#hubs.get(mac);
    if (!entry) return;

    if (changedKeys.includes('address') && String(newSettings.address ?? '').trim()) {
      const found = await this.identify(normalizeAddress(newSettings.address));
      if (found.mac !== mac) throw new HubError('different_hub');
    }

    entry.connection.configure(this.readSettings(newSettings));
    const { address, poll_seconds } = newSettings;
    for (const item of entry.devices) {
      if (item !== device) item.setSettings({ address, poll_seconds }).catch(this.error);
    }
  }

  /**
   * The connection settings of a hub that is already in use, for adding more of its devices.
   * @param {string} mac
   */
  getSharedSettings(mac) {
    const [device] = this.#devices(mac);
    if (!device) return {};
    const { address, poll_seconds } = device.getSettings();
    return { address, poll_seconds };
  }

  // Unfinished power-cycles, saved so they survive an app or Homey restart

  #loadPending(mac) {
    const pending = this.homey.settings.get(PENDING_KEY)?.[mac] ?? {};
    return Object.fromEntries(Object.entries(pending)
      .filter(([, dueAt]) => Date.now() - Number(dueAt) < PENDING_MAX_AGE_MS));
  }

  #savePending(mac, pending) {
    const { [mac]: previous, ...others } = this.homey.settings.get(PENDING_KEY) ?? {};
    const all = Object.keys(pending).length ? { ...others, [mac]: pending } : others;
    this.homey.settings.set(PENDING_KEY, all);
  }

  destroy() {
    for (const { connection } of this.#hubs.values()) connection.destroy();
    this.#hubs.clear();
  }

}

module.exports = HubManager;
