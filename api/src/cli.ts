/**
 * Admin commands, run inside the api container:
 *
 *   docker compose exec api bun src/cli.ts reset-password <username>
 *   docker compose exec api bun src/cli.ts list-users
 *
 * reset-password sets a new random password, prints it once, and signs that user out everywhere.
 */
import { db } from "./db";
import { setPassword } from "./auth";

const [command, username] = process.argv.slice(2);

if (command === "list-users") {
  const users = db.query<{ username: string; created_at: string }, []>("SELECT username, created_at FROM users ORDER BY created_at").all();
  if (users.length === 0) console.log("No accounts yet. Open Shoebox in a browser to create the first one.");
  for (const u of users) console.log(`${u.username}  (created ${u.created_at.slice(0, 10)})`);
} else if (command === "reset-password" && username) {
  const user = db.query<{ id: string; username: string }, [string]>("SELECT id, username FROM users WHERE username = ?").get(username);
  if (!user) {
    console.error(`No account named "${username}". Run list-users to see accounts.`);
    process.exit(1);
  }
  const password = Buffer.from(crypto.getRandomValues(new Uint8Array(12))).toString("base64url");
  await setPassword(user.id, password);
  db.run("DELETE FROM sessions WHERE user_id = ?", [user.id]);
  console.log(`New password for ${user.username}: ${password}`);
  console.log("Sign in with it, then change it under your account menu.");
} else {
  console.log("Usage:\n  bun src/cli.ts list-users\n  bun src/cli.ts reset-password <username>");
  process.exit(command ? 1 : 0);
}
