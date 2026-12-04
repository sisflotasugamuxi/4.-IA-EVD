"use server";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { revalidatePath, unstable_noStore as noStore } from "next/cache";
import { Resend } from "resend";
import {
  createAdminClient,
  getSignatureRequestedCollaboratorIds,
} from "@/lib/supabase/server";
import {
  buildCollaboratorSignatureUrl,
  verifySignatureToken,
} from "@/lib/signature-token";
import { hasRegisteredSignature } from "@/lib/signature-rules";
import { logAudit } from "./audit";

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

async function getSupabase() {
  const cookieStore = await cookies();
  return createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      cookies: {
        getAll() {
          return cookieStore.getAll();
        },
        setAll(cookiesToSet) {
          try {
            cookiesToSet.forEach(({ name, value, options }) =>
              cookieStore.set(name, value, options)
            );
          } catch {}
        },
      },
    }
  );
}

async function getAuthorizedActor() {
  const supabase = await getSupabase();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return null;

  const adminClient = createAdminClient();
  const { data: profile } = await adminClient
    .from("profiles")
    .select("id, company_id, first_name, last_name, roles(name)")
    .eq("id", userData.user.id)
    .maybeSingle();

  const roleObj = Array.isArray(profile?.roles) ? profile?.roles[0] : (profile?.roles as any);
  const roleName = (roleObj?.name || "").toLowerCase();
  const allowed = ["admin", "rrhh", "gerencia", "lider"].includes(roleName);

  if (!allowed) return null;

  return {
    id: userData.user.id,
    companyId: profile?.company_id || "11111111-0000-0000-0000-000000000001",
    fullName: `${profile?.first_name || ""} ${profile?.last_name || ""}`.trim() || "Administrador",
    roleName,
  };
}

function buildSignatureInviteEmailHtml(params: {
  fullName: string;
  documentNumber: string;
  position: string;
  signUrl: string;
}): string {
  const safeName = params.fullName || "Colaborador";
  const safeDoc = params.documentNumber || "—";
  const safePos = params.position || "Colaborador";

  return `
  <div style="font-family: 'Segoe UI', Arial, sans-serif; background-color: #f1f5f9; padding: 28px 16px; color: #1e293b;">
    <div style="max-width: 580px; margin: 0 auto; background-color: #ffffff; border-radius: 16px; overflow: hidden; border: 1px solid #e2e8f0; box-shadow: 0 4px 16px rgba(1, 33, 105, 0.08);">
      <!-- Header -->
      <div style="background: linear-gradient(135deg, #012169 0%, #003594 60%, #0084D5 100%); padding: 28px 28px 24px; text-align: center; color: #ffffff;">
        <p style="margin: 0; font-size: 11px; letter-spacing: 1.5px; text-transform: uppercase; opacity: 0.85; font-weight: 700;">
          FLOTA SUGAMUXI S.A. · SISTEMA EVD
        </p>
        <h1 style="margin: 8px 0 0; font-size: 21px; font-weight: 700; line-height: 1.3;">
          Registro de Firma Digital
        </h1>
      </div>

      <!-- Body -->
      <div style="padding: 28px;">
        <p style="margin: 0 0 14px; font-size: 15px; line-height: 1.6;">
          Hola <strong>${safeName}</strong>,
        </p>
        <p style="margin: 0 0 18px; font-size: 14px; line-height: 1.65; color: #334155;">
          Como parte del proceso de <strong>Evaluación de Desempeño</strong> de <strong>Flota Sugamuxi S.A.</strong>, necesitamos que registres tu firma digital en el sistema. Es un paso obligatorio para que tu líder pueda realizarte la evaluación.
        </p>

        <!-- Info Box -->
        <div style="background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 12px; padding: 14px 16px; margin-bottom: 22px; font-size: 13px;">
          <div style="margin-bottom: 6px;"><span style="color: #64748b;">Documento:</span> <strong>CC ${safeDoc}</strong></div>
          <div><span style="color: #64748b;">Cargo:</span> <strong>${safePos}</strong></div>
        </div>

        <p style="margin: 0 0 18px; font-size: 13.5px; line-height: 1.6; color: #475569;">
          Al abrir el enlace podrás <strong>dibujar tu firma</strong> directamente con el dedo desde tu celular o con el mouse en computador, o también <strong>subir una imagen</strong> de tu firma.
        </p>

        <!-- CTA Button -->
        <div style="text-align: center; margin: 26px 0;">
          <a href="${params.signUrl}" target="_blank" rel="noopener noreferrer"
             style="display: inline-block; background-color: #012169; color: #ffffff; text-decoration: none; font-weight: 700; font-size: 14px; padding: 14px 30px; border-radius: 10px;">
            Registrar mi Firma Digital
          </a>
        </div>

        <p style="margin: 0 0 8px; font-size: 12px; color: #64748b; text-align: center;">
          Si el botón no funciona, copia y pega este enlace en tu navegador:
        </p>
        <p style="margin: 0; font-size: 11px; color: #0084D5; word-break: break-all; text-align: center; background: #f8fafc; padding: 10px; border-radius: 8px; border: 1px solid #e2e8f0;">
          <a href="${params.signUrl}" style="color: #0084D5; text-decoration: none;">${params.signUrl}</a>
        </p>
      </div>

      <!-- Footer -->
      <div style="background-color: #f8fafc; padding: 18px 24px; border-top: 1px solid #e2e8f0; text-align: center; font-size: 11px; color: #64748b; line-height: 1.5;">
        <p style="margin: 0 0 4px; font-weight: 600; color: #475569;">FLOTA SUGAMUXI S.A. · Gestión Humana</p>
        <p style="margin: 0;">Este enlace es personal e intransferible. Por favor no respondas a este correo automático.</p>
      </div>
    </div>
  </div>`;
}

async function markSignatureRequestSent(
  adminClient: any,
  collaboratorIds: string[],
  actorId?: string,
  companyId?: string
) {
  if (!collaboratorIds || collaboratorIds.length === 0) return;

  const alreadyMarked = await getSignatureRequestedCollaboratorIds(adminClient);
  const toMark = Array.from(new Set(collaboratorIds)).filter((id) => !alreadyMarked.has(id));
  if (toMark.length === 0) return;

  let targetUserId = actorId;
  if (!targetUserId) {
    const { data: adminProfile } = await adminClient
      .from("profiles")
      .select("id, company_id, roles!inner(name)")
      .eq("active", true)
      .in("roles.name", ["admin", "rrhh"])
      .limit(1)
      .maybeSingle();
    targetUserId = adminProfile?.id;
    companyId = companyId || adminProfile?.company_id;
  }
  if (!targetUserId) return;

  const compId = companyId || "11111111-0000-0000-0000-000000000001";
  const nowIso = new Date().toISOString();
  const rows = toMark.map((cid) => ({
    user_id: targetUserId,
    company_id: compId,
    type: "colaborador_nuevo",
    title: "Solicitud de firma digital enviada",
    message: "Se envió enlace personal de registro de firma al colaborador.",
    action_url: "/colaboradores",
    related_id: cid,
    related_type: "signature_request_sent",
    read: true,
    read_at: nowIso,
  }));

  for (let i = 0; i < rows.length; i += 100) {
    await adminClient.from("notifications").insert(rows.slice(i, i + 100));
  }
}

export interface BatchSignatureInviteResult {
  success: boolean;
  sent: number;
  skippedNoEmail: number;
  skippedAlreadySigned: number;
  failed: number;
  noEmailNames: string[];
  failedDetails: string[];
  error?: string;
}

/**
 * Envía correos de registro de firma digital en lotes controlados (Resend Batch de hasta 50)
 * para evitar errores por límite de envíos en cargas masivas.
 */
export async function sendSignatureInvitesBatch(
  collaboratorIds: string[],
  options?: {
    skipAuth?: boolean;
    actorId?: string;
    actorName?: string;
    companyId?: string;
  }
): Promise<BatchSignatureInviteResult> {
  const emptyResult: BatchSignatureInviteResult = {
    success: false,
    sent: 0,
    skippedNoEmail: 0,
    skippedAlreadySigned: 0,
    failed: 0,
    noEmailNames: [],
    failedDetails: [],
  };

  try {
    let actorId = options?.actorId;
    let actorName = options?.actorName || "Sistema";
    let companyId = options?.companyId;

    if (!options?.skipAuth) {
      const actor = await getAuthorizedActor();
      if (!actor) {
        return { ...emptyResult, error: "No tienes permisos para enviar solicitudes de firma." };
      }
      actorId = actor.id;
      actorName = actor.fullName;
      companyId = actor.companyId;
    }

    const uniqueIds = Array.from(new Set(collaboratorIds.filter(Boolean)));
    if (uniqueIds.length === 0) {
      return { ...emptyResult, success: true };
    }

    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) {
      return { ...emptyResult, error: "Falta configurar RESEND_API_KEY en el servidor." };
    }

    const fromEmail = process.env.RESEND_FROM_EMAIL || "noreply@flotasugamuxisa.com.co";
    const fromName = process.env.RESEND_FROM_NAME || "Evaluaciones Flota Sugamuxi";
    const resend = new Resend(apiKey);
    const adminClient = createAdminClient();

    // Consultar colaboradores en lotes de 200 para soportar cargas masivas grandes
    const collabs: any[] = [];
    for (let i = 0; i < uniqueIds.length; i += 200) {
      const chunk = uniqueIds.slice(i, i + 200);
      const { data, error } = await adminClient
        .from("collaborators")
        .select("id, full_name, first_name, last_name, document_number, email, photo_url, status, positions(name)")
        .in("id", chunk);
      if (error) throw new Error(error.message);
      if (data) collabs.push(...data);
    }

    const toSend: Array<{
      id: string;
      fullName: string;
      email: string;
      payload: { from: string; to: string; subject: string; html: string };
    }> = [];
    const noEmailNames: string[] = [];
    let skippedAlreadySigned = 0;

    for (const c of collabs) {
      if (c.status !== "activo") continue;
      if (hasRegisteredSignature(c.photo_url)) {
        skippedAlreadySigned++;
        continue;
      }

      const fullName =
        (c.full_name || `${c.first_name || ""} ${c.last_name || ""}`).trim() ||
        c.document_number ||
        "Colaborador";
      const cleanEmail = (c.email || "").trim().toLowerCase();

      if (!cleanEmail || !EMAIL_REGEX.test(cleanEmail)) {
        noEmailNames.push(`${fullName} (${c.document_number || "S/D"})`);
        continue;
      }

      const posName = Array.isArray(c.positions)
        ? c.positions[0]?.name
        : c.positions?.name || "Colaborador";
      const signUrl = buildCollaboratorSignatureUrl(c.id);
      const html = buildSignatureInviteEmailHtml({
        fullName,
        documentNumber: c.document_number || "—",
        position: posName,
        signUrl,
      });

      toSend.push({
        id: c.id,
        fullName,
        email: cleanEmail,
        payload: {
          from: `${fromName} <${fromEmail}>`,
          to: cleanEmail,
          subject: "Registra tu firma digital — Evaluación de Desempeño Flota Sugamuxi",
          html,
        },
      });
    }

    let sent = 0;
    let failed = 0;
    const failedDetails: string[] = [];
    const sentCollabIds: string[] = [];

    // Enviar con Resend Batch API en lotes de 50 correos con pausa controlada (600ms)
    const BATCH_SIZE = 50;
    for (let i = 0; i < toSend.length; i += BATCH_SIZE) {
      const batch = toSend.slice(i, i + BATCH_SIZE);
      try {
        if (batch.length === 1) {
          const singleRes = await resend.emails.send(batch[0].payload);
          if (singleRes.error) {
            failed++;
            failedDetails.push(
              `${batch[0].fullName} (${batch[0].email}): ${singleRes.error.message || "Error de envío"}`
            );
          } else {
            sent++;
            sentCollabIds.push(batch[0].id);
          }
        } else {
          const batchRes = await resend.batch.send(batch.map((b) => b.payload));
          if (batchRes.error) {
            // Fallback individual controlado si el lote completo retorna error
            for (const item of batch) {
              try {
                const oneRes = await resend.emails.send(item.payload);
                if (oneRes.error) {
                  failed++;
                  failedDetails.push(
                    `${item.fullName} (${item.email}): ${oneRes.error.message || "Error"}`
                  );
                } else {
                  sent++;
                  sentCollabIds.push(item.id);
                }
              } catch (oneErr: any) {
                failed++;
                failedDetails.push(`${item.fullName} (${item.email}): ${oneErr?.message || "Error"}`);
              }
              await new Promise((r) => setTimeout(r, 150));
            }
          } else {
            sent += batch.length;
            batch.forEach((b) => sentCollabIds.push(b.id));
          }
        }
      } catch (batchErr: any) {
        failed += batch.length;
        failedDetails.push(`Lote ${Math.floor(i / BATCH_SIZE) + 1}: ${batchErr?.message || "Error"}`);
      }

      if (i + BATCH_SIZE < toSend.length) {
        await new Promise((r) => setTimeout(r, 600));
      }
    }

    // Marcar solicitud enviada para todos los que recibieron el correo (y también los que se intentaron)
    if (sentCollabIds.length > 0) {
      await markSignatureRequestSent(adminClient, sentCollabIds, actorId, companyId);
    }

    try {
      await logAudit(
        "correo_enviado",
        "collaborators",
        sentCollabIds.length === 1 ? sentCollabIds[0] : undefined,
        `[solicitud_firma_digital] Por ${actorName}: ${sent} correo(s) enviados, ${noEmailNames.length} sin correo, ${skippedAlreadySigned} ya firmados, ${failed} fallidos.`
      );
    } catch {}

    revalidatePath("/colaboradores");
    revalidatePath("/administracion/asignaciones");
    revalidatePath("/evaluaciones/nueva");

    return {
      success: failed === 0 || sent > 0,
      sent,
      skippedNoEmail: noEmailNames.length,
      skippedAlreadySigned,
      failed,
      noEmailNames,
      failedDetails,
    };
  } catch (err: any) {
    console.error("Error in sendSignatureInvitesBatch:", err);
    return {
      ...emptyResult,
      error: err?.message || "Error al enviar correos de registro de firma.",
    };
  }
}

/**
 * Envía el correo de registro de firma a todos los colaboradores pendientes de evaluación
 * asignados a un líder específico que aún no han registrado su firma.
 */
export async function sendSignatureInvitesForLeader(leaderId: string, year?: number) {
  const actor = await getAuthorizedActor();
  if (!actor) {
    return {
      success: false,
      sent: 0,
      skippedNoEmail: 0,
      skippedAlreadySigned: 0,
      failed: 0,
      noEmailNames: [],
      failedDetails: [],
      error: "No tienes permisos para enviar solicitudes de firma.",
    };
  }

  const adminClient = createAdminClient();
  const targetYear = year || new Date().getFullYear();

  const { data: asgs, error } = await adminClient
    .from("evaluation_assignments")
    .select("collaborator_id, status, evaluation_id")
    .eq("evaluator_id", leaderId)
    .eq("evaluation_year", targetYear)
    .eq("status", "pendiente")
    .is("evaluation_id", null);

  if (error) {
    return {
      success: false,
      sent: 0,
      skippedNoEmail: 0,
      skippedAlreadySigned: 0,
      failed: 0,
      noEmailNames: [],
      failedDetails: [],
      error: error.message,
    };
  }

  const candidateIds = (asgs || []).map((a: any) => a.collaborator_id).filter(Boolean);
  if (candidateIds.length === 0) {
    return {
      success: true,
      sent: 0,
      skippedNoEmail: 0,
      skippedAlreadySigned: 0,
      failed: 0,
      noEmailNames: [],
      failedDetails: [],
    };
  }

  // Excluir quienes ya tengan una evaluación registrada para ese año
  const { data: existingEvals } = await adminClient
    .from("evaluations")
    .select("evaluatee_id")
    .eq("evaluation_year", targetYear)
    .in("evaluatee_id", candidateIds);

  const evaluatedSet = new Set((existingEvals || []).map((e: any) => e.evaluatee_id));
  const pendingIds = candidateIds.filter((id: string) => !evaluatedSet.has(id));

  return sendSignatureInvitesBatch(pendingIds, {
    skipAuth: true,
    actorId: actor.id,
    actorName: actor.fullName,
    companyId: actor.companyId,
  });
}

/**
 * Genera el enlace personal de registro de firma para copiarlo (ej. WhatsApp)
 * y marca la solicitud como enviada para activar el seguimiento obligatorio.
 */
export async function getCollaboratorSignatureLink(collaboratorId: string): Promise<{
  url?: string;
  alreadySigned?: boolean;
  error?: string;
}> {
  const actor = await getAuthorizedActor();
  if (!actor) return { error: "No tienes permisos para generar enlaces de firma." };

  const adminClient = createAdminClient();
  const { data: collab, error } = await adminClient
    .from("collaborators")
    .select("id, photo_url")
    .eq("id", collaboratorId)
    .single();

  if (error || !collab) return { error: "Colaborador no encontrado." };

  if (hasRegisteredSignature(collab.photo_url)) {
    return { alreadySigned: true, url: buildCollaboratorSignatureUrl(collab.id) };
  }

  await markSignatureRequestSent(adminClient, [collab.id], actor.id, actor.companyId);
  revalidatePath("/colaboradores");
  revalidatePath("/evaluaciones/nueva");

  return { url: buildCollaboratorSignatureUrl(collab.id), alreadySigned: false };
}

/**
 * Acción pública (sin inicio de sesión) usada por /firmar/[token]
 * para mostrar los datos básicos del colaborador y saber si ya registró su firma.
 */
export async function getCollaboratorSignaturePublicInfo(token: string): Promise<{
  valid: boolean;
  fullName?: string;
  documentNumber?: string;
  position?: string;
  area?: string;
  alreadySigned?: boolean;
  signaturePreview?: string | null;
  error?: string;
}> {
  noStore();
  const check = verifySignatureToken(token);
  if (!check.valid) {
    return { valid: false, error: check.error };
  }

  const adminClient = createAdminClient();
  const { data: collab, error } = await adminClient
    .from("collaborators")
    .select("id, full_name, first_name, last_name, document_number, status, photo_url, positions(name), areas(name)")
    .eq("id", check.collaboratorId)
    .maybeSingle();

  if (error || !collab) {
    return { valid: false, error: "Colaborador no encontrado en el sistema." };
  }

  const fullName =
    (collab.full_name || `${collab.first_name || ""} ${collab.last_name || ""}`).trim() ||
    "Colaborador";
  const posName = Array.isArray(collab.positions)
    ? collab.positions[0]?.name
    : (collab.positions as any)?.name || "Colaborador";
  const areaName = Array.isArray(collab.areas)
    ? collab.areas[0]?.name
    : (collab.areas as any)?.name || "";

  const signed = hasRegisteredSignature(collab.photo_url);

  return {
    valid: true,
    fullName,
    documentNumber: collab.document_number || "—",
    position: posName,
    area: areaName,
    alreadySigned: signed,
    signaturePreview: signed ? collab.photo_url : null,
  };
}

/**
 * Acción pública (sin inicio de sesión) usada por /firmar/[token]
 * para guardar automáticamente la firma digital en la ficha del colaborador.
 */
export async function submitCollaboratorPublicSignature(
  token: string,
  signatureBase64: string,
  acceptedHabeasData: boolean
): Promise<{
  success: boolean;
  alreadySigned?: boolean;
  fullName?: string;
  error?: string;
}> {
  if (!acceptedHabeasData) {
    return {
      success: false,
      error: "Debes aceptar la política de tratamiento de datos personales (Habeas Data).",
    };
  }

  if (!signatureBase64 || !signatureBase64.startsWith("data:image/")) {
    return {
      success: false,
      error: "Por favor dibuja tu firma o sube una imagen válida antes de confirmar.",
    };
  }

  if (signatureBase64.length > 2_500_000) {
    return {
      success: false,
      error: "La imagen de la firma es demasiado pesada. Intenta con una imagen más liviana o dibújala en pantalla.",
    };
  }

  const check = verifySignatureToken(token);
  if (!check.valid) {
    return { success: false, error: check.error };
  }

  const adminClient = createAdminClient();
  const { data: collab, error: fetchErr } = await adminClient
    .from("collaborators")
    .select("id, company_id, full_name, first_name, last_name, document_number, photo_url")
    .eq("id", check.collaboratorId)
    .maybeSingle();

  if (fetchErr || !collab) {
    return { success: false, error: "Colaborador no encontrado." };
  }

  const fullName =
    (collab.full_name || `${collab.first_name || ""} ${collab.last_name || ""}`).trim() ||
    "Colaborador";

  if (hasRegisteredSignature(collab.photo_url)) {
    return { success: true, alreadySigned: true, fullName };
  }

  const { error: updErr } = await adminClient
    .from("collaborators")
    .update({
      photo_url: signatureBase64,
      updated_at: new Date().toISOString(),
    })
    .eq("id", collab.id);

  if (updErr) {
    return { success: false, error: "No se pudo guardar la firma: " + updErr.message };
  }

  // Registrar en auditoría sin requerir sesión
  try {
    await adminClient.from("audit_logs").insert({
      company_id: collab.company_id || "11111111-0000-0000-0000-000000000001",
      action: "completar_firma",
      entity_type: "collaborators",
      entity_id: collab.id,
      description: `[firma_colaborador_registrada] ${fullName} (CC ${collab.document_number || "—"}) registró su firma digital vía enlace seguro y aceptó Habeas Data.`,
    });
  } catch {}

  revalidatePath("/colaboradores");
  revalidatePath("/administracion/asignaciones");
  revalidatePath("/evaluaciones/nueva");

  return { success: true, alreadySigned: false, fullName };
}
