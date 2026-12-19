'use strict';

const { createHash } = require('node:crypto');
const dgram = require('node:dgram');
const { once } = require('node:events');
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
  let wake = () => {};
  let invitation = 'sent';
  let closed = false;
  let received = 0;
  let reply = '';

  server.on('connection', (socket) => {
    socket.on('error', () => {}); // Followed by `close`.
    if (sockets.length) {
      socket.destroy();
      return;
    }
    sockets.push(socket);
    socket.setNoDelay(true);
    socket.on('data', (data) => {
      received += data.length;
      reply = (reply + data.toString('latin1')).slice(-200);
      wake();
    });
    socket.on('close', () => {
      closed = true;
      wake();
    });
    wake();
  });
  udp.on('message', (message) => {
    invitation = message.toString('latin1').trim() === 'OK' ? 'accepted' : 'refused';
    wake();
  });
  udp.on('error', () => {}); // An invitation that is not answered is repeated.
  const onAbort = () => wake();
  signal.addEventListener('abort', onAbort);

  /**
   * @param {() => boolean} condition
   * @param {number} ms
   * @returns {Promise<boolean>} False when it took too long.
   */
  const until = async (condition, ms) => {
    let expired = false;
    const timer = setTimeout(() => {
      expired = true;
      wake();
    }, ms);
    while (!condition() && !expired && !signal.aborted) {
      await new Promise((resolve) => {
        wake = () => resolve(undefined);
      });
    }
    clearTimeout(timer);
    if (signal.aborted) throw new HubError('update_interrupted');
    return condition();
  };

  try {
    server.listen(0);
    await once(server, 'listening');
    const { port: localPort } = /** @type {net.AddressInfo} */ (server.address());
    const md5 = createHash('md5').update(image).digest('hex');

    const answered = () => invitation !== 'sent' || sockets.length > 0;
    for (let attempt = 0; attempt < times.inviteAttempts && !answered(); attempt += 1) {
      udp.send(`${COMMAND_FLASH} ${localPort} ${image.length} ${md5}\n`, port, address, () => {});
      await until(answered, times.inviteMs);
    }
    if (invitation === 'refused' || !answered()) throw new HubError('update_refused');
    if (!await until(() => sockets.length > 0, times.connectMs)) throw new HubError('update_refused');

    for (let end = 0; end < image.length;) {
      const start = end;
      const before = received;
      end = Math.min(start + CHUNK_SIZE, image.length);
      sockets[0].write(image.subarray(start, end));
      const confirmed = await until(() => received > before || closed, times.chunkMs);
      if (!confirmed || (closed && end < image.length)) throw new HubError('update_interrupted');
      onProgress(Math.floor((end / image.length) * 100));
    }

    // The confirmations are numbers; the final answer is `OK` or a description of an error.
    const finished = () => /[A-Z]/i.test(reply);
    await until(() => finished() || closed, times.finishMs);
    // Without an answer the hub may still have restarted; its version will tell.
    if (finished() && !reply.includes('OK')) throw new HubError('update_interrupted');
  } finally {
    signal.removeEventListener('abort', onAbort);
    for (const socket of sockets) socket.destroy();
    server.close();
    udp.close();
  }
}

module.exports = { uploadFirmware };
