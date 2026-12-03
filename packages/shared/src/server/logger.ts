export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

export interface LogEntry {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  meta?: Record<string, unknown>;
}

export interface Logger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export interface CreateLoggerOptions {
  minLevel?: LogLevel;
  includeStack?: boolean;
  write?: (line: string, level: LogLevel) => void;
}

const LOG_LEVEL_WEIGHT: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const SENSITIVE_KEY_SUBSTRINGS = [
  'password',
  'secret',
  'token',
  'authorization',
  'cookie',
  'apikey',
  'api_key',
  'credential',
  'privatekey',
  'private_key',
  'sessiontoken',
] as const;

const URL_CREDENTIALS_REGEX = /([a-z][a-z0-9+.-]*:\/\/)([^/\s@]+)@/gi;

export function redactUrlCredentials(value: string): string {
  return value.replace(URL_CREDENTIALS_REGEX, '$1***@');
}

function isSensitiveKey(key: string): boolean {
  const normalized = key.toLowerCase();
  return SENSITIVE_KEY_SUBSTRINGS.some((pattern) => normalized.includes(pattern));
}

function sanitizeValue(
  value: unknown,
  includeStack: boolean,
  seen: WeakSet<object>,
): unknown {
  if (typeof value === 'string') {
    return redactUrlCredentials(value);
  }

  if (
    value === null ||
    value === undefined ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  ) {
    return value;
  }

  if (typeof value === 'bigint') {
    return value.toString();
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof Error) {
    const serialized: Record<string, unknown> = {
      name: value.name,
      message: redactUrlCredentials(value.message),
    };

    const errorWithCode = value as Error & { code?: unknown };
    if (typeof errorWithCode.code === 'string' || typeof errorWithCode.code === 'number') {
      serialized.code = errorWithCode.code;
    }

    if (includeStack && typeof value.stack === 'string') {
      serialized.stack = redactUrlCredentials(value.stack);
    }

    return serialized;
  }

  if (typeof value === 'object') {
    if (seen.has(value)) {
      return '[Circular]';
    }
    seen.add(value);

    if (Array.isArray(value)) {
      return value.map((item) => sanitizeValue(item, includeStack, seen));
    }

    const result: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      if (isSensitiveKey(key)) {
        result[key] = '[REDACTED]';
      } else {
        result[key] = sanitizeValue(entry, includeStack, seen);
      }
    }
    return result;
  }

  return String(value);
}

/**
 * Recursively clones and redacts sensitive keys and embedded URL credentials
 * from arbitrary metadata objects before serialization.
 */
export function redactSensitiveData<T>(value: T, includeStack = false): unknown {
  return sanitizeValue(value, includeStack, new WeakSet<object>());
}

function defaultWrite(line: string, level: LogLevel): void {
  if (level === 'error' || level === 'warn') {
    process.stderr.write(`${line}\n`);
  } else {
    process.stdout.write(`${line}\n`);
  }
}

export function createLogger(service: string, options: CreateLoggerOptions = {}): Logger {
  const minLevel =
    options.minLevel ?? (process.env.NODE_ENV === 'development' ? 'debug' : 'info');
  const includeStack = options.includeStack ?? process.env.NODE_ENV !== 'production';
  const write = options.write ?? defaultWrite;

  function emit(level: LogLevel, message: string, meta?: Record<string, unknown>): void {
    if (LOG_LEVEL_WEIGHT[level] < LOG_LEVEL_WEIGHT[minLevel]) {
      return;
    }

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      service,
      message: redactUrlCredentials(message),
    };

    if (meta && Object.keys(meta).length > 0) {
      entry.meta = redactSensitiveData(meta, includeStack) as Record<string, unknown>;
    }

    write(JSON.stringify(entry), level);
  }

  return {
    debug: (message, meta) => emit('debug', message, meta),
    info: (message, meta) => emit('info', message, meta),
    warn: (message, meta) => emit('warn', message, meta),
    error: (message, meta) => emit('error', message, meta),
  };
}
