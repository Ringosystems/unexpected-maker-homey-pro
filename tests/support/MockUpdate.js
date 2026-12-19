'use strict';

const { createHash } = require('node:crypto');
const dgram = require('node:dgram');
const net = require('node:net');

/** A firmware app in the format of the ESP32-S3, with the given version in it. */
function createApp(version, size = 40000) {
  const data = Buffer.alloc(size, 0x5a);
  data.writeUInt32LE(0xabcd5432, 0);
  data.write(`${version}\0`, 300, 'latin1');
  const header = Buffer.alloc(32);
  header[0] = 0xe9;
  header[1] = 1; // One segment.
  header.writeUInt16LE(9, 12);
  header[23] = 1; // A hash is appended.
  header.writeUInt32LE(size, 28);
  const body = Buffer.concat([header, data]);
  const padded = Buffer.concat([body, Buffer.alloc((Math.floor(body.length / 16) + 1) * 16 - body.length)]);
  return Buffer.concat([padded, createHash('sha256').update(padded).digest()]);
}

/** The file as it is published: bootloader, partition table and app. */
function createFile(app, { slot = 0x200000 } = {}) {
  const start = Buffer.alloc(0x10000, 0xff);
  [[1, 2, 0x9000, 0x5000], [0, 16, 0x10000, slot], [0, 17, 0x210000, slot]].forEach(([type, subtype, at, size], i) => {
    const entry = start.subarray(0x8000 + i * 32);
    entry.writeUInt16LE(0x50aa, 0);
    entry[2] = type;
    entry[3] = subtype;
    entry.writeUInt32LE(at, 4);
    entry.writeUInt32LE(size, 8);
  });
  return Buffer.concat([start, app]);
}

/** Stands in for GitHub. Change `file` or `digest` to simulate a tampered release. */
function createGitHub(version, file) {
  const github = {
    file,
    version,
    digest: `sha256:${createHash('sha256').update(file).digest('hex')}`,
    online: true,
    urls: [],
    releases: () => [{
      tag_name: `firmware-v${github.version}`,
      assets: [{
        id: 7, name: `smart-usb-hub-${github.version}.bin`, size: file.length, digest: github.digest,
      }],
    }],
    fetch: async (url) => {
      github.urls.push(url);
      if (!github.online) throw new TypeError('fetch failed');
      const body = github.file;
      return {
        ok: true,
        json: async () => structuredClone(github.releases()),
        arrayBuffer: async () => body.buffer.slice(body.byteOffset, body.byteOffset + body.length),
      };
    },
  };
  return github;
}

/**
 * Accepts updates like ArduinoOTA does on the hub. `fault` makes it misbehave.
 * @param {import('./MockHub')} hub
 */
async function acceptUpdates(hub, { fault = '', ignoreInvitations = 0 } = {}) {
  const updates = { invitations: 0, installed: 0, port: 0 };
  const udp = dgram.createSocket('udp4');
  let busy = false;

  async function restart(image) {
    await hub.stop();
    if (fault === 'gone') return;
    for (const port of hub.ports) port.enabled = port.mode === 'boot';
    if (fault !== 'rollback') hub.firmware = /\d+\.\d+\.\d+(?=\0)/.exec(image.toString('latin1'))[0];
    setTimeout(() => {
      hub.start().catch(() => {});
    }, 40);
  }

  udp.on('message', (message, from) => {
    updates.invitations += 1;
    if (busy || fault === 'silent' || updates.invitations <= ignoreInvitations) return;
    const [, port, size, md5] = /^0 (\d+) (\d+) ([0-9a-f]{32})\n$/.exec(message.toString());
    busy = true;
    udp.send('OK', from.port, from.address);
    const chunks = [];
    let total = 0;
    const socket = net.connect(Number(port), from.address);
    socket.on('error', () => {});
    socket.on('close', () => {
      busy = false;
    });
    socket.on('data', (data) => {
      chunks.push(data);
      total += data.length;
      if (fault === 'drop' && total > Number(size) / 2) {
        socket.destroy();
        return;
      }
      if (fault === 'stall' && total > Number(size) / 2) return;
      socket.write(String(data.length));
      if (total < Number(size)) return;
      const image = Buffer.concat(chunks);
      if (fault === 'checksum' || createHash('md5').update(image).digest('hex') !== md5) {
        socket.end('MD5 Check Failed\r\n');
        return;
      }
      socket.end('OK');
      updates.installed += 1;
      restart(image).catch(() => {});
    });
  });

  await new Promise((resolve) => {
    udp.bind(0, hub.host, () => resolve(undefined));
  });
  updates.port = udp.address().port;
  updates.stop = () => udp.close();
  return updates;
}

module.exports = {
  acceptUpdates, createApp, createFile, createGitHub,
};
