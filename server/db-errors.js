// Shared by the local and cloud database drivers. Kept in its own file to avoid a circular import
// between db.js (dispatcher, re-exports AppError) and db-cloud.js (uses AppError).
export class AppError extends Error {
  constructor(status, message, fields) {
    super(message);
    this.status = status;
    this.fields = fields;
  }
}
