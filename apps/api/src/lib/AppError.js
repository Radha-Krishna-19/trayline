// An error we throw ON PURPOSE, with a known HTTP status and a safe message.
// The central error handler sends these to the client as they are.
// Any OTHER error is treated as a bug: the client only sees a generic 500.
export class AppError extends Error {
  /**
   * @param {object} opts
   * @param {number} opts.status   HTTP status, e.g. 400, 404
   * @param {string} opts.code     machine-readable code, e.g. 'VALIDATION_ERROR'
   * @param {string} opts.message  safe, human-readable message
   * @param {unknown} [opts.details] extra safe info (e.g. which fields failed)
   */
  constructor({ status, code, message, details }) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}
