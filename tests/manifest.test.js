'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { normalizeAddress } = require('../lib/HubClient');
const { startApp } = require('./support/homey');
const locale = require('../locales/en.json');

const ROOT = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8');
const ids = (folder) => fs.readdirSync(path.join(ROOT, folder)).map((file) => path.basename(file, '.json')).sort();

test('every Flow card in the manifest has a listener, and the other way around', async (t) => {
  const app = await startApp();
  t.after(() => app.stop());
  const registered = Object.values(app.homey.cards).filter((card) => card.run).map((card) => card.id).sort();
  assert.deepEqual(registered, [...ids('.homeycompose/flow/actions'), ...ids('.homeycompose/flow/conditions')].sort());
  const source = read('drivers/port/device.js') + read('lib/FirmwareUpdater.js');
  for (const id of ids('.homeycompose/flow/triggers')) assert.ok(source.includes(`'${id}'`), id);
});

test('every custom capability is used', () => {
  const used = ['hub', 'port'].flatMap((id) => JSON.parse(read(`drivers/${id}/driver.compose.json`)).capabilities);
  for (const id of ids('.homeycompose/capabilities')) assert.ok(used.includes(id), id);
});

test('every error has a message, and every message is used', () => {
  const source = fs.readdirSync(path.join(ROOT, 'lib')).map((file) => read(`lib/${file}`)).join('') + read('app.js');
  const codes = [...source.matchAll(/new HubError\((.*?)[,)]/g)].flatMap(([, code]) => [...code.matchAll(/'(\w+)'/g)].map(([, id]) => id));
  assert.deepEqual([...new Set(codes)].sort(), Object.keys(locale.errors).sort());
});

test('both drivers share the same pairing view, with texts that exist', () => {
  const view = read('drivers/hub/pair/search.html');
  assert.equal(view, read('drivers/port/pair/search.html'));
  const statuses = ['all_added', 'not_found', 'ports_added', 'hub_first', 'hub_offline'];
  const drivers = read('drivers/hub/driver.js') + read('drivers/port/driver.js');
  for (const status of statuses) assert.ok(drivers.includes(`'${status}'`), status);
  const used = [
    'port', ...statuses, ...statuses.map((status) => `${status}_title`),
    ...[...(view + read('drivers/hub/pair/add_hub.html')).matchAll(/pair\.(\w+)/g)].map(([, key]) => key),
  ];
  assert.deepEqual([...new Set(used)].sort(), Object.keys(locale.pair).sort());
});

test('addresses are cleaned up and checked', () => {
  const valid = {
    'usb-hub.local': 'usb-hub.local', ' HTTP://USB-Hub.local/ ': 'usb-hub.local', '192.168.1.20': '192.168.1.20', desk: 'desk',
  };
  for (const [input, output] of Object.entries(valid)) assert.equal(normalizeAddress(input), output);
  for (const input of ['', '-', '...', 'a..b', '999.1.1.1', '192.168.1', 'hub:8080', '::1', 'a/b', 'https://hub', null]) {
    assert.throws(() => normalizeAddress(input), { code: 'invalid_address' }, String(input));
  }
});

test('images have the sizes that the Homey App Store requires', () => {
  const size = (file) => {
    const png = fs.readFileSync(path.join(ROOT, file));
    assert.equal(png.toString('latin1', 1, 4), 'PNG', file);
    return [png.readUInt32BE(16), png.readUInt32BE(20)];
  };
  const square = { small: [75, 75], large: [500, 500], xlarge: [1000, 1000] };
  const wide = { small: [250, 175], large: [500, 350], xlarge: [1000, 700] };
  for (const [name, expected] of Object.entries(wide)) assert.deepEqual(size(`assets/images/${name}.png`), expected);
  for (const driver of ['hub', 'port']) {
    for (const [name, expected] of Object.entries(square)) {
      assert.deepEqual(size(`drivers/${driver}/assets/images/${name}.png`), expected);
    }
  }
});

test('the version is the same everywhere and has a changelog', () => {
  const { version } = JSON.parse(read('.homeycompose/app.json'));
  assert.equal(JSON.parse(read('package.json')).version, version);
  assert.equal(JSON.parse(read('app.json')).version, version);
  assert.ok(JSON.parse(read('.homeychangelog.json'))[version].en);
});

test('the store text is plain text without links', () => {
  const text = read('README.txt');
  assert.doesNotMatch(text, /https?:|www\.|\*\*|^[#\-*]/m);
  assert.ok(text.trim().split(/\n\s*\n/).length <= 2);
});

test('the README and the Flow documentation list every Flow card', () => {
  const { flow } = JSON.parse(read('app.json'));
  const cards = Object.values(flow).flat();
  for (const file of ['README.md', 'docs/FLOWS.md']) {
    const text = read(file);
    for (const { title } of cards) {
      const name = title.en.replace(/!\{\{(.+?)\|(.+?)\}\}/, '$1 / $2');
      assert.ok(text.includes(name), `${file} does not list "${name}"`);
    }
  }
  assert.ok(read('README.md').includes(`adds ${cards.length} Flow cards`));
});

test('the Homey CLI does not mistake this for a TypeScript app', () => {
  // With this dependency the CLI compiles the app, which fails without `npm install`.
  assert.equal(JSON.parse(read('package.json')).devDependencies.typescript, undefined);
});
