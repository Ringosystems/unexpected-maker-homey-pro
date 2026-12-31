'use strict';

const dns = require('node:dns');
const { EventEmitter } = require('node:events');
const Module = require('node:module');
const path = require('node:path');

const MockHub = require('./MockHub');
const locale = require('../../locales/en.json');

const ROOT = path.join(__dirname, '../..');

// Tests never look for real hubs on the network.
const originalLookup = dns.lookup;
dns.lookup = (hostname, options, callback) => {
  if (!hostname.endsWith('.local')) return originalLookup(hostname, options, callback);
  return process.nextTick(callback, Object.assign(new Error('Not found'), { code: 'ENOTFOUND' }));
};

/** A small stand-in for the Homey SDK, faithful to the behaviour the app relies on. */
class SimpleClass extends EventEmitter {

  log() {}

  error = (...args) => {
    this.errors = [...this.errors ?? [], args];
  };

}

class Device extends SimpleClass {

  constructor(homey, manifest, {
    data, settings = {}, store = {}, values = {},
  }) {
    super();
    const defaults = manifest.settings.flatMap((setting) => setting.children ?? setting)
      .map(({ id, value }) => [id, value]);
    this.homey = homey;
    this.driver = { manifest };
    this.options = structuredClone(manifest.capabilitiesOptions ?? {});
    this.data = data;
    this.settings = { ...Object.fromEntries(defaults), ...settings };
    this.store = { ...store };
    this.values = { ...Object.fromEntries(manifest.capabilities.map((id) => [id, null])), ...values };
    this.listeners_ = {};
    this.available = true;
    this.warning = null;
  }

  getName() {
    return 'My hub';
  }

  getData() {
    return this.data;
  }

  getSettings() {
    return { ...this.settings };
  }

  getSetting(key) {
    return this.settings[key] ?? null;
  }

  async setSettings(settings) {
    Object.assign(this.settings, settings);
  }

  getStoreValue(key) {
    return this.store[key] ?? null;
  }

  async setStoreValue(key, value) {
    this.storeWrites = (this.storeWrites ?? 0) + 1;
    this.store[key] = value;
  }

  async addCapability(id) {
    this.values[id] = null;
  }

  getCapabilityOptions(id) {
    if (!(id in this.values)) throw new Error(`Invalid capability: ${id}`);
    return this.options[id] ?? {};
  }

  async setCapabilityOptions(id, options) {
    this.options[id] = options;
  }

  hasCapability(id) {
    return id in this.values;
  }

  getCapabilityValue(id) {
    return this.values[id];
  }

  async setCapabilityValue(id, value) {
    if (!(id in this.values)) throw new Error(`Invalid capability: ${id}`);
    this.values[id] = value;
  }

  registerCapabilityListener(id, listener) {
    if (!(id in this.values)) throw new Error(`Invalid capability: ${id}`);
    this.listeners_[id] = listener;
  }

  async setAvailable() {
    this.available = true;
  }

  async setUnavailable(message) {
    this.available = false;
    this.unavailableMessage = message;
  }

  async setWarning(message) {
    this.warning = message;
  }

  async unsetWarning() {
    this.warning = null;
  }

  /** What Homey does when a user flips the switch. */
  async userSets(id, value) {
    await this.listeners_[id](value);
    if (!id.startsWith('button')) this.values[id] = value;
  }

  /** What Homey does when a user saves the settings: stored only after `onSettings` succeeds. */
  async userSaves(changes) {
    const newSettings = { ...this.settings, ...changes };
    await this.onSettings({ oldSettings: this.getSettings(), newSettings, changedKeys: Object.keys(changes) });
    this.settings = newSettings;
  }

}

class Driver extends SimpleClass {

  devices = [];

  getDevices() {
    return this.devices;
  }

}

class App extends SimpleClass {}

const originalLoad = Module._load;
Module._load = function load(request, ...args) {
  if (request === 'homey') return { App, Driver, Device };
  return originalLoad.call(this, request, ...args);
};

function createHomey({ settings = {} } = {}) {
  const cards = {};
  const timers = new Set();
  const strategy = Object.assign(new EventEmitter(), { results: {}, getDiscoveryResults: () => strategy.results });
  const card = (id) => {
    cards[id] ??= {
      id,
      triggered: [],
      registerRunListener: (listener) => {
        cards[id].run = listener;
      },
    };
    cards[id].trigger ??= async (device, tokens) => {
      cards[id].triggered.push(device);
      cards[id].tokens = tokens;
    };
    return cards[id];
  };
  const homey = {
    cards,
    timers,
    strategy,
    notifications: { sent: [], createNotification: async ({ excerpt }) => homey.notifications.sent.push(excerpt) },
    settings: {
      values: structuredClone(settings),
      get: (key) => structuredClone(homey.settings.values[key] ?? null),
      set: (key, value) => {
        homey.settings.values[key] = structuredClone(value);
      },
    },
    arp: {
      table: {},
      getMAC: async (ip) => {
        if (!homey.arp.table[ip]) throw new Error('Not found');
        return homey.arp.table[ip];
      },
    },
    discovery: { getStrategy: () => strategy },
    flow: { getActionCard: card, getConditionCard: card, getDeviceTriggerCard: card },
    setTimeout: (callback, ms) => {
      const timer = setTimeout(() => {
        timers.delete(timer);
        callback();
      }, ms);
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      timers.delete(timer);
      clearTimeout(timer);
    },
    __: (key, tags = {}) => {
      const text = key.split('.').reduce((node, part) => node?.[part], locale);
      if (typeof text !== 'string') throw new Error(`Missing translation: ${key}`);
      return text.replace(/__(\w+)__/g, (match, name) => {
        if (!(name in tags)) throw new Error(`Missing tag ${name} for ${key}`);
        return tags[name];
      });
    },
  };
  return homey;
}

const manifests = {
  hub: require('../../drivers/hub/driver.compose.json'),
  port: require('../../drivers/port/driver.compose.json'),
};

const FAST = { retryPollMs: 20, settleMs: 10, restoreRetryMs: [20, 20, 20, 20, 20, 20] };

/** A running app with helpers to add devices and to simulate a restart. */
async function startApp({ port, settings, timing = FAST } = {}) {
  const UnexpectedMakerApp = require(path.join(ROOT, 'app.js'));
  const homey = createHomey({ settings });
  const app = new UnexpectedMakerApp();
  app.homey = homey;
  homey.app = app;
  await app.onInit();
  Object.assign(app.hubs, { port, timing, discoveryWait: 30 });

  const drivers = {};
  for (const id of ['hub', 'port']) {
    const DriverClass = require(path.join(ROOT, 'drivers', id, 'driver.js'));
    drivers[id] = new DriverClass();
    drivers[id].homey = homey;
  }

  homey.drivers = { getDriver: (id) => drivers[id] };

  const devices = [];
  const add = async (driver, options) => {
    const DeviceClass = require(path.join(ROOT, 'drivers', driver, 'device.js'));
    const device = new DeviceClass(homey, manifests[driver], options);
    await device.onInit();
    drivers[driver].devices.push(device);
    devices.push(device);
    return device;
  };

  return {
    app,
    homey,
    drivers,
    add,
    addHub: (mac, address, options) => add('hub', { data: { id: mac, hub: mac }, store: { address }, ...options }),
    addPort: (mac, address, number, options) => add('port', {
      data: { id: `${mac}-${number}`, hub: mac, port: number }, store: { address }, ...options,
    }),
    flow: (id, args) => homey.cards[id].run(args),
    async pair(driver) {
      const handlers = {};
      await drivers[driver].onPair({
        setHandler: (event, handler) => {
          handlers[event] = handler;
        },
      });
      return handlers;
    },
    async stop() {
      for (const device of devices) await device.onUninit();
      await app.onUninit();
      for (const timer of homey.timers) clearTimeout(timer);
    },
  };
}

async function until(condition, message = 'condition', timeout = 4000) {
  const deadline = Date.now() + timeout;
  while (!await condition()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${message}`);
    await new Promise((resolve) => {
      setTimeout(resolve, 5);
    });
  }
}

const sleep = (ms) => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

const MAC = 'aabbccddee01';
const MAC_2 = 'aabbccddee02';

/** Starts a hub and an app; both are stopped after the test. */
async function setup(t, options = {}) {
  const hub = await new MockHub(options).start();
  const app = await startApp({ port: hub.port });
  t.after(async () => {
    await app.stop();
    await hub.stop().catch(() => {});
  });
  return { hub, app };
}

async function connected(device) {
  await until(() => device.hub.online === true, 'the hub to be online');
  await sleep(5);
  return device;
}

module.exports = {
  MAC, MAC_2, connected, setup, sleep, startApp, until,
};
