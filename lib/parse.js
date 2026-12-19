'use strict';

const HubError = require('./HubError');

const PORT_COUNT = 6;

/**
 * @typedef {object} HubState
 * @property {string} name
 * @property {string} firmware
 * @property {string | null} mac Missing before firmware 2.3.0.
 * @property {string | null} hostname
 * @property {boolean} powered False when the 5V supply that feeds the ports is missing.
 * @property {number} power W
 * @property {number} current A
 * @property {number | null} temperature °C
 * @property {number | null} humidity %
 * @property {number | null} signal dBm
 * @property {number} uptime hours
 *
 * @typedef {object} PortState
 * @property {number} number
 * @property {string} name
 * @property {boolean} on
 * @property {boolean} occupied
 * @property {boolean} fault
 * @property {number | null} voltage V
 * @property {number | null} current A
 * @property {number | null} power W
 * @property {{ at: string, on: boolean } | null} next
 */

/**
 * @param {unknown} value
 * @param {number} decimals
 * @returns {number | null}
 */
function number(value, decimals) {
  return typeof value === 'number' && Number.isFinite(value) ? Number(value.toFixed(decimals)) : null;
}

/**
 * @param {unknown} value
 * @returns {string | null} The MAC address as 12 lowercase hex digits.
 */
function normalizeMac(value) {
  const mac = String(value ?? '').toLowerCase().replace(/[^0-9a-f]/g, '');
  return mac.length === 12 && !/^(0+|f+)$/.test(mac) ? mac : null;
}

/**
 * @param {Record<string, any>} data
 * @returns {HubState}
 */
function parseHub(data) {
  const { network, power, sensors } = data;
  if (!network || !power || !data.ports_summary) throw new HubError('not_a_hub');

  return {
    name: String(data.name || 'Smart USB Hub'),
    firmware: String(data.fw || '?'),
    mac: normalizeMac(network.mac),
    hostname: network.hostname ? String(network.hostname) : null,
    powered: power.main_5v !== false,
    power: number(power.total_mw / 1000, 2) ?? 0,
    current: number(power.total_ma / 1000, 3) ?? 0,
    temperature: sensors?.valid ? number(sensors.temp_c, 1) : null,
    humidity: sensors?.valid ? number(sensors.humidity, 1) : null,
    signal: network.rssi ? number(network.rssi, 0) : null,
    uptime: number(data.uptime_s / 3600, 1) ?? 0,
  };
}

/**
 * @param {Record<string, any>} data
 * @returns {PortState[]}
 */
function parsePorts(data) {
  if (!Array.isArray(data.ports) || data.ports.length !== PORT_COUNT) throw new HubError('not_a_hub');

  return data.ports.map((port, index) => {
    if (!port || port.n !== index + 1 || typeof port.enabled !== 'boolean') throw new HubError('not_a_hub');
    const next = port.schedule?.next;
    return {
      number: port.n,
      name: String(port.name || ''),
      on: port.enabled,
      occupied: Boolean(port.occupied),
      fault: Boolean(port.fault),
      // Without its monitor chip the hub reports zeros, which are not real readings.
      voltage: port.monitor ? number(port.volts, 2) : null,
      current: port.monitor ? number(port.ma / 1000, 3) : null,
      power: port.monitor ? number(port.mw / 1000, 2) : null,
      next: next?.at ? { at: String(next.at), on: Boolean(next.on) } : null,
    };
  });
}

module.exports = {
  PORT_COUNT, normalizeMac, parseHub, parsePorts,
};
