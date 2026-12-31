'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { FirmwareReleases, isNewer } = require('../lib/FirmwareReleases');
const { extractApp } = require('../lib/firmwareImage');
const {
  MAC, connected, setup, sleep, until,
} = require('./support/homey');
const {
  acceptUpdates, createApp, createFile, createGitHub,
} = require('./support/MockUpdate');

const FAST_UPDATE = {
  restartPollMs: 15,
  restartMs: 700,
  oldFirmwareMs: 200,
  upload: {
    inviteMs: 60, inviteAttempts: 3, connectMs: 300, chunkMs: 250, finishMs: 300,
  },
};

async function prepare(t, { from = '2.2.0', on = [1, 2, 3], ...options } = {}) {
  const { hub, app } = await setup(t, { firmware: from, on });
  app.homey.arp.table[hub.host] = hub.mac;
  const updates = await acceptUpdates(hub, options);
  t.after(() => updates.stop());
  Object.assign(app.app.hubs, { updatePort: updates.port, timing: { ...app.app.hubs.timing, ...FAST_UPDATE } });
  const image = createApp('2.4.0');
  const github = createGitHub('2.4.0', createFile(image));
  app.app.firmware = new FirmwareReleases({ fetch: github.fetch });
  const device = await connected(await app.addHub(MAC, hub.host));
  const port = await connected(await app.addPort(MAC, hub.host, 2));
  const messages = app.homey.notifications.sent;
  return {
    hub,
    app,
    updates,
    github,
    device,
    port,
    messages,
    image,
    check: () => device.userSets('button.check_firmware', true),
    install: () => device.userSets('button.install_firmware', true),
    finished: () => until(() => !device.updater.installing, 'the installation to finish'),
  };
}

test.describe('firmware updates', { concurrency: true }, () => {
  test('are found, installed and confirmed, and the ports come back on', async (t) => {
    const ctx = await prepare(t);
    await ctx.check();
    assert.match(ctx.messages[0], /2\.4\.0\*\* is available/);
    assert.equal(ctx.device.getSetting('info_firmware_latest'), '2.4.0');
    assert.deepEqual(ctx.app.homey.cards.hub_firmware_available.tokens, { version: '2.4.0' });
    await ctx.install();
    await until(() => !ctx.port.available, 'the devices to be unavailable');
    assert.match(ctx.port.unavailableMessage, /Installing new firmware/);
    await assert.rejects(ctx.port.userSets('onoff', false), /being installed/);
    await assert.rejects(ctx.install(), /being installed/);
    await ctx.finished();
    assert.match(ctx.messages[1], /now runs firmware \*\*2\.4\.0/);
    await until(() => ctx.device.available && ctx.port.available, 'the devices to return');
    await until(() => ctx.hub.on.length === 3, 'the ports to be on');
    assert.deepEqual(ctx.hub.on, [1, 2, 3]);
    await until(() => ctx.device.getSetting('info_firmware') === '2.4.0', 'the new version');
    await assert.rejects(ctx.install(), /Check for firmware updates first/);
    assert.equal(ctx.updates.installed, 1);
  });

  test('are never installed when the file differs from the published hash', async (t) => {
    const ctx = await prepare(t);
    await ctx.check();
    ctx.github.file = Buffer.from(ctx.github.file);
    ctx.github.file[0x10000 + 5000] ^= 1;
    await ctx.install();
    await ctx.finished();
    assert.match(ctx.messages[1], /not the same as the file/);
    assert.equal(ctx.updates.invitations, 0);
    assert.deepEqual(ctx.hub.on, [1, 2, 3]);
  });

  test('are never installed without a published hash', async (t) => {
    const ctx = await prepare(t);
    ctx.github.digest = null;
    await ctx.check();
    await ctx.install();
    await ctx.finished();
    assert.match(ctx.messages[1], /not the same as the file/);
    assert.equal(ctx.updates.invitations, 0);
  });

  test('a known release that was replaced is refused', async () => {
    const github = createGitHub('2.3.0', createFile(createApp('2.3.0')));
    const releases = new FirmwareReleases({ fetch: github.fetch });
    await assert.rejects(releases.download(await releases.getLatest()), { code: 'firmware_not_verified' });
    assert.equal(github.urls.length, 1);
  });

  test('can only be installed after the user has seen that version', async (t) => {
    const ctx = await prepare(t);
    await assert.rejects(ctx.install(), /Check for firmware updates first/);
    await ctx.check();
    ctx.github.version = '2.5.0';
    await assert.rejects(ctx.install(), /Check for firmware updates first/);
    assert.equal(ctx.updates.invitations, 0);
  });

  test('are not offered when the hub is up to date or newer', async (t) => {
    const ctx = await prepare(t, { from: '2.4.0' });
    await ctx.check();
    ctx.github.version = '2.3.9';
    await ctx.check();
    assert.equal(ctx.messages.filter((text) => /has the newest firmware/.test(text)).length, 2);
    await assert.rejects(ctx.install(), /Check for firmware updates first/);
    ctx.github.online = false;
    await assert.rejects(ctx.check(), /could not look up/);
  });

  for (const [fault, message] of Object.entries({
    silent: /did not respond/, drop: /interrupted/, stall: /interrupted/, checksum: /interrupted/, rollback: /still runs its old firmware/, gone: /did not come back/,
  })) {
    test(`a failure is reported and leaves the hub usable: ${fault}`, async (t) => {
      const ctx = await prepare(t, { fault });
      await ctx.check();
      await ctx.install();
      await ctx.finished();
      assert.match(ctx.messages[1], message);
      assert.equal(ctx.hub.firmware, '2.2.0');
      if (fault === 'gone') return;
      await until(() => ctx.device.available && ctx.hub.on.length === 3, 'the hub to work again');
      await ctx.port.userSets('onoff', false);
      assert.deepEqual(ctx.hub.on, [1, 3]);
    });
  }

  test('a lost invitation is sent again', async (t) => {
    const ctx = await prepare(t, { ignoreInvitations: 1 });
    await ctx.check();
    await ctx.install();
    await ctx.finished();
    assert.equal(ctx.updates.installed, 1);
  });

  test('ports come back on when the app stops during an update', async (t) => {
    const ctx = await prepare(t, { fault: 'stall' });
    await ctx.check();
    await ctx.install();
    await until(() => ctx.device.hub.updating, 'the update to start');
    await sleep(30);
    assert.deepEqual(Object.keys(ctx.app.homey.settings.values.pending_restores[MAC]), ['1', '2', '3']);
    await ctx.app.app.onUninit();
    await ctx.finished();
  });

  test('are shown on the device page', async (t) => {
    const ctx = await prepare(t);
    const shown = () => [ctx.device.values.hub_firmware, ctx.device.values.hub_update_available];
    assert.deepEqual(shown(), ['2.2.0', false]);
    await ctx.check();
    assert.deepEqual(shown(), ['2.2.0 → 2.4.0', true]);
    await ctx.install();
    await ctx.finished();
    await until(() => ctx.device.available, 'the device to return');
    await until(() => !ctx.device.values.hub_update_available, 'the update to disappear');
    assert.deepEqual(shown(), ['2.4.0 (up to date)', false]);
    // Older firmware, installed with a USB cable.
    ctx.hub.firmware = '2.1.0';
    await until(async () => {
      await ctx.device.hub.poll();
      return ctx.device.values.hub_update_available;
    }, 'the update to be offered again');
    assert.deepEqual(shown(), ['2.1.0 → 2.4.0', true]);
  });

  test('hubs from older versions of the app get the update section', async (t) => {
    const { app, hub } = await setup(t);
    const device = await app.addHub(MAC, hub.host);
    const install = 'button.install_firmware';
    for (const id of ['hub_firmware', 'hub_update_available']) delete device.values[id];
    device.options[install].maintenanceAction = true;
    await device.addFirmwareCapabilities();
    assert.ok(device.hasCapability('hub_firmware') && device.hasCapability('hub_update_available'));
    assert.equal(device.getCapabilityOptions(install).maintenanceAction, false);
  });

  test('a daily check can be turned off', async (t) => {
    const ctx = await prepare(t);
    const count = ctx.app.homey.timers.size;
    await ctx.device.userSaves({ firmware_check: false });
    await until(() => ctx.app.homey.timers.size < count || ctx.app.homey.timers.size === 1, 'the timer to stop');
    assert.deepEqual(ctx.github.urls, []);
  });
});

test('only the right part of a suitable file is sent to the hub', () => {
  const app = createApp('2.4.0');
  const file = createFile(app);
  assert.ok(extractApp(Buffer.concat([file, Buffer.alloc(99)]), '2.4.0').equals(app));
  const unsuitable = { code: 'firmware_unsuitable' };
  assert.throws(() => extractApp(file, '2.5.0'), unsuitable);
  assert.throws(() => extractApp(app, '2.4.0'), unsuitable);
  assert.throws(() => extractApp(file.subarray(0, -50), '2.4.0'), unsuitable);
  assert.throws(() => extractApp(createFile(app, { slot: 0x100000 }), '2.4.0'), unsuitable);
  for (const at of [0, 12, 23, 32, 4000]) {
    const damaged = Buffer.from(file);
    damaged[0x10000 + at] ^= 1;
    assert.throws(() => extractApp(damaged, '2.4.0'), unsuitable, `byte ${at}`);
  }
});

test('versions are compared by number', () => {
  assert.ok(isNewer('2.10.0', '2.9.9'));
  assert.ok(!isNewer('2.3.0', '2.3.0'));
  assert.ok(!isNewer('2.2.9', '2.3.0'));
  assert.throws(() => isNewer('2.3.0', '?'), { code: 'firmware_unknown' });
});
