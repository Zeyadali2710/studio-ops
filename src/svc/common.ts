import type { Role } from '../auth.ts';

/** The signed-in human behind a mutation. Services never accept an actor from request bodies. */
export interface Actor { userId: string; role: Role }

/** A refused operation: `code` is stable for clients, `status` is the HTTP status the route maps it to. */
export class SvcError extends Error {
  code: string; status: number;
  constructor(code: string, message: string, status = 409) { super(message); this.code = code; this.status = status; }
}
export const forbidden = () => new SvcError('forbidden', 'Your role cannot do this.', 404);
export const notFound = (what: string) => new SvcError('not_found', `${what} not found.`, 404);

/** Result of every mutation. `changed:false` means the request was a replay or already true: nothing was written or audited. */
export interface Mutation { ok: true; changed: boolean; id: string }
