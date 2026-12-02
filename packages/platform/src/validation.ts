import type { NextFunction, Request, Response } from 'express';
import type { ZodTypeAny, z } from 'zod';
import { AppError } from './errors.js';

export interface ValidationSchemas {
  body?: ZodTypeAny;
  query?: ZodTypeAny;
  params?: ZodTypeAny;
}

export interface ValidatedRequestData {
  body: unknown;
  query: unknown;
  params: unknown;
}

declare global {
  // Express declaration merging requires a namespace augmentation.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      validated: ValidatedRequestData;
    }
  }
}

export function validate(schemas: ValidationSchemas) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    const errors: Array<{ location: string; issues: unknown }> = [];
    let body: unknown = req.body;
    let query: unknown = req.query;
    let params: unknown = req.params;
    if (schemas.body) {
      const result = schemas.body.safeParse(req.body);
      if (!result.success) errors.push({ location: 'body', issues: result.error.flatten() });
      else body = result.data;
    }
    if (schemas.query) {
      const result = schemas.query.safeParse(req.query);
      if (!result.success) errors.push({ location: 'query', issues: result.error.flatten() });
      else query = result.data;
    }
    if (schemas.params) {
      const result = schemas.params.safeParse(req.params);
      if (!result.success) errors.push({ location: 'params', issues: result.error.flatten() });
      else params = result.data;
    }
    if (errors.length > 0) {
      return next(AppError.badRequest('Request validation failed', errors));
    }
    req.validated = { body, query, params };
    next();
  };
}

export function validatedBody<T extends ZodTypeAny>(req: Request, schema: T): z.infer<T> {
  const result = schema.safeParse(req.validated?.body);
  if (!result.success)
    throw AppError.badRequest('Request validation failed', result.error.flatten());
  return result.data as z.infer<T>;
}

export function validatedQuery<T extends ZodTypeAny>(req: Request, schema: T): z.infer<T> {
  const result = schema.safeParse(req.validated?.query);
  if (!result.success)
    throw AppError.badRequest('Request validation failed', result.error.flatten());
  return result.data as z.infer<T>;
}
