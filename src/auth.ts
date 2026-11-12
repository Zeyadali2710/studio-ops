/**
 * Dashboard identity (DEC-OPS-005): scrypt passwords, TOTP (RFC 6238) as the
 * second factor, server-side sessions stored as token hashes, per-session CSRF
 * tokens. Roles are enforced on the server for every route and stream.
 */
import { scryptSync, randomBytes, timingSafeEqual, createHmac } from 'node:crypto';
import type { Sql } from './db.ts';
import { audit, sha256 } from './db.ts';

export type Role = 'founder' | 'accountant' | 'legal' | 'viewer';
export interface Session { userId: string; role: Role; csrf: string }

export function hashPassword(pw: string): string {
  const salt = randomBytes(16);
  return `scrypt$${salt.toString('hex')}$${scryptSync(pw, salt, 64).toString('hex')}`;
}
export function verifyPassword(pw: string, stored: string): boolean {
  const [, salt, hash] = stored.split('$');
  if (!salt || !hash) return false;
  const a = scryptSync(pw, Buffer.from(salt, 'hex'), 64);
  return timingSafeEqual(a, Buffer.from(hash, 'hex'));
}

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newTotpSecret(): string { return [...randomBytes(20)].map((b) => B32[b % 32]).join(''); }
function b32decode(s: string): Buffer {
  let bits = ''; for (const c of s.replace(/=+$/, '').toUpperCase()) bits += B32.indexOf(c).toString(2).padStart(5, '0');
  return Buffer.from(bits.match(/.{8}/g)!.map((b) => parseInt(b, 2)));
}
export function totp(secret: string, at = Date.now(), step = 30): string {
  const counter = Buffer.alloc(8); counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / step)));
  const h = createHmac('sha1', b32decode(secret)).update(counter).digest();
  const o = h[h.length - 1]! & 0xf;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Accepts the current step and one step either side for clock drift. */
export function verifyTotp(secret: string, code: string, at = Date.now()): boolean {
  return [-1, 0, 1].some((d) => totp(secret, at + d * 30_000) === code.trim());
}

export async function createUser(sql: Sql, id: string, role: Role, password: string): Promise<{ secret: string; uri: string }> {
  const secret = newTotpSecret();
  await sql`INSERT INTO users (id, role, password_hash, totp_secret) VALUES (${id}, ${role}, ${hashPassword(password)}, ${secret})
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, password_hash = EXCLUDED.password_hash, totp_secret = EXCLUDED.totp_secret`;
  await audit(sql, { actor: 'cli', action: 'user.created', result: 'ok', resource: id, detail: { role } });
  return { secret, uri: `otpauth://totp/Studio%20Ops:${encodeURIComponent(id)}?secret=${secret}&issuer=Studio%20Ops` };
}

/** One identical failure for unknown user, wrong password or wrong code (no existence oracle). */
export async function login(sql: Sql, id: string, password: string, code: string): Promise<{ token: string; session: Session } | null> {
  const [u] = await sql<{ id: string; role: Role; password_hash: string; totp_secret: string }[]>`SELECT * FROM users WHERE id = ${id}`;
  const ok = !!u && verifyPassword(password, u.password_hash) && verifyTotp(u.totp_secret, code);
  await audit(sql, { actor: id.slice(0, 64), action: 'auth.login', result: ok ? 'ok' : 'denied' });
  if (!ok) return null;
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(24).toString('base64url');
  await sql`INSERT INTO sessions (id, user_id, csrf, expires_at) VALUES (${sha256(token)}, ${u!.id}, ${csrf}, now() + interval '12 hours')`;
  return { token, session: { userId: u!.id, role: u!.role, csrf } };
}

export async function sessionFor(sql: Sql, token: string | undefined): Promise<Session | null> {
  if (!token) return null;
  const [s] = await sql<{ user_id: string; role: Role; csrf: string }[]>`SELECT s.user_id, u.role, s.csrf FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ${sha256(token)} AND s.expires_at > now()`;
  return s ? { userId: s.user_id, role: s.role, csrf: s.csrf } : null;
}
export async function logout(sql: Sql, token: string) { await sql`DELETE FROM sessions WHERE id = ${sha256(token)}`; }

/** Which pages each role may open. Fields within pages are further scoped (restricted case data is founder-only). */
export const ACCESS: Record<Role, RegExp> = {
  founder: /.*/,
  accountant: /^\/(overview|finance|audit|me)(\/|$)/,
  legal: /^\/(overview|compliance|knowledge|me)(\/|$)/,
  viewer: /^\/(overview|me)(\/|$)/,
};
export const canOpen = (role: Role, path: string) => ACCESS[role].test(path);
