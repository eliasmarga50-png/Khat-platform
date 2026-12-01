import type { AccessTokenClaims, InternalIdentity } from './auth.js';

declare global {
  namespace Express {
    interface Request {
      auth?: AccessTokenClaims;
      internal?: InternalIdentity;
    }
  }
}

export {};
