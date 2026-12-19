'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  MAC, connected, setup, sleep, startApp, until,
} = require('./support/homey');

test.describe('power-cycling', () => {
  test('only turns ports back on that were on', async (t) => {
    const { hub, app } = await setup(t);
    const device = await connected(await app.addHub(MAC, hub.host));
    const done = app.flow('hub_cycle_all', { device, seconds: 1 });
    await until(() => hub.on.length === 0, 'all ports to be off');
    await done;
    assert.deepEqual(hub.on, [1, 2, 3]);
    assert.deepEqual(app.homey.settings.values.pending_restores, {});
  });

  test('refuses a port that is off, and an invalid duration', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 5));
    await assert.rejects(app.flow('port_cycle', { device: port, seconds: 1 }), /already off/);
    for (const seconds of [0, 121, undefined, NaN]) {
      await assert.rejects(app.flow('port_cycle', { device: port, seconds }), /from 1 to 120/);
    }
    assert.deepEqual(hub.on, [1, 2, 3]);
  });

  test('does not keep a Flow waiting for a long one', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    const started = Date.now();
    await app.flow('port_cycle', { device: port, seconds: 60 });
    assert.ok(Date.now() - started < 1000);
    assert.deepEqual(hub.on, [2, 3]);
  });

  test('starts the delay over when cycled again while off', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    const first = app.flow('port_cycle', { device: port, seconds: 1 });
    await sleep(700);
    const second = app.flow('port_cycle', { device: port, seconds: 1 });
    await sleep(600);
    assert.deepEqual(hub.on, [2, 3], 'the first cycle must not end the second one early');
    await Promise.all([first, second]);
    assert.deepEqual(hub.on, [1, 2, 3]);
  });

  test('keeps trying to turn the port back on, and tells the user', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    let failing = true;
    hub.intercept = (req, res) => failing && req.url.endsWith('on=1') && Boolean(res.socket.destroy());
    await assert.rejects(app.flow('port_cycle', { device: port, seconds: 1 }), /Homey keeps trying/);
    await until(() => app.homey.notifications.sent.length === 1, 'the notification');
    assert.match(app.homey.notifications.sent[0], /USB port 1/);
    failing = false;
    await until(() => hub.on.includes(1), 'the port to be on again');
  });

  test('a failed switch by the user does not leave the port off', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    const done = app.flow('port_cycle', { device: port, seconds: 1 });
    await until(() => !hub.on.includes(1), 'the port to be off');
    hub.intercept = (req, res) => req.method === 'POST' && Boolean(res.socket.destroy());
    await assert.rejects(port.userSets('onoff', true), /not responding/);
    hub.intercept = null;
    await done;
    assert.deepEqual(hub.on, [1, 2, 3]);
  });

  test('ends when the user switches the port', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    const done = app.flow('port_cycle', { device: port, seconds: 1 });
    await until(() => !hub.on.includes(1), 'the port to be off');
    await port.userSets('onoff', false);
    await done;
    await sleep(1100);
    assert.deepEqual(hub.on, [2, 3]);
  });

  test('is finished after an app restart', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    await app.flow('port_cycle', { device: port, seconds: 6 });
    const settings = app.homey.settings.values;
    assert.ok(settings.pending_restores[MAC][1] > Date.now());
    await app.stop();
    assert.deepEqual(hub.on, [2, 3]);

    settings.pending_restores[MAC][1] = Date.now() - 1000;
    const restarted = await startApp({ port: hub.port, settings });
    t.after(() => restarted.stop());
    await restarted.addPort(MAC, hub.host, 1);
    await until(() => hub.on.includes(1), 'the port to be on again');
    await until(() => !restarted.homey.settings.values.pending_restores[MAC], 'the saved cycle to be removed');
  });

  test('is finished when the device is removed from Homey', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    const done = app.flow('port_cycle', { device: port, seconds: 1 });
    await until(() => !hub.on.includes(1), 'the port to be off');
    await port.onDeleted();
    await done;
    assert.deepEqual(hub.on, [1, 2, 3]);
    await sleep(40);
    assert.equal(app.homey.timers.size, 0, 'nothing keeps running after the last device is gone');
  });
});
