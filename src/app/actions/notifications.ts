"use server";

import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { revalidatePath, unstable_noStore as noStore } from "next/cache";
import { createAdminClient } from "@/lib/supabase/server";
import { calculateTenureInfo, TENURE_CONFIRMATION_BASELINE_DATE } from "@/lib/tenure";
import { logAudit } from "./audit";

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

async function getCurrentUserWithRole() {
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

  return {
    id: userData.user.id,
    companyId: profile?.company_id || "11111111-0000-0000-0000-000000000001",
    fullName: `${profile?.first_name || ""} ${profile?.last_name || ""}`.trim(),
    roleName,
    isAdminOrRrhh: roleName === "admin" || roleName === "rrhh",
  };
}

export interface TenureReviewItem {
  collaboratorId: string;
  documentNumber: string;
  fullName: string;
  position: string;
  area: string;
  hireDate: string;
  terminationDate: string | null;
  eligibleDate: string;
  months: number;
  daysUntilSixMonths: number;
  status: string;
}

export interface TenureDecisionItem {
  id: string;
  collaboratorId: string;
  title: string;
  message: string;
  decision: "confirmed" | "inactivated";
  createdAt: string;
}

export interface NewEligibleLeaderItem {
  collaboratorId: string;
  documentNumber: string;
  fullName: string;
  position: string;
  area: string;
  hireDate: string;
  months: number;
  createdAt: string;
}

async function fetchAllIds(adminClient: any, table: string, selectStr: string, filterFn?: (q: any) => any) {
  let all: any[] = [];
  let from = 0;
  const pageSize = 1000;
  while (true) {
    let q = adminClient.from(table).select(selectStr).range(from, from + pageSize - 1);
    if (filterFn) q = filterFn(q);
    const { data, error } = await q;
    if (error) break;
    all = all.concat(data || []);
    if (!data || data.length < pageSize) break;
    from += pageSize;
  }
  return all;
}

/**
 * Sincroniza automáticamente alertas de cumplimiento de 6 meses para Admin y RRHH
 * y retorna el resumen completo del Centro de Notificaciones.
 */
export async function syncAndGetTenureNotifications(): Promise<{
  isAdminOrRrhh: boolean;
  unreadCount: number;
  pendingConfirmation: TenureReviewItem[];
  newEligibleNoLeader: NewEligibleLeaderItem[];
  upcomingSixMonths: TenureReviewItem[];
  recentDecisions: TenureDecisionItem[];
  error?: string;
}> {
  noStore();
  try {
    const currentUser = await getCurrentUserWithRole();
    if (!currentUser) {
      return {
        isAdminOrRrhh: false,
        unreadCount: 0,
        pendingConfirmation: [],
        newEligibleNoLeader: [],
        upcomingSixMonths: [],
        recentDecisions: [],
        error: "No autenticado",
      };
    }

    if (!currentUser.isAdminOrRrhh) {
      return {
        isAdminOrRrhh: false,
        unreadCount: 0,
        pendingConfirmation: [],
        newEligibleNoLeader: [],
        upcomingSixMonths: [],
        recentDecisions: [],
      };
    }

    const adminClient = createAdminClient();
    const currentYear = new Date().getFullYear();

    // 1. Consultar colaboradores activos ingresados después de la fecha base,
    //    notificaciones de seguimiento 6m y nuevos elegibles sin líder, evaluaciones, asignaciones y perfiles Admin/RRHH.
    const [collabsRes, notifsRes, evalsList, assignsList, adminProfilesRes] = await Promise.all([
      adminClient
        .from("collaborators")
        .select("id, company_id, document_number, first_name, last_name, full_name, hire_date, termination_date, status, areas(name), positions(name)")
        .eq("status", "activo")
        .gt("hire_date", TENURE_CONFIRMATION_BASELINE_DATE)
        .order("hire_date", { ascending: true }),
      adminClient
        .from("notifications")
        .select("id, user_id, title, message, related_id, related_type, read, created_at")
        .in("related_type", [
          "tenure_6m_review",
          "tenure_6m_confirmed",
          "tenure_6m_inactivated",
          "new_eligible_no_leader",
          "new_eligible_dismissed",
        ])
        .order("created_at", { ascending: false }),
      fetchAllIds(adminClient, "evaluations", "evaluatee_id"),
      fetchAllIds(adminClient, "evaluation_assignments", "collaborator_id, evaluation_year", (q) => q.eq("evaluation_year", currentYear)),
      adminClient
        .from("profiles")
        .select("id, company_id, roles!inner(name)")
        .eq("active", true)
        .in("roles.name", ["admin", "rrhh"]),
    ]);

    const collabs = collabsRes.data || [];
    const existingNotifs = notifsRes.data || [];
    const evaluatedCollabIds = new Set(evalsList.map((e: any) => e.evaluatee_id).filter(Boolean));
    const assignedCollabIds = new Set(assignsList.map((a: any) => a.collaborator_id).filter(Boolean));
    const adminProfiles = adminProfilesRes.data || [];

    const confirmedIds = new Set<string>();
    const inactivatedIds = new Set<string>();
    const existingReviewByUserCollab = new Set<string>();
    const newEligibleCreatedAtByCollab = new Map<string, string>();
    const dismissedNewEligibleIds = new Set<string>();

    existingNotifs.forEach((n: any) => {
      if (!n.related_id) return;
      if (n.related_type === "tenure_6m_confirmed") confirmedIds.add(n.related_id);
      if (n.related_type === "tenure_6m_inactivated") inactivatedIds.add(n.related_id);
      if (n.related_type === "new_eligible_no_leader") {
        confirmedIds.add(n.related_id);
        if (!newEligibleCreatedAtByCollab.has(n.related_id)) {
          newEligibleCreatedAtByCollab.set(n.related_id, n.created_at);
        }
      }
      if (n.related_type === "new_eligible_dismissed") {
        confirmedIds.add(n.related_id);
        dismissedNewEligibleIds.add(n.related_id);
      }
      if (n.related_type === "tenure_6m_review" && n.user_id) {
        existingReviewByUserCollab.add(`${n.user_id}:${n.related_id}`);
      }
    });

    // 2. Resolver nuevos colaboradores > 6 meses sincronizados desde Excel que aún no tienen líder asignado
    const candidateNewEligibleIds = Array.from(newEligibleCreatedAtByCollab.keys()).filter(
      (id) => !dismissedNewEligibleIds.has(id)
    );
    const newEligibleNoLeader: NewEligibleLeaderItem[] = [];
    const autoDismissIds: string[] = [];

    if (candidateNewEligibleIds.length > 0) {
      const { data: newEligibleCollabs } = await adminClient
        .from("collaborators")
        .select("id, document_number, first_name, last_name, full_name, hire_date, status, areas(name), positions(name)")
        .in("id", candidateNewEligibleIds);

      for (const c of (newEligibleCollabs || []) as any[]) {
        if (c.status !== "activo" || assignedCollabIds.has(c.id) || evaluatedCollabIds.has(c.id)) {
          autoDismissIds.push(c.id);
          continue;
        }
        const tenure = calculateTenureInfo(c.hire_date);
        const fullName = c.full_name || `${c.first_name || ""} ${c.last_name || ""}`.trim();
        const posName = Array.isArray(c.positions) ? c.positions[0]?.name : c.positions?.name || "Sin Cargo";
        const areaName = Array.isArray(c.areas) ? c.areas[0]?.name : c.areas?.name || "Sin Área";
        newEligibleNoLeader.push({
          collaboratorId: c.id,
          documentNumber: c.document_number || "—",
          fullName,
          position: posName,
          area: areaName,
          hireDate: tenure.hireDateStr || c.hire_date || "",
          months: tenure.months,
          createdAt: newEligibleCreatedAtByCollab.get(c.id) || new Date().toISOString(),
        });
      }

      if (autoDismissIds.length > 0) {
        await adminClient
          .from("notifications")
          .update({
            related_type: "new_eligible_dismissed",
            read: true,
            read_at: new Date().toISOString(),
          })
          .in("related_id", autoDismissIds)
          .eq("related_type", "new_eligible_no_leader");
      }
    }

    const pendingConfirmation: TenureReviewItem[] = [];
    const upcomingSixMonths: TenureReviewItem[] = [];
    const notificationsToInsert: any[] = [];

    for (const c of collabs as any[]) {
      // Si ya fue confirmado, inactivado o ya tiene una evaluación realizada, no entra en la cola pendiente
      if (confirmedIds.has(c.id) || inactivatedIds.has(c.id) || evaluatedCollabIds.has(c.id)) {
        continue;
      }

      const tenure = calculateTenureInfo(c.hire_date);
      if (!tenure.hasHireDate || !tenure.eligibleDateStr) continue;

      const fullName = c.full_name || `${c.first_name || ""} ${c.last_name || ""}`.trim();
      const posName = Array.isArray(c.positions) ? c.positions[0]?.name : c.positions?.name || "Sin Cargo";
      const areaName = Array.isArray(c.areas) ? c.areas[0]?.name : c.areas?.name || "Sin Área";

      const item: TenureReviewItem = {
        collaboratorId: c.id,
        documentNumber: c.document_number || "—",
        fullName,
        position: posName,
        area: areaName,
        hireDate: tenure.hireDateStr || c.hire_date,
        terminationDate: c.termination_date || null,
        eligibleDate: tenure.eligibleDateStr,
        months: tenure.months,
        daysUntilSixMonths: tenure.daysUntilSixMonths,
        status: c.status,
      };

      if (tenure.meetsSixMonths) {
        pendingConfirmation.push(item);

        // Generar notificación persistente para cada Admin y RRHH si aún no existe
        for (const ap of adminProfiles as any[]) {
          const key = `${ap.id}:${c.id}`;
          if (!existingReviewByUserCollab.has(key)) {
            notificationsToInsert.push({
              user_id: ap.id,
              company_id: ap.company_id || c.company_id || currentUser.companyId,
              type: "colaborador_nuevo",
              title: `Cumplió 6 meses: ${fullName}`,
              message: `${fullName} (CC ${item.documentNumber} · ${posName}) ingresó el ${item.hireDate} y cumplió 6 meses el ${item.eligibleDate}. Confirma si renovó / continúa activo para habilitar su evaluación o inactívalo si salió de la empresa.`,
              action_url: "/notificaciones",
              related_id: c.id,
              related_type: "tenure_6m_review",
              read: false,
            });
            existingReviewByUserCollab.add(key);
          }
        }
      } else {
        upcomingSixMonths.push(item);
      }
    }

    if (notificationsToInsert.length > 0) {
      await adminClient.from("notifications").insert(notificationsToInsert);
    }

    upcomingSixMonths.sort((a, b) => a.daysUntilSixMonths - b.daysUntilSixMonths);
    newEligibleNoLeader.sort((a, b) => a.fullName.localeCompare(b.fullName));

    // Historial deduplicado por collaboratorId
    const seenDecisions = new Set<string>();
    const recentDecisions: TenureDecisionItem[] = [];
    for (const n of existingNotifs as any[]) {
      if (
        (n.related_type === "tenure_6m_confirmed" || n.related_type === "tenure_6m_inactivated") &&
        n.related_id &&
        !seenDecisions.has(`${n.related_id}:${n.related_type}`)
      ) {
        seenDecisions.add(`${n.related_id}:${n.related_type}`);
        recentDecisions.push({
          id: n.id,
          collaboratorId: n.related_id,
          title: n.title,
          message: n.message,
          decision: n.related_type === "tenure_6m_confirmed" ? "confirmed" : "inactivated",
          createdAt: n.created_at,
        });
      }
    }

    return {
      isAdminOrRrhh: true,
      unreadCount: pendingConfirmation.length + newEligibleNoLeader.length,
      pendingConfirmation,
      newEligibleNoLeader,
      upcomingSixMonths,
      recentDecisions: recentDecisions.slice(0, 30),
    };
  } catch (err: any) {
    console.error("Error in syncAndGetTenureNotifications:", err);
    return {
      isAdminOrRrhh: false,
      unreadCount: 0,
      pendingConfirmation: [],
      newEligibleNoLeader: [],
      upcomingSixMonths: [],
      recentDecisions: [],
      error: err?.message || "Error al cargar notificaciones",
    };
  }
}

/**
 * Obtiene solo el contador de alertas pendientes para la campana del Topbar.
 */
export async function getUnreadNotificationBadgeCount(): Promise<{
  isAdminOrRrhh: boolean;
  pendingCount: number;
  upcomingSoonCount: number;
}> {
  noStore();
  try {
    const res = await syncAndGetTenureNotifications();
    if (!res.isAdminOrRrhh) {
      return { isAdminOrRrhh: false, pendingCount: 0, upcomingSoonCount: 0 };
    }
    const upcomingSoonCount = res.upcomingSixMonths.filter((u) => u.daysUntilSixMonths <= 15).length;
    return {
      isAdminOrRrhh: true,
      pendingCount: res.pendingConfirmation.length + res.newEligibleNoLeader.length,
      upcomingSoonCount,
    };
  } catch {
    return { isAdminOrRrhh: false, pendingCount: 0, upcomingSoonCount: 0 };
  }
}

/**
 * Marca como revisada la alerta de un nuevo colaborador > 6 meses sin líder asignado.
 */
export async function dismissNewEligibleNotification(collaboratorId: string) {
  try {
    const currentUser = await getCurrentUserWithRole();
    if (!currentUser || !currentUser.isAdminOrRrhh) {
      return { error: "Solo Administrador o Gestión Humana pueden gestionar estas notificaciones." };
    }

    const adminClient = createAdminClient();
    await adminClient
      .from("notifications")
      .update({
        related_type: "new_eligible_dismissed",
        read: true,
        read_at: new Date().toISOString(),
      })
      .eq("related_id", collaboratorId)
      .eq("related_type", "new_eligible_no_leader");

    revalidatePath("/notificaciones");
    return { success: true };
  } catch (err: any) {
    console.error("Error in dismissNewEligibleNotification:", err);
    return { error: err?.message || "Error al descartar notificación" };
  }
}

/**
 * Confirma que el colaborador renovó / continúa activo al cumplir 6 meses,
 * habilitándolo para asignaciones y evaluaciones.
 */
export async function confirmCollaboratorSixMonths(collaboratorId: string) {
  try {
    const currentUser = await getCurrentUserWithRole();
    if (!currentUser || !currentUser.isAdminOrRrhh) {
      return { error: "Solo Administrador o Gestión Humana pueden confirmar continuidad de colaboradores." };
    }

    const adminClient = createAdminClient();
    const { data: collab, error: cErr } = await adminClient
      .from("collaborators")
      .select("id, company_id, full_name, document_number, hire_date, status")
      .eq("id", collaboratorId)
      .single();

    if (cErr || !collab) {
      return { error: "Colaborador no encontrado." };
    }

    const tenure = calculateTenureInfo(collab.hire_date);
    if (!tenure.meetsSixMonths) {
      return {
        error: `${collab.full_name} aún no cumple los 6 meses (cumple el ${tenure.eligibleDateStr}).`,
      };
    }

    // Asegurar que quede activo
    if (collab.status !== "activo") {
      await adminClient
        .from("collaborators")
        .update({ status: "activo", active: true, updated_at: new Date().toISOString() })
        .eq("id", collaboratorId);
    }

    // Marcar notificaciones pendientes de revisión como confirmadas
    const { data: updatedNotifs } = await adminClient
      .from("notifications")
      .update({
        related_type: "tenure_6m_confirmed",
        read: true,
        read_at: new Date().toISOString(),
        title: `Habilitado (6 meses confirmados): ${collab.full_name}`,
        message: `Confirmado activo por ${currentUser.fullName || "Admin/RRHH"}. Ya puede ser asignado y evaluado.`,
      })
      .eq("related_id", collaboratorId)
      .eq("related_type", "tenure_6m_review")
      .select("id");

    // Si no existía notificación previa, insertar el registro de confirmación
    if (!updatedNotifs || updatedNotifs.length === 0) {
      await adminClient.from("notifications").insert({
        user_id: currentUser.id,
        company_id: collab.company_id || currentUser.companyId,
        type: "colaborador_nuevo",
        title: `Habilitado (6 meses confirmados): ${collab.full_name}`,
        message: `Confirmado activo por ${currentUser.fullName || "Admin/RRHH"}. Ya puede ser asignado y evaluado.`,
        action_url: "/notificaciones",
        related_id: collaboratorId,
        related_type: "tenure_6m_confirmed",
        read: true,
        read_at: new Date().toISOString(),
      });
    }

    await logAudit(
      "editar",
      "collaborators",
      collaboratorId,
      `[confirmacion_6_meses] Continuidad confirmada para ${collab.full_name} (${collab.document_number}). Habilitado para evaluación.`
    );

    revalidatePath("/notificaciones");
    revalidatePath("/colaboradores");
    revalidatePath("/administracion/asignaciones");
    revalidatePath("/evaluaciones/nueva");

    return { success: true };
  } catch (err: any) {
    console.error("Error in confirmCollaboratorSixMonths:", err);
    return { error: err?.message || "Error al confirmar continuidad del colaborador" };
  }
}

/**
 * Inactiva a un colaborador que no renovó o salió de la empresa y elimina
 * únicamente asignaciones pendientes sin tocar ninguna evaluación realizada.
 */
export async function inactivateNonRenewedCollaborator(collaboratorId: string) {
  try {
    const currentUser = await getCurrentUserWithRole();
    if (!currentUser || !currentUser.isAdminOrRrhh) {
      return { error: "Solo Administrador o Gestión Humana pueden inactivar colaboradores desde Notificaciones." };
    }

    const adminClient = createAdminClient();
    const { data: collab, error: cErr } = await adminClient
      .from("collaborators")
      .select("id, company_id, full_name, document_number")
      .eq("id", collaboratorId)
      .single();

    if (cErr || !collab) {
      return { error: "Colaborador no encontrado." };
    }

    // 1. Marcar colaborador como inactivo (nunca borrar historial ni evaluaciones)
    const { error: updErr } = await adminClient
      .from("collaborators")
      .update({
        status: "inactivo",
        active: false,
        updated_at: new Date().toISOString(),
      })
      .eq("id", collaboratorId);

    if (updErr) {
      return { error: updErr.message };
    }

    // 2. Eliminar únicamente asignaciones pendientes (evaluation_id IS NULL)
    await adminClient
      .from("evaluation_assignments")
      .delete()
      .eq("collaborator_id", collaboratorId)
      .is("evaluation_id", null)
      .eq("status", "pendiente");

    // 3. Actualizar o registrar la decisión en notificaciones
    const { data: updatedNotifs } = await adminClient
      .from("notifications")
      .update({
        related_type: "tenure_6m_inactivated",
        read: true,
        read_at: new Date().toISOString(),
        title: `Inactivado (no renovó / retirado): ${collab.full_name}`,
        message: `Marcado como inactivo por ${currentUser.fullName || "Admin/RRHH"}. No aparecerá en asignaciones ni evaluaciones pendientes.`,
      })
      .eq("related_id", collaboratorId)
      .eq("related_type", "tenure_6m_review")
      .select("id");

    if (!updatedNotifs || updatedNotifs.length === 0) {
      await adminClient.from("notifications").insert({
        user_id: currentUser.id,
        company_id: collab.company_id || currentUser.companyId,
        type: "colaborador_nuevo",
        title: `Inactivado (no renovó / retirado): ${collab.full_name}`,
        message: `Marcado como inactivo por ${currentUser.fullName || "Admin/RRHH"}. No aparecerá en asignaciones ni evaluaciones pendientes.`,
        action_url: "/notificaciones",
        related_id: collaboratorId,
        related_type: "tenure_6m_inactivated",
        read: true,
        read_at: new Date().toISOString(),
      });
    }

    await logAudit(
      "editar",
      "collaborators",
      collaboratorId,
      `[inactivacion_6_meses] Colaborador ${collab.full_name} (${collab.document_number}) marcado como inactivo por no renovación/retiro.`
    );

    revalidatePath("/notificaciones");
    revalidatePath("/colaboradores");
    revalidatePath("/administracion/asignaciones");
    revalidatePath("/evaluaciones/nueva");

    return { success: true };
  } catch (err: any) {
    console.error("Error in inactivateNonRenewedCollaborator:", err);
    return { error: err?.message || "Error al inactivar colaborador" };
  }
}
