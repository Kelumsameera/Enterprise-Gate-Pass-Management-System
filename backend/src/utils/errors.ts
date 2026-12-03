/** Messages are English templates. The error handler translates them and fills {placeholders} from params. */
export class AppError extends Error {
  status: number;
  code: string;
  details?: unknown;
  params?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: unknown, params?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
    this.params = params;
  }
}
export const notFound = (what = 'Record') => new AppError(404, 'NOT_FOUND', '{what} was not found.', undefined, { what });
export const forbidden = (msg = 'You do not have permission to do this.') => new AppError(403, 'FORBIDDEN', msg);
export const conflict = (msg: string, code = 'CONFLICT', params?: Record<string, unknown>) => new AppError(409, code, msg, undefined, params);
export const invalid = (msg: string, details?: unknown, params?: Record<string, unknown>) => new AppError(422, 'INVALID', msg, details, params);
