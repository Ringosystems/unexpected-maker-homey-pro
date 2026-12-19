'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const MockHub = require('./support/MockHub');
const {
  MAC, connected, setup, sleep,
} = require('./support/homey');

test.describe('readings', () => {
  test('are shown in the units Homey expects', async (t) => {
    const { hub, app } = await setup(t);
    const [device, port] = [await app.addHub(MAC, hub.host), await app.addPort(MAC, hub.host, 1)];
    await connected(port);

    assert.equal(port.values.measure_current, 0.12);
    assert.equal(port.values.measure_power, 0.61);
    assert.equal(port.values.measure_voltage, 5.05);
    assert.equal(port.values.onoff, true);
    assert.equal(port.values.port_occupied, true);
    assert.equal(port.values.alarm_problem, false);
    assert.equal(port.values.port_next_schedule, 'None');

    assert.equal(device.values.measure_current, 0.361);
    assert.equal(device.values.hub_total_power, 1.82);
    assert.equal(device.values.hub_ports_on, 3);
    assert.equal(device.values.hub_uptime, 2);
    assert.equal(device.values.measure_signal_strength, -54);
    assert.equal(device.values.alarm_connectivity, false);
    assert.equal(device.settings.info_firmware, '2.3.0');
    assert.equal(device.settings.info_mac, 'AA:BB:CC:DD:EE:01');
    assert.equal(device.settings.info_address, '127.0.0.1');
  });

  test('are cleared when a sensor stops working', async (t) => {
    const { hub, app } = await setup(t);
    const [device, port] = [await app.addHub(MAC, hub.host), await app.addPort(MAC, hub.host, 1)];
    await connected(port);
    hub.ports[0].monitor = false;
    hub.sensor = false;
    await port.hub.poll();
    await sleep(5);
    for (const id of ['measure_voltage', 'measure_current', 'measure_power']) assert.equal(port.values[id], null);
    assert.equal(device.values.measure_temperature, null);
    assert.equal(device.values.measure_humidity, null);
  });

  test('come from one shared poll for the hub and all six ports', async (t) => {
    const { hub, app } = await setup(t);
    const device = await app.addHub(MAC, hub.host);
    for (const number of [1, 2, 3, 4, 5, 6]) await app.addPort(MAC, hub.host, number);
    await connected(device);
    assert.deepEqual(hub.requests, ['GET /api/hub', 'GET /api/ports']);
    assert.equal(device.storeWrites, undefined);
  });

  test('warn when the 5V supply is missing, and describe the next schedule', async (t) => {
    const { hub, app } = await setup(t);
    hub.main5v = false;
    hub.ports[0].next = {
      in_s: 60, on: false, at: 'Sun 17:30', entry: 0,
    };
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    assert.match(port.warning, /5V/);
    assert.equal(port.values.port_next_schedule, 'Off, Sun 17:30');
    hub.main5v = true;
    await port.hub.poll();
    await sleep(5);
    assert.equal(port.warning, null);
  });

  test('trigger a Flow once per change, and not for the first reading', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 2));
    const triggered = (id) => app.homey.cards[id]?.triggered.length ?? 0;
    assert.equal(triggered('port_unplugged'), 0);
    hub.ports[1].occupied = true;
    await Promise.all([port.hub.poll(), port.hub.poll()]);
    await sleep(5);
    assert.equal(triggered('port_plugged_in'), 1);
    assert.equal(app.homey.cards.port_is_occupied.run({ device: port }), true);
    hub.ports[1].occupied = false;
    await port.hub.poll();
    await sleep(5);
    assert.equal(triggered('port_unplugged'), 1);
  });
});

test.describe('switching', () => {
  test('works from the tile, and updates every tile at once', async (t) => {
    const { hub, app } = await setup(t);
    const device = await app.addHub(MAC, hub.host);
    const port1 = await app.addPort(MAC, hub.host, 1);
    const port5 = await connected(await app.addPort(MAC, hub.host, 5));
    await port5.userSets('onoff', true);
    assert.deepEqual(hub.on, [1, 2, 3, 5]);
    await app.flow('hub_all_off', { device });
    await sleep(2);
    assert.deepEqual(hub.on, []);
    assert.equal(port1.values.onoff, false);
    assert.equal(port5.values.onoff, false);
    await app.flow('hub_all_on', { device });
    assert.deepEqual(hub.on, [1, 2, 3, 4, 5, 6]);
  });

  test('succeeds even when reading the measurements afterwards fails', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 5));
    hub.intercept = (req, res) => req.method === 'GET' && Boolean(res.socket.destroy());
    await port.userSets('onoff', true);
    assert.deepEqual(hub.on, [1, 2, 3, 5]);
  });

  test('is tried again when the connection drops', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 5));
    let drops = 1;
    hub.intercept = (req, res) => req.method === 'POST' && drops-- > 0 && Boolean(res.socket.destroy());
    await port.userSets('onoff', true);
    assert.deepEqual(hub.on, [1, 2, 3, 5]);
  });

  test('reports when the hub did not do it', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 5));
    const handle = hub.handle.bind(hub);
    hub.handle = (method, url, body) => (url.pathname === '/api/port' ? [200, hub.statusJson()] : handle(method, url, body));
    await assert.rejects(port.userSets('onoff', true), /did not apply the change/);
  });

  test('a slow poll can not undo a newer switch on the tile', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 5));
    let slow = true;
    hub.intercept = (req, res) => {
      if (req.url !== '/api/ports' || !slow) return false;
      slow = false;
      const old = JSON.stringify(hub.portsJson());
      setTimeout(() => res.end(old), 60);
      return true;
    };
    const poll = port.hub.poll();
    await port.userSets('onoff', true);
    await poll;
    await sleep(5);
    assert.equal(port.values.onoff, true);
  });
});

test.describe('settings', () => {
  test('a new address is used right away, also when the old one is dead', async (t) => {
    const { hub, app } = await setup(t, { host: '127.0.0.2' });
    const port = await app.addPort(MAC, '127.0.0.9', 1);
    const sibling = await app.addPort(MAC, '127.0.0.9', 2);
    await port.userSaves({ address: ' http://127.0.0.2/ ' });
    await connected(port);
    assert.equal(port.hub.address, hub.host);
    assert.equal(sibling.settings.address, ' http://127.0.0.2/ ');
  });

  test('a wrong address is refused with a clear reason', async (t) => {
    const { hub, app } = await setup(t);
    const other = await new MockHub({ host: '127.0.0.2', port: hub.port, mac: 'AA:BB:CC:DD:EE:02' }).start();
    t.after(() => other.stop());
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    await assert.rejects(port.userSaves({ address: 'not a host!' }), /valid IP address/);
    await assert.rejects(port.userSaves({ address: '127.0.0.9' }), /not responding/);
    await assert.rejects(port.userSaves({ address: '127.0.0.2' }), /different hub/);
    assert.equal(port.hub.address, '127.0.0.1');
  });

  test('the interval can be changed while the hub is offline', async (t) => {
    const { app } = await setup(t);
    const port = await app.addPort(MAC, '127.0.0.9', 1);
    const sibling = await app.addPort(MAC, '127.0.0.9', 2);
    await port.userSaves({ poll_seconds: 60 });
    assert.equal(port.hub.interval, 60);
    assert.equal(sibling.settings.poll_seconds, 60);
  });

  test('a device starts even when its stored address is invalid', async (t) => {
    const { hub, app } = await setup(t);
    await connected(await app.addPort(MAC, hub.host, 1, { settings: { address: 'bad host!' } }));
  });
});
