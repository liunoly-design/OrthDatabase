import type { PoolClient } from "pg";

const localPart = /^(?:[a-z0-9!#$%&'*+/=?^_`{|}~-]+\.)*[a-z0-9!#$%&'*+/=?^_`{|}~-]+$/;
const domainName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

export function normalizeAccountEmail(value: unknown) {
  if (typeof value !== "string") return null;
  const email = value.trim().toLowerCase();
  if (email.length > 254) return null;
  const [local, domain, ...extra] = email.split("@");
  if (!domain || extra.length || local.length > 64 || !localPart.test(local) || !domainName.test(domain)) return null;
  return email;
}

export async function lockAccountEmail(client: PoolClient, email: string) {
  await client.query("SELECT pg_advisory_xact_lock(hashtextextended('orth_app.verified_email:' || $1, 0))", [email]);
}
