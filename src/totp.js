// Two-step sign-in codes: the 6-digit codes from an authenticator app (Google Authenticator,
// Microsoft Authenticator, Authy...). Standard TOTP (RFC 6238): SHA-1, 30-second steps.
"use strict";
const crypto = require("crypto");

const ALPHA = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(buf) {
  let bits = 0, val = 0, out = "";
  for (const b of buf) { val = (val << 8) | b; bits += 8; while (bits >= 5) { out += ALPHA[(val >>> (bits - 5)) & 31]; bits -= 5; } }
  if (bits > 0) out += ALPHA[(val << (5 - bits)) & 31];
  return out;
}
function unbase32(s) {
  const clean = String(s).toUpperCase().replace(/[^A-Z2-7]/g, ""), out = [];
  let bits = 0, val = 0;
  for (const c of clean) { val = (val << 5) | ALPHA.indexOf(c); bits += 5; if (bits >= 8) { out.push((val >>> (bits - 8)) & 255); bits -= 8; } }
  return Buffer.from(out);
}
const newSecret = () => base32(crypto.randomBytes(20));
const stepOf = (t = Date.now()) => Math.floor(t / 30000);
function codeAt(secret, step) {
  const msg = Buffer.alloc(8); msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", unbase32(secret)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}
// The step a code matches (allowing one step either side for a phone clock that's a little off),
// or -1. A step at or before `last` is refused, so a code can't be used twice.
function check(secret, code, last = -1, now = Date.now()) {
  const c = String(code || "").replace(/\D/g, "");
  if (c.length !== 6 || !secret) return -1;
  const s = stepOf(now);
  for (const st of [s, s - 1, s + 1]) {
    if (st <= last) continue;
    if (crypto.timingSafeEqual(Buffer.from(codeAt(secret, st)), Buffer.from(c))) return st;
  }
  return -1;
}
const uri = (secret, account, issuer) => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;

module.exports = { newSecret, codeAt, check, stepOf, uri, base32, unbase32 };
