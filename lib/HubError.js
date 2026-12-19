'use strict';

/**
 * An error with a stable code. The code maps to a message in /locales (`errors.<code>`),
 * so users always see a readable explanation instead of a technical one.
 */
class HubError extends Error {

  /**
   * @param {string} code
   * @param {Record<string, string | number>} [tags] Values for the translated message.
   * @param {unknown} [cause]
   */
  constructor(code, tags = {}, cause = undefined) {
    super(code, { cause });
    this.name = 'HubError';
    this.code = code;
    this.tags = tags;
  }

}

module.exports = HubError;
