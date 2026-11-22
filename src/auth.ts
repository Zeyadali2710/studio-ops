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
/** Accepts the current step and one either side for clock drift; returns the matched step, or null. */
export function verifyTotp(secret: string, code: string, at = Date.now()): number | null {
  for (const d of [-1, 0, 1]) if (totp(secret, at + d * 30_000) === code.trim()) return Math.floor((at + d * 30_000) / 30_000);
  return null;
}
const DUMMY = hashPassword('timing-equaliser');
// ponytail: in-memory limiter, resets on restart; move to the DB if Ops runs several API processes.
const failures = new Map<string, number[]>();
const limited = (key: string) => (failures.get(key) ?? []).filter((t) => t > Date.now() - 15 * 60_000).length >= 5;
const fail = (key: string) => failures.set(key, [...(failures.get(key) ?? []).filter((t) => t > Date.now() - 15 * 60_000), Date.now()]);

export async function createUser(sql: Sql, id: string, role: Role, password: string): Promise<{ secret: string; uri: string }> {
  const secret = newTotpSecret();
  await sql`INSERT INTO users (id, role, password_hash, totp_secret) VALUES (${id}, ${role}, ${hashPassword(password)}, ${secret})
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, password_hash = EXCLUDED.password_hash, totp_secret = EXCLUDED.totp_secret`;
  await audit(sql, { actor: 'cli', action: 'user.created', result: 'ok', resource: id, detail: { role } });
  return { secret, uri: `otpauth://totp/Studio%20Ops:${encodeURIComponent(id)}?secret=${secret}&issuer=Studio%20Ops` };
}

export const REMEMBER_SECONDS = 30 * 86_400;

/** One identical failure for unknown user, wrong password or wrong code (no existence oracle). */
export async function login(sql: Sql, id: string, password: string, code: string, ip = 'unknown', remember = false): Promise<{ token: string; session: Session; maxAge: number } | null> {
  if (limited(`id:${id}`) || limited(`ip:${ip}`)) { await audit(sql, { actor: 'auth', action: 'auth.login', result: 'rate_limited' }); return null; }
  const [u] = await sql<{ id: string; role: Role; password_hash: string; totp_secret: string; last_totp_step: string }[]>`SELECT * FROM users WHERE id = ${id}`;
  const pwOk = verifyPassword(password, u?.password_hash ?? DUMMY) && !!u; // unknown users still pay for scrypt
  const step = u ? verifyTotp(u.totp_secret, code) : null;
  const ok = pwOk && step !== null && step > Number(u!.last_totp_step); // each code works once
  await audit(sql, { actor: ok ? u!.id : 'auth', action: 'auth.login', result: ok ? 'ok' : 'denied' });
  if (!ok) { fail(`id:${id}`); fail(`ip:${ip}`); return null; }
  await sql`UPDATE users SET last_totp_step = ${step} WHERE id = ${u!.id}`;
  const token = randomBytes(32).toString('base64url');
  const csrf = randomBytes(24).toString('base64url');
  const maxAge = remember ? REMEMBER_SECONDS : 12 * 3600; // "stay signed in" lasts 30 days from sign-in
  await sql`INSERT INTO sessions (id, user_id, csrf, expires_at) VALUES (${sha256(token)}, ${u!.id}, ${csrf}, now() + ${maxAge}::int * interval '1 second')`;
  return { token, session: { userId: u!.id, role: u!.role, csrf }, maxAge };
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
  accountant: /^\/(overview|finance|audit|handbook|me)(\/|$)/,
  legal: /^\/(overview|compliance|knowledge|handbook|me)(\/|$)/,
  viewer: /^\/(overview|handbook|me)(\/|$)/,
};
export const canOpen = (role: Role, path: string) => ACCESS[role].test(path);
