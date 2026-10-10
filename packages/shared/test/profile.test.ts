import { describe, it, expect } from 'vitest';
import {
  onboardingProfileSchema,
  updateProfileSchema,
  usernameSchema,
  displayNameSchema,
} from '../src/schemas/profile.js';

describe('Profile Validation Schemas', () => {
  it('accepts a valid onboarding profile', () => {
    const input = {
      username: 'asha_kapoor',
      displayName: 'Asha Kapoor',
      phone: '+91 98765 43210',
    };
    const parsed = onboardingProfileSchema.parse(input);
    expect(parsed.username).toBe('asha_kapoor');
    expect(parsed.displayName).toBe('Asha Kapoor');
    expect(parsed.phone).toBe('+91 98765 43210');
  });

  it('allows onboarding without an optional phone number', () => {
    const input = {
      username: 'johndoe',
      displayName: 'John Doe',
      phone: '',
    };
    const parsed = onboardingProfileSchema.parse(input);
    expect(parsed.phone).toBeNull();
  });

  it('rejects invalid usernames', () => {
    expect(() => usernameSchema.parse('ab')).to.throw(); // too short (<3)
    expect(() => usernameSchema.parse('user name')).to.throw(); // spaces
    expect(() => usernameSchema.parse('user@domain')).to.throw(); // special chars
    expect(() => usernameSchema.parse('a'.repeat(31))).to.throw(); // too long (>30)
  });

  it('rejects invalid display names', () => {
    expect(() => displayNameSchema.parse('A')).to.throw(); // too short (<2)
    expect(() => displayNameSchema.parse('   ')).to.throw(); // whitespace only
    expect(() => displayNameSchema.parse('Asha\nKapoor')).to.throw(); // control characters
    expect(() => displayNameSchema.parse('A'.repeat(51))).to.throw(); // too long (>50)
  });

  it('validates profile updates without allowing username mutation', () => {
    const update = {
      displayName: 'Asha K.',
      phone: '+1 555-0199',
    };
    const parsed = updateProfileSchema.parse(update);
    expect(parsed.displayName).toBe('Asha K.');
    expect(parsed.phone).toBe('+1 555-0199');
    expect((parsed as Record<string, unknown>).username).toBeUndefined();
  });
});
