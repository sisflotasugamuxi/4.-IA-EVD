"use server";

import { createServerClient } from "@supabase/ssr";
import { createAdminClient, syncProfilesToCollaborators, getConfirmed6mCollaboratorIds } from "@/lib/supabase/server";
import { evaluateCollaboratorEligibility } from "@/lib/tenure";
import { cookies } from "next/headers";
import { revalidatePath, unstable_noStore as noStore } from "next/cache";
import { logAudit } from "./audit";
import type { EvaluationAssignment, AssignmentLeaderSummary } from "@/types";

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

async function getSupabaseAdmin() {
  return createAdminClient();
}

/**
 * Obtiene todas las asignaciones de evaluación según filtros
 */
export async function getEvaluationAssignments(filters?: {
  year?: number;
  leaderId?: string;
  status?: string;
  search?: string;
}): Promise<{
  data: EvaluationAssignment[];
  tableNotCreated?: boolean;
  error?: string;
}> {
  noStore();
  try {
    const supabase = await getSupabaseAdmin();
    const currentYear = filters?.year || new Date().getFullYear();

    let query = supabase
      .from("evaluation_assignments")
      .select(`
        id, company_id, evaluation_year, version_id, evaluator_id, collaborator_id, evaluation_id,
        status, notes, assigned_by, created_at, updated_at,
        evaluator:profiles!evaluator_id(id, first_name, last_name, email, document_number, phone, positions(id, name)),
        collaborator:collaborators!collaborator_id(id, first_name, last_name, full_name, document_number, email, status, areas(id, name), positions(id, name)),
        evaluation:evaluations!evaluation_id(id, status, evaluation_date, created_at, finalized_at, result:evaluation_results(overall_average, result))
      `)
      .eq("evaluation_year", currentYear);

    if (filters?.leaderId) {
      query = query.eq("evaluator_id", filters.leaderId);
    }
    if (filters?.status && filters.status !== "todos") {
      query = query.eq("status", filters.status);
    }

    const { data, error } = await query.order("created_at", { ascending: false });

    let result: EvaluationAssignment[] = [];

    if (error) {
      if (
        error.code === "PGRST205" ||
        (error.message.includes("does not exist") && error.message.includes("evaluation_assignments"))
      ) {
        return { data: [], tableNotCreated: true, error: "La tabla evaluation_assignments aún no ha sido creada en Supabase." };
      }

      // Si falla la consulta con joins complejos (por relaciones de clave foránea o caché de PostgREST),
      // realizamos una consulta directa y ensamblamos las relaciones en memoria de forma 100% resiliente.
      let simpleQuery = supabase
        .from("evaluation_assignments")
        .select("id, company_id, evaluation_year, version_id, evaluator_id, collaborator_id, evaluation_id, status, notes, assigned_by, created_at, updated_at")
        .eq("evaluation_year", currentYear);

      if (filters?.leaderId) {
        simpleQuery = simpleQuery.eq("evaluator_id", filters.leaderId);
      }
      if (filters?.status && filters.status !== "todos") {
        simpleQuery = simpleQuery.eq("status", filters.status);
      }

      const simpleRes = await simpleQuery.order("created_at", { ascending: false });

      if (simpleRes.error) {
        if (simpleRes.error.code === "PGRST205" || simpleRes.error.message.includes("does not exist")) {
          return { data: [], tableNotCreated: true, error: "La tabla evaluation_assignments aún no ha sido creada en Supabase." };
        }
        return { data: [], error: simpleRes.error.message };
      }

      const assignmentsRaw = simpleRes.data || [];
      if (assignmentsRaw.length > 0) {
        const evalIds = assignmentsRaw.map((a: any) => a.evaluation_id).filter(Boolean);
        const [evaluatorsRes, collabsRes, evalsRes] = await Promise.all([
          supabase.from("profiles").select("id, first_name, last_name, email, document_number, phone, positions(id, name)"),
          supabase.from("collaborators").select("id, first_name, last_name, full_name, document_number, email, status, areas(id, name), positions(id, name)"),
          evalIds.length > 0
            ? supabase.from("evaluations").select("id, status, evaluation_date, created_at, finalized_at, result:evaluation_results(overall_average, result)").in("id", evalIds)
            : Promise.resolve({ data: [] })
        ]);

        const evMap = new Map((evaluatorsRes.data || []).map((e: any) => [e.id, e]));
        const colMap = new Map((collabsRes.data || []).map((c: any) => [c.id, c]));
        const evalsMap = new Map(((evalsRes as any).data || []).map((ev: any) => [ev.id, ev]));

        result = assignmentsRaw.map((item: any) => ({
          ...item,
          evaluator: evMap.get(item.evaluator_id) || null,
          collaborator: colMap.get(item.collaborator_id) || null,
          evaluation: item.evaluation_id ? evalsMap.get(item.evaluation_id) || null : null,
        })) as EvaluationAssignment[];
      }
    } else {
      result = (data || []) as unknown as EvaluationAssignment[];
    }

    // Filtro de búsqueda en memoria (nombre o cédula)
    if (filters?.search && filters.search.trim()) {
      const q = filters.search.toLowerCase().trim();
      result = result.filter((item) => {
        const collabName = (item.collaborator?.full_name || `${item.collaborator?.first_name || ""} ${item.collaborator?.last_name || ""}`).toLowerCase();
        const collabDoc = (item.collaborator?.document_number || "").toLowerCase();
        const leaderName = `${item.evaluator?.first_name || ""} ${item.evaluator?.last_name || ""}`.toLowerCase();
        const leaderDoc = (item.evaluator?.document_number || "").toLowerCase();
        return collabName.includes(q) || collabDoc.includes(q) || leaderName.includes(q) || leaderDoc.includes(q);
      });
    }

    return { data: result };
  } catch (err: any) {
    console.error("Exception in getEvaluationAssignments:", err);
    return { data: [], error: err?.message || "Error al cargar asignaciones" };
  }
}

/**
 * Obtiene todos los datos consolidados del dashboard de asignaciones en una sola consulta
 */
export async function getEvaluationAssignmentsDashboard(year?: number): Promise<{
  assignments: EvaluationAssignment[];
  summaries: AssignmentLeaderSummary[];
  stats: {
    totalAssignments: number;
    totalCompleted: number;
    totalPendingSignature: number;
    totalInProgress: number;
    totalPending: number;
    totalLeaders: number;
    overallCompletion: number;
  };
  tableNotCreated?: boolean;
  error?: string;
}> {
  noStore();
  const emptyStats = {
    totalAssignments: 0,
    totalCompleted: 0,
    totalPendingSignature: 0,
    totalInProgress: 0,
    totalPending: 0,
    totalLeaders: 0,
    overallCompletion: 0,
  };

  try {
    const res = await getEvaluationAssignments({ year });
    if (res.tableNotCreated) {
      return {
        assignments: [],
        summaries: [],
        stats: emptyStats,
        tableNotCreated: true,
        error: res.error,
      };
    }
    if (res.error) {
      return {
        assignments: [],
        summaries: [],
        stats: emptyStats,
        error: res.error,
      };
    }

    const items = res.data || [];

    // 1. Agrupar por líder
    const byLeader: Record<string, AssignmentLeaderSummary> = {};

    items.forEach((item) => {
      const leader = item.evaluator;
      const leaderId = item.evaluator_id || "sin_lider";
      if (!byLeader[leaderId]) {
        const fullName = leader ? `${leader.first_name || ""} ${leader.last_name || ""}`.trim() : "Líder Desconocido";
        const posName = Array.isArray(leader?.positions) ? leader?.positions[0]?.name : leader?.positions?.name;
        byLeader[leaderId] = {
          leaderId,
          leaderName: fullName || "Sin Nombre",
          leaderEmail: leader?.email || "—",
          leaderPosition: posName || "Sin Cargo",
          totalAssigned: 0,
          finalizedCount: 0,
          pendingCount: 0,
          inProgressCount: 0,
          pendingSignatureCount: 0,
          completionPercentage: 0,
          averageScore: 0,
          assignments: [],
        };
      }

      const current = byLeader[leaderId];
      current.totalAssigned += 1;
      current.assignments.push(item);

      const st = (item.status || "").toLowerCase();
      if (st === "finalizada") current.finalizedCount += 1;
      else if (st === "pendiente_firma") current.pendingSignatureCount += 1;
      else if (st === "en_proceso") current.inProgressCount += 1;
      else current.pendingCount += 1;
    });

    const summaries = Object.values(byLeader).map((l) => {
      const completed = l.finalizedCount;
      l.completionPercentage = l.totalAssigned > 0 ? Math.round((completed / l.totalAssigned) * 100) : 0;

      let scoreSum = 0;
      let scoreCount = 0;
      l.assignments.forEach((a) => {
        const resObj = Array.isArray(a.evaluation?.result) ? a.evaluation.result[0] : a.evaluation?.result;
        const avg = resObj?.overall_average;
        if (avg != null && Number(avg) > 0) {
          scoreSum += Number(avg);
          scoreCount += 1;
        }
      });
      l.averageScore = scoreCount > 0 ? Number((scoreSum / scoreCount).toFixed(2)) : 0;
      return l;
    });

    summaries.sort((a, b) => (a.leaderName || "").localeCompare(b.leaderName || ""));

    // 2. Métricas globales
    const total = items.length;
    const completed = items.filter((i) => i.status === "finalizada").length;
    const pendingSig = items.filter((i) => i.status === "pendiente_firma").length;
    const inProgress = items.filter((i) => i.status === "en_proceso").length;
    const pending = items.filter((i) => !i.status || i.status === "pendiente").length;
    const distinctLeaders = new Set(items.map((i) => i.evaluator_id)).size;
    const overallCompletion = total > 0 ? Math.round((completed / total) * 100) : 0;

    const stats = {
      totalAssignments: total,
      totalCompleted: completed,
      totalPendingSignature: pendingSig,
      totalInProgress: inProgress,
      totalPending: pending,
      totalLeaders: distinctLeaders,
      overallCompletion,
    };

    return {
      assignments: items,
      summaries,
      stats,
    };
  } catch (err: any) {
    console.error("Exception in getEvaluationAssignmentsDashboard:", err);
    return {
      assignments: [],
      summaries: [],
      stats: emptyStats,
      error: err?.message || "Error al procesar resumen de asignaciones",
    };
  }
}

/**
 * Obtiene el resumen consolidado agrupado por líder
 */
export async function getAssignmentsSummaryByLeader(year?: number): Promise<{
  data: AssignmentLeaderSummary[];
  tableNotCreated?: boolean;
  error?: string;
}> {
  noStore();
  try {
    const dash = await getEvaluationAssignmentsDashboard(year);
    if (dash.tableNotCreated) {
      return { data: [], tableNotCreated: true, error: dash.error };
    }
    if (dash.error) {
      return { data: [], error: dash.error };
    }
    return { data: dash.summaries };
  } catch (err: any) {
    console.error("Error in getAssignmentsSummaryByLeader:", err);
    return { data: [], error: err?.message || "Error al agrupar por líder" };
  }
}

/**
 * Obtiene métricas globales de asignaciones
 */
export async function getAssignmentsStats(year?: number) {
  noStore();
  const emptyStats = {
    tableNotCreated: false,
    totalAssignments: 0,
    totalCompleted: 0,
    totalPendingSignature: 0,
    totalInProgress: 0,
    totalPending: 0,
    totalLeaders: 0,
    overallCompletion: 0,
  };

  try {
    const dash = await getEvaluationAssignmentsDashboard(year);
    if (dash.tableNotCreated) {
      return { ...emptyStats, tableNotCreated: true, error: dash.error };
    }
    return {
      ...dash.stats,
      tableNotCreated: false,
      error: dash.error,
    };
  } catch (err: any) {
    console.error("Error in getAssignmentsStats:", err);
    return { ...emptyStats, error: err?.message };
  }
}

/**
 * Crea o actualiza una asignación individual
 */
export async function createOrUpdateAssignment(payload: {
  evaluator_id: string;
  collaborator_id: string;
  evaluation_year?: number;
  notes?: string;
}) {
  try {
    const supabase = await getSupabase();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return { error: "No autenticado" };

    const adminClient = await getSupabaseAdmin();
    const year = payload.evaluation_year || new Date().getFullYear();

    // Obtener company_id del usuario
    const { data: profile } = await adminClient
      .from("profiles")
      .select("company_id")
      .eq("id", userData.user.id)
      .single();

    if (!profile?.company_id) return { error: "Compañía no encontrada" };

    // Buscar si ya existe una evaluación registrada para este colaborador y año
    const [{ data: existingEval }, { data: collabRow }, confirmed6mIds] = await Promise.all([
      adminClient
        .from("evaluations")
        .select("id, status")
        .eq("evaluatee_id", payload.collaborator_id)
        .eq("evaluation_year", year)
        .maybeSingle(),
      adminClient
        .from("collaborators")
        .select("id, full_name, status, hire_date")
        .eq("id", payload.collaborator_id)
        .maybeSingle(),
      getConfirmed6mCollaboratorIds(adminClient),
    ]);

    // Validar regla de 6 meses activos (salvo si ya tiene una evaluación creada en el ciclo)
    if (!existingEval && collabRow) {
      const eligibility = evaluateCollaboratorEligibility({
        status: collabRow.status,
        hire_date: collabRow.hire_date,
        isConfirmed6m: confirmed6mIds.has(collabRow.id),
      });
      if (!eligibility.eligible) {
        return {
          error: `No se puede asignar a ${collabRow.full_name || "este colaborador"}: ${eligibility.reason}`,
        };
      }
    }

    const insertData: any = {
      company_id: profile.company_id,
      evaluation_year: year,
      evaluator_id: payload.evaluator_id,
      collaborator_id: payload.collaborator_id,
      notes: payload.notes || null,
      assigned_by: userData.user.id,
      updated_at: new Date().toISOString(),
    };

    if (existingEval) {
      insertData.evaluation_id = existingEval.id;
      insertData.status = existingEval.status;
    } else {
      insertData.status = "pendiente";
    }

    const { data, error } = await adminClient
      .from("evaluation_assignments")
      .upsert(insertData, { onConflict: "evaluation_year,collaborator_id" })
      .select()
      .single();

    if (error) {
      console.error("Error upserting assignment:", error);
      return { error: error.message };
    }

    await logAudit(
      "crear",
      "evaluation_assignments",
      data.id,
      `[asignacion_evaluacion] Colaborador ID ${payload.collaborator_id} asignado a evaluador ID ${payload.evaluator_id} para ciclo ${year}`
    );

    try {
      revalidatePath("/administracion/asignaciones");
      revalidatePath("/evaluaciones");
      revalidatePath("/reportes");
    } catch (e) {
      console.warn("Revalidation non-fatal error:", e);
    }

    return { success: true, data };
  } catch (err: any) {
    console.error("Exception in createOrUpdateAssignment:", err);
    return { error: err?.message || "Error al crear la asignación" };
  }
}

/**
 * Asignación masiva de colaboradores a un líder
 */
export async function bulkAssignCollaborators(payload: {
  evaluator_id: string;
  collaborator_ids: string[];
  evaluation_year?: number;
  notes?: string;
}) {
  try {
    const supabase = await getSupabase();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return { error: "No autenticado" };

    const adminClient = await getSupabaseAdmin();
    const year = payload.evaluation_year || new Date().getFullYear();

    const { data: profile } = await adminClient
      .from("profiles")
      .select("company_id")
      .eq("id", userData.user.id)
      .single();

    if (!profile?.company_id) return { error: "Compañía no encontrada" };

    // Deduplicar IDs de colaboradores recibidos
    const uniqueCollabIds = Array.from(new Set(payload.collaborator_ids || []));
    if (uniqueCollabIds.length === 0) {
      return { error: "No se seleccionaron colaboradores para asignar" };
    }

    // Buscar evaluaciones existentes y validar antigüedad >= 6 meses para estos colaboradores
    const [{ data: existingEvals }, { data: collabRows }, confirmed6mIds] = await Promise.all([
      adminClient
        .from("evaluations")
        .select("id, evaluatee_id, status")
        .in("evaluatee_id", uniqueCollabIds)
        .eq("evaluation_year", year),
      adminClient
        .from("collaborators")
        .select("id, full_name, status, hire_date")
        .in("id", uniqueCollabIds),
      getConfirmed6mCollaboratorIds(adminClient),
    ]);

    const evalsMap: Record<string, { id: string; status: string }> = {};
    (existingEvals || []).forEach((ev) => {
      evalsMap[ev.evaluatee_id] = { id: ev.id, status: ev.status };
    });

    const collabMap = new Map((collabRows || []).map((c: any) => [c.id, c]));
    const eligibleCollabIds: string[] = [];
    const blockedReasons: string[] = [];

    for (const collabId of uniqueCollabIds) {
      if (evalsMap[collabId]) {
        eligibleCollabIds.push(collabId);
        continue;
      }
      const c = collabMap.get(collabId);
      const elig = evaluateCollaboratorEligibility({
        status: c?.status,
        hire_date: c?.hire_date,
        isConfirmed6m: confirmed6mIds.has(collabId),
      });
      if (elig.eligible) {
        eligibleCollabIds.push(collabId);
      } else {
        blockedReasons.push(`${c?.full_name || collabId}: ${elig.reason}`);
      }
    }

    if (eligibleCollabIds.length === 0) {
      return {
        error: blockedReasons[0] || "Ninguno de los colaboradores seleccionados cumple la regla de 6 meses activos.",
      };
    }

    const rowsToUpsert = eligibleCollabIds.map((collabId) => {
      const existing = evalsMap[collabId];
      return {
        company_id: profile.company_id,
        evaluation_year: year,
        evaluator_id: payload.evaluator_id,
        collaborator_id: collabId,
        evaluation_id: existing?.id || null,
        status: existing?.status || "pendiente",
        notes: payload.notes || null,
        assigned_by: userData.user.id,
        updated_at: new Date().toISOString(),
      };
    });

    const { data, error } = await adminClient
      .from("evaluation_assignments")
      .upsert(rowsToUpsert, { onConflict: "evaluation_year,collaborator_id" });

    if (error) {
      console.error("Error bulk upserting assignments:", error);
      return { error: error.message };
    }

    await logAudit(
      "crear",
      "evaluation_assignments",
      payload.evaluator_id,
      `[asignacion_masiva_evaluacion] Asignados ${eligibleCollabIds.length} colaboradores al evaluador ID ${payload.evaluator_id} para ciclo ${year}${blockedReasons.length > 0 ? ` (${blockedReasons.length} omitidos por regla de 6 meses)` : ""}`
    );

    try {
      revalidatePath("/administracion/asignaciones");
      revalidatePath("/evaluaciones");
      revalidatePath("/reportes");
    } catch (e) {
      console.warn("Revalidation non-fatal error:", e);
    }

    return { success: true, count: eligibleCollabIds.length, skippedCount: blockedReasons.length };
  } catch (err: any) {
    console.error("Exception in bulkAssignCollaborators:", err);
    return { error: err?.message || "Error en asignación masiva" };
  }
}

/**
 * Elimina una asignación existente
 */
export async function deleteAssignment(id: string) {
  try {
    const supabase = await getSupabase();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return { error: "No autenticado" };

    const adminClient = await getSupabaseAdmin();
    const { error } = await adminClient
      .from("evaluation_assignments")
      .delete()
      .eq("id", id);

    if (error) {
      console.error("Error deleting assignment:", error);
      return { error: error.message };
    }

    await logAudit(
      "eliminar",
      "evaluation_assignments",
      id,
      `[eliminar_asignacion_evaluacion] Eliminada asignación de evaluación ID ${id}`
    );

    try {
      revalidatePath("/administracion/asignaciones");
      revalidatePath("/evaluaciones");
      revalidatePath("/reportes");
    } catch (e) {
      console.warn("Revalidation non-fatal error:", e);
    }

    return { success: true };
  } catch (err: any) {
    console.error("Exception in deleteAssignment:", err);
    return { error: err?.message || "Error al eliminar asignación" };
  }
}

export interface ExcelAssignmentImportRow {
  doc_colaborador: string;
  nombre_colaborador?: string;
  cargo_colaborador?: string;
  doc_lider?: string;
  nombre_lider?: string;
  email_lider?: string;
  notas?: string;
}

export interface ExcelImportErrorItem {
  fila: number;
  documento_colaborador: string;
  nombre_colaborador?: string;
  cargo_colaborador?: string;
  documento_lider?: string;
  nombre_lider?: string;
  motivo: string;
  accion_sugerida?: string;
}

/**
 * Importa asignaciones masivas desde datos leídos de Excel
 */
export async function importAssignmentsFromExcelData(
  rows: ExcelAssignmentImportRow[],
  year?: number
): Promise<{
  success: boolean;
  totalRows: number;
  importedCount: number;
  errorCount?: number;
  errors: ExcelImportErrorItem[];
  error?: string;
}> {
  try {
    const supabase = await getSupabase();
    const { data: userData } = await supabase.auth.getUser();
    if (!userData.user) return { success: false, totalRows: 0, importedCount: 0, errors: [], error: "No autenticado" };

    const adminClient = await getSupabaseAdmin();
    const currentYear = year || new Date().getFullYear();

    const { data: profile } = await adminClient
      .from("profiles")
      .select("company_id")
      .eq("id", userData.user.id)
      .single();

    if (!profile?.company_id) return { success: false, totalRows: 0, importedCount: 0, errors: [], error: "Compañía no encontrada" };

    // Garantizar que los líderes/usuarios registrados en profiles con documento existan también en collaborators
    await syncProfilesToCollaborators(adminClient);

    // 1. Cargar todos los colaboradores para mapear por número de documento (incluyendo estado y fecha de ingreso)
    const [{ data: collabs }, confirmed6mIds] = await Promise.all([
      adminClient
        .from("collaborators")
        .select("id, document_number, full_name, status, hire_date"),
      getConfirmed6mCollaboratorIds(adminClient),
    ]);

    const cleanDoc = (doc: any) => (doc || "").toString().replace(/[^0-9a-zA-Z]/g, "").trim();

    const collabsByDoc: Record<string, { id: string; name: string; status?: string; hire_date?: string | null }> = {};
    (collabs || []).forEach((c: any) => {
      if (c.document_number) {
        const raw = c.document_number.toString().trim();
        const clean = cleanDoc(raw);
        const item = { id: c.id, name: c.full_name, status: c.status, hire_date: c.hire_date };
        collabsByDoc[raw] = item;
        if (clean) collabsByDoc[clean] = item;
      }
    });

    // 2. Cargar todos los perfiles de usuario del sistema (tolerante a roles)
    const { data: leaders } = await adminClient
      .from("profiles")
      .select("id, first_name, last_name, email, document_number");

    const leadersByDoc: Record<string, { id: string; name: string }> = {};
    const leadersByEmail: Record<string, { id: string; name: string }> = {};

    (leaders || []).forEach((l: any) => {
      const name = `${l.first_name || ""} ${l.last_name || ""}`.trim();
      if (l.document_number) {
        const raw = l.document_number.toString().trim();
        const clean = cleanDoc(raw);
        leadersByDoc[raw] = { id: l.id, name };
        if (clean) leadersByDoc[clean] = { id: l.id, name };
      }
      if (l.email) {
        leadersByEmail[l.email.toLowerCase().trim()] = { id: l.id, name };
      }
    });

    // 3. Cargar evaluaciones ya creadas para ese año
    const { data: existingEvals } = await adminClient
      .from("evaluations")
      .select("id, evaluatee_id, status")
      .eq("evaluation_year", currentYear);

    const evalsMap: Record<string, { id: string; status: string }> = {};
    (existingEvals || []).forEach((ev) => {
      evalsMap[ev.evaluatee_id] = { id: ev.id, status: ev.status };
    });

    // 4. Validar cada fila
    const validRows: any[] = [];
    const errors: ExcelImportErrorItem[] = [];

    rows.forEach((r, idx) => {
      const rowNum = idx + 2; // Considerando encabezado en fila 1
      const docCollab = (r.doc_colaborador || "").toString().trim();
      const docLeader = (r.doc_lider || "").toString().trim();
      const emailLeader = (r.email_lider || "").toString().toLowerCase().trim();
      const nameCollab = (r.nombre_colaborador || "").toString().trim();
      const cargoCollab = (r.cargo_colaborador || "").toString().trim();
      const nameLeader = (r.nombre_lider || "").toString().trim();

      if (!docCollab) {
        errors.push({
          fila: rowNum,
          documento_colaborador: "Sin Documento",
          nombre_colaborador: nameCollab || "—",
          cargo_colaborador: cargoCollab || "—",
          documento_lider: docLeader || "—",
          nombre_lider: nameLeader || "—",
          motivo: "Falta el número de documento del colaborador en esta fila",
          accion_sugerida: "Completar la columna de documento del colaborador en el archivo Excel",
        });
        return;
      }

      const cleanCollabDoc = cleanDoc(docCollab);
      const collab = collabsByDoc[docCollab] || (cleanCollabDoc ? collabsByDoc[cleanCollabDoc] : null);
      if (!collab) {
        errors.push({
          fila: rowNum,
          documento_colaborador: docCollab,
          nombre_colaborador: nameCollab || "—",
          cargo_colaborador: cargoCollab || "—",
          documento_lider: docLeader || "—",
          nombre_lider: nameLeader || "—",
          motivo: `Colaborador con documento ${docCollab} no existe en el sistema`,
          accion_sugerida: "Registrar al colaborador en el módulo de Colaboradores antes de asignarlo",
        });
        return;
      }

      const cleanLeaderDoc = cleanDoc(docLeader);
      let leader = docLeader ? (leadersByDoc[docLeader] || (cleanLeaderDoc ? leadersByDoc[cleanLeaderDoc] : null)) : null;
      if (!leader && emailLeader) {
        leader = leadersByEmail[emailLeader];
      }

      if (!leader) {
        errors.push({
          fila: rowNum,
          documento_colaborador: docCollab,
          nombre_colaborador: nameCollab || collab.name || "—",
          cargo_colaborador: cargoCollab || "—",
          documento_lider: docLeader || "—",
          nombre_lider: nameLeader || "—",
          motivo: `Líder evaluador no encontrado con doc: "${docLeader}" o correo: "${emailLeader}" (debe existir en Usuarios)`,
          accion_sugerida: "Verificar documento o correo del líder en Administración > Usuarios",
        });
        return;
      }

      const existingEval = evalsMap[collab.id];

      // Validar elegibilidad por antigüedad >= 6 meses (si no tiene ya evaluación creada en el ciclo)
      if (!existingEval) {
        const elig = evaluateCollaboratorEligibility({
          status: collab.status,
          hire_date: collab.hire_date,
          isConfirmed6m: confirmed6mIds.has(collab.id),
        });
        if (!elig.eligible) {
          errors.push({
            fila: rowNum,
            documento_colaborador: docCollab,
            nombre_colaborador: nameCollab || collab.name || "—",
            cargo_colaborador: cargoCollab || "—",
            documento_lider: docLeader || "—",
            nombre_lider: nameLeader || "—",
            motivo: elig.reason || "No cumple el requisito de 6 meses activos en la empresa",
            accion_sugerida:
              elig.state === "pendiente_confirmacion"
                ? "Confirmar continuidad/renovación del colaborador en Notificaciones"
                : "Esperar a que cumpla 6 meses activos o verificar su fecha de ingreso",
          });
          return;
        }
      }

      validRows.push({
        company_id: profile.company_id,
        evaluation_year: currentYear,
        evaluator_id: leader.id,
        collaborator_id: collab.id,
        evaluation_id: existingEval?.id || null,
        status: existingEval?.status || "pendiente",
        notes: r.notas || "Carga masiva Excel",
        assigned_by: userData.user.id,
        updated_at: new Date().toISOString(),
      });
    });

    if (validRows.length === 0) {
      return {
        success: false,
        totalRows: rows.length,
        importedCount: 0,
        errors,
        error: "No se encontraron filas válidas para importar. Revisa los errores detallados.",
      };
    }

    // 5. Deduplicar validRows por collaborator_id para evitar error en Postgres ON CONFLICT DO UPDATE command cannot affect row a second time
    const dedupedRowsMap = new Map<string, any>();
    validRows.forEach((row) => {
      // El último registro del Excel prevalece en caso de repetición
      dedupedRowsMap.set(row.collaborator_id, row);
    });
    const dedupedRows = Array.from(dedupedRowsMap.values());

    // 6. Upsert masivo sin duplicados de clave primaria
    const { error: upsertError } = await adminClient
      .from("evaluation_assignments")
      .upsert(dedupedRows, { onConflict: "evaluation_year,collaborator_id" });

    if (upsertError) {
      console.error("Error inserting excel assignments:", upsertError);
      return {
        success: false,
        totalRows: rows.length,
        importedCount: 0,
        errors,
        error: upsertError.message,
      };
    }

    await logAudit(
      "crear",
      "evaluation_assignments",
      undefined,
      `[importacion_excel_asignaciones] Importadas ${dedupedRows.length} asignaciones desde archivo Excel para ciclo ${currentYear}`
    );

    try {
      revalidatePath("/administracion/asignaciones");
      revalidatePath("/evaluaciones");
      revalidatePath("/reportes");
    } catch (revalErr) {
      console.warn("Revalidation warning:", revalErr);
    }

    return {
      success: true,
      totalRows: rows.length,
      importedCount: dedupedRows.length,
      errorCount: errors.length,
      errors,
    };
  } catch (err: any) {
    console.error("Exception in importAssignmentsFromExcelData:", err);
    return {
      success: false,
      totalRows: rows.length,
      importedCount: 0,
      errors: [],
      error: err?.message || "Error al procesar el archivo Excel",
    };
  }
}

/**
 * Obtiene la lista de líderes disponibles para asignar
 */
export async function getAvailableLeaders() {
  noStore();
  try {
    const adminClient = await getSupabaseAdmin();
    const { data, error } = await adminClient
      .from("profiles")
      .select(`
        id, first_name, last_name, email, document_number, phone,
        roles!inner(name, display_name),
        positions(name)
      `)
      .in("roles.name", ["lider", "admin", "rrhh", "gerencia"])
      .order("first_name", { ascending: true });

    if (error) {
      console.error("Error fetching leaders:", error);
      return { data: [] };
    }

    const leaders = (data || []).map((l: any) => ({
      id: l.id,
      name: `${l.first_name || ""} ${l.last_name || ""}`.trim(),
      email: l.email,
      document_number: l.document_number,
      role: l.roles?.display_name || l.roles?.name,
      position: Array.isArray(l.positions) ? l.positions[0]?.name : l.positions?.name || "Sin Cargo",
    }));

    return { data: leaders };
  } catch (err) {
    console.error(err);
    return { data: [] };
  }
}

/**
 * Obtiene la lista de colaboradores con su estado de asignación para el año
 */
export async function getCollaboratorsWithAssignmentStatus(year?: number) {
  noStore();
  try {
    const adminClient = await getSupabaseAdmin();
    const currentYear = year || new Date().getFullYear();

    await syncProfilesToCollaborators(adminClient);

    const [collabsRes, assignmentsRes, confirmed6mIds] = await Promise.all([
      adminClient
        .from("collaborators")
        .select(`
          id, first_name, last_name, full_name, document_number, email, status, hire_date,
          areas(name), positions(name)
        `)
        .eq("status", "activo")
        .order("first_name", { ascending: true }),
      adminClient
        .from("evaluation_assignments")
        .select("collaborator_id, evaluator_id, evaluator:profiles!evaluator_id(first_name, last_name)")
        .eq("evaluation_year", currentYear),
      getConfirmed6mCollaboratorIds(adminClient),
    ]);

    const assignmentsMap: Record<string, { evaluatorId: string; evaluatorName: string }> = {};
    let assignmentsRaw: any[] = assignmentsRes.data || [];

    if (assignmentsRes.error && (assignmentsRes.error.message.includes("relationship") || assignmentsRes.error.code === "PGRST200")) {
      const fallbackAssignments = await adminClient
        .from("evaluation_assignments")
        .select("collaborator_id, evaluator_id")
        .eq("evaluation_year", currentYear);
      assignmentsRaw = fallbackAssignments.data || [];
    }

    if (assignmentsRaw.length > 0) {
      assignmentsRaw.forEach((a: any) => {
        const evName = a.evaluator ? `${a.evaluator.first_name || ""} ${a.evaluator.last_name || ""}`.trim() : "Líder Asignado";
        assignmentsMap[a.collaborator_id] = { evaluatorId: a.evaluator_id, evaluatorName: evName };
      });
    }

    const result = (collabsRes.data || []).map((c: any) => {
      const elig = evaluateCollaboratorEligibility({
        status: c.status,
        hire_date: c.hire_date,
        isConfirmed6m: confirmed6mIds.has(c.id),
      });
      return {
        id: c.id,
        full_name: c.full_name || `${c.first_name || ""} ${c.last_name || ""}`.trim(),
        document_number: c.document_number,
        hire_date: c.hire_date || null,
        area: Array.isArray(c.areas) ? c.areas[0]?.name : c.areas?.name || "Sin Área",
        position: Array.isArray(c.positions) ? c.positions[0]?.name : c.positions?.name || "Sin Cargo",
        isAssigned: !!assignmentsMap[c.id],
        assignedLeaderId: assignmentsMap[c.id]?.evaluatorId || null,
        assignedLeaderName: assignmentsMap[c.id]?.evaluatorName || null,
        isEligible: elig.eligible,
        eligibilityState: elig.state,
        eligibilityReason: elig.reason,
        eligibleDateStr: elig.eligibleDateStr,
        monthsTenure: elig.months,
      };
    });

    return { data: result };
  } catch (err) {
    console.error(err);
    return { data: [] };
  }
}
