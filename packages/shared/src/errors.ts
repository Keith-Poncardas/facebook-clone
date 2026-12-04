import { ZodError } from 'zod';

export const ERROR_CODES = {
  BAD_REQUEST: 'BAD_REQUEST',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  GONE: 'GONE',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UNSUPPORTED_MEDIA_TYPE: 'UNSUPPORTED_MEDIA_TYPE',
  RATE_LIMITED: 'RATE_LIMITED',
  INTERNAL_SERVER_ERROR: 'INTERNAL_SERVER_ERROR',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];

export interface ApiErrorDetail {
  path: string;
  message: string;
}

export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: ApiErrorDetail[];
    retryAfter?: number;
  };
}

export interface AppErrorOptions {
  statusCode: number;
  code: ErrorCode;
  message: string;
  details?: ApiErrorDetail[];
  headers?: Record<string, string>;
  retryAfter?: number;
  cause?: unknown;
}

export interface SanitizedErrorResult {
  statusCode: number;
  body: ApiErrorBody;
  headers?: Record<string, string>;
}

const GENERIC_INTERNAL_MESSAGE = 'An unexpected error occurred.';

/**
 * Typed application error whose public message and status code are safe to
 * serialize to API clients without exposing internal stack traces or DB details.
 */
export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: ErrorCode;
  public readonly details?: ApiErrorDetail[];
  public readonly headers?: Record<string, string>;
  public readonly retryAfter?: number;

  constructor(options: AppErrorOptions) {
    super(options.message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AppError';
    this.statusCode = options.statusCode;
    this.code = options.code;
    this.details = options.details;
    this.headers = options.headers;
    this.retryAfter = options.retryAfter;
  }

  static badRequest(message = 'Bad request.', details?: ApiErrorDetail[]): AppError {
    return new AppError({ statusCode: 400, code: ERROR_CODES.BAD_REQUEST, message, details });
  }

  static validation(details: ApiErrorDetail[], message = 'Validation failed.'): AppError {
    return new AppError({
      statusCode: 400,
      code: ERROR_CODES.VALIDATION_ERROR,
      message,
      details,
    });
  }

  static unauthorized(message = 'Authentication required.'): AppError {
    return new AppError({ statusCode: 401, code: ERROR_CODES.UNAUTHORIZED, message });
  }

  static forbidden(message = 'You do not have permission to perform this action.'): AppError {
    return new AppError({ statusCode: 403, code: ERROR_CODES.FORBIDDEN, message });
  }

  static notFound(message = 'Resource not found.'): AppError {
    return new AppError({ statusCode: 404, code: ERROR_CODES.NOT_FOUND, message });
  }

  static conflict(message = 'Resource conflict.'): AppError {
    return new AppError({ statusCode: 409, code: ERROR_CODES.CONFLICT, message });
  }

  static gone(message = 'Resource is no longer available.'): AppError {
    return new AppError({ statusCode: 410, code: ERROR_CODES.GONE, message });
  }

  static payloadTooLarge(message = 'Request payload exceeds maximum allowed size.'): AppError {
    return new AppError({ statusCode: 413, code: ERROR_CODES.PAYLOAD_TOO_LARGE, message });
  }

  static unsupportedMediaType(message = 'Unsupported media type.'): AppError {
    return new AppError({ statusCode: 415, code: ERROR_CODES.UNSUPPORTED_MEDIA_TYPE, message });
  }

  static rateLimited(retryAfterSeconds: number, headers?: Record<string, string>): AppError {
    const safeRetryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
    return new AppError({
      statusCode: 429,
      code: ERROR_CODES.RATE_LIMITED,
      message: 'Too many requests. Please try again later.',
      retryAfter: safeRetryAfter,
      headers: {
        ...headers,
        'Retry-After': String(safeRetryAfter),
      },
    });
  }

  static serviceUnavailable(message = 'Service temporarily unavailable.'): AppError {
    return new AppError({ statusCode: 503, code: ERROR_CODES.SERVICE_UNAVAILABLE, message });
  }
}

/**
 * Pure error sanitizer converting AppError, ZodError, or any unknown runtime/DB
 * error into a safe HTTP status and JSON body with zero stack traces, SQL queries,
 * constraint names, or secret values leaked.
 */
export function sanitizeError(error: unknown): SanitizedErrorResult {
  if (error instanceof AppError) {
    const errorPayload: ApiErrorBody['error'] = {
      code: error.code,
      message: error.message,
    };

    if (error.details && error.details.length > 0) {
      errorPayload.details = error.details.map((detail) => ({
        path: detail.path,
        message: detail.message,
      }));
    }

    if (error.retryAfter !== undefined) {
      errorPayload.retryAfter = error.retryAfter;
    }

    return {
      statusCode: error.statusCode,
      body: { error: errorPayload },
      headers: error.headers ? { ...error.headers } : undefined,
    };
  }

  if (error instanceof ZodError) {
    const details: ApiErrorDetail[] = error.issues.map((issue) => ({
      path: issue.path.length > 0 ? issue.path.map(String).join('.') : '_root',
      message: issue.message,
    }));

    return {
      statusCode: 400,
      body: {
        error: {
          code: ERROR_CODES.VALIDATION_ERROR,
          message: 'Validation failed.',
          details,
        },
      },
    };
  }

  return {
    statusCode: 500,
    body: {
      error: {
        code: ERROR_CODES.INTERNAL_SERVER_ERROR,
        message: GENERIC_INTERNAL_MESSAGE,
      },
    },
  };
}
