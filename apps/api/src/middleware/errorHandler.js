import { AppError } from '../lib/AppError.js';

// Errors thrown by express.json() (the body parser), mapped to safe client errors.
const BODY_PARSER_ERRORS = {
  'entity.parse.failed': { status: 400, code: 'INVALID_JSON', message: 'Malformed JSON body' },
  'entity.too.large': { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' },
};

/**
 * Central error handler: the ONE place that turns errors into HTTP responses.
 * Express knows it's an error handler because it takes 4 arguments.
 *
 * Every error response has the same shape:
 *   { error: { code, message, details?, requestId } }
 *
 * @param {{ NODE_ENV: string }} env
 */
export function errorHandler(env) {
  return (err, req, res, next) => {
    // Response already half-sent (e.g. a stream failed midway): let Express close the connection.
    if (res.headersSent) return next(err);

    let status;
    let body;

    if (err instanceof AppError) {
      status = err.status;
      body = { code: err.code, message: err.message, details: err.details };
    } else if (err.name === 'ValidationError' || err.name === 'CastError') {
      // A database-level validation failure: the client sent something bad, not a bug.
      status = 400;
      body = { code: 'VALIDATION_ERROR', message: 'Invalid data' };
    } else if (BODY_PARSER_ERRORS[err.type]) {
      ({ status, ...body } = BODY_PARSER_ERRORS[err.type]);
    } else {
      // Unknown error = a bug. Log everything, tell the client nothing.
      status = 500;
      body = { code: 'INTERNAL_ERROR', message: 'Something went wrong' };
      req.log?.error({ err }, 'Unhandled error');
      // Stack traces help while developing, but are NEVER sent in production (SPEC §6).
      if (env.NODE_ENV === 'development') body.stack = err.stack;
    }

    res.status(status).json({ error: { ...body, requestId: req.id } });
  };
}
