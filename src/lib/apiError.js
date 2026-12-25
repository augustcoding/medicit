export class ApiError extends Error {
  constructor(message, code = 'ERROR', retryAfterSeconds = null) {
    super(message);
    this.name = 'ApiError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}
