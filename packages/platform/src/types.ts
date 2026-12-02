import type { AccessTokenClaims, InternalIdentity } from './auth.js';

declare global {
  // Express declaration merging requires a namespace augmentation.
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      auth?: AccessTokenClaims;
      internal?: InternalIdentity;
    }
  }
}

export {};
