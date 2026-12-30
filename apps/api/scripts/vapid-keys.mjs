#!/usr/bin/env node
/**
 * Prints a new VAPID key pair for web push (staff phones ring on buzzes and new tasks).
 *
 *   node scripts/vapid-keys.mjs
 *   npx wrangler secret put VAPID_PUBLIC_KEY    # paste the public key
 *   npx wrangler secret put VAPID_PRIVATE_KEY   # paste the private key
 *   npx wrangler secret put VAPID_SUBJECT       # optional, e.g. mailto:admin@dspneurocenter.com
 *
 * Changing the keys later means every phone has to tap "Turn on alerts" again.
 */
import { webcrypto as crypto } from "node:crypto";

const b64u = (buf) => Buffer.from(buf).toString("base64url");
const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
const pub = await crypto.subtle.exportKey("raw", pair.publicKey);
const jwk = await crypto.subtle.exportKey("jwk", pair.privateKey);

console.log(`VAPID_PUBLIC_KEY=${b64u(pub)}`);
console.log(`VAPID_PRIVATE_KEY=${jwk.d}`);
console.log("\nSet them with: npx wrangler secret put VAPID_PUBLIC_KEY  (and VAPID_PRIVATE_KEY).");
console.log("For local testing put both lines in apps/api/.dev.vars.");
