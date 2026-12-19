'use strict';

const http = require('node:http');

/**
 * Behaves like the hub's firmware, including its quirks: rejected writes still return 200,
 * and a "boot" power mode turns the port on straight away. `firmware` selects the API version.
 */
class MockHub {

  constructor({
    mac = 'AA:BB:CC:DD:EE:01', firmware = '2.3.0', host = '127.0.0.1', port = 0, on = [1, 2, 3],
  } = {}) {
    this.mac = mac;
    this.firmware = firmware;
    this.host = host;
    this.port = port;
    this.main5v = true;
    this.sensor = true;
    this.theme = 'dark';
    this.leds = { enabled: true, brightness: 50 };
    this.schedules = [[], [], [], [], [], []];
    this.identified = [];
    this.requests = [];
    /** @type {((req: http.IncomingMessage, res: http.ServerResponse) => boolean) | null} */
    this.intercept = null;
    this.ports = [1, 2, 3, 4, 5, 6].map((n) => ({
      n, enabled: on.includes(n), occupied: n === 1, fault: false, monitor: true, name: n === 1 ? 'Raspberry Pi' : '', mode: 'manual', next: null,
    }));
  }

  get on() {
    return this.ports.filter((port) => port.enabled).map((port) => port.n);
  }

  get modes() {
    return this.ports.map((port) => port.mode);
  }

  async start() {
    this.server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (chunk) => {
        body += chunk;
      });
      req.on('end', () => {
        this.requests.push(`${req.method} ${req.url}`);
        if (this.intercept?.(req, res)) return;
        const [status, data] = this.handle(req.method, new URL(req.url, 'http://hub'), body);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(data));
      });
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.port, this.host, resolve);
    });
    this.port = this.server.address().port;
    return this;
  }

  async stop() {
    this.server.closeAllConnections();
    await new Promise((resolve) => {
      this.server.close(resolve);
    });
  }

  reading(port) {
    const live = port.monitor && port.enabled;
    return { ma: live ? 120.4 : 0, mw: live ? 607.9 : 0, v: live ? 5.048 : 0 };
  }

  portJson(port) {
    const { ma, mw, v } = this.reading(port);
    return {
      n: port.n, enabled: port.enabled, occupied: port.occupied, fault: port.fault, name: port.name, monitor: port.monitor, volts: v, ma, mw, schedule: { count: 0, next: port.next },
    };
  }

  portsJson() {
    return { ports: this.ports.map((port) => this.portJson(port)) };
  }

  statusJson() {
    return { theme: this.theme, ports: this.ports.map(({ n, enabled }) => ({ n, enabled, sched: 0 })) };
  }

  hubJson() {
    const readings = this.ports.map((port) => this.reading(port));
    const network = {
      connected: true, ip: this.host, rssi: -54, hostname: 'usb-hub',
    };
    if (this.firmware >= '2.3.0') network.mac = this.mac;
    return {
      name: 'Smart USB Hub',
      fw: this.firmware,
      uptime_s: 7200,
      power: { main_5v: this.main5v, total_ma: readings.reduce((sum, r) => sum + r.ma, 0), total_mw: readings.reduce((sum, r) => sum + r.mw, 0) },
      sensors: { valid: this.sensor, temp_c: this.sensor ? 30.8 : 0, humidity: this.sensor ? 29.6 : 0 },
      network,
      ports_summary: { count: 6 },
    };
  }

  handle(method, url, body) {
    const route = `${method} ${url.pathname}`;
    const on = url.searchParams.get('on');
    const port = this.ports[Number(url.searchParams.get('n')) - 1];
    switch (route) {
      case 'GET /api/hub': return [200, this.hubJson()];
      case 'GET /api/ports': return [200, this.portsJson()];
      case 'GET /api/status': return [200, this.statusJson()];
      case 'GET /api/schedules': return [200, { ports: this.schedules }];
      case 'GET /api/settings/schema': return [200, { groups: this.settingsGroups() }];
      case 'POST /api/port':
        if (port && on !== null) port.enabled = on !== '0';
        return [200, this.statusJson()];
      case 'POST /api/hub/ports':
        for (const item of this.ports) item.enabled = on === '1';
        return [200, this.portsJson()];
      case 'POST /api/identify':
        if (this.firmware < '2.1.0') break;
        this.identified.push(port.n);
        return [200, { ok: true }];
      case 'POST /api/theme': {
        const value = url.searchParams.get('value');
        if (['dark', 'light'].includes(value)) this.theme = value;
        return [200, { ok: true }];
      }
      case 'POST /api/location/detect': return [200, { ok: true }];
      case 'POST /api/settings':
        this.saveSettings(body);
        return [200, { ok: true }];
      case 'POST /api/schedules': {
        const { ports } = JSON.parse(body);
        if (ports.length === 6) this.schedules = ports.map((rules) => rules.map((rule) => ({ ...rule, invalid: rule.dur === 0 })));
        return [200, { ports: this.schedules }];
      }
      default:
    }
    return [404, { error: 'not found' }];
  }

  settingsGroups() {
    const ports = this.firmware < '2.0.0'
      ? { power_on_boot: this.modes.map((mode) => mode === 'boot') }
      : { power_mode: this.modes };
    return [
      { name: 'wifi', values: { ssid: 'Home', dhcp: true } },
      { name: 'leds', values: this.leds },
      { name: 'ports', values: ports },
    ];
  }

  saveSettings(body) {
    const { leds, ports } = JSON.parse(body);
    if (leds) {
      Object.assign(this.leds, leds);
      this.leds.brightness = Math.min(Math.max(this.leds.brightness, 0), 255);
    }
    this.ports.forEach((port, i) => {
      let mode = ports?.power_mode?.[i];
      if (!mode && ports?.power_on_boot) {
        // Newer firmware only adds ports when it gets the old setting.
        if (ports.power_on_boot[i]) mode = 'boot';
        else if (this.firmware < '2.0.0') mode = 'manual';
      }
      if (!mode || mode === port.mode) return;
      port.mode = mode;
      if (mode === 'boot' || (mode === 'connect' && port.occupied)) port.enabled = true;
    });
  }

}

module.exports = MockHub;
