"use server";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { revalidatePath, unstable_noStore as noStore } from "next/cache";
import { createAdminClient } from "@/lib/supabase/server";
import { calculateTenureInfo } from "@/lib/tenure";
import { logAudit } from "./audit";
import { sendSignatureInvitesBatch } from "./signature-invites";

export interface PayrollSyncInputRow {
  document_number: string;
  document_type?: string;
  first_name: string;
  last_name: string;
  full_name: string;
  cargo: string;
  area: string;
  payroll_type?: string;
  contract_type?: string;
  hire_date: string;
  termination_date?: string;
  birth_date?: string;
  status: string;
  email?: string;
  phone?: string;
  workplace?: string;
  workplace_city?: string;
}

export interface PayrollSyncPreviewItem {
  document_number: string;
  full_name: string;
  cargo: string;
  area: string;
  payroll_type?: string;
  hire_date: string;
  eligibleDate: string | null;
  months: number;
  daysUntilSixMonths: number;
  dbId?: string;
  dbHireDate?: string | null;
  dbStatus?: string;
  hasEvaluation?: boolean;
  hasPendingAssignment?: boolean;
  changes?: string[];
}

export interface PayrollSyncPreviewResult {
  error?: string;
  totalExcelRows: number;
  newUnder6Months: PayrollSyncPreviewItem[];
  newEligibleGt6: PayrollSyncPreviewItem[];
  existingToUpdate: PayrollSyncPreviewItem[];
  existingUnchangedCount: number;
  missingActiveInDb: PayrollSyncPreviewItem[];
  protectedSystemProfilesCount: number;
}

const cleanDoc = (doc: any) => (doc || "").toString().replace(/[^0-9a-zA-Z]/g, "").trim();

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

async function verifyAdminOrRrhh() {
  const supabase = await getSupabase();
  const { data: userData } = await supabase.auth.getUser();
  if (!userData.user) return { ok: false as const, error: "No autenticado" };

  const adminClient = createAdminClient();
  const { data: profile } = await adminClient
    .from("profiles")
    .select("id, company_id, first_name, last_name, roles(name)")
    .eq("id", userData.user.id)
    .maybeSingle();

  const roleObj = Array.isArray(profile?.roles) ? profile?.roles[0] : (profile?.roles as any);
  const roleName = (roleObj?.name || "").toLowerCase();

  if (roleName !== "admin" && roleName !== "rrhh") {
    return {
      ok: false as const,
      error: "Solo Administrador o Gestión Humana pueden ejecutar la sincronización mensual de nómina.",
    };
  }

  return {
    ok: true as const,
    userId: userData.user.id,
    companyId: profile?.company_id || "11111111-0000-0000-0000-000000000001",
    fullName: `${profile?.first_name || ""} ${profile?.last_name || ""}`.trim(),
    adminClient,
  };
}

async function fetchAllRows(adminClient: any, table: string, selectStr: string) {
  let all: any[] = [];
  let from = 0;
  const pageSize = 1000;
  while (true) {
    const { data, error } = await adminClient
      .from(table)
      .select(selectStr)
      .range(from, from + pageSize - 1);
    if (error) throw new Error(`${table}: ${error.message}`);
    all = all.concat(data || []);
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

/**
 * Analiza en modo solo lectura un archivo Excel de nómina/contratos contra la BD
 * antes de aplicar cualquier cambio.
 */
export async function previewPayrollExcelSync(
  rows: PayrollSyncInputRow[]
): Promise<PayrollSyncPreviewResult> {
  noStore();
  const empty: PayrollSyncPreviewResult = {
    totalExcelRows: rows.length,
    newUnder6Months: [],
    newEligibleGt6: [],
    existingToUpdate: [],
    existingUnchangedCount: 0,
    missingActiveInDb: [],
    protectedSystemProfilesCount: 0,
  };

  try {
    const auth = await verifyAdminOrRrhh();
    if (!auth.ok) return { ...empty, error: auth.error };

    const { adminClient } = auth;

    // Deduplicar filas del Excel por documento limpio
    const excelByDoc = new Map<string, PayrollSyncInputRow>();
    for (const r of rows) {
      const cd = cleanDoc(r.document_number);
      if (!cd) continue;
      excelByDoc.set(cd, { ...r, document_number: cd });
    }

    const [dbCollabs, dbEvals, dbAssigns, dbProfiles] = await Promise.all([
      fetchAllRows(
        adminClient,
        "collaborators",
        "id, document_number, first_name, last_name, full_name, hire_date, status, email, phone, payroll_type, contract_type, workplace, positions(name), areas(name)"
      ),
      fetchAllRows(adminClient, "evaluations", "evaluatee_id"),
      fetchAllRows(adminClient, "evaluation_assignments", "collaborator_id, evaluation_id, status"),
      fetchAllRows(adminClient, "profiles", "document_number, roles(name)"),
    ]);

    const dbByDoc = new Map<string, any>();
    dbCollabs.forEach((c) => {
      const cd = cleanDoc(c.document_number);
      if (cd) dbByDoc.set(cd, c);
    });

    const evalCollabIds = new Set(dbEvals.map((e) => e.evaluatee_id).filter(Boolean));
    const pendingAssignCollabIds = new Set(
      dbAssigns
        .filter((a) => !a.evaluation_id && a.status === "pendiente")
        .map((a) => a.collaborator_id)
    );

    const protectedStaffDocs = new Set<string>();
    dbProfiles.forEach((p) => {
      const roleObj = Array.isArray(p.roles) ? p.roles[0] : p.roles;
      const rName = (roleObj?.name || "").toLowerCase();
      if (["admin", "rrhh", "gerencia", "lider"].includes(rName)) {
        const cd = cleanDoc(p.document_number);
        if (cd) protectedStaffDocs.add(cd);
      }
    });

    const newUnder6Months: PayrollSyncPreviewItem[] = [];
    const newEligibleGt6: PayrollSyncPreviewItem[] = [];
    const existingToUpdate: PayrollSyncPreviewItem[] = [];
    let existingUnchangedCount = 0;

    for (const [doc, row] of excelByDoc.entries()) {
      const tenure = calculateTenureInfo(row.hire_date);
      const existing = dbByDoc.get(doc);

      if (!existing) {
        const item: PayrollSyncPreviewItem = {
          document_number: doc,
          full_name: row.full_name,
          cargo: row.cargo || "Sin Cargo",
          area: row.area || "Administrativa",
          payroll_type: row.payroll_type || "",
          hire_date: row.hire_date,
          eligibleDate: tenure.eligibleDateStr,
          months: tenure.months,
          daysUntilSixMonths: tenure.daysUntilSixMonths,
        };
        if (row.status === "activo" && tenure.meetsSixMonths) {
          newEligibleGt6.push(item);
        } else {
          newUnder6Months.push(item);
        }
      } else {
        const changes: string[] = [];
        const dbPos = Array.isArray(existing.positions)
          ? existing.positions[0]?.name
          : existing.positions?.name || "";
        const dbArea = Array.isArray(existing.areas)
          ? existing.areas[0]?.name
          : existing.areas?.name || "";

        if (row.hire_date && existing.hire_date !== row.hire_date) {
          changes.push(`Fecha: ${existing.hire_date || "sin fecha"} → ${row.hire_date}`);
        }
        if (row.status && existing.status !== row.status) {
          changes.push(`Estado: ${existing.status} → ${row.status}`);
        }
        if (row.cargo && dbPos.toLowerCase() !== row.cargo.toLowerCase()) {
          changes.push(`Cargo: ${dbPos || "—"} → ${row.cargo}`);
        }
        if (row.payroll_type && (existing.payroll_type || "").toLowerCase() !== row.payroll_type.toLowerCase()) {
          changes.push(`Nómina actualizada`);
        }
        if (row.email && (existing.email || "").toLowerCase() !== row.email.toLowerCase()) {
          changes.push(`Correo actualizado`);
        }
        if (row.phone && (existing.phone || "").trim() !== row.phone.trim()) {
          changes.push(`Celular actualizado`);
        }

        const hasEval = evalCollabIds.has(existing.id);
        const hasPendingAsg = pendingAssignCollabIds.has(existing.id);
        if (!hasEval && hasPendingAsg && !tenure.meetsSixMonths) {
          changes.push("Retirar asignación pendiente (≤ 6m)");
        }

        if (changes.length > 0) {
          existingToUpdate.push({
            dbId: existing.id,
            document_number: doc,
            full_name: existing.full_name || row.full_name,
            cargo: row.cargo || dbPos,
            area: row.area || dbArea,
            payroll_type: row.payroll_type || existing.payroll_type || "",
            hire_date: row.hire_date,
            dbHireDate: existing.hire_date,
            dbStatus: existing.status,
            eligibleDate: tenure.eligibleDateStr,
            months: tenure.months,
            daysUntilSixMonths: tenure.daysUntilSixMonths,
            hasEvaluation: hasEval,
            hasPendingAssignment: hasPendingAsg,
            changes,
          });
        } else {
          existingUnchangedCount++;
        }
      }
    }

    // Detectar colaboradores activos en BD que ya NO vienen en el Excel (excluyendo cuentas del sistema)
    const missingActiveInDb: PayrollSyncPreviewItem[] = [];
    let protectedSystemProfilesCount = 0;

    for (const c of dbCollabs) {
      if (c.status !== "activo") continue;
      const cd = cleanDoc(c.document_number);
      if (!cd || excelByDoc.has(cd)) continue;
      if (protectedStaffDocs.has(cd)) {
        protectedSystemProfilesCount++;
        continue;
      }

      const tenure = calculateTenureInfo(c.hire_date);
      const dbPos = Array.isArray(c.positions) ? c.positions[0]?.name : c.positions?.name || "Sin Cargo";
      const dbArea = Array.isArray(c.areas) ? c.areas[0]?.name : c.areas?.name || "Sin Área";

      missingActiveInDb.push({
        dbId: c.id,
        document_number: cd,
        full_name: c.full_name || `${c.first_name || ""} ${c.last_name || ""}`.trim(),
        cargo: dbPos,
        area: dbArea,
        payroll_type: c.payroll_type || "",
        hire_date: c.hire_date || "",
        dbHireDate: c.hire_date,
        dbStatus: c.status,
        eligibleDate: tenure.eligibleDateStr,
        months: tenure.months,
        daysUntilSixMonths: tenure.daysUntilSixMonths,
        hasEvaluation: evalCollabIds.has(c.id),
        hasPendingAssignment: pendingAssignCollabIds.has(c.id),
      });
    }

    newUnder6Months.sort((a, b) => a.daysUntilSixMonths - b.daysUntilSixMonths);
    newEligibleGt6.sort((a, b) => a.full_name.localeCompare(b.full_name));
    missingActiveInDb.sort((a, b) => a.full_name.localeCompare(b.full_name));

    return {
      totalExcelRows: excelByDoc.size,
      newUnder6Months,
      newEligibleGt6,
      existingToUpdate,
      existingUnchangedCount,
      missingActiveInDb,
      protectedSystemProfilesCount,
    };
  } catch (err: any) {
    console.error("Error in previewPayrollExcelSync:", err);
    return { ...empty, error: err?.message || "Error al analizar el archivo Excel" };
  }
}

/**
 * Ejecuta la sincronización confirmada por Admin/RRHH:
 * - Inserta nuevos ≤ 6m (bloqueados para EVD, en seguimiento automático en Notificaciones)
 * - Inserta nuevos > 6m (habilitados y notificados en Notificaciones para asignar líder)
 * - Actualiza existentes desde el Excel SIN tocar jamás evaluaciones realizadas
 * - Opcionalmente inactiva retirados/no renovados (quitando solo asignaciones pendientes)
 */
export async function executePayrollExcelSync(params: {
  rows: PayrollSyncInputRow[];
  includeNewUnder6m: boolean;
  includeNewGt6m: boolean;
  updateExisting: boolean;
  inactivateMissingIds: string[];
  sendSignatureEmails?: boolean;
}): Promise<{
  success: boolean;
  createdUnder6m: number;
  createdEligibleGt6: number;
  updatedExisting: number;
  inactivatedMissing: number;
  cleanedPendingAssignments: number;
  signatureEmailsSent: number;
  signatureEmailsSkippedNoEmail: number;
  signatureEmailsFailed: number;
  error?: string;
}> {
  try {
    const auth = await verifyAdminOrRrhh();
    if (!auth.ok) {
      return {
        success: false,
        createdUnder6m: 0,
        createdEligibleGt6: 0,
        updatedExisting: 0,
        inactivatedMissing: 0,
        cleanedPendingAssignments: 0,
        signatureEmailsSent: 0,
        signatureEmailsSkippedNoEmail: 0,
        signatureEmailsFailed: 0,
        error: auth.error,
      };
    }

    const { adminClient, companyId, fullName: actorName } = auth;

    // Deduplicar filas del Excel
    const excelByDoc = new Map<string, PayrollSyncInputRow>();
    for (const r of params.rows) {
      const cd = cleanDoc(r.document_number);
      if (!cd) continue;
      excelByDoc.set(cd, { ...r, document_number: cd });
    }

    const [existingAreas, existingPositions, dbCollabs, dbEvals, adminProfiles] = await Promise.all([
      fetchAllRows(adminClient, "areas", "id, name"),
      fetchAllRows(adminClient, "positions", "id, name"),
      fetchAllRows(
        adminClient,
        "collaborators",
        "id, document_number, full_name, hire_date, status, email, phone, payroll_type, contract_type, area_id, position_id, workplace, workplace_city"
      ),
      fetchAllRows(adminClient, "evaluations", "evaluatee_id"),
      adminClient
        .from("profiles")
        .select("id, company_id, roles!inner(name)")
        .eq("active", true)
        .in("roles.name", ["admin", "rrhh"])
        .then((r: any) => r.data || []),
    ]);

    const areasMap = new Map<string, string>(
      existingAreas.map((a) => [String(a.name || "").trim().toLowerCase(), a.id])
    );
    const posMap = new Map<string, string>(
      existingPositions.map((p) => [String(p.name || "").trim().toLowerCase(), p.id])
    );
    const dbByDoc = new Map<string, any>();
    dbCollabs.forEach((c) => {
      const cd = cleanDoc(c.document_number);
      if (cd) dbByDoc.set(cd, c);
    });
    const evalCollabIds = new Set(dbEvals.map((e) => e.evaluatee_id).filter(Boolean));

    const ensureAreaId = async (areaName?: string): Promise<string | null> => {
      if (!areaName || !areaName.trim()) return null;
      const key = areaName.trim().toLowerCase();
      if (areasMap.has(key)) return areasMap.get(key)!;
      const { data } = await adminClient
        .from("areas")
        .insert({
          name: areaName.trim(),
          company_id: companyId,
          code: key.replace(/[^a-z0-9]/g, "").substring(0, 6).toUpperCase() || "AREA",
        })
        .select("id")
        .single();
      if (data?.id) {
        areasMap.set(key, data.id);
        return data.id;
      }
      return null;
    };

    const ensurePositionId = async (posName?: string): Promise<string | null> => {
      if (!posName || !posName.trim()) return null;
      const key = posName.trim().toLowerCase();
      if (posMap.has(key)) return posMap.get(key)!;
      const { data } = await adminClient
        .from("positions")
        .insert({
          name: posName.trim(),
          company_id: companyId,
        })
        .select("id")
        .single();
      if (data?.id) {
        posMap.set(key, data.id);
        return data.id;
      }
      return null;
    };

    const newUnder6Payloads: any[] = [];
    const newGt6Payloads: any[] = [];
    const existingUpdatePayloads: Array<{ id: string; data: any; shouldCleanPending: boolean }> = [];

    for (const [doc, row] of excelByDoc.entries()) {
      const tenure = calculateTenureInfo(row.hire_date);
      const existing = dbByDoc.get(doc);

      if (!existing) {
        const isEligibleNew = row.status === "activo" && tenure.meetsSixMonths;
        if (isEligibleNew && !params.includeNewGt6m) continue;
        if (!isEligibleNew && !params.includeNewUnder6m) continue;

        const [areaId, posId] = await Promise.all([
          ensureAreaId(row.area),
          ensurePositionId(row.cargo),
        ]);

        const payload = {
          company_id: companyId,
          document_type: row.document_type || "CC",
          document_number: doc,
          first_name: row.first_name || row.full_name,
          last_name: row.last_name || "",
          email: row.email || null,
          phone: row.phone || null,
          area_id: areaId,
          position_id: posId,
          hire_date: row.hire_date || null,
          termination_date: row.termination_date || null,
          birth_date: row.birth_date || null,
          contract_type: row.contract_type || "fijo",
          payroll_type: row.payroll_type || null,
          workplace: row.workplace || null,
          workplace_city: row.workplace_city || null,
          status: row.status === "inactivo" ? "inactivo" : "activo",
          active: row.status !== "inactivo",
        };

        if (isEligibleNew) newGt6Payloads.push(payload);
        else newUnder6Payloads.push(payload);
      } else if (params.updateExisting) {
        const [areaId, posId] = await Promise.all([
          row.area ? ensureAreaId(row.area) : Promise.resolve(existing.area_id),
          row.cargo ? ensurePositionId(row.cargo) : Promise.resolve(existing.position_id),
        ]);

        const nextStatus = row.status === "inactivo" ? "inactivo" : "activo";
        const updateData: any = {
          hire_date: row.hire_date || existing.hire_date || null,
          termination_date: row.termination_date || null,
          status: nextStatus,
          active: nextStatus === "activo",
          position_id: posId || existing.position_id || null,
          area_id: areaId || existing.area_id || null,
          payroll_type: row.payroll_type || existing.payroll_type || null,
          contract_type: row.contract_type || existing.contract_type || null,
          email: row.email || existing.email || null,
          phone: row.phone || existing.phone || null,
          workplace: row.workplace || existing.workplace || null,
          workplace_city: row.workplace_city || existing.workplace_city || null,
          updated_at: new Date().toISOString(),
        };

        const hasEval = evalCollabIds.has(existing.id);
        const shouldCleanPending = !hasEval && (!tenure.meetsSixMonths || nextStatus !== "activo");
        existingUpdatePayloads.push({ id: existing.id, data: updateData, shouldCleanPending });
      }
    }

    let createdUnder6m = 0;
    let createdEligibleGt6 = 0;
    let updatedExisting = 0;
    let cleanedPendingAssignments = 0;
    let inactivatedMissing = 0;

    // 1. Insertar nuevos <= 6 meses en lotes
    const insertedUnder6Ids: string[] = [];
    if (newUnder6Payloads.length > 0) {
      for (let i = 0; i < newUnder6Payloads.length; i += 100) {
        const chunk = newUnder6Payloads.slice(i, i + 100);
        const { data, error } = await adminClient
          .from("collaborators")
          .upsert(chunk, { onConflict: "company_id,document_number" })
          .select("id");
        if (error) throw new Error(`Error creando nuevos <= 6m: ${error.message}`);
        if (data) insertedUnder6Ids.push(...data.map((d: any) => d.id));
        createdUnder6m += data?.length || chunk.length;
      }
    }

    // 2. Insertar nuevos > 6 meses y notificar a Admin y RRHH para asignar líder
    const insertedGt6Collabs: any[] = [];
    if (newGt6Payloads.length > 0) {
      for (let i = 0; i < newGt6Payloads.length; i += 100) {
        const chunk = newGt6Payloads.slice(i, i + 100);
        const { data, error } = await adminClient
          .from("collaborators")
          .upsert(chunk, { onConflict: "company_id,document_number" })
          .select("id, document_number, full_name, hire_date");
        if (error) throw new Error(`Error creando nuevos > 6m: ${error.message}`);
        if (data) insertedGt6Collabs.push(...data);
      }
      createdEligibleGt6 = insertedGt6Collabs.length;

      // Generar notificación para cada Admin/RRHH indicando que requieren asignación de líder
      if (insertedGt6Collabs.length > 0 && adminProfiles.length > 0) {
        const notifsToInsert: any[] = [];
        for (const nc of insertedGt6Collabs) {
          for (const ap of adminProfiles) {
            notifsToInsert.push({
              user_id: ap.id,
              company_id: ap.company_id || companyId,
              type: "colaborador_nuevo",
              title: `Nuevo colaborador (> 6 meses): ${nc.full_name}`,
              message: `${nc.full_name} (CC ${nc.document_number}) fue agregado desde el Excel de nómina con fecha de ingreso ${nc.hire_date}. Ya supera los 6 meses y está listo para asignarle líder evaluador.`,
              action_url: "/administracion/asignaciones",
              related_id: nc.id,
              related_type: "new_eligible_no_leader",
              read: false,
            });
          }
        }
        if (notifsToInsert.length > 0) {
          await adminClient.from("notifications").insert(notifsToInsert);
        }
      }
    }

    // 3. Actualizar existentes (en paralelo controlado por lotes de 20)
    for (let i = 0; i < existingUpdatePayloads.length; i += 20) {
      const batch = existingUpdatePayloads.slice(i, i + 20);
      await Promise.all(
        batch.map(async (item) => {
          const { error } = await adminClient
            .from("collaborators")
            .update(item.data)
            .eq("id", item.id);
          if (!error) updatedExisting++;

          if (item.shouldCleanPending) {
            const { data: delAsg } = await adminClient
              .from("evaluation_assignments")
              .delete()
              .eq("collaborator_id", item.id)
              .is("evaluation_id", null)
              .eq("status", "pendiente")
              .select("id");
            if (delAsg?.length) cleanedPendingAssignments += delAsg.length;
          }
        })
      );
    }

    // 4. Opcional: Inactivar colaboradores activos que ya no vienen en el Excel (NUNCA borrar evaluaciones)
    if (params.inactivateMissingIds && params.inactivateMissingIds.length > 0) {
      const uniqueIds = Array.from(new Set(params.inactivateMissingIds));
      for (let i = 0; i < uniqueIds.length; i += 100) {
        const chunk = uniqueIds.slice(i, i + 100);
        const { error: inactErr } = await adminClient
          .from("collaborators")
          .update({
            status: "inactivo",
            active: false,
            updated_at: new Date().toISOString(),
          })
          .in("id", chunk);
        if (inactErr) throw new Error(`Error inactivando retirados: ${inactErr.message}`);
        inactivatedMissing += chunk.length;

        const { data: delAsg } = await adminClient
          .from("evaluation_assignments")
          .delete()
          .in("collaborator_id", chunk)
          .is("evaluation_id", null)
          .eq("status", "pendiente")
          .select("id");
        if (delAsg?.length) cleanedPendingAssignments += delAsg.length;
      }
    }

    // 5. Enviar correos de registro de firma en lotes masivos (Resend Batch) a TODOS los nuevos creados
    let signatureEmailsSent = 0;
    let signatureEmailsSkippedNoEmail = 0;
    let signatureEmailsFailed = 0;
    const allNewCollabIds = [
      ...insertedUnder6Ids,
      ...insertedGt6Collabs.map((c: any) => c.id).filter(Boolean),
    ];

    if (params.sendSignatureEmails !== false && allNewCollabIds.length > 0) {
      try {
        const batchRes = await sendSignatureInvitesBatch(allNewCollabIds, {
          skipAuth: true,
          actorId: auth.userId,
          actorName: actorName || "Admin/RRHH",
          companyId,
        });
        signatureEmailsSent = batchRes.sent;
        signatureEmailsSkippedNoEmail = batchRes.skippedNoEmail;
        signatureEmailsFailed = batchRes.failed;
      } catch (mailErr) {
        console.warn("Warning sending batch signature invites in executePayrollExcelSync:", mailErr);
      }
    }

    await logAudit(
      "crear",
      "collaborators",
      undefined,
      `[sincronizacion_nomina_excel] Ejecutada por ${actorName || "Admin/RRHH"}: +${createdUnder6m} nuevos (≤6m en seguimiento), +${createdEligibleGt6} nuevos (>6m listos para asignar líder), ${updatedExisting} actualizados, ${inactivatedMissing} inactivados, ${cleanedPendingAssignments} asignaciones pendientes limpiadas, ${signatureEmailsSent} correos de firma enviados.`
    );

    revalidatePath("/colaboradores");
    revalidatePath("/administracion/asignaciones");
    revalidatePath("/administracion/importar");
    revalidatePath("/notificaciones");
    revalidatePath("/evaluaciones/nueva");
    revalidatePath("/dashboard");
    revalidatePath("/reportes");

    return {
      success: true,
      createdUnder6m,
      createdEligibleGt6,
      updatedExisting,
      inactivatedMissing,
      cleanedPendingAssignments,
      signatureEmailsSent,
      signatureEmailsSkippedNoEmail,
      signatureEmailsFailed,
    };
  } catch (err: any) {
    console.error("Error in executePayrollExcelSync:", err);
    return {
      success: false,
      createdUnder6m: 0,
      createdEligibleGt6: 0,
      updatedExisting: 0,
      inactivatedMissing: 0,
      cleanedPendingAssignments: 0,
      signatureEmailsSent: 0,
      signatureEmailsSkippedNoEmail: 0,
      signatureEmailsFailed: 0,
      error: err?.message || "Error al ejecutar la sincronización de nómina",
    };
  }
}
