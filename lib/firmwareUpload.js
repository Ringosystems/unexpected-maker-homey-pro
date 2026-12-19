'use strict';

const { createHash } = require('node:crypto');
const dgram = require('node:dgram');
const { EventEmitter, once } = require('node:events');
const net = require('node:net');

const HubError = require('./HubError');

const CHUNK_SIZE = 1024;
const COMMAND_FLASH = 0;
const DEFAULT_TIMING = {
  inviteMs: 3000,
  inviteAttempts: 5,
  connectMs: 15000,
  chunkMs: 15000,
  finishMs: 60000,
};

/**
 * Sends firmware to the hub with the ArduinoOTA protocol, the same way as the maker's own tools:
 * Homey invites the hub over UDP, the hub connects back over TCP and confirms every chunk.
 *
 * The hub writes to a spare slot and only switches to it once everything has arrived and the
 * checksum is right. When this stops halfway, the hub keeps its current firmware.
 *
 * @param {object} options
 * @param {string} options.address
 * @param {number} options.port
 * @param {Buffer} options.image
 * @param {AbortSignal} options.signal
 * @param {(percent: number) => void} options.onProgress
 * @param {Partial<typeof DEFAULT_TIMING>} [options.timing]
 */
async function uploadFirmware({
  address, port, image, signal, onProgress, timing = {},
}) {
  const times = { ...DEFAULT_TIMING, ...timing };
  const server = net.createServer();
  const udp = dgram.createSocket('udp4');
  /** @type {net.Socket[]} Only the first connection is used. */
  const sockets = [];
  const changes = new EventEmitter();
  const changed = () => changes.emit('change');
  const state = {
    invitation: 'sent', closed: false, received: 0, reply: '',
  };

  server.on('connection', (socket) => {
    socket.on('error', () => {}); // Followed by `close`.
    if (sockets.length) {
      socket.destroy();
      return;
    }
    sockets.push(socket);
    socket.setNoDelay(true);
    socket.on('data', (data) => {
      state.received += data.length;
      state.reply = (state.reply + data.toString('latin1')).slice(-200);
      changed();
    });
    socket.on('close', () => {
      state.closed = true;
      changed();
    });
    changed();
  });
  udp.on('message', (message) => {
    state.invitation = message.toString('latin1').trim() === 'OK' ? 'accepted' : 'refused';
    changed();
  });
  udp.on('error', () => {}); // An invitation that is not answered is repeated.

  /**
   * @param {() => boolean} condition
   * @param {number} ms
   * @returns {Promise<boolean>} False when it took too long.
   */
  const until = async (condition, ms) => {
    const stop = AbortSignal.any([signal, AbortSignal.timeout(ms)]);
    while (!condition() && !stop.aborted) await once(changes, 'change', { signal: stop }).catch(() => {});
    if (signal.aborted) throw new HubError('update_interrupted');
    return condition();
  };

  try {
    server.listen(0);
    await once(server, 'listening');
    const { port: localPort } = /** @type {net.AddressInfo} */ (server.address());
    const md5 = createHash('md5').update(image).digest('hex');

    const answered = () => state.invitation !== 'sent' || sockets.length > 0;
    for (let attempt = 0; attempt < times.inviteAttempts && !answered(); attempt += 1) {
      udp.send(`${COMMAND_FLASH} ${localPort} ${image.length} ${md5}\n`, port, address, () => {});
      await until(answered, times.inviteMs);
    }
    if (state.invitation === 'refused' || !answered()) throw new HubError('update_refused');
    if (!await until(() => sockets.length > 0, times.connectMs)) throw new HubError('update_refused');

    for (let end = 0; end < image.length;) {
      const start = end;
      const before = state.received;
      end = Math.min(start + CHUNK_SIZE, image.length);
      sockets[0].write(image.subarray(start, end));
      const confirmed = await until(() => state.received > before || state.closed, times.chunkMs);
      if (!confirmed || (state.closed && end < image.length)) throw new HubError('update_interrupted');
      onProgress(Math.floor((end / image.length) * 100));
    }

    // The confirmations are numbers; the final answer is `OK` or a description of an error.
    const finished = () => /[A-Z]/i.test(state.reply);
    await until(() => finished() || state.closed, times.finishMs);
    // Without an answer the hub may still have restarted; its version will tell.
    if (finished() && !state.reply.includes('OK')) throw new HubError('update_interrupted');
  } finally {
    for (const socket of sockets) socket.destroy();
    server.close();
    udp.close();
  }
}

module.exports = { uploadFirmware };
