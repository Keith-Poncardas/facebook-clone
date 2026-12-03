import type { ZodError } from 'zod';

/**
 * Formats Zod environment validation failures into a concise, human-readable
 * error string listing offending variable names and reasons without ever
 * echoing raw environment variable values (preventing secret leakage in logs).
 */
export function formatZodEnvError(scope: string, error: ZodError): string {
  const lines = error.issues.map((issue) => {
    const key = issue.path.length > 0 ? issue.path.join('.') : '(root)';
    return `  - ${key}: ${issue.message}`;
  });

  return `[${scope}] Invalid or missing environment variables:\n${lines.join('\n')}`;
}
