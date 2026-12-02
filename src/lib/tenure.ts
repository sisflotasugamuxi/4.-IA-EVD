/**
 * Motor centralizado de elegibilidad por antigüedad (regla de 6 meses activos).
 *
 * Política:
 * - Solo los colaboradores en estado 'activo' con al menos 6 meses de antigüedad
 *   pueden ser asignados o recibir nuevas evaluaciones de desempeño.
 * - Quienes ingresaron en o antes de TENURE_CONFIRMATION_BASELINE_DATE ('2026-06-02')
 *   ya superaron los 6 meses antes de activar este flujo y continúan elegibles sin cambios.
 * - Quienes ingresaron después de '2026-06-02' quedan bloqueados mientras tengan < 6 meses;
 *   al cumplir los 6 meses, requieren confirmación de renovación/continuidad por
 *   Administrador o Gestión Humana desde el Centro de Notificaciones antes de habilitarse.
 */

export const MIN_TENURE_MONTHS = 6;
export const TENURE_CONFIRMATION_BASELINE_DATE = "2026-06-01";

export type TenureEligibilityState =
  | "elegible"
  | "inactivo"
  | "sin_fecha"
  | "menor_6_meses"
  | "pendiente_confirmacion";

export interface TenureInfo {
  hasHireDate: boolean;
  hireDateStr: string | null;
  months: number;
  daysUntilSixMonths: number;
  eligibleDateStr: string | null;
  meetsSixMonths: boolean;
  requiresConfirmation: boolean;
}

export interface CollaboratorEligibility {
  eligible: boolean;
  state: TenureEligibilityState;
  reason: string | null;
  months: number;
  eligibleDateStr: string | null;
  daysUntilSixMonths: number;
  meetsSixMonths: boolean;
  requiresConfirmation: boolean;
}

function parseYMD(dateStr?: string | null): { y: number; m: number; d: number } | null {
  if (!dateStr) return null;
  const trimmed = String(dateStr).trim().slice(0, 10);
  const match = trimmed.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) {
    const parsed = new Date(dateStr);
    if (isNaN(parsed.getTime())) return null;
    return {
      y: parsed.getUTCFullYear(),
      m: parsed.getUTCMonth() + 1,
      d: parsed.getUTCDate(),
    };
  }
  const y = Number(match[1]);
  const m = Number(match[2]);
  const d = Number(match[3]);
  if (!y || m < 1 || m > 12 || d < 1 || d > 31) return null;
  return { y, m, d };
}

function addMonthsUTC(y: number, m: number, d: number, addMonths: number): Date {
  const targetMonthIndex = m - 1 + addMonths;
  const targetYear = y + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, normalizedMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(d, lastDayOfTargetMonth);
  return new Date(Date.UTC(targetYear, normalizedMonth, clampedDay));
}

function formatYMDUTC(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function calculateTenureInfo(
  hireDateStr?: string | null,
  referenceDate: Date = new Date()
): TenureInfo {
  const parsed = parseYMD(hireDateStr);
  if (!parsed) {
    return {
      hasHireDate: false,
      hireDateStr: null,
      months: 0,
      daysUntilSixMonths: 0,
      eligibleDateStr: null,
      meetsSixMonths: false,
      requiresConfirmation: false,
    };
  }

  const normalizedHireStr = `${String(parsed.y).padStart(4, "0")}-${String(parsed.m).padStart(2, "0")}-${String(parsed.d).padStart(2, "0")}`;

  // Use local calendar date of referenceDate (Colombia / server local date)
  const refY = referenceDate.getFullYear();
  const refM = referenceDate.getMonth() + 1;
  const refD = referenceDate.getDate();

  let months = (refY - parsed.y) * 12 + (refM - parsed.m);
  if (refD < parsed.d) {
    months -= 1;
  }
  if (months < 0) months = 0;

  const eligibleDate = addMonthsUTC(parsed.y, parsed.m, parsed.d, MIN_TENURE_MONTHS);
  const eligibleDateStr = formatYMDUTC(eligibleDate);

  const refUTC = Date.UTC(refY, refM - 1, refD);
  const diffMs = eligibleDate.getTime() - refUTC;
  const daysUntilSixMonths = Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24)));

  // Debe superar estrictamente los 6 meses (quienes tengan menos o exactamente 6 meses quedan bloqueados hasta superarlos)
  const meetsSixMonths = refUTC > eligibleDate.getTime();
  const requiresConfirmation = normalizedHireStr > TENURE_CONFIRMATION_BASELINE_DATE;

  return {
    hasHireDate: true,
    hireDateStr: normalizedHireStr,
    months,
    daysUntilSixMonths,
    eligibleDateStr,
    meetsSixMonths,
    requiresConfirmation,
  };
}

export function evaluateCollaboratorEligibility(params: {
  status?: string | null;
  hire_date?: string | null;
  isConfirmed6m?: boolean;
  referenceDate?: Date;
}): CollaboratorEligibility {
  const status = (params.status || "activo").toLowerCase().trim();
  const info = calculateTenureInfo(params.hire_date, params.referenceDate);

  if (status !== "activo") {
    return {
      eligible: false,
      state: "inactivo",
      reason: `El colaborador no se encuentra activo (estado actual: ${status}).`,
      months: info.months,
      eligibleDateStr: info.eligibleDateStr,
      daysUntilSixMonths: info.daysUntilSixMonths,
      meetsSixMonths: info.meetsSixMonths,
      requiresConfirmation: info.requiresConfirmation,
    };
  }

  if (!info.hasHireDate) {
    return {
      eligible: false,
      state: "sin_fecha",
      reason: "El colaborador no tiene fecha de ingreso registrada para validar los 6 meses de antigüedad.",
      months: 0,
      eligibleDateStr: null,
      daysUntilSixMonths: 0,
      meetsSixMonths: false,
      requiresConfirmation: false,
    };
  }

  if (!info.meetsSixMonths) {
    const mesesTxt = info.months === 1 ? "1 mes" : `${info.months} meses`;
    return {
      eligible: false,
      state: "menor_6_meses",
      reason: `Lleva ${mesesTxt} en la empresa (requiere mínimo ${MIN_TENURE_MONTHS} meses; cumple el ${info.eligibleDateStr}).`,
      months: info.months,
      eligibleDateStr: info.eligibleDateStr,
      daysUntilSixMonths: info.daysUntilSixMonths,
      meetsSixMonths: false,
      requiresConfirmation: info.requiresConfirmation,
    };
  }

  if (info.requiresConfirmation && !params.isConfirmed6m) {
    return {
      eligible: false,
      state: "pendiente_confirmacion",
      reason: `Cumplió 6 meses el ${info.eligibleDateStr} y está pendiente de confirmación de continuidad/renovación por Administrador o Gestión Humana en Notificaciones.`,
      months: info.months,
      eligibleDateStr: info.eligibleDateStr,
      daysUntilSixMonths: 0,
      meetsSixMonths: true,
      requiresConfirmation: true,
    };
  }

  return {
    eligible: true,
    state: "elegible",
    reason: null,
    months: info.months,
    eligibleDateStr: info.eligibleDateStr,
    daysUntilSixMonths: 0,
    meetsSixMonths: true,
    requiresConfirmation: info.requiresConfirmation,
  };
}
