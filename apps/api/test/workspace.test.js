// Smoke test: proves npm workspaces linked @trayline/shared into the api package.
// If this fails, the monorepo wiring is broken, not your code.
import { describe, it, expect } from 'vitest';
import { ROLES } from '@trayline/shared';

describe('api workspace', () => {
  it('can import from @trayline/shared', () => {
    expect(ROLES.CUSTOMER).toBe('customer');
  });
});
