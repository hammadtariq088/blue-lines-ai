export class HttpError extends Error {
    constructor(public status: number, message: string, public readonly details?: Record<string, unknown>) { super(message); }
}
