"use client";

import React, { useState, useEffect, useCallback } from "react";
import Link from "next/link";
import {
  Bell,
  CheckCircle2,
  UserX,
  Clock,
  ShieldCheck,
  Calendar,
  Briefcase,
  Building2,
  RefreshCw,
  AlertTriangle,
  History,
  UserCheck,
  UserPlus,
  FileSpreadsheet,
  ArrowRight,
  Check,
} from "lucide-react";
import { toast } from "sonner";
import { cn, formatDate, formatDateTime } from "@/lib/utils";
import {
  syncAndGetTenureNotifications,
  confirmCollaboratorSixMonths,
  inactivateNonRenewedCollaborator,
  dismissNewEligibleNotification,
  type TenureReviewItem,
  type TenureDecisionItem,
  type NewEligibleLeaderItem,
} from "@/app/actions/notifications";
import { LoadingProgress, useLoadingProgress } from "@/components/ui/loading-progress";

type ActiveTab = "pendientes" | "proximos" | "historial";

export default function NotificacionesPage() {
  const [isLoading, setIsLoading] = useState(true);
  const { isLoading: showLoading, progress: loadProgress } = useLoadingProgress(isLoading);
  const [isAdminOrRrhh, setIsAdminOrRrhh] = useState(false);
  const [pendingConfirmation, setPendingConfirmation] = useState<TenureReviewItem[]>([]);
  const [newEligibleNoLeader, setNewEligibleNoLeader] = useState<NewEligibleLeaderItem[]>([]);
  const [upcomingSixMonths, setUpcomingSixMonths] = useState<TenureReviewItem[]>([]);
  const [recentDecisions, setRecentDecisions] = useState<TenureDecisionItem[]>([]);
  const [activeTab, setActiveTab] = useState<ActiveTab>("pendientes");
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [confirmInactivateId, setConfirmInactivateId] = useState<string | null>(null);

  const loadNotifications = useCallback(async (silent = false) => {
    if (!silent) setIsLoading(true);
    try {
      const res = await syncAndGetTenureNotifications();
      if (res.error) {
        toast.error(res.error);
        return;
      }
      setIsAdminOrRrhh(res.isAdminOrRrhh);
      setPendingConfirmation(res.pendingConfirmation || []);
      setNewEligibleNoLeader(res.newEligibleNoLeader || []);
      setUpcomingSixMonths(res.upcomingSixMonths || []);
      setRecentDecisions(res.recentDecisions || []);
      const totalPend = (res.pendingConfirmation?.length || 0) + (res.newEligibleNoLeader?.length || 0);
      if (!silent && totalPend === 0 && (res.upcomingSixMonths?.length || 0) > 0) {
        setActiveTab("proximos");
      }
    } catch (err: any) {
      toast.error(err?.message || "Error al cargar notificaciones");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    loadNotifications();
  }, [loadNotifications]);

  const handleConfirmActive = async (item: TenureReviewItem) => {
    setProcessingId(item.collaboratorId);
    try {
      const res = await confirmCollaboratorSixMonths(item.collaboratorId);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success(`${item.fullName} confirmado activo y habilitado para evaluación.`);
        await loadNotifications(true);
      }
    } catch {
      toast.error("Error inesperado al confirmar continuidad.");
    } finally {
      setProcessingId(null);
    }
  };

  const handleInactivate = async (item: TenureReviewItem) => {
    setProcessingId(item.collaboratorId);
    try {
      const res = await inactivateNonRenewedCollaborator(item.collaboratorId);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success(`${item.fullName} marcado como inactivo (no aparecerá en evaluaciones pendientes).`);
        setConfirmInactivateId(null);
        await loadNotifications(true);
      }
    } catch {
      toast.error("Error inesperado al inactivar colaborador.");
    } finally {
      setProcessingId(null);
    }
  };

  const handleDismissNewEligible = async (item: NewEligibleLeaderItem) => {
    setProcessingId(item.collaboratorId);
    try {
      const res = await dismissNewEligibleNotification(item.collaboratorId);
      if (res.error) {
        toast.error(res.error);
      } else {
        toast.success(`Notificación de ${item.fullName} marcada como revisada.`);
        await loadNotifications(true);
      }
    } catch {
      toast.error("Error inesperado al descartar notificación.");
    } finally {
      setProcessingId(null);
    }
  };

  const totalPendingAlerts = pendingConfirmation.length + newEligibleNoLeader.length;

  if (showLoading) {
    return (
      <div className="max-w-5xl mx-auto py-8">
        <LoadingProgress
          progress={loadProgress}
          title="Verificando notificaciones y alertas de antigüedad..."
          description="Comprobando cumplimiento de 6 meses y renovaciones pendientes"
        />
      </div>
    );
  }

  if (!isAdminOrRrhh) {
    return (
      <div className="max-w-3xl mx-auto py-16 text-center space-y-4">
        <div className="w-16 h-16 rounded-2xl bg-[#012169]/10 dark:bg-[#0084d5]/20 text-[#012169] dark:text-[#38bdf8] flex items-center justify-center mx-auto">
          <Bell className="w-8 h-8" />
        </div>
        <h2 className="text-xl font-bold text-foreground">Centro de Notificaciones</h2>
        <p className="text-sm text-muted-foreground max-w-md mx-auto">
          No tienes notificaciones pendientes en este momento. Las alertas de cumplimiento de 6 meses y renovación de contrato se envían exclusivamente a Administrador y Gestión Humana.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fade-in">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className="p-2.5 rounded-xl bg-[#012169]/10 text-[#012169] dark:bg-[#0084d5]/20 dark:text-[#38bdf8]">
            <Bell className="w-6 h-6" />
          </div>
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-foreground">
              Centro de Notificaciones — Control de 6 Meses
            </h1>
            <p className="text-sm text-muted-foreground">
              Alertas exclusivas para Administrador y Gestión Humana sobre continuidad y renovación antes de habilitar evaluaciones.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
          <Link
            href="/administracion/importar"
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-[#012169] hover:bg-[#011646] text-white text-xs font-bold transition-colors shadow-xs"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Sincronizar Excel de nómina
          </Link>
          <button
            type="button"
            onClick={() => loadNotifications()}
            className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors cursor-pointer"
          >
            <RefreshCw className="w-4 h-4 text-[#0084D5]" />
            Actualizar alertas
          </button>
        </div>
      </div>

      {/* KPIs */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="rounded-2xl border bg-card p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Alertas pendientes (&gt; 6 meses)
            </p>
            <p className="text-3xl font-extrabold text-[#012169] dark:text-[#38bdf8] mt-1">
              {totalPendingAlerts}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              {pendingConfirmation.length} por confirmar · {newEligibleNoLeader.length} sin líder
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-[#012169]/10 dark:bg-[#0084d5]/20 text-[#012169] dark:text-[#38bdf8] flex items-center justify-center">
            <AlertTriangle className="w-5 h-5" />
          </div>
        </div>

        <div className="rounded-2xl border bg-card p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              En seguimiento (≤ 6 meses)
            </p>
            <p className="text-3xl font-extrabold text-[#0084D5] mt-1">
              {upcomingSixMonths.length}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Bloqueados hasta superar 6 meses
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-[#0084D5]/10 text-[#0084D5] flex items-center justify-center">
            <Clock className="w-5 h-5" />
          </div>
        </div>

        <div className="rounded-2xl border bg-card p-5 shadow-xs flex items-center justify-between">
          <div>
            <p className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
              Decisiones registradas
            </p>
            <p className="text-3xl font-extrabold text-slate-600 dark:text-slate-300 mt-1">
              {recentDecisions.length}
            </p>
            <p className="text-xs text-muted-foreground mt-1">
              Habilitados o inactivados recientemente
            </p>
          </div>
          <div className="w-11 h-11 rounded-xl bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b pb-3">
        <button
          type="button"
          onClick={() => setActiveTab("pendientes")}
          className={cn(
            "px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-2",
            activeTab === "pendientes"
              ? "bg-[#012169] text-white shadow-xs"
              : "bg-card border text-muted-foreground hover:text-foreground"
          )}
        >
          <Bell className="w-3.5 h-3.5" />
          Pendientes ({totalPendingAlerts})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("proximos")}
          className={cn(
            "px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-2",
            activeTab === "proximos"
              ? "bg-[#0084D5] text-white shadow-xs"
              : "bg-card border text-muted-foreground hover:text-foreground"
          )}
        >
          <Clock className="w-3.5 h-3.5" />
          Próximos a cumplir 6 meses ({upcomingSixMonths.length})
        </button>

        <button
          type="button"
          onClick={() => setActiveTab("historial")}
          className={cn(
            "px-4 py-2 rounded-xl text-xs font-bold transition-all cursor-pointer inline-flex items-center gap-2",
            activeTab === "historial"
              ? "bg-slate-700 text-white shadow-xs"
              : "bg-card border text-muted-foreground hover:text-foreground"
          )}
        >
          <History className="w-3.5 h-3.5" />
          Historial ({recentDecisions.length})
        </button>
      </div>

      {/* TAB 1: Pendientes (Confirmación 6 meses + Nuevos > 6m sin líder) */}
      {activeTab === "pendientes" && (
        <div className="space-y-4">
          {totalPendingAlerts === 0 ? (
            <div className="rounded-2xl border border-dashed bg-card p-10 text-center space-y-2">
              <CheckCircle2 className="w-10 h-10 text-success-600 mx-auto" />
              <h3 className="font-bold text-foreground">No hay alertas pendientes hoy</h3>
              <p className="text-xs text-muted-foreground max-w-md mx-auto">
                Apenas un colaborador en seguimiento supere los 6 meses de ingreso, o se sincronice un nuevo colaborador elegible desde el Excel de nómina, aparecerá aquí automáticamente.
              </p>
            </div>
          ) : (
            <>
              {pendingConfirmation.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2">
                    <UserCheck className="w-4 h-4 text-[#012169] dark:text-[#38bdf8]" />
                    <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      Cumplieron 6 meses — Confirmar continuidad ({pendingConfirmation.length})
                    </h2>
                  </div>
                  {pendingConfirmation.map((item) => {
                    const isBusy = processingId === item.collaboratorId;
                    const confirmingInactivate = confirmInactivateId === item.collaboratorId;
                    return (
                      <div
                        key={item.collaboratorId}
                        className="rounded-2xl border bg-card p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#0084D5]/10 text-[#0084D5] border border-[#0084D5]/20">
                              <UserCheck className="w-3.5 h-3.5" />
                              Superó 6 meses ({formatDate(item.eligibleDate)})
                            </span>
                            <span className="text-xs font-mono text-muted-foreground">
                              CC: {item.documentNumber}
                            </span>
                          </div>
                          <h3 className="text-base font-bold text-foreground">{item.fullName}</h3>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                            <span className="inline-flex items-center gap-1">
                              <Briefcase className="w-3.5 h-3.5" />
                              {item.position}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Building2 className="w-3.5 h-3.5" />
                              {item.area}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="w-3.5 h-3.5" />
                              Ingreso: <strong className="text-foreground">{formatDate(item.hireDate)}</strong>
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground pt-0.5">
                            ¿Este colaborador renovó contrato / continúa activo en la empresa?
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                          {!confirmingInactivate ? (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleConfirmActive(item)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#012169] hover:bg-[#011646] text-white text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer shadow-xs"
                              >
                                <CheckCircle2 className="w-4 h-4" />
                                {isBusy ? "Procesando..." : "Sí, continúa (Habilitar EVD)"}
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmInactivateId(item.collaboratorId)}
                                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-danger-500/30 bg-danger-500/10 hover:bg-danger-500/20 text-danger-600 dark:text-danger-400 text-xs font-bold transition-colors disabled:opacity-50 cursor-pointer"
                              >
                                <UserX className="w-4 h-4" />
                                No renovó (Inactivar)
                              </button>
                            </>
                          ) : (
                            <div className="flex items-center gap-2 p-2 rounded-xl border border-danger-500/30 bg-danger-500/10">
                              <span className="text-[11px] font-semibold text-danger-700 dark:text-danger-300 px-1">
                                ¿Confirmar inactivación?
                              </span>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleInactivate(item)}
                                className="px-3 py-1.5 rounded-lg bg-danger-600 hover:bg-danger-700 text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                              >
                                Sí, inactivar
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => setConfirmInactivateId(null)}
                                className="px-2.5 py-1.5 rounded-lg border bg-card text-xs font-semibold text-foreground hover:bg-muted cursor-pointer"
                              >
                                Cancelar
                              </button>
                            </div>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}

              {newEligibleNoLeader.length > 0 && (
                <div className="space-y-3">
                  <div className="flex items-center gap-2 pt-2">
                    <UserPlus className="w-4 h-4 text-[#0084D5]" />
                    <h2 className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                      Nuevos desde Excel (&gt; 6 meses) — Pendientes de asignar líder ({newEligibleNoLeader.length})
                    </h2>
                  </div>
                  {newEligibleNoLeader.map((item) => {
                    const isBusy = processingId === item.collaboratorId;
                    return (
                      <div
                        key={item.collaboratorId}
                        className="rounded-2xl border border-[#0084D5]/30 bg-card p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-[#012169]/10 dark:bg-[#0084D5]/20 text-[#012169] dark:text-[#38bdf8] border border-[#0084D5]/20">
                              <UserPlus className="w-3.5 h-3.5" />
                              Nuevo habilitado ({item.months} meses)
                            </span>
                            <span className="text-xs font-mono text-muted-foreground">
                              CC: {item.documentNumber}
                            </span>
                          </div>
                          <h3 className="text-base font-bold text-foreground">{item.fullName}</h3>
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                            <span className="inline-flex items-center gap-1">
                              <Briefcase className="w-3.5 h-3.5" />
                              {item.position}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Building2 className="w-3.5 h-3.5" />
                              {item.area}
                            </span>
                            <span className="inline-flex items-center gap-1">
                              <Calendar className="w-3.5 h-3.5" />
                              Ingreso: <strong className="text-foreground">{formatDate(item.hireDate)}</strong>
                            </span>
                          </div>
                          <p className="text-xs text-muted-foreground pt-0.5">
                            Sincronizado desde Excel con más de 6 meses. Asígnale un líder evaluador para incluirlo en las evaluaciones del periodo.
                          </p>
                        </div>

                        <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                          <Link
                            href="/administracion/asignaciones"
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#0084D5] hover:bg-[#006db3] text-white text-xs font-bold transition-colors shadow-xs"
                          >
                            Asignar Líder
                            <ArrowRight className="w-3.5 h-3.5" />
                          </Link>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDismissNewEligible(item)}
                            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            <Check className="w-3.5 h-3.5" />
                            Marcar visto
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* TAB 2: En seguimiento (< 6 meses) */}
      {activeTab === "proximos" && (
        <div className="space-y-3">
          {upcomingSixMonths.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-card p-10 text-center space-y-2">
              <Clock className="w-10 h-10 text-muted-foreground mx-auto opacity-50" />
              <h3 className="font-bold text-foreground">Sin colaboradores en período menor a 6 meses</h3>
              <p className="text-xs text-muted-foreground">
                Todos los colaboradores activos registrados superan actualmente los 6 meses de antigüedad.
              </p>
            </div>
          ) : (
            upcomingSixMonths.map((item) => {
              const isBusy = processingId === item.collaboratorId;
              const confirmingInactivate = confirmInactivateId === item.collaboratorId;
              const isSoon = item.daysUntilSixMonths <= 15;
              return (
                <div
                  key={item.collaboratorId}
                  className="rounded-2xl border bg-card p-4 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3"
                >
                  <div className="space-y-1 min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={cn(
                          "inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold border",
                          isSoon
                            ? "bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800"
                            : "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700"
                        )}
                      >
                        <Clock className="w-3 h-3" />
                        Faltan {item.daysUntilSixMonths} {item.daysUntilSixMonths === 1 ? "día" : "días"} · Cumple {formatDate(item.eligibleDate)}
                      </span>
                      <span className="text-xs font-mono text-muted-foreground">
                        CC: {item.documentNumber}
                      </span>
                    </div>
                    <h3 className="text-sm font-bold text-foreground">{item.fullName}</h3>
                    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span>{item.position}</span>
                      <span>·</span>
                      <span>{item.area}</span>
                      <span>·</span>
                      <span>
                        Ingreso: <strong className="text-foreground">{formatDate(item.hireDate)}</strong> ({item.months}{" "}
                        {item.months === 1 ? "mes" : "meses"})
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="text-[11px] font-semibold px-2.5 py-1 rounded-lg bg-muted text-muted-foreground">
                      Bloqueado para EVD
                    </span>
                    {!confirmingInactivate ? (
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => setConfirmInactivateId(item.collaboratorId)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg border border-danger-500/30 bg-danger-500/10 hover:bg-danger-500/20 text-danger-600 dark:text-danger-400 text-[11px] font-bold transition-colors cursor-pointer"
                        title="Si ya sabes que salió de la empresa antes de cumplir 6 meses"
                      >
                        <UserX className="w-3.5 h-3.5" />
                        Salió / Inactivar
                      </button>
                    ) : (
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleInactivate(item)}
                          className="px-2.5 py-1.5 rounded-lg bg-danger-600 hover:bg-danger-700 text-white text-[11px] font-bold cursor-pointer"
                        >
                          Confirmar
                        </button>
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => setConfirmInactivateId(null)}
                          className="px-2 py-1.5 rounded-lg border bg-card text-[11px] font-semibold text-foreground cursor-pointer"
                        >
                          Cancelar
                        </button>
                      </div>
                    )}
                  </div>
                </div>
              );
            })
          )}
        </div>
      )}

      {/* TAB 3: Historial */}
      {activeTab === "historial" && (
        <div className="space-y-2.5">
          {recentDecisions.length === 0 ? (
            <div className="rounded-2xl border border-dashed bg-card p-10 text-center space-y-2">
              <History className="w-10 h-10 text-muted-foreground mx-auto opacity-50" />
              <h3 className="font-bold text-foreground">Aún no hay decisiones registradas</h3>
              <p className="text-xs text-muted-foreground">
                Aquí quedará el registro cada vez que confirmes una renovación o inactives a alguien al cumplir 6 meses.
              </p>
            </div>
          ) : (
            recentDecisions.map((d) => (
              <div
                key={d.id}
                className="rounded-xl border bg-card p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-2"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span
                      className={cn(
                        "px-2 py-0.5 rounded-full text-[10px] font-bold",
                        d.decision === "confirmed"
                          ? "bg-success-100 text-success-700 dark:bg-success-950/40 dark:text-success-300"
                          : "bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      )}
                    >
                      {d.decision === "confirmed" ? "HABILITADO" : "INACTIVADO"}
                    </span>
                    <p className="text-xs font-bold text-foreground">{d.title}</p>
                  </div>
                  <p className="text-xs text-muted-foreground">{d.message}</p>
                </div>
                <span className="text-[11px] text-muted-foreground whitespace-nowrap">
                  {formatDateTime(d.createdAt)}
                </span>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
