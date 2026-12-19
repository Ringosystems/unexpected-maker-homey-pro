'use strict';

const { createHash } = require('node:crypto');

const HubError = require('./HubError');

// The published file is made for USB: bootloader, partition table and app in one. Over Wi-Fi the
// hub only accepts the app, so everything around it has to be exactly where it is expected.
const PARTITION_TABLE = 0x8000;
const PARTITION_MAGIC = 0x50aa;
const APP_START = 0x10000;
const APP_SLOT_SIZE = 0x200000;
const APP_SLOTS = { 16: APP_START, 17: APP_START + APP_SLOT_SIZE }; // ota_0 and ota_1
const IMAGE_MAGIC = 0xe9;
const APP_DESCRIPTOR_MAGIC = 0xabcd5432;
const CHIP_ESP32_S3 = 9;
const HEADER_SIZE = 24;
const HASH_SIZE = 32;

/**
 * @param {Buffer} file
 */
function hasExpectedLayout(file) {
  /** @type {Record<number, number>} */
  const slots = {};
  for (let at = PARTITION_TABLE; at + 32 <= APP_START && file.readUInt16LE(at) === PARTITION_MAGIC; at += 32) {
    const [type, subtype] = [file[at + 2], file[at + 3]];
    if (type === 0) slots[subtype] = file.readUInt32LE(at + 8) === APP_SLOT_SIZE ? file.readUInt32LE(at + 4) : -1;
  }
  return Object.keys(slots).length === 2 && Object.entries(APP_SLOTS).every(([id, start]) => slots[id] === start);
}

/**
 * Takes the app out of a published firmware file, and checks that it is complete, that it is made
 * for this hub and that it is the version it claims to be.
 * @param {Buffer} file
 * @param {string} version
 * @returns {Buffer}
 */
function extractApp(file, version) {
  const fail = () => new HubError('firmware_unsuitable');
  if (file.length < APP_START + HEADER_SIZE + HASH_SIZE || !hasExpectedLayout(file)) throw fail();

  const app = file.subarray(APP_START);
  const hasHash = app[23] === 1;
  if (app[0] !== IMAGE_MAGIC || app.readUInt16LE(12) !== CHIP_ESP32_S3 || !hasHash) throw fail();
  if (app.readUInt32LE(HEADER_SIZE + 8) !== APP_DESCRIPTOR_MAGIC) throw fail();

  let end = HEADER_SIZE;
  for (let segment = 0; segment < app[1]; segment += 1) {
    if (end + 8 > app.length) throw fail();
    end += 8 + app.readUInt32LE(end + 4);
  }
  end = (Math.floor(end / 16) + 1) * 16; // Padding, with a checksum in the last byte.
  if (end + HASH_SIZE > app.length || end + HASH_SIZE > APP_SLOT_SIZE) throw fail();

  const hash = createHash('sha256').update(app.subarray(0, end)).digest();
  if (!hash.equals(app.subarray(end, end + HASH_SIZE))) throw fail();
  if (!app.includes(`${version}\0`)) throw fail();
  return app.subarray(0, end + HASH_SIZE);
}

module.exports = { extractApp };
