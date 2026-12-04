/**
 * Reglas de firma digital pre-registrada del colaborador.
 *
 * Opción A (transición segura):
 * - Aplica obligatoriedad a todos los colaboradores creados desde el 2026-12-04
 *   (registro manual o carga masiva Excel) y a todo colaborador al que ya se le
 *   envió solicitud de firma (ej. equipo de Martha Bibiana u otros líderes).
 * - Los colaboradores antiguos sin solicitud enviada aún no se bloquean.
 * - Cuando un colaborador ya registró su firma (`photo_url` con data:image/...),
 *   puede ser evaluado y su firma se aplica automáticamente en la evaluación y PDF.
 */

export const SIGNATURE_ENFORCEMENT_START_DATE = "2026-12-04T00:00:00.000Z";

export interface CollaboratorSignatureCheck {
  hasSignature: boolean;
  requiresSignature: boolean;
  blockedBySignature: boolean;
  status: "firmada" | "pendiente_obligatoria" | "sin_solicitud";
  reason?: string;
}

export function hasRegisteredSignature(photoUrl?: string | null): boolean {
  return typeof photoUrl === "string" && photoUrl.trim().startsWith("data:image/");
}

export function evaluateCollaboratorSignatureRequirement(params: {
  photo_url?: string | null;
  created_at?: string | null;
  hasSignatureRequest?: boolean;
}): CollaboratorSignatureCheck {
  const hasSig = hasRegisteredSignature(params.photo_url);
  if (hasSig) {
    return {
      hasSignature: true,
      requiresSignature: true,
      blockedBySignature: false,
      status: "firmada",
    };
  }

  let isNewSinceEnforcement = false;
  if (params.created_at) {
    const createdMs = Date.parse(params.created_at);
    const startMs = Date.parse(SIGNATURE_ENFORCEMENT_START_DATE);
    if (!isNaN(createdMs) && !isNaN(startMs) && createdMs >= startMs) {
      isNewSinceEnforcement = true;
    }
  }

  const requiresSignature = Boolean(params.hasSignatureRequest || isNewSinceEnforcement);

  if (requiresSignature) {
    return {
      hasSignature: false,
      requiresSignature: true,
      blockedBySignature: true,
      status: "pendiente_obligatoria",
      reason:
        "Este colaborador aún no ha registrado su firma digital. Debe completarla desde el enlace enviado a su correo antes de poder evaluarlo.",
    };
  }

  return {
    hasSignature: false,
    requiresSignature: false,
    blockedBySignature: false,
    status: "sin_solicitud",
  };
}
