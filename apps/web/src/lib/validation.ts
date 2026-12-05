import type { z } from 'zod';
import {
  changePasswordSchema,
  emailSchema,
  forgotPasswordSchema,
  passwordSchema,
  personNameSchema,
  phoneSchema,
  registerSchema,
  resetPasswordSchema,
  signInSchema,
  updateProfileSchema,
} from '@khat/contracts';

export {
  changePasswordSchema,
  emailSchema,
  forgotPasswordSchema,
  passwordSchema,
  personNameSchema,
  phoneSchema,
  registerSchema,
  resetPasswordSchema,
  signInSchema,
  updateProfileSchema,
};

export type FieldErrors<T extends Record<string, unknown>> = Partial<Record<keyof T, string>>;

export function validateForm<T extends Record<string, unknown>>(
  schema: z.ZodType<T>,
  values: unknown,
): { success: true; data: T } | { success: false; errors: FieldErrors<T> } {
  const result = schema.safeParse(values);
  if (result.success) {
    return { success: true, data: result.data };
  }
  const errors: FieldErrors<T> = {};
  for (const issue of result.error.issues) {
    const field = issue.path[0] as keyof T | undefined;
    if (field && !errors[field]) {
      errors[field] = issue.message;
    }
  }
  return { success: false, errors };
}
