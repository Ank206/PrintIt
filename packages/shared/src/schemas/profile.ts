import { z } from 'zod';

// Username: 3 to 30 characters, alphanumeric and underscore only
export const USERNAME_REGEX = /^[a-zA-Z0-9_]{3,30}$/;

export const usernameSchema = z
  .string()
  .trim()
  .min(3, 'Username must be at least 3 characters')
  .max(30, 'Username cannot exceed 30 characters')
  .regex(
    USERNAME_REGEX,
    'Username may only contain letters, numbers, and underscores (no spaces or symbols)'
  );

// Display Name: 2 to 50 characters, printed on sheets, must be clean and printable
export const displayNameSchema = z
  .string()
  .trim()
  .min(2, 'Display name must be at least 2 characters')
  .max(50, 'Display name cannot exceed 50 characters')
  .refine((val) => !/[\r\n\t]/.test(val), {
    message: 'Display name cannot contain newline or tab characters',
  });

// Optional Phone: E.164 or common phone formats (e.g. +1234567890 or +91 98765 43210)
export const phoneSchema = z
  .string()
  .trim()
  .max(20, 'Phone number is too long')
  .regex(
    /^\+?[0-9\s\-()]{7,20}$/,
    'Phone number must be valid format (e.g. +1 555-123-4567 or +91 9876543210)'
  )
  .optional()
  .nullable()
  .or(z.literal(''));

export const onboardingProfileSchema = z.object({
  username: usernameSchema,
  displayName: displayNameSchema,
  phone: phoneSchema.transform((val) => (val === '' ? null : val)),
});

export const userProfileSchema = onboardingProfileSchema;

export const updateProfileSchema = z.object({
  displayName: displayNameSchema.optional(),
  phone: phoneSchema.transform((val) => (val === '' ? null : val)),
});

export type OnboardingProfileInput = z.infer<typeof onboardingProfileSchema>;
export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
