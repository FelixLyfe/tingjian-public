export class OperationError extends Error {
  constructor(public statusCode: number, message: string) { super(message); }
}
