import { ERROR_HTTP_STATUS } from "@agentic-markets/api-types";
import type { ApiError, ErrorCode } from "@agentic-markets/api-types";

/** An error the API answers with: the code picks the HTTP status (docs/api.md, section 1.3). */
export class ApiException extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ApiException";
    this.status = ERROR_HTTP_STATUS[code];
  }

  body(): ApiError {
    return { error: { code: this.code, message: this.message, ...(this.details ? { details: this.details } : {}) } };
  }
}

export const notFound = (resource: string, message: string, details: Record<string, unknown> = {}) => new ApiException("not_found", message, { resource, ...details });
export const badRequest = (field: string, message: string) => new ApiException("bad_request", message, { field });
