// An error that is safe to show to the caller, with the HTTP status to send.
export class AppError extends Error {
  constructor(status, code, message) {
    super(message);
    this.statusCode = status;
    this.code = code;
  }
}
