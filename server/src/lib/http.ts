export class HttpError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code?: string,
  ) {
    super(message);
  }
}

export const badRequest = (msg: string, code?: string) => new HttpError(400, msg, code);
export const unauthorized = (msg = 'Please sign in.', code = 'unauthorized') => new HttpError(401, msg, code);
export const forbidden = (msg = 'You do not have permission to do that.', code = 'forbidden') => new HttpError(403, msg, code);
export const notFound = (msg = 'Not found.') => new HttpError(404, msg, 'not_found');
export const conflict = (msg: string, code = 'conflict') => new HttpError(409, msg, code);
