import { AppError } from '../lib/AppError.js';

// Runs only if no route matched. Turns "no route" into our standard JSON error.
export function notFound(_req, _res, next) {
  next(new AppError({ status: 404, code: 'NOT_FOUND', message: 'Route not found' }));
}
