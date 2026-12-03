import { describe, expect, it } from 'vitest';
import { DB_PACKAGE_READY } from '../index.js';

describe('@repo/db scaffold', () => {
  it('exports baseline readiness flag', () => {
    expect(DB_PACKAGE_READY).toBe(true);
  });
});
