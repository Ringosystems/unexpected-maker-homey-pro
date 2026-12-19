'use strict';

const http = require('node:http');
const net = require('node:net');

const HubError = require('./HubError');
const { parseHub, parsePorts } = require('./parse');

const MAX_RESPONSE_BYTES = 1024 * 1024;
const REQUEST_TIMEOUT_MS = 4000;
const HOSTNAME = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/;

/**
 * Accepts what a person might paste (`http://usb-hub.local/`) and returns a clean host.
 * @param {unknown} value
 * @returns {string}
 */
function normalizeAddress(value) {
  const address = String(value ?? '')
    .trim()
    .toLowerCase()
    .replace(/^http:\/\//, '')
    .replace(/[/.]+$/, '');

  if (net.isIPv4(address)) return address;

  // A name ending in a number is a mistyped IP address, such as 192.168.1 or 999.1.1.1.
  const lastLabel = address.split('.').pop() ?? '';
  if (!HOSTNAME.test(address) || /^\d+$/.test(lastLabel)) {
    throw new HubError('invalid_address');
  }
  return address;
}

/**
 * Thin wrapper around the hub's HTTP API. Every request settles: with a result, or with a HubError.
 */
class HubClient {

  /**
   * @param {string} address
   * @param {{ port?: number, timeout?: number }} [options]
   */
  constructor(address, { port = 80, timeout = REQUEST_TIMEOUT_MS } = {}) {
    this.address = normalizeAddress(address);
    this.port = port;
    this.timeout = timeout;
  }

  /**
   * @param {'GET' | 'POST'} method
   * @param {string} path
   * @param {object} [body]
   * @returns {Promise<Record<string, any>>}
   */
  request(method, path, body) {
    return new Promise((resolve, reject) => {
      const payload = body === undefined ? '' : JSON.stringify(body);
      const unreachable = (cause) => reject(new HubError('unreachable', {}, cause));

      const req = http.request({
        host: this.address,
        port: this.port,
        method,
        path,
        agent: false,
        // Limits the whole exchange, so a hub that stalls halfway can't block us.
        signal: AbortSignal.timeout(this.timeout),
        headers: {
          Accept: 'application/json',
          Connection: 'close',
          ...(method === 'POST' && { 'Content-Length': Buffer.byteLength(payload) }),
          ...(payload && { 'Content-Type': 'application/json' }),
        },
      }, (res) => {
        const chunks = [];
        let size = 0;

        res.on('data', (chunk) => {
          size += chunk.length;
          if (size > MAX_RESPONSE_BYTES) {
            reject(new HubError('invalid_response'));
            req.destroy();
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', unreachable);
        // Without this, a connection dropped mid-reply would leave the promise pending forever.
        res.on('close', () => {
          if (!res.complete) unreachable(new Error('Connection closed early'));
        });
        res.on('end', () => {
          let data;
          try {
            data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          } catch (err) {
            reject(new HubError('invalid_response', {}, err));
            return;
          }
          if (data === null || typeof data !== 'object' || Array.isArray(data)) {
            reject(new HubError('invalid_response'));
            return;
          }
          const status = res.statusCode ?? 0;
          if (status === 404) {
            reject(new HubError('unsupported'));
            return;
          }
          if (status < 200 || status >= 300 || data.error) {
            reject(new HubError('rejected', { reason: String(data.detail || data.error || status) }));
            return;
          }
          resolve(data);
        });
      });

      req.on('error', unreachable);
      req.end(payload);
    });
  }

  async getHub() {
    return parseHub(await this.request('GET', '/api/hub'));
  }

  async getPorts() {
    return parsePorts(await this.request('GET', '/api/ports'));
  }

  /**
   * @param {number} number
   * @param {boolean} on
   */
  async setPort(number, on) {
    const status = await this.request('POST', `/api/port?n=${number}&on=${on ? 1 : 0}`);
    const port = Array.isArray(status.ports) && status.ports.find((item) => item && item.n === number);
    if (!port || port.enabled !== on) throw new HubError('not_applied');
  }

  /**
   * @param {boolean} on
   */
  async setAllPorts(on) {
    const ports = parsePorts(await this.request('POST', `/api/hub/ports?on=${on ? 1 : 0}`));
    if (ports.some((port) => port.on !== on)) throw new HubError('not_applied');
    return ports;
  }

  /**
   * @param {number} number
   */
  async identifyPort(number) {
    await this.request('POST', `/api/identify?n=${number}`);
  }

  /**
   * The current settings, by group: `{ leds: { enabled: true, brightness: 50 }, ... }`.
   * Write-only values, such as the Wi-Fi password, are never included.
   * @returns {Promise<Record<string, Record<string, unknown>>>}
   */
  async getSettings() {
    const { groups } = await this.request('GET', '/api/settings/schema');
    if (!Array.isArray(groups)) throw new HubError('invalid_response');
    return Object.fromEntries(groups.map(({ name, values }) => [name, values ?? {}]));
  }

  /**
   * The hub answers `ok` even when it ignores the settings, so callers must read them back.
   * @param {Record<string, Record<string, unknown>>} settings
   */
  async setSettings(settings) {
    await this.request('POST', '/api/settings', settings);
  }

  async getSchedules() {
    return this.request('GET', '/api/schedules');
  }

  /**
   * @param {{ ports: object[][] }} schedules
   * @returns {Promise<Record<string, any>>} The schedules as saved by the hub.
   */
  async setSchedules(schedules) {
    return this.request('POST', '/api/schedules', schedules);
  }

  /**
   * @param {'light' | 'dark'} theme
   */
  async setTheme(theme) {
    await this.request('POST', `/api/theme?value=${theme}`);
    const status = await this.request('GET', '/api/status');
    if (status.theme !== theme) throw new HubError('not_applied');
  }

  async detectLocation() {
    await this.request('POST', '/api/location/detect');
  }

}

module.exports = { HubClient, normalizeAddress };
