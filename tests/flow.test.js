'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MAC, connected, setup,
} = require('./support/homey');

test.describe('Flow actions', () => {
  test('startup ports are replaced, not added to', async (t) => {
    const { hub, app } = await setup(t, { on: [] });
    const device = await connected(await app.addHub(MAC, hub.host));
    hub.ports[4].mode = 'boot';
    hub.ports[5].mode = 'connect';
    await app.flow('hub_set_startup_ports', { device, ports: ['1', '3'] });
    assert.deepEqual(hub.modes, ['boot', 'manual', 'boot', 'manual', 'manual', 'connect']);
    await app.flow('hub_set_startup_ports', { device });
    assert.deepEqual(hub.modes, ['manual', 'manual', 'manual', 'manual', 'manual', 'connect']);
  });

  test('startup ports and power modes work on older firmware', async (t) => {
    const { hub, app } = await setup(t, { firmware: '1.1.0' });
    app.homey.arp.table[hub.host] = hub.mac;
    const device = await app.addHub(MAC, hub.host);
    const port = await connected(await app.addPort(MAC, hub.host, 2));
    hub.ports[4].mode = 'boot';
    await app.flow('hub_set_startup_ports', { device, ports: ['1'] });
    assert.deepEqual(hub.modes, ['boot', 'manual', 'manual', 'manual', 'manual', 'manual']);
    await app.flow('port_set_power_mode', { device: port, mode: 'boot' });
    assert.equal(hub.modes[1], 'boot');
    await assert.rejects(app.flow('port_set_power_mode', { device: port, mode: 'connect' }), /does not support/);
    await assert.rejects(app.flow('port_identify', { device: port }), /does not support/);
  });

  test('a port can be found by its light', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 4));
    await app.flow('port_identify', { device: port });
    await port.userSets('button.identify', true);
    assert.deepEqual(hub.identified, [4, 4]);
  });

  test('settings are checked before and after saving', async (t) => {
    const { hub, app } = await setup(t);
    const device = await connected(await app.addHub(MAC, hub.host));
    const apply = (json) => app.flow('hub_apply_settings', { device, json });
    await apply('{"leds":{"brightness":120}}');
    assert.equal(hub.leds.brightness, 120);
    await assert.rejects(apply('{"leds":{"brightness":999}}'), /did not accept these settings: leds\.brightness/);
    await assert.rejects(apply('{"led":{"brightness":1}}'), /does not have these settings: led\.brightness/);
    await assert.rejects(apply('{"wifi":{"ssid":"x"}}'), /web page/);
    await assert.rejects(apply('{oops'), /not valid JSON/);
    for (const json of ['null', '[]', '{}', '{"leds":1}']) await assert.rejects(apply(json), /must be grouped/);
  });

  test('schedules can be exported, imported and are verified', async (t) => {
    const { hub, app } = await setup(t);
    const device = await connected(await app.addHub(MAC, hub.host));
    const rule = {
      days: 62, time: '07:20', on: true, mode: 0, dur: 60, enabled: true,
    };
    hub.schedules[5] = [{ ...rule, invalid: false }];
    const { schedules } = await app.flow('hub_export_schedules', { device });
    hub.schedules = [[], [], [], [], [], []];
    const load = (json) => app.flow('hub_import_schedules', { device, json });
    await load(schedules);
    assert.deepEqual(hub.schedules[5], [{ ...rule, invalid: false }]);
    await assert.rejects(load('{"ports":[[]]}'), /each of the six ports/);
    await assert.rejects(load(JSON.stringify({ ports: [[{ ...rule, dur: 0 }], [], [], [], [], []] })), /skipped schedules: 1/);
    const handle = hub.handle.bind(hub);
    hub.handle = (method, url, body) => handle(method === 'POST' ? 'GET' : method, url, body);
    await assert.rejects(load(schedules.replace('07:20', '08:00')), /did not apply/);
  });

  test('the theme and location actions reach the hub', async (t) => {
    const { hub, app } = await setup(t);
    const device = await connected(await app.addHub(MAC, hub.host));
    await app.flow('hub_set_theme', { device, theme: 'light' });
    assert.equal(hub.theme, 'light');
    await app.flow('hub_detect_location', { device });
    assert.ok(hub.requests.includes('POST /api/location/detect'));
  });

  test('only the export card gives tags to the Flow', async (t) => {
    const { hub, app } = await setup(t);
    const device = await connected(await app.addHub(MAC, hub.host));
    assert.equal(await app.flow('hub_all_on', { device }), undefined);
    assert.equal(await app.flow('hub_all_off', { device }), undefined);
    assert.deepEqual(Object.keys(await app.flow('hub_export_schedules', { device })), ['schedules']);
  });
});
