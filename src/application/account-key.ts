import { createHash, randomBytes } from "node:crypto";

const keyPrefix = "orth_web_";
const opaqueToken = /^[A-Za-z0-9_-]{43}$/;

export function newAccountToken() {
  return randomBytes(32).toString("base64url");
}

export function accountTokenDigest(token: string) {
  return createHash("sha256").update(token).digest();
}

export function opaqueTokenDigest(token: unknown) {
  return typeof token === "string" && opaqueToken.test(token) ? accountTokenDigest(token) : null;
}

export function issueWebKey() {
  return keyPrefix + newAccountToken();
}

export function validWebKey(key: unknown): key is string {
  return typeof key === "string" && key.startsWith(keyPrefix) && opaqueToken.test(key.slice(keyPrefix.length));
}

export function sessionTokenDigest(cookie: string | undefined, name: string) {
  const matches = cookie?.split(";").map(pair => pair.trim()).filter(pair => pair.startsWith(name + "="));
  if (!matches?.length) return undefined;
  const token = matches[0].slice(name.length + 1);
  return matches.length === 1 && opaqueToken.test(token) ? accountTokenDigest(token) : null;
}

export function displayName(value: unknown) {
  if (typeof value !== "string" || /\p{Cc}/u.test(value)) return null;
  const cleaned = value.trim();
  return cleaned && Array.from(cleaned).length <= 60 ? cleaned : null;
}
