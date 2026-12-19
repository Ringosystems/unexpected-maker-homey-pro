'use strict';

const HubError = require('./HubError');

/**
 * Turns an error into one that can be shown to the user, in their own language.
 * @param {any} homey
 * @param {unknown} err
 * @returns {Error}
 */
function translateError(homey, err) {
  if (!(err instanceof HubError)) return err instanceof Error ? err : new Error(String(err));
  return new Error(homey.__(`errors.${err.code}`, err.tags) || err.code, { cause: err });
}

/**
 * Wraps a listener so that its errors are translated.
 * @template {(...args: any[]) => any} T
 * @param {any} homey
 * @param {T} listener
 * @returns {(...args: Parameters<T>) => Promise<Awaited<ReturnType<T>>>}
 */
function withTranslatedErrors(homey, listener) {
  return async (...args) => {
    try {
      return await listener(...args);
    } catch (err) {
      throw translateError(homey, err);
    }
  };
}

module.exports = { translateError, withTranslatedErrors };
