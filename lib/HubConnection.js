'use strict';

const { EventEmitter } = require('node:events');
const { setTimeout: sleep } = require('node:timers/promises');
const { isDeepStrictEqual } = require('node:util');

const { HubClient } = require('./HubClient');
const HubError = require('./HubError');
const { uploadFirmware } = require('./firmwareUpload');
const { PORT_COUNT } = require('./parse');

const DEFAULT_TIMING = {
  retryPollMs: 5000, // Poll faster after a failure, to recover or confirm quickly.
  settleMs: 1000, // Re-read the measurements shortly after switching.
  restoreRetryMs: [1000, 2000, 5000, 10000, 30000, 60000],
  restartPollMs: 2000,
  restartMs: 180000, // How long the hub may take to come back with its new firmware.
  oldFirmwareMs: 45000, // How long it may still answer with the old one.
  upload: {}, // Overrides for the time limits in firmwareUpload.js.
};
const FAILURES_BEFORE_OFFLINE = 3;
const RESTORE_ATTEMPTS_BEFORE_ERROR = 2;
const RESTORE_ATTEMPTS_BEFORE_NOTICE = 5;
const MIN_CYCLE_SECONDS = 1;
const MAX_CYCLE_SECONDS = 120;
const FAILURES_BEFORE_LOCATE = 5;

function createDeferred() {
  const deferred = {};
  deferred.promise = new Promise((resolve, reject) => {
    deferred.resolve = resolve;
    deferred.reject = reject;
  });
  deferred.promise.catch(() => {}); // Not every caller waits for it.
  return deferred;
}

/**
 * @param {unknown} value
 * @returns {value is Record<string, any>}
 */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * The single connection to one hub, shared by its hub device and all of its port devices.
 *
 * All requests run one after another. That keeps the load on the hub low, and it means a poll
 * can never overwrite the result of a switch action with older data.
 *
 * Events: `update` (new state), `online`, `offline`, `address` (found at a new address),
 * `pending` (the power-cycles in progress changed), `restore_failed` (a port stays off for now),
 * `updating` (progress of a firmware update; followed by `online` or `offline`).
 */
class HubConnection extends EventEmitter {

  #queue = Promise.resolve();
  #pollTimer = null;
  #pollDueAt = Infinity;
  #polling = null;
  #failures = 0;
  #destroyed = false;
  #abort = new AbortController();
  /** @type {Map<number, { dueAt: number, timer: any, attempts: number, run: number, done: any }>} */
  #cycles = new Map();

  /**
   * @param {object} options
   * @param {any} options.homey
   * @param {string} options.mac
   * @param {string} options.address The last known address.
   * @param {string | null} [options.fixedAddress] Set by the user; disables searching.
   * @param {number} [options.interval] Seconds between polls.
   * @param {(connection: HubConnection) => Promise<string | null>} options.locate
   * @param {Record<string, number>} [options.pending] Ports to turn back on, from before a restart.
   * @param {number} [options.port]
   * @param {number} [options.updatePort]
   * @param {Partial<typeof DEFAULT_TIMING>} [options.timing]
   */
  constructor({
    homey, mac, address, fixedAddress = null, interval = 10, locate, pending = {}, port = 80, updatePort = 3232, timing = {},
  }) {
    super();
    this.setMaxListeners(0);
    this.homey = homey;
    this.mac = mac;
    this.locate = locate;
    this.port = port;
    this.updatePort = updatePort;
    this.timing = { ...DEFAULT_TIMING, ...timing };
    this.fixedAddress = fixedAddress;
    this.interval = interval;
    this.client = new HubClient(fixedAddress || address, { port });
    /** @type {boolean | null} Null until the first result. */
    this.online = null;
    this.updating = false;
    /** @type {import('./parse').HubState | null} */
    this.hub = null;
    /** @type {import('./parse').PortState[] | null} */
    this.ports = null;

    for (const [number, dueAt] of Object.entries(pending)) {
      const cycle = this.#startCycle(Number(number));
      const wait = Math.min(Math.max(dueAt - Date.now(), 0), MAX_CYCLE_SECONDS * 1000);
      this.#scheduleRestore(Number(number), cycle, wait);
    }
  }

  get address() {
    return this.client.address;
  }

  /** The ports that will be turned back on, with the time at which that happens. */
  get pending() {
    return Object.fromEntries([...this.#cycles].map(([number, { dueAt }]) => [number, dueAt]));
  }

  // Polling

  /**
   * Plans the next poll. A poll that was already planned sooner is kept.
   * @param {number} [delay]
   */
  schedulePoll(delay = 0) {
    const dueAt = Date.now() + delay;
    if (this.#destroyed || dueAt >= this.#pollDueAt) return;
    this.homey.clearTimeout(this.#pollTimer);
    this.#pollDueAt = dueAt;
    this.#pollTimer = this.homey.setTimeout(() => {
      this.#pollDueAt = Infinity;
      this.poll().catch(() => {});
    }, delay);
  }

  /** Reads the hub. Resolves to whether that worked; never rejects. */
  poll() {
    this.#polling ??= this.#poll().finally(() => {
      this.#polling = null;
      this.schedulePoll(this.#failures ? Math.min(this.timing.retryPollMs, this.interval * 1000) : this.interval * 1000);
    });
    return this.#polling;
  }

  async #poll() {
    if (this.updating) return false;
    let ok = await this.#read();
    if (!ok && !this.updating && !this.#destroyed) {
      const address = await this.locate(this).catch(() => null);
      if (address && !this.#destroyed) {
        this.setAddress(address);
        ok = await this.#read();
      }
    }
    if (this.updating || this.#destroyed) return false;

    if (ok) {
      this.#failures = 0;
      if (this.online !== true) {
        this.online = true;
        this.emit('online');
      }
      this.emit('update');
      return true;
    }

    this.#failures += 1;
    // One missed reply is normal on Wi-Fi; only report the hub as offline when it persists.
    if (this.#failures >= FAILURES_BEFORE_OFFLINE && this.online !== false) {
      this.online = false;
      this.emit('offline');
    }
    return false;
  }

  async #read() {
    try {
      await this.#enqueue(async () => {
        const hub = await this.client.getHub();
        // Another hub can get this address after the router hands out new ones.
        if (hub.mac && hub.mac !== this.mac) throw new HubError('different_hub');
        this.ports = await this.client.getPorts();
        this.hub = hub;
      });
      return true;
    } catch {
      return false;
    }
  }

  /**
   * @param {string} address
   */
  setAddress(address) {
    if (address === this.address) return;
    this.client = new HubClient(address, { port: this.port });
    this.emit('address', address);
  }

  /**
   * @param {{ fixedAddress: string | null, interval: number }} options
   */
  configure({ fixedAddress, interval }) {
    this.fixedAddress = fixedAddress;
    this.interval = interval;
    if (fixedAddress) this.setAddress(fixedAddress);
    this.schedulePoll(0);
  }

  /**
   * @template T
   * @param {() => Promise<T>} task
   * @returns {Promise<T>}
   */
  async #enqueue(task) {
    if (this.updating) throw new HubError('update_running');
    const result = this.#queue.then(() => {
      if (this.#destroyed) throw new HubError('unreachable');
      return task();
    });
    this.#queue = result.then(() => {}, () => {});
    return result;
  }

  // Switching

  /**
   * @param {number} number
   * @param {boolean} on
   */
  async setPort(number, on) {
    await this.#switch(number, on, { endsCycle: true });
  }

  /**
   * @param {boolean} on
   */
  async setAllPorts(on) {
    await this.#enqueue(async () => {
      this.ports = await this.#retry(() => this.client.setAllPorts(on));
      for (const number of [...this.#cycles.keys()]) this.#endCycle(number);
    });
    this.emit('update');
    this.schedulePoll(this.timing.settleMs);
  }

  /**
   * A direct choice by the user replaces a power-cycle that is still running, but only once it has
   * succeeded: if it fails, the port must still be turned back on.
   * @param {number} number
   * @param {boolean} on
   * @param {{ endsCycle?: boolean, when?: () => boolean }} [options]
   */
  async #switch(number, on, { endsCycle = false, when = () => true } = {}) {
    const switched = await this.#enqueue(async () => {
      if (!when()) return false;
      await this.#retry(() => this.client.setPort(number, on));
      if (endsCycle) this.#endCycle(number);
      return true;
    });
    if (!switched) return;
    if (this.ports) {
      this.ports = this.ports.map((port) => (port.number === number ? { ...port, on } : port));
      this.emit('update');
    }
    this.schedulePoll(this.timing.settleMs);
  }

  /**
   * Switching to a given state is safe to repeat, so a dropped connection gets a second try.
   * @template T
   * @param {() => Promise<T>} action
   * @returns {Promise<T>}
   */
  async #retry(action) {
    try {
      return await action();
    } catch (err) {
      const timedOut = err instanceof HubError && ['AbortError', 'TimeoutError'].includes(/** @type {any} */ (err.cause)?.name);
      if (!(err instanceof HubError) || err.code !== 'unreachable' || timedOut) throw err;
      return action();
    }
  }

  // Power-cycling

  /**
   * Turns ports off and, after a delay, back on. Ports that were already off stay off.
   *
   * Resolves once the power is off. The returned `finished` promise resolves when it is back on.
   * Turning the power back on is retried until it works, also after the app restarts.
   *
   * @param {number[] | null} numbers Null for every port.
   * @param {number} seconds
   * @returns {Promise<{ finished: Promise<void> }>}
   */
  async cycle(numbers, seconds) {
    const duration = Number(seconds);
    if (!(duration >= MIN_CYCLE_SECONDS && duration <= MAX_CYCLE_SECONDS)) {
      throw new HubError('invalid_seconds', { min: MIN_CYCLE_SECONDS, max: MAX_CYCLE_SECONDS });
    }

    const ports = await this.#enqueue(() => this.client.getPorts());
    const targets = ports
      .filter((port) => !numbers || numbers.includes(port.number))
      .filter((port) => port.on || this.#cycles.has(port.number));
    if (!targets.length) throw new HubError(numbers ? 'port_already_off' : 'ports_already_off');

    // Registered (and saved) before the power goes off, so it can never be forgotten.
    const cycles = targets.map((port) => ({ port, cycle: this.#startCycle(port.number) }));
    const isCurrent = ({ port, cycle }) => this.#cycles.get(port.number) === cycle;

    try {
      for (const entry of cycles) {
        if (entry.port.on && isCurrent(entry)) await this.#switch(entry.port.number, false);
      }
    } catch (err) {
      for (const entry of cycles.filter(isCurrent)) this.#scheduleRestore(entry.port.number, entry.cycle, 0);
      throw err;
    }

    for (const entry of cycles.filter(isCurrent)) {
      this.#scheduleRestore(entry.port.number, entry.cycle, duration * 1000);
    }
    const finished = Promise.all(cycles.map(({ cycle }) => cycle.done.promise)).then(() => {});
    finished.catch(() => {}); // Not every caller waits for it.
    return { finished };
  }

  /**
   * @param {number} number
   */
  #startCycle(number) {
    let cycle = this.#cycles.get(number);
    if (!cycle) {
      cycle = {
        dueAt: 0, timer: null, attempts: 0, run: 0, done: createDeferred(),
      };
      this.#cycles.set(number, cycle);
    } else if (cycle.attempts >= RESTORE_ATTEMPTS_BEFORE_ERROR) {
      cycle.done = createDeferred(); // The previous one was already rejected.
    }
    // Cycling again while the power is off starts the delay over.
    this.homey.clearTimeout(cycle.timer);
    cycle.attempts = 0;
    cycle.run += 1;
    cycle.dueAt = Date.now();
    this.emit('pending');
    return cycle;
  }

  #scheduleRestore(number, cycle, delay) {
    if (this.#destroyed) return;
    this.homey.clearTimeout(cycle.timer);
    if (!cycle.attempts) {
      cycle.dueAt = Date.now() + delay;
      this.emit('pending');
    }
    cycle.timer = this.homey.setTimeout(() => {
      this.#restore(number, cycle).catch(() => {});
    }, delay);
  }

  async #restore(number, cycle) {
    const { run } = cycle;
    const isCurrent = () => this.#cycles.get(number) === cycle && cycle.run === run && !this.#destroyed;
    if (!isCurrent()) return;
    try {
      await this.#switch(number, true, { endsCycle: true, when: isCurrent });
    } catch {
      if (!isCurrent()) return;
      cycle.attempts += 1;
      if (cycle.attempts === RESTORE_ATTEMPTS_BEFORE_ERROR) cycle.done.reject(new HubError('restore_pending'));
      if (cycle.attempts === RESTORE_ATTEMPTS_BEFORE_NOTICE) this.emit('restore_failed', number);
      const delays = this.timing.restoreRetryMs;
      this.#scheduleRestore(number, cycle, delays[Math.min(cycle.attempts, delays.length) - 1]);
    }
  }

  /**
   * @param {number} number
   */
  #endCycle(number) {
    const cycle = this.#cycles.get(number);
    if (!cycle) return;
    this.homey.clearTimeout(cycle.timer);
    this.#cycles.delete(number);
    cycle.done.resolve();
    this.emit('pending');
  }

  // Updating the firmware

  /**
   * Installs firmware and waits until the hub runs it. Nothing else is sent to the hub meanwhile.
   *
   * The hub turns its ports off when it restarts, so the ports that were on are turned back on
   * in the same way as after a power-cycle. That also works when the app stops halfway.
   *
   * @param {Buffer} image
   * @param {string} version
   */
  async updateFirmware(image, version) {
    if (this.updating) throw new HubError('update_running');
    this.updating = true;
    /** @type {Map<number, any>} */
    const cycles = new Map();
    const update = this.#queue.then(async () => {
      if (this.#destroyed) throw new HubError('unreachable');
      for (const { number, on } of await this.client.getPorts()) {
        if (on || this.#cycles.has(number)) cycles.set(number, this.#startCycle(number));
      }
      let shown = 0;
      this.emit('updating', shown);
      await uploadFirmware({
        address: this.address,
        port: this.updatePort,
        image,
        signal: this.#abort.signal,
        timing: this.timing.upload,
        onProgress: (percent) => {
          if (percent < shown + 10) return;
          shown = percent;
          this.emit('updating', percent);
        },
      });
      await this.#waitForFirmware(version);
    });
    this.#queue = update.then(() => {}, () => {});
    try {
      await update;
    } finally {
      this.updating = false;
      this.online = null; // Makes the next poll tell the devices again, whatever it finds.
      for (const [number, cycle] of cycles) {
        if (this.#cycles.get(number) === cycle) this.#scheduleRestore(number, cycle, 0);
      }
      this.schedulePoll(0);
    }
  }

  /**
   * @param {string} version
   */
  async #waitForFirmware(version) {
    const startedAt = Date.now();
    let failures = 0;
    while (Date.now() - startedAt < this.timing.restartMs) {
      await sleep(this.timing.restartPollMs, undefined, { signal: this.#abort.signal }).catch(() => {});
      if (this.#destroyed) throw new HubError('update_interrupted');
      const hub = await this.client.getHub().catch(() => null);
      const isThisHub = hub && (!hub.mac || hub.mac === this.mac);
      if (isThisHub && hub.firmware === version) return;
      if (isThisHub && Date.now() - startedAt > this.timing.oldFirmwareMs) throw new HubError('update_not_applied');
      if (!isThisHub) {
        failures += 1;
        const address = failures % FAILURES_BEFORE_LOCATE === 0 ? await this.locate(this).catch(() => null) : null;
        if (address) this.setAddress(address);
      }
    }
    throw new HubError('update_no_return');
  }

  // Other actions

  /**
   * @param {number} number
   */
  async identifyPort(number) {
    await this.#enqueue(() => this.client.identifyPort(number));
  }

  /**
   * Sets which ports turn on when the hub starts. Ports that turn on when something is
   * plugged in keep doing that, unless they are chosen here.
   * @param {number[]} numbers
   */
  async setStartupPorts(numbers) {
    await this.#changePowerModes((mode, number) => {
      if (numbers.includes(number)) return 'boot';
      return mode === 'boot' ? 'manual' : mode;
    });
  }

  /**
   * @param {number} number
   * @param {'manual' | 'boot' | 'connect'} mode
   */
  async setPowerMode(number, mode) {
    await this.#changePowerModes((current, item) => (item === number ? mode : current));
  }

  /**
   * @param {(mode: string, number: number) => string} change
   */
  async #changePowerModes(change) {
    await this.#enqueue(async () => {
      const { ports } = await this.client.getSettings();
      if (Array.isArray(ports?.power_mode)) {
        await this.#saveSettings({ ports: { power_mode: ports.power_mode.map((mode, i) => change(mode, i + 1)) } });
      } else if (Array.isArray(ports?.power_on_boot)) {
        // Firmware up to 1.1.0 only knows on or off at startup.
        const modes = ports.power_on_boot.map((boot, i) => change(boot ? 'boot' : 'manual', i + 1));
        if (modes.includes('connect')) throw new HubError('unsupported');
        await this.#saveSettings({ ports: { power_on_boot: modes.map((mode) => mode === 'boot') } });
      } else {
        throw new HubError('unsupported');
      }
    });
    this.schedulePoll(this.timing.settleMs);
  }

  /**
   * @param {unknown} settings
   */
  async applySettings(settings) {
    if (!isObject(settings) || !Object.keys(settings).length || !Object.values(settings).every(isObject)) {
      throw new HubError('invalid_settings');
    }
    // A mistake here would cut the hub off from Homey, with no way to undo it remotely.
    if ('wifi' in settings) throw new HubError('wifi_not_allowed');
    await this.#enqueue(() => this.#saveSettings(settings));
    this.schedulePoll(this.timing.settleMs);
  }

  /**
   * Writes settings and reads them back, because the hub reports success either way.
   * @param {Record<string, Record<string, unknown>>} settings
   */
  async #saveSettings(settings) {
    const entries = Object.entries(settings)
      .flatMap(([group, values]) => Object.keys(values).map((key) => ({ group, key, value: values[key] })));
    const names = (list) => list.map(({ group, key }) => `${group}.${key}`).join(', ');

    const current = await this.client.getSettings();
    const unknown = entries.filter(({ group, key }) => !current[group] || !(key in current[group]));
    if (unknown.length) throw new HubError('unknown_settings', { settings: names(unknown) });

    await this.client.setSettings(settings);

    const saved = await this.client.getSettings();
    const ignored = entries.filter(({ group, key, value }) => !isDeepStrictEqual(saved[group]?.[key], value));
    if (ignored.length) throw new HubError('settings_ignored', { settings: names(ignored) });
  }

  /** @returns {Promise<string>} JSON that `importSchedules` accepts. */
  async exportSchedules() {
    const { ports } = await this.#enqueue(() => this.client.getSchedules());
    if (!Array.isArray(ports)) throw new HubError('invalid_response');
    return JSON.stringify({
      ports: ports.map((rules) => rules.map(({ invalid, ...rule }) => rule)),
    });
  }

  /**
   * @param {unknown} schedules
   */
  async importSchedules(schedules) {
    const ports = isObject(schedules) ? schedules.ports : null;
    const valid = Array.isArray(ports) && ports.length === PORT_COUNT
      && ports.every((rules) => Array.isArray(rules) && rules.every(isObject));
    if (!valid) throw new HubError('invalid_schedules');

    const sent = ports.map((rules) => rules.map(({ invalid, ...rule }) => rule));
    const saved = await this.#enqueue(() => this.client.setSchedules({ ports: sent }));
    this.schedulePoll(this.timing.settleMs);

    const applied = Array.isArray(saved.ports) && sent.every((rules, i) => {
      return saved.ports[i]?.length === rules.length && rules.every((rule, j) => {
        return Object.keys(rule).every((key) => isDeepStrictEqual(saved.ports[i][j][key], rule[key]));
      });
    });
    if (!applied) throw new HubError('not_applied');

    const conflicts = saved.ports.flat().filter((rule) => rule.invalid && rule.enabled !== false).length;
    if (conflicts) throw new HubError('schedule_conflicts', { count: conflicts });
  }

  /**
   * @param {'light' | 'dark'} theme
   */
  async setTheme(theme) {
    await this.#enqueue(() => this.client.setTheme(theme));
  }

  async detectLocation() {
    await this.#enqueue(() => this.client.detectLocation());
  }

  destroy() {
    this.#destroyed = true;
    this.#abort.abort();
    this.homey.clearTimeout(this.#pollTimer);
    for (const { timer } of this.#cycles.values()) this.homey.clearTimeout(timer);
    this.removeAllListeners();
  }

}

module.exports = HubConnection;
