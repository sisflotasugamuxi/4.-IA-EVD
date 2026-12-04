import crypto from "crypto";

export const PRODUCTION_APP_URL = "https://4-ia-evd-phi.vercel.app";

const TOKEN_TTL_MS = 90 * 24 * 60 * 60 * 1000; // 90 días

function getSigningSecret(): string {
  const secret =
    process.env.SIGNATURE_TOKEN_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
    "evd-flota-sugamuxi-fallback-secret";
  return secret;
}

/**
 * Retorna la URL pública en producción para los enlaces enviados por correo.
 * Nunca devuelve localhost/127.0.0.1 para garantizar que el link abra desde cualquier celular o PC.
 */
export function getPublicAppUrl(): string {
  const envAppUrl = (process.env.NEXT_PUBLIC_APP_URL || "").trim().replace(/\/+$/, "");
  if (
    envAppUrl &&
    /^https?:\/\//i.test(envAppUrl) &&
    !envAppUrl.includes("localhost") &&
    !envAppUrl.includes("127.0.0.1")
  ) {
    return envAppUrl;
  }

  const vercelProd = (process.env.VERCEL_PROJECT_PRODUCTION_URL || "").trim().replace(/\/+$/, "");
  if (vercelProd) {
    return vercelProd.startsWith("http") ? vercelProd : `https://${vercelProd}`;
  }

  return PRODUCTION_APP_URL;
}

export function createSignatureToken(collaboratorId: string): string {
  const payloadObj = {
    cid: collaboratorId,
    iat: Date.now(),
    exp: Date.now() + TOKEN_TTL_MS,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payloadObj), "utf8").toString("base64url");
  const hmac = crypto
    .createHmac("sha256", getSigningSecret())
    .update(payloadB64)
    .digest("base64url");
  return `${payloadB64}.${hmac}`;
}

export function verifySignatureToken(
  token: string
): { valid: true; collaboratorId: string } | { valid: false; error: string } {
  try {
    if (!token || typeof token !== "string" || !token.includes(".")) {
      return { valid: false, error: "Enlace de firma inválido." };
    }
    const parts = token.split(".");
    if (parts.length !== 2) {
      return { valid: false, error: "Formato de enlace inválido." };
    }
    const [payloadB64, providedSig] = parts;
    const expectedSig = crypto
      .createHmac("sha256", getSigningSecret())
      .update(payloadB64)
      .digest("base64url");

    const bufA = Buffer.from(providedSig, "utf8");
    const bufB = Buffer.from(expectedSig, "utf8");
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
      return { valid: false, error: "El enlace de firma no es válido o fue alterado." };
    }

    const decoded = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (!decoded?.cid || typeof decoded.cid !== "string") {
      return { valid: false, error: "Enlace de firma incompleto." };
    }
    if (decoded.exp && Date.now() > Number(decoded.exp)) {
      return {
        valid: false,
        error: "Este enlace de firma ha expirado. Solicita un nuevo enlace a Gestión Humana.",
      };
    }

    return { valid: true, collaboratorId: decoded.cid };
  } catch {
    return { valid: false, error: "No fue posible validar el enlace de firma." };
  }
}

export function buildCollaboratorSignatureUrl(collaboratorId: string): string {
  const baseUrl = getPublicAppUrl();
  const token = createSignatureToken(collaboratorId);
  return `${baseUrl}/firmar/${token}`;
}
