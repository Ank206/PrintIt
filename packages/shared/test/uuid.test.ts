import { describe, it, expect, vi } from 'vitest';
import { safeRandomUUID } from '../src/utils/uuid.js';

describe('safeRandomUUID Helper', () => {
  const UUID_V4_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

  it('generates a valid RFC 4122 v4 UUID in normal environment', () => {
    const id = safeRandomUUID();
    expect(id).toMatch(UUID_V4_REGEX);
  });

  it('generates a valid RFC 4122 v4 UUID using crypto.getRandomValues when crypto.randomUUID is absent', () => {
    const originalCrypto = globalThis.crypto;
    try {
      // Simulate non-secure context where randomUUID is disabled but getRandomValues remains
      const mockedCrypto = {
        getRandomValues: (arr: Uint8Array) => originalCrypto.getRandomValues(arr),
        randomUUID: undefined,
      } as unknown as Crypto;

      vi.stubGlobal('crypto', mockedCrypto);

      const id = safeRandomUUID();
      expect(id).toMatch(UUID_V4_REGEX);
      expect(id.charAt(14)).toBe('4'); // version 4
      expect(['8', '9', 'a', 'b', '8', '9', 'A', 'B']).toContain(id.charAt(19).toLowerCase()); // variant
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('throws an explicit error when crypto.getRandomValues is unavailable without falling back to Math.random', () => {
    const originalCrypto = globalThis.crypto;
    try {
      // Simulate completely stripped or ancient environment
      vi.stubGlobal('crypto', {
        getRandomValues: undefined,
        randomUUID: undefined,
      });

      expect(() => safeRandomUUID()).toThrow(
        /Secure random number generation is not supported in this environment/
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('enforces that Math.random is strictly banned across all source code', async () => {
    const fs = await import('fs');
    const path = await import('path');

    function scanDir(dir: string): string[] {
      let violations: string[] = [];
      if (!fs.existsSync(dir)) return violations;
      const files = fs.readdirSync(dir);
      for (const file of files) {
        if (['node_modules', 'dist', '.git', '.venv'].includes(file)) continue;
        const fullPath = path.join(dir, file);
        const stat = fs.statSync(fullPath);
        if (stat.isDirectory()) {
          violations = violations.concat(scanDir(fullPath));
        } else if (file.endsWith('.ts') || file.endsWith('.tsx') || file.endsWith('.js')) {
          const content = fs.readFileSync(fullPath, 'utf8');
          if (content.includes('Math.random')) {
            violations.push(fullPath);
          }
        }
      }
      return violations;
    }

    const rootDir = path.resolve(__dirname, '../../../');
    const sharedSrc = path.join(rootDir, 'packages/shared/src');
    const webSrc = path.join(rootDir, 'apps/web/src');

    const violations = [...scanDir(sharedSrc), ...scanDir(webSrc)];
    expect(violations).toEqual([]);
  });
});
