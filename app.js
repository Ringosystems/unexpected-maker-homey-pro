'use strict';

const Homey = require('homey');

const { FirmwareReleases } = require('./lib/FirmwareReleases');
const HubError = require('./lib/HubError');
const HubManager = require('./lib/HubManager');
const { withTranslatedErrors } = require('./lib/translateError');

// Flow cards have a limited time to finish. A longer power-cycle continues in the background.
const MAX_FLOW_WAIT_SECONDS = 5;

class UnexpectedMakerApp extends Homey.App {

  async onInit() {
    this.hubs = new HubManager({
      homey: this.homey,
      log: (...args) => this.log(...args),
      error: (...args) => this.error(...args),
    });
    this.firmware = new FirmwareReleases();
    this.registerFlowCards();
    this.log('Unexpected Maker app started');
  }

  async onUninit() {
    this.hubs?.destroy();
  }

  registerFlowCards() {
    const register = (id, listener) => {
      this.homey.flow.getActionCard(id).registerRunListener(withTranslatedErrors(this.homey, listener));
    };
    // Homey treats a returned value as Flow tags, so most cards must not return anything.
    const action = (id, listener) => register(id, async (args) => {
      await listener(args);
    });

    action('hub_all_on', ({ device }) => device.hub.setAllPorts(true));
    action('hub_all_off', ({ device }) => device.hub.setAllPorts(false));
    action('hub_cycle_all', ({ device, seconds }) => this.cycle(device.hub, null, seconds));
    action('hub_set_startup_ports', ({ device, ports }) => {
      return device.hub.setStartupPorts((ports ?? []).map(Number));
    });
    action('hub_set_theme', ({ device, theme }) => device.hub.setTheme(theme));
    action('hub_detect_location', ({ device }) => device.hub.detectLocation());
    action('hub_apply_settings', ({ device, json }) => device.hub.applySettings(this.parseJson(json)));
    action('hub_import_schedules', ({ device, json }) => device.hub.importSchedules(this.parseJson(json)));
    register('hub_export_schedules', async ({ device }) => ({ schedules: await device.hub.exportSchedules() }));

    action('port_cycle', ({ device, seconds }) => this.cycle(device.hub, [device.port], seconds));
    action('port_identify', ({ device }) => device.hub.identifyPort(device.port));
    action('port_set_power_mode', ({ device, mode }) => device.hub.setPowerMode(device.port, mode));

    this.homey.flow.getConditionCard('port_is_occupied')
      .registerRunListener(({ device }) => device.getCapabilityValue('port_occupied') === true);
  }

  /**
   * @param {import('./lib/HubConnection')} hub
   * @param {number[] | null} ports
   * @param {number} seconds
   */
  async cycle(hub, ports, seconds) {
    const { finished } = await hub.cycle(ports, seconds);
    if (seconds <= MAX_FLOW_WAIT_SECONDS) await finished;
  }

  /**
   * @param {string} json
   */
  parseJson(json) {
    try {
      return JSON.parse(json);
    } catch (err) {
      throw new HubError('invalid_json', {}, err);
    }
  }

}

module.exports = UnexpectedMakerApp;
