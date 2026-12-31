import "server-only";
import { createPublicKey, verify } from "node:crypto";

/**
 * Checks a GitHub Actions OIDC token, so the scheduled workflow can call the alert check with no stored
 * secret: the token must be signed by GitHub, unexpired, for this audience, and from this repo's main branch.
 */
const ISSUER = "https://token.actions.githubusercontent.com";
export const OIDC_AUDIENCE = "tradelens-phone-alerts";
const REPO = "gundrajukuppam-abhilash/stock-trading-analytics";

let jwks: { at: number; keys: (JsonWebKey & { kid?: string })[] } | null = null;

async function keys(force = false) {
  if (!force && jwks && Date.now() - jwks.at < 3600_000) return jwks.keys;
  const res = await fetch(`${ISSUER}/.well-known/jwks`, { cache: "no-store" });
  if (!res.ok) throw new Error(`GitHub JWKS ${res.status}`);
  jwks = { at: Date.now(), keys: (await res.json()).keys };
  return jwks.keys;
}

const part = (s: string) => JSON.parse(Buffer.from(s, "base64url").toString("utf8"));

export async function githubActionsOk(token: string): Promise<boolean> {
  try {
    const [h, p, sig] = token.split(".");
    if (!h || !p || !sig) return false;
    const head = part(h);
    if (head.alg !== "RS256") return false;
    let jwk = (await keys()).find((k) => k.kid === head.kid);
    if (!jwk) jwk = (await keys(true)).find((k) => k.kid === head.kid);
    if (!jwk) return false;
    const ok = verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey({ key: jwk, format: "jwk" }), Buffer.from(sig, "base64url"));
    if (!ok) return false;
    const c = part(p);
    const now = Date.now() / 1000;
    const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
    return c.iss === ISSUER && aud.includes(OIDC_AUDIENCE) && c.repository === REPO && c.ref === "refs/heads/main" && c.exp > now && (c.nbf ?? 0) <= now + 60;
  } catch {
    return false;
  }
}
