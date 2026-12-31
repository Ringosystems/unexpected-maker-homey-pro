'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const MockHub = require('./support/MockHub');
const {
  MAC, MAC_2, connected, setup, until,
} = require('./support/homey');

test.describe('connection', () => {
  test('survives a reply that is cut off, is not JSON, or is null', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    const replies = [
      (res) => {
        res.writeHead(200, { 'Content-Length': 500 });
        res.write('{"a":');
        setTimeout(() => res.socket.destroy(), 10);
      },
      (res) => res.end('null'),
      (res) => res.end('<html>'),
      (res) => res.end('[]'),
    ];
    for (const reply of replies) {
      hub.intercept = (req, res) => {
        hub.intercept = null;
        reply(res);
        return true;
      };
      assert.equal(await port.hub.poll(), false);
      assert.equal(port.available, true, 'one failure is not an outage');
      assert.equal(await port.hub.poll(), true);
    }
  });

  test('gives up on a hub that stops halfway', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    port.hub.client.timeout = 100;
    hub.intercept = (req, res) => Boolean(res.write('{')) || true;
    assert.equal(await port.hub.poll(), false);
  });

  test('reports an outage and recovers from it', async (t) => {
    const { hub, app } = await setup(t);
    const device = await app.addHub(MAC, hub.host);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    hub.intercept = (req, res) => Boolean(res.socket.destroy()) || true;
    await port.hub.poll();
    await until(() => !port.available, 'the port to be unavailable');
    assert.match(port.unavailableMessage, /not responding/);
    assert.equal(device.values.alarm_connectivity, true);
    hub.intercept = null;
    await until(() => port.available && device.available, 'the devices to be available');
    assert.equal(device.values.alarm_connectivity, false);
  });

  test('follows the hub to a new IP address', async (t) => {
    const { hub, app } = await setup(t);
    const port = await connected(await app.addPort(MAC, hub.host, 1));
    await hub.stop();
    const moved = await new MockHub({ host: '127.0.0.2', port: hub.port }).start();
    const impostor = await new MockHub({ host: '127.0.0.1', port: hub.port, mac: 'AA:BB:CC:DD:EE:02' }).start();
    t.after(() => Promise.all([moved.stop(), impostor.stop()]));
    app.homey.strategy.results = { a: { address: '127.0.0.1' }, b: { address: '127.0.0.2' } };
    assert.equal(await port.hub.poll(), true);
    assert.equal(port.store.address, '127.0.0.2');
    await port.userSets('onoff', false);
    assert.deepEqual(moved.on, [2, 3]);
    assert.deepEqual(impostor.on, [1, 2, 3]);
  });
});

test.describe('pairing', () => {
  test('adds the hub first, and then its ports', async (t) => {
    const { hub, app } = await setup(t);
    app.homey.strategy.results = { a: { address: hub.host } };

    // Even when a hub can be found, its ports are only offered after the hub was added.
    let session = await app.pair('port');
    assert.deepEqual(await session.search(), { status: 'hub_first' });
    assert.deepEqual(await session.list_devices(), []);

    session = await app.pair('hub');
    assert.deepEqual(await session.search(), { status: 'found', view: 'add_hub' });
    const [device] = await session.list_devices();
    assert.equal(device.data.id, MAC);
    await connected(await app.add('hub', device));
    assert.deepEqual(await session.search(), { status: 'all_added' });

    session = await app.pair('port');
    assert.deepEqual(await session.search(), { status: 'found', view: 'list_devices' });
    const ports = await session.list_devices();
    assert.equal(ports.length, 6);
    for (const port of ports) await app.add('port', port);
    assert.deepEqual(await session.search(), { status: 'ports_added' });
  });

  test('says so when the added hub does not respond', async (t) => {
    const { hub, app } = await setup(t);
    await connected(await app.addHub(MAC, hub.host));
    await hub.stop();
    assert.deepEqual(await (await app.pair('port')).search(), { status: 'hub_offline' });
  });

  test('names ports and hides what was already added', async (t) => {
    const { hub, app } = await setup(t);
    const second = await new MockHub({ host: '127.0.0.2', port: hub.port, mac: 'AA:BB:CC:DD:EE:02' }).start();
    t.after(() => second.stop());
    app.homey.strategy.results = { a: { address: hub.host }, b: { address: second.host } };
    const smartHub = await connected(await app.addHub(MAC, hub.host, { settings: { poll_seconds: 30 } }));

    // The second hub was not added, so its ports are not offered.
    let session = await app.pair('port');
    await session.search();
    const devices = await session.list_devices();
    assert.equal(devices.length, 6);
    assert.equal(devices[0].name, 'Raspberry Pi – Port 1');
    assert.deepEqual(devices[0].data, { id: `${MAC}-1`, hub: MAC, port: 1 });
    assert.deepEqual(devices[0].store, { address: hub.host });
    assert.equal(devices[0].settings.poll_seconds, smartHub.settings.poll_seconds);
    await app.add('port', devices[0]);

    session = await app.pair('hub');
    await session.search();
    assert.deepEqual((await session.list_devices()).map(({ data }) => data.id), [MAC_2]);

    await connected(await app.addHub(MAC_2, second.host));
    session = await app.pair('port');
    await session.search();
    const all = await session.list_devices();
    assert.equal(all.length, 11);
    assert.equal(all[0].name, 'Smart USB Hub – Port 2');
  });

  test('accepts an address when nothing is found', async (t) => {
    const { hub, app } = await setup(t, { host: '127.0.0.2' });
    app.homey.strategy.results = { a: { address: '127.0.0.9' } };
    const session = await app.pair('hub');
    assert.deepEqual(await session.search(), { status: 'not_found' });
    await assert.rejects(session.add_address('127.0.0.9'), /not responding/);
    await assert.rejects(session.add_address(''), /valid IP address/);
    assert.deepEqual(await session.add_address(hub.host), { status: 'found', view: 'add_hub' });
  });

  test('supports firmware that does not tell its MAC address', async (t) => {
    const { hub, app } = await setup(t, { firmware: '2.2.0' });
    const session = await app.pair('hub');
    await assert.rejects(session.add_address(hub.host), /2\.3\.0 or later/);
    app.homey.arp.table[hub.host] = 'AA:BB:CC:DD:EE:01';
    await session.add_address(hub.host);
    const [device] = await session.list_devices();
    assert.equal(device.data.id, MAC);
    await connected(await app.add('hub', device));
  });

  test('ignores other devices with a web page', async (t) => {
    const { hub, app } = await setup(t);
    hub.handle = () => [200, { network: {}, hello: 'world' }];
    await assert.rejects((await app.pair('hub')).add_address(hub.host), /not a Smart USB Hub/);
  });
});
