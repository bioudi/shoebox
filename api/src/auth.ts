/**
 * Accounts and sessions.
 *
 * - Passwords: argon2id via Bun.password.
 * - Sessions: a random 256-bit token in an HttpOnly cookie. Only its SHA-256 is stored, so a
 *   leaked database can't be used to sign in.
 * - Cross-site requests: SameSite=Lax cookies plus an Origin check on every write.
 * - Brute force: failed sign-ins are rate-limited per client and per username.
 */
import { db } from "./db";
import { HttpError } from "./media";

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id             TEXT PRIMARY KEY,
    username       TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash  TEXT NOT NULL,
    created_at     TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash  TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    created_at  TEXT NOT NULL,
    expires_at  TEXT NOT NULL,
    user_agent  TEXT
  );
  CREATE INDEX IF NOT EXISTS sessions_user ON sessions (user_id);
`);

export type User = { id: string; username: string };

const COOKIE = "shoebox_session";
const SESSION_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
export const MIN_PASSWORD = 10;

// Verifying against this when the username doesn't exist keeps response times the same,
// so sign-in can't be used to discover which usernames exist.
const dummyHash = await Bun.password.hash("not-a-real-password-just-for-timing");

const sha256 = (s: string) => new Bun.CryptoHasher("sha256").update(s).digest("hex");

export function userCount() {
  return db.query<{ n: number }, []>("SELECT COUNT(*) AS n FROM users").get()!.n;
}

export function validateCredentials(username: unknown, password: unknown) {
  if (typeof username !== "string" || !/^[a-zA-Z0-9._-]{1,64}$/.test(username.trim())) {
    throw new HttpError(400, "Use 1–64 letters, numbers, dots, dashes or underscores for the username.");
  }
  validatePassword(password);
  return { username: username.trim(), password: password as string };
}

export function validatePassword(password: unknown): asserts password is string {
  if (typeof password !== "string" || password.length < MIN_PASSWORD) {
    throw new HttpError(400, `Use a password of at least ${MIN_PASSWORD} characters.`);
  }
  if (password.length > 1024) throw new HttpError(400, "That password is too long.");
}

export async function createUser(username: string, password: string): Promise<User> {
  const id = crypto.randomUUID();
  try {
    db.run("INSERT INTO users VALUES (?, ?, ?, ?)", [id, username, await Bun.password.hash(password), new Date().toISOString()]);
  } catch {
    throw new HttpError(409, "That username is taken.");
  }
  return { id, username };
}

export async function setPassword(userId: string, password: string) {
  db.run("UPDATE users SET password_hash = ? WHERE id = ?", [await Bun.password.hash(password), userId]);
}

/** Returns the user if the password matches. Always takes the same time either way. */
export async function verifyPassword(username: string, password: string): Promise<User | null> {
  const row = db.query<{ id: string; username: string; password_hash: string }, [string]>(
    "SELECT id, username, password_hash FROM users WHERE username = ?",
  ).get(username);
  const ok = await Bun.password.verify(password, row?.password_hash ?? dummyHash);
  return row && ok ? { id: row.id, username: row.username } : null;
}

// ---- sessions -------------------------------------------------------------

export function createSession(user: User, req: Request) {
  const token = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  const now = Date.now();
  db.run("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)", [
    sha256(token),
    user.id,
    new Date(now).toISOString(),
    new Date(now + SESSION_DAYS * DAY).toISOString(),
    req.headers.get("user-agent")?.slice(0, 300) ?? null,
  ]);
  return sessionCookie(token, req, SESSION_DAYS * DAY / 1000);
}

export function destroySession(req: Request) {
  const token = readCookie(req);
  if (token) db.run("DELETE FROM sessions WHERE token_hash = ?", [sha256(token)]);
  return sessionCookie("", req, 0);
}

/** Sign out every other device, e.g. after a password change. */
export function destroyOtherSessions(userId: string, req: Request) {
  const token = readCookie(req);
  db.run("DELETE FROM sessions WHERE user_id = ? AND token_hash != ?", [userId, token ? sha256(token) : ""]);
}

export function currentUser(req: Request): User | null {
  const token = readCookie(req);
  if (!token) return null;
  const row = db.query<{ id: string; username: string; expires_at: string; token_hash: string }, [string]>(`
    SELECT u.id, u.username, s.expires_at, s.token_hash
    FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`,
  ).get(sha256(token));
  if (!row) return null;
  const expires = Date.parse(row.expires_at);
  if (expires < Date.now()) {
    db.run("DELETE FROM sessions WHERE token_hash = ?", [row.token_hash]);
    return null;
  }
  // Sliding expiry: anyone who uses the app at least once a month stays signed in.
  if (expires - Date.now() < (SESSION_DAYS - 1) * DAY) {
    db.run("UPDATE sessions SET expires_at = ? WHERE token_hash = ?", [
      new Date(Date.now() + SESSION_DAYS * DAY).toISOString(), row.token_hash,
    ]);
  }
  return { id: row.id, username: row.username };
}

export function requireUser(req: Request): User {
  const user = currentUser(req);
  if (!user) throw new HttpError(401, "Sign in to continue.");
  return user;
}

function readCookie(req: Request) {
  const header = req.headers.get("cookie");
  if (!header) return null;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === COOKIE) return v.join("=") || null;
  }
  return null;
}

function sessionCookie(value: string, req: Request, maxAgeSeconds: number) {
  const secure = req.headers.get("x-forwarded-proto") === "https" ? "; Secure" : "";
  return `${COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(maxAgeSeconds)}${secure}`;
}

// ---- cross-site protection -------------------------------------------------

/**
 * Reject writes coming from another site. Browsers always send Origin on cross-site POSTs,
 * and the web container passes the host the browser used in X-Forwarded-Host.
 */
export function checkOrigin(req: Request) {
  if (req.method === "GET" || req.method === "HEAD") return;
  const origin = req.headers.get("origin");
  if (!origin) return; // curl and other non-browser clients
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host");
  let originHost = "";
  try { originHost = new URL(origin).host; } catch {}
  if (originHost !== host) throw new HttpError(403, "This request came from another site and was blocked.");
}

// ---- brute-force protection ----------------------------------------------

const WINDOW = 15 * 60 * 1000;
const LIMITS = { client: 10, username: 20 };
const failures = new Map<string, number[]>();

/** The client address as seen by the web container (the last hop it appended). */
export function clientIp(req: Request) {
  return req.headers.get("x-forwarded-for")?.split(",").pop()?.trim() || "unknown";
}

function recent(key: string) {
  const cutoff = Date.now() - WINDOW;
  const list = (failures.get(key) ?? []).filter((t) => t > cutoff);
  if (list.length) failures.set(key, list);
  else failures.delete(key);
  return list;
}

export function checkRateLimit(req: Request, username: string) {
  if (recent(`ip:${clientIp(req)}`).length >= LIMITS.client || recent(`user:${username.toLowerCase()}`).length >= LIMITS.username) {
    throw new HttpError(429, "Too many failed sign-ins. Wait 15 minutes and try again.");
  }
}

export function recordFailure(req: Request, username: string) {
  for (const key of [`ip:${clientIp(req)}`, `user:${username.toLowerCase()}`]) {
    failures.set(key, [...recent(key), Date.now()]);
  }
}

export function clearFailures(req: Request, username: string) {
  failures.delete(`ip:${clientIp(req)}`);
  failures.delete(`user:${username.toLowerCase()}`);
}

// Expired sessions are also removed on use; this sweeps the rest daily.
setInterval(() => db.run("DELETE FROM sessions WHERE expires_at < ?", [new Date().toISOString()]), DAY).unref();
