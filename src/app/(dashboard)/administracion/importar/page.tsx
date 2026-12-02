"use client";

import React, { useState, useCallback, useMemo } from "react";
import { motion, AnimatePresence } from "framer-motion";
import {
  Upload,
  Download,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  X,
  ChevronLeft,
  Info,
  Users,
  RefreshCw,
  Clock,
  UserPlus,
  UserCheck,
  UserMinus,
  ShieldCheck,
  Bell,
  Search,
  ArrowRight,
  FileCheck2,
} from "lucide-react";
import Link from "next/link";
import { cn, formatDate } from "@/lib/utils";
import * as XLSX from "xlsx";
import { toast } from "sonner";
import { importCollaborators } from "@/app/actions/collaborators";
import {
  previewPayrollExcelSync,
  executePayrollExcelSync,
  type PayrollSyncInputRow,
  type PayrollSyncPreviewResult,
  type PayrollSyncPreviewItem,
} from "@/app/actions/payroll-sync";
import { LoadingProgress, useLoadingProgress } from "@/components/ui/loading-progress";

interface CollaboratorRow {
  tipo_documento: string;
  numero_documento: string;
  nombres: string;
  apellidos: string;
  correo?: string;
  celular?: string;
  area: string;
  payroll_type?: string;
  cargo: string;
  tipo_contrato?: string;
  fecha_ingreso: string;
  fecha_nacimiento?: string;
  fecha_retiro?: string;
  estado?: string;
  errors?: string[];
  isValid?: boolean;
}

type PageMode = "sync" | "simple";
type SyncStep = "upload" | "analyzing" | "preview" | "executing" | "done";
type PreviewTab = "under6" | "gt6" | "update" | "missing";

const TEMPLATE_DATA = [
  {
    "Tipo Contrato": "TERMINO INDEFINIDO",
    "Area": "ADMINISTRATIVOS",
    "Cargo": "Auxiliar de Ventas",
    "Fecha Desde": "2024-01-15",
    "Fecha Hasta": "",
    "Fecha Nacimiento": "1995-10-24",
    "Número de Documento": "100100200",
    "Persona": "Juan Perez",
    "Estado": "ACTIVO",
    "Correo": "juan.perez@flotasugamuxi.com",
    "Celular": "3001234567",
  },
  {
    "Tipo Contrato": "TERMINO FIJO",
    "Area": "CONDUCTORES",
    "Cargo": "Conductor",
    "Fecha Desde": "2024-03-01",
    "Fecha Hasta": "2024-09-01",
    "Fecha Nacimiento": "1990-05-12",
    "Número de Documento": "100300400",
    "Persona": "Carlos Martinez",
    "Estado": "ACTIVO",
    "Correo": "carlos.martinez@flotasugamuxi.com",
    "Celular": "3109876543",
  },
];

function normalizeHeaderKey(key: string): string {
  return String(key || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function getRowField(normalizedRow: Record<string, any>, aliases: string[]): any {
  for (const alias of aliases) {
    const val = normalizedRow[alias];
    if (val !== undefined && val !== null && String(val).trim() !== "") {
      return val;
    }
  }
  return "";
}

function excelSerialToIsoDate(serial: number): string {
  if (!serial || isNaN(serial)) return "";
  const utcDays = Math.floor(serial - 25569);
  const utcMs = utcDays * 86400 * 1000;
  const d = new Date(utcMs);
  if (isNaN(d.getTime())) return "";
  return d.toISOString().split("T")[0];
}

function parseExcelDate(val: any): string {
  if (val === undefined || val === null || val === "") return "";
  if (typeof val === "number") {
    return excelSerialToIsoDate(val);
  }
  if (val instanceof Date) {
    if (isNaN(val.getTime())) return "";
    const y = val.getUTCFullYear();
    const m = String(val.getUTCMonth() + 1).padStart(2, "0");
    const day = String(val.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${day}`;
  }
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return "";
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
    const dmy = trimmed.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})$/);
    if (dmy) {
      const day = dmy[1].padStart(2, "0");
      const month = dmy[2].padStart(2, "0");
      const year = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
      return `${year}-${month}-${day}`;
    }
    const parsed = new Date(trimmed);
    if (!isNaN(parsed.getTime())) {
      return parsed.toISOString().split("T")[0];
    }
  }
  return "";
}

function splitName(fullName: string) {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  if (parts.length <= 1) {
    return { firstName: parts[0] || "", lastName: "" };
  }
  if (parts.length === 2) {
    return { firstName: parts[0], lastName: parts[1] };
  }
  if (parts.length === 3) {
    return { firstName: parts[0], lastName: parts.slice(1).join(" ") };
  }
  return {
    firstName: parts.slice(0, 2).join(" "),
    lastName: parts.slice(2).join(" "),
  };
}

function getAreaNameByCargo(cargo: string) {
  const c = (cargo || "").toUpperCase();
  if (
    c.includes("CONDUCTOR") ||
    c.includes("OPERATIVO") ||
    c.includes("RODAMIENTO") ||
    c.includes("SUPERVISOR") ||
    c.includes("RUTAS") ||
    c.includes("DESPACHADOR") ||
    c.includes("GPS")
  ) {
    return "Operaciones";
  }
  if (c.includes("MANTENIMIENTO") || c.includes("MECANICO") || c.includes("PARQUE AUTOMOTOR")) {
    return "Mantenimiento";
  }
  if (c.includes("TALENTO HUMANO") || c.includes("PSICOLOGO") || c.includes("BIENESTAR")) {
    return "Gestión Humana";
  }
  if (c.includes("VENTAS") || c.includes("COMERCIAL") || c.includes("CARGA") || c.includes("TAQUILL")) {
    return "Comercial";
  }
  if (
    c.includes("CONTABILIDAD") ||
    c.includes("IMPUESTOS") ||
    c.includes("TESORER") ||
    c.includes("CARTERA") ||
    c.includes("BANCOS") ||
    c.includes("FINANCIERO") ||
    c.includes("FACTURACION")
  ) {
    return "Financiera";
  }
  if (c.includes("SISTEMAS") || c.includes("TECNOLOGIA") || c.includes("COMUNICACIONES")) {
    return "Tecnología";
  }
  return "Administrativa";
}

function getContractType(type: string) {
  if (!type) return "indefinido";
  const t = type.trim().toUpperCase();
  if (t.includes("FIJO")) return "fijo";
  if (t.includes("INDEFINIDO")) return "indefinido";
  if (t.includes("APRENDIZAJE") || t.includes("SENA")) return "aprendizaje";
  return "indefinido";
}

function parseStatus(raw: any): "activo" | "inactivo" {
  const s = String(raw || "activo")
    .trim()
    .toUpperCase();
  if (
    s.includes("INACT") ||
    s.includes("RETIR") ||
    s.includes("TERMIN") ||
    s.includes("CANCEL") ||
    s.includes("LIQUID")
  ) {
    return "inactivo";
  }
  return "activo";
}

function parsePayrollSyncWorkbook(buffer: ArrayBuffer): PayrollSyncInputRow[] {
  const data = new Uint8Array(buffer);
  const wb = XLSX.read(data, { type: "array", cellDates: false });
  const wsName = wb.SheetNames[0];
  const ws = wb.Sheets[wsName];
  const jsonData = XLSX.utils.sheet_to_json<Record<string, any>>(ws, { defval: "" });

  const byDoc = new Map<string, PayrollSyncInputRow>();

  for (const rawRow of jsonData) {
    const norm: Record<string, any> = {};
    for (const [k, v] of Object.entries(rawRow)) {
      norm[normalizeHeaderKey(k)] = v;
    }

    const rawDoc = getRowField(norm, [
      "cedula",
      "numero de documento",
      "numero documento",
      "nro documento",
      "documento",
      "identificacion",
      "cc",
    ]);
    const cleanDoc = String(rawDoc || "")
      .replace(/[^0-9a-zA-Z]/g, "")
      .trim();
    if (!cleanDoc || cleanDoc.length < 4) continue;

    const rawPersona = String(
      getRowField(norm, ["nombre", "persona", "nombre completo", "colaborador", "empleado"]) || ""
    ).trim();
    const rawFirst = String(getRowField(norm, ["nombres", "primer nombre"]) || "").trim();
    const rawLast = String(getRowField(norm, ["apellidos", "primer apellido"]) || "").trim();

    let firstName = rawFirst;
    let lastName = rawLast;
    let fullName = rawPersona;
    if (!fullName && (firstName || lastName)) {
      fullName = `${firstName} ${lastName}`.trim();
    } else if (fullName && (!firstName || !lastName)) {
      const sp = splitName(fullName);
      firstName = firstName || sp.firstName;
      lastName = lastName || sp.lastName;
    }

    const cargo = String(getRowField(norm, ["cargo", "puesto"]) || "").trim();
    const payrollType = String(
      getRowField(norm, ["tipo nomina", "nomina", "grupo nomina"]) || ""
    ).trim();
    const rawArea = String(
      getRowField(norm, ["area", "departamento", "dependencia"]) || ""
    ).trim();
    const area = rawArea || getAreaNameByCargo(cargo);
    const contractRaw = String(
      getRowField(norm, ["tipo contrato", "contrato"]) || "indefinido"
    ).trim();
    const hireDate = parseExcelDate(
      getRowField(norm, ["fecha desde", "fecha ingreso", "fecha de ingreso", "ingreso"])
    );
    const terminationDate = parseExcelDate(
      getRowField(norm, ["fecha hasta", "fecha retiro", "fecha terminacion"])
    );
    const birthDate = parseExcelDate(getRowField(norm, ["fecha nacimiento", "nacimiento"]));
    const status = parseStatus(getRowField(norm, ["estado", "estado contrato"]));
    const email = String(
      getRowField(norm, ["correo", "correo electronico", "email", "e mail"]) || ""
    ).trim();
    const phone = String(
      getRowField(norm, ["celular", "telefono", "movil", "telefono celular"]) || ""
    ).trim();
    const workplace = String(
      getRowField(norm, ["sucursal", "sede", "centro de trabajo"]) || ""
    ).trim();
    const workplaceCity = String(
      getRowField(norm, ["ciudad residencia", "ciudad", "municipio"]) || ""
    ).trim();

    const parsed: PayrollSyncInputRow = {
      document_number: cleanDoc,
      document_type: "CC",
      first_name: firstName || fullName || cleanDoc,
      last_name: lastName,
      full_name: fullName || `${firstName} ${lastName}`.trim() || cleanDoc,
      cargo: cargo || "Sin Cargo",
      area,
      payroll_type: payrollType,
      contract_type: getContractType(contractRaw),
      hire_date: hireDate,
      termination_date: terminationDate || undefined,
      birth_date: birthDate || undefined,
      status,
      email: email || undefined,
      phone: phone || undefined,
      workplace: workplace || undefined,
      workplace_city: workplaceCity || undefined,
    };

    const existing = byDoc.get(cleanDoc);
    if (!existing) {
      byDoc.set(cleanDoc, parsed);
    } else {
      // Si el Excel trae múltiples contratos para la misma cédula, priorizar activo y fecha más reciente
      const shouldReplace =
        (parsed.status === "activo" && existing.status !== "activo") ||
        (parsed.status === existing.status &&
          (parsed.hire_date || "") >= (existing.hire_date || ""));
      if (shouldReplace) {
        byDoc.set(cleanDoc, parsed);
      }
    }
  }

  return Array.from(byDoc.values());
}

function downloadTemplate() {
  const ws = XLSX.utils.json_to_sheet(TEMPLATE_DATA);
  const range = XLSX.utils.decode_range(ws["!ref"] || "A1");
  for (let col = range.s.c; col <= range.e.c; col++) {
    const cellAddress = XLSX.utils.encode_cell({ r: 0, c: col });
    if (!ws[cellAddress]) continue;
    ws[cellAddress].s = { font: { bold: true }, fill: { fgColor: { rgb: "1E40AF" } } };
  }

  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, "Colaboradores");

  const wsInst = XLSX.utils.aoa_to_sheet([
    ["INSTRUCCIONES DE IMPORTACIÓN — EVD FLOTA SUGAMUXI"],
    [""],
    ["COLUMNAS REQUERIDAS:", "Cargo, Fecha Desde, Número de Documento, Persona, Estado"],
    ["COLUMNAS OPCIONALES:", "Tipo Contrato, Area, Fecha Hasta, Fecha Nacimiento, Correo, Celular"],
    [""],
    ["VALORES VÁLIDOS:"],
    ["Tipo Contrato:", "TERMINO FIJO, TERMINO INDEFINIDO, APRENDIZAJE"],
    ["Estado:", "ACTIVO, INACTIVO"],
    ["Fecha Desde / Hasta / Nacimiento:", "Formato YYYY-MM-DD (Ej: 2024-01-15)"],
    [""],
    ["NOTAS:"],
    ["- No modifiques los nombres de las columnas"],
    ["- Los campos requeridos no pueden estar vacíos"],
    ["- El número de documento debe ser único"],
  ]);
  XLSX.utils.book_append_sheet(wb, wsInst, "Instrucciones");

  XLSX.writeFile(wb, "plantilla_colaboradores_evd.xlsx");
}

function validateRow(row: CollaboratorRow): CollaboratorRow {
  const errors: string[] = [];
  if (!["CC", "CE", "TI", "PP", "NIT", "RUT"].includes(row.tipo_documento?.toUpperCase())) {
    errors.push("Tipo de documento inválido");
  }
  if (!row.numero_documento || row.numero_documento.toString().length < 5) {
    errors.push("Número de documento inválido");
  }
  if (!row.nombres || row.nombres.trim().length < 2) {
    errors.push("Nombres requeridos");
  }
  if (!row.apellidos || row.apellidos.trim().length < 2) {
    errors.push("Apellidos requeridos");
  }
  if (!row.area) errors.push("Área requerida");
  if (!row.cargo) errors.push("Cargo requerido");
  if (!row.fecha_ingreso) errors.push("Fecha de ingreso requerida");
  if (row.correo && !/\S+@\S+\.\S+/.test(row.correo)) {
    errors.push("Correo electrónico inválido");
  }
  return { ...row, errors, isValid: errors.length === 0 };
}

export default function ImportarPage() {
  const [mode, setMode] = useState<PageMode>("sync");

  // --- Estado MODO 1: Sincronización Mensual Nómina / Contratos ---
  const [syncFile, setSyncFile] = useState<File | null>(null);
  const [syncRows, setSyncRows] = useState<PayrollSyncInputRow[]>([]);
  const [syncStep, setSyncStep] = useState<SyncStep>("upload");
  const [syncDragging, setSyncDragging] = useState(false);
  const [previewData, setPreviewData] = useState<PayrollSyncPreviewResult | null>(null);
  const [activePreviewTab, setActivePreviewTab] = useState<PreviewTab>("under6");
  const [previewSearch, setPreviewSearch] = useState("");

  // Opciones configurables por Admin/RRHH antes de aplicar
  const [includeNewUnder6m, setIncludeNewUnder6m] = useState(true);
  const [includeNewGt6m, setIncludeNewGt6m] = useState(true);
  const [updateExisting, setUpdateExisting] = useState(true);
  const [selectedMissingIds, setSelectedMissingIds] = useState<Set<string>>(new Set());

  const [syncResult, setSyncResult] = useState<{
    createdUnder6m: number;
    createdEligibleGt6: number;
    updatedExisting: number;
    inactivatedMissing: number;
    cleanedPendingAssignments: number;
  } | null>(null);

  const { progress: analyzeProgress } = useLoadingProgress(syncStep === "analyzing");
  const { progress: executeProgress } = useLoadingProgress(syncStep === "executing");

  // --- Estado MODO 2: Importación Simple (Plantilla EVD) ---
  const [file, setFile] = useState<File | null>(null);
  const [rows, setRows] = useState<CollaboratorRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [step, setStep] = useState<"upload" | "preview" | "importing" | "done">("upload");
  const [importProgress, setImportProgress] = useState(0);
  const [importedCount, setImportedCount] = useState(0);

  // --- Handlers MODO 1 ---
  const resetSync = () => {
    setSyncFile(null);
    setSyncRows([]);
    setPreviewData(null);
    setSyncResult(null);
    setSelectedMissingIds(new Set());
    setPreviewSearch("");
    setSyncStep("upload");
  };

  const processSyncFile = useCallback((f: File) => {
    setSyncFile(f);
    setSyncStep("analyzing");
    const reader = new FileReader();
    reader.onload = async (e) => {
      try {
        const buffer = e.target?.result as ArrayBuffer;
        const parsed = parsePayrollSyncWorkbook(buffer);
        if (parsed.length === 0) {
          toast.error(
            "No se encontraron filas válidas con cédula/documento en el archivo. Verifica las columnas."
          );
          setSyncStep("upload");
          return;
        }
        setSyncRows(parsed);
        const res = await previewPayrollExcelSync(parsed);
        if (res.error) {
          toast.error(res.error);
          setSyncStep("upload");
          return;
        }
        setPreviewData(res);
        setSelectedMissingIds(new Set());
        setIncludeNewUnder6m(true);
        setIncludeNewGt6m(true);
        setUpdateExisting(true);

        // Seleccionar automáticamente la primera pestaña con registros
        if (res.newUnder6Months.length > 0) setActivePreviewTab("under6");
        else if (res.newEligibleGt6.length > 0) setActivePreviewTab("gt6");
        else if (res.existingToUpdate.length > 0) setActivePreviewTab("update");
        else if (res.missingActiveInDb.length > 0) setActivePreviewTab("missing");
        else setActivePreviewTab("under6");

        setSyncStep("preview");
      } catch (err: any) {
        console.error(err);
        toast.error("Error al leer el Excel. Verifica que sea un archivo .xlsx, .xls o .csv válido.");
        setSyncStep("upload");
      }
    };
    reader.readAsArrayBuffer(f);
  }, []);

  const handleSyncDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setSyncDragging(false);
      const f = e.dataTransfer.files[0];
      if (f && (f.name.endsWith(".xlsx") || f.name.endsWith(".xls") || f.name.endsWith(".csv"))) {
        processSyncFile(f);
      } else {
        toast.error("Solo se aceptan archivos .xlsx, .xls o .csv");
      }
    },
    [processSyncFile]
  );

  const handleSyncFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) processSyncFile(f);
    e.target.value = "";
  };

  const toggleMissingId = (id: string) => {
    setSelectedMissingIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleAllMissing = () => {
    if (!previewData) return;
    const allIds = previewData.missingActiveInDb.map((i) => i.dbId).filter(Boolean) as string[];
    if (selectedMissingIds.size === allIds.length) {
      setSelectedMissingIds(new Set());
    } else {
      setSelectedMissingIds(new Set(allIds));
    }
  };

  const totalActionsSelected = useMemo(() => {
    if (!previewData) return 0;
    return (
      (includeNewUnder6m ? previewData.newUnder6Months.length : 0) +
      (includeNewGt6m ? previewData.newEligibleGt6.length : 0) +
      (updateExisting ? previewData.existingToUpdate.length : 0) +
      selectedMissingIds.size
    );
  }, [previewData, includeNewUnder6m, includeNewGt6m, updateExisting, selectedMissingIds]);

  const handleExecuteSync = async () => {
    if (!previewData || totalActionsSelected === 0) {
      toast.info("No hay cambios seleccionados para aplicar.");
      return;
    }
    setSyncStep("executing");
    try {
      const res = await executePayrollExcelSync({
        rows: syncRows,
        includeNewUnder6m,
        includeNewGt6m,
        updateExisting,
        inactivateMissingIds: Array.from(selectedMissingIds),
      });

      if (!res.success || res.error) {
        toast.error(res.error || "Error al ejecutar la sincronización");
        setSyncStep("preview");
        return;
      }

      setSyncResult({
        createdUnder6m: res.createdUnder6m,
        createdEligibleGt6: res.createdEligibleGt6,
        updatedExisting: res.updatedExisting,
        inactivatedMissing: res.inactivatedMissing,
        cleanedPendingAssignments: res.cleanedPendingAssignments,
      });
      setSyncStep("done");
      toast.success("Sincronización mensual de nómina completada exitosamente.");
    } catch (err: any) {
      toast.error(err?.message || "Error inesperado al sincronizar nómina");
      setSyncStep("preview");
    }
  };

  const activePreviewItems: PayrollSyncPreviewItem[] = useMemo(() => {
    if (!previewData) return [];
    let list: PayrollSyncPreviewItem[] = [];
    if (activePreviewTab === "under6") list = previewData.newUnder6Months;
    else if (activePreviewTab === "gt6") list = previewData.newEligibleGt6;
    else if (activePreviewTab === "update") list = previewData.existingToUpdate;
    else list = previewData.missingActiveInDb;

    if (!previewSearch.trim()) return list;
    const q = previewSearch.trim().toLowerCase();
    return list.filter(
      (i) =>
        i.full_name.toLowerCase().includes(q) ||
        i.document_number.toLowerCase().includes(q) ||
        i.cargo.toLowerCase().includes(q) ||
        i.area.toLowerCase().includes(q)
    );
  }, [previewData, activePreviewTab, previewSearch]);

  // --- Handlers MODO 2 (Importación Simple Plantilla EVD) ---
  const processFile = useCallback((f: File) => {
    setFile(f);
    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const data = new Uint8Array(e.target?.result as ArrayBuffer);
        const wb = XLSX.read(data, { type: "array" });
        const wsName = wb.SheetNames[0];
        const ws = wb.Sheets[wsName];
        const jsonData = XLSX.utils.sheet_to_json<any>(ws);

        const mapped = jsonData.map((row) => {
          const cargo = (row["Cargo"] || "").toString().trim();
          const persona = (row["Persona"] || row["Nombre"] || "").toString().trim();
          const names = splitName(persona);
          const docNum = (
            row["Número de Documento"] ||
            row["Numero Documento"] ||
            row["Cédula"] ||
            row["Cedula"] ||
            ""
          )
            .toString()
            .trim();
          const email = (row["Correo"] || row["correo"] || "").toString().trim();
          const phone = (row["Celular"] || row["celular"] || "").toString().trim();
          const hireDate = parseExcelDate(row["Fecha Desde"] || row["fecha_ingreso"]);
          const birthDate = parseExcelDate(row["Fecha Nacimiento"]);
          const terminationDate = parseExcelDate(row["Fecha Hasta"]);
          const contractType = (row["Tipo Contrato"] || "indefinido").toString().trim();
          const status = (row["Estado"] || "activo").toString().trim().toLowerCase();
          const payrollType = (row["Tipo Nomina"] || row["tipo_nomina"] || "").toString().trim();
          const area = (row["Area"] || row["Área"] || getAreaNameByCargo(cargo)).toString().trim();

          return {
            tipo_documento: "CC",
            numero_documento: docNum,
            nombres: names.firstName,
            apellidos: names.lastName,
            correo: email,
            celular: phone,
            area,
            payroll_type: payrollType,
            cargo,
            tipo_contrato: getContractType(contractType),
            fecha_ingreso: hireDate,
            fecha_nacimiento: birthDate,
            fecha_retiro: terminationDate,
            estado: status === "activo" ? "activo" : "inactivo",
          };
        });

        const validated = mapped.map(validateRow);
        setRows(validated);
        setStep("preview");
      } catch {
        toast.error("Error al leer el archivo. Verifica que sea un archivo Excel válido.");
      }
    };
    reader.readAsArrayBuffer(f);
  }, []);

  const handleDrop = useCallback(
    (e: React.DragEvent) => {
      e.preventDefault();
      setIsDragging(false);
      const f = e.dataTransfer.files[0];
      if (f && (f.name.endsWith(".xlsx") || f.name.endsWith(".csv"))) {
        processFile(f);
      } else {
        toast.error("Solo se aceptan archivos .xlsx o .csv");
      }
    },
    [processFile]
  );

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0];
    if (f) processFile(f);
    e.target.value = "";
  };

  const handleImport = async () => {
    const validRows = rows.filter((r) => r.isValid);
    if (validRows.length === 0) {
      toast.error("No hay registros válidos para importar");
      return;
    }

    setStep("importing");
    setImportProgress(30);
    setImportedCount(0);

    try {
      const res = await importCollaborators(validRows);
      if (res.error) {
        toast.error(res.error);
        setStep("preview");
        return;
      }

      setImportProgress(100);
      setImportedCount(validRows.length);
      await new Promise((r) => setTimeout(r, 500));
      setStep("done");
      toast.success(`${validRows.length} colaboradores importados exitosamente`);
    } catch {
      toast.error("Error inesperado en la importación");
      setStep("preview");
    }
  };

  const validCount = rows.filter((r) => r.isValid).length;
  const errorCount = rows.filter((r) => !r.isValid).length;

  return (
    <div className="max-w-6xl mx-auto space-y-6 animate-fade-in">
      {/* Back + Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="space-y-1">
          <Link
            href="/colaboradores"
            className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground transition-colors"
          >
            <ChevronLeft className="w-4 h-4" />
            Volver a Colaboradores
          </Link>
          <h1 className="text-2xl font-bold tracking-tight text-foreground">
            Importación Masiva y Sincronización de Nómina
          </h1>
          <p className="text-muted-foreground text-sm">
            Actualiza fechas de ingreso, detecta colaboradores nuevos y conéctalos automáticamente con Notificaciones (regla &gt; 6 meses).
          </p>
        </div>

        <Link
          href="/notificaciones"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors self-start sm:self-auto"
        >
          <Bell className="w-4 h-4 text-[#0084D5]" />
          Ir a Notificaciones
        </Link>
      </div>

      {/* Mode Switcher */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 p-1.5 rounded-2xl border bg-card shadow-xs">
        <button
          type="button"
          onClick={() => setMode("sync")}
          className={cn(
            "flex items-center gap-3 p-3.5 rounded-xl text-left transition-all cursor-pointer",
            mode === "sync"
              ? "bg-[#012169] text-white shadow-sm"
              : "hover:bg-muted text-foreground"
          )}
        >
          <div
            className={cn(
              "w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0",
              mode === "sync" ? "bg-white/15 text-white" : "bg-[#0084D5]/10 text-[#0084D5]"
            )}
          >
            <RefreshCw className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <p className="text-sm font-bold truncate">Sincronizar Nómina / Contratos (Excel)</p>
              <span
                className={cn(
                  "text-[10px] font-bold px-2 py-0.5 rounded-full whitespace-nowrap",
                  mode === "sync"
                    ? "bg-[#0084D5] text-white"
                    : "bg-[#0084D5]/10 text-[#0084D5]"
                )}
              >
                Recomendado
              </span>
            </div>
            <p
              className={cn(
                "text-xs truncate mt-0.5",
                mode === "sync" ? "text-slate-200" : "text-muted-foreground"
              )}
            >
              Sube tu Excel de contratos · Vista previa + alertas automáticas 6 meses
            </p>
          </div>
        </button>

        <button
          type="button"
          onClick={() => setMode("simple")}
          className={cn(
            "flex items-center gap-3 p-3.5 rounded-xl text-left transition-all cursor-pointer",
            mode === "simple"
              ? "bg-[#012169] text-white shadow-sm"
              : "hover:bg-muted text-foreground"
          )}
        >
          <div
            className={cn(
              "w-10 h-10 rounded-xl flex items-center justify-center flex-shrink-0",
              mode === "simple" ? "bg-white/15 text-white" : "bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
            )}
          >
            <FileSpreadsheet className="w-5 h-5" />
          </div>
          <div className="min-w-0 flex-1">
            <p className="text-sm font-bold truncate">Importación Simple (Plantilla EVD)</p>
            <p
              className={cn(
                "text-xs truncate mt-0.5",
                mode === "simple" ? "text-slate-200" : "text-muted-foreground"
              )}
            >
              Descargar plantilla estándar EVD y cargar registros directamente
            </p>
          </div>
        </button>
      </div>

      {/* =================================================================== */}
      {/* MODO 1: SINCRONIZACIÓN MENSUAL NÓMINA / CONTRATOS                   */}
      {/* =================================================================== */}
      {mode === "sync" && (
        <AnimatePresence mode="wait">
          {syncStep === "upload" && (
            <motion.div
              key="sync-upload"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              className="space-y-4"
            >
              {/* Garantías de seguridad y flujo */}
              <div className="rounded-2xl border border-[#0084D5]/25 bg-[#012169]/[0.03] dark:bg-[#0084D5]/10 p-5 space-y-3">
                <div className="flex items-center gap-2 text-sm font-bold text-[#012169] dark:text-[#38bdf8]">
                  <ShieldCheck className="w-5 h-5" />
                  ¿Cómo funciona la Sincronización Mensual Inteligente?
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs text-muted-foreground">
                  <div className="flex items-start gap-2.5 p-3 rounded-xl bg-card border">
                    <Clock className="w-4 h-4 text-[#0084D5] mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="font-bold text-foreground">Nuevos ≤ 6 meses → Seguimiento</p>
                      <p className="mt-0.5">
                        Se crean bloqueados para evaluación y aparecen automáticamente en{" "}
                        <strong>Notificaciones</strong> hasta superar los 6 meses y confirmar continuidad.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5 p-3 rounded-xl bg-card border">
                    <UserPlus className="w-4 h-4 text-[#012169] dark:text-[#38bdf8] mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="font-bold text-foreground">Nuevos &gt; 6 meses → Alerta Líder</p>
                      <p className="mt-0.5">
                        Se crean habilitados y envían alerta a Admin y RRHH en{" "}
                        <strong>Notificaciones</strong> para asignarles líder evaluador.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5 p-3 rounded-xl bg-card border">
                    <UserCheck className="w-4 h-4 text-success-600 mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="font-bold text-foreground">Existentes conservados al 100%</p>
                      <p className="mt-0.5">
                        Solo se actualizan fecha de ingreso, cargo o datos cambiados.{" "}
                        <strong>Nunca</strong> se tocan evaluaciones realizadas ni los que ya venían bien.
                      </p>
                    </div>
                  </div>
                  <div className="flex items-start gap-2.5 p-3 rounded-xl bg-card border">
                    <UserMinus className="w-4 h-4 text-slate-500 mt-0.5 flex-shrink-0" />
                    <div>
                      <p className="font-bold text-foreground">Retirados opcionales y cuentas protegidas</p>
                      <p className="mt-0.5">
                        Antes de aplicar verás quiénes salieron del Excel (opcional inactivar). Los usuarios del sistema (Admin, RRHH, Gerencia, Líderes) siempre están protegidos.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              {/* Dropzone */}
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setSyncDragging(true);
                }}
                onDragLeave={() => setSyncDragging(false)}
                onDrop={handleSyncDrop}
                onClick={() => document.getElementById("sync-file-input")?.click()}
                className={cn(
                  "relative flex flex-col items-center justify-center gap-4 p-12 rounded-2xl border-2 border-dashed transition-all cursor-pointer bg-card",
                  syncDragging
                    ? "border-[#0084D5] bg-[#0084D5]/5 scale-[1.005]"
                    : "border-border hover:border-[#0084D5]/60 hover:bg-accent/30"
                )}
              >
                <input
                  id="sync-file-input"
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleSyncFileInput}
                  className="hidden"
                />

                <div
                  className={cn(
                    "w-16 h-16 rounded-2xl flex items-center justify-center transition-colors",
                    syncDragging
                      ? "bg-[#0084D5]/15 text-[#0084D5]"
                      : "bg-[#012169]/10 dark:bg-[#0084D5]/20 text-[#012169] dark:text-[#38bdf8]"
                  )}
                >
                  <Upload className="w-8 h-8" />
                </div>

                <div className="text-center space-y-1">
                  <p className="font-bold text-lg text-foreground">
                    {syncDragging
                      ? "Suelta el archivo de nómina aquí"
                      : "Arrastra tu Excel de Contratos / Nómina aquí"}
                  </p>
                  <p className="text-muted-foreground text-sm">
                    o{" "}
                    <span className="text-[#0084D5] font-semibold hover:underline">
                      haz clic para seleccionarlo
                    </span>{" "}
                    — primero verás una vista previa sin modificar nada
                  </p>
                  <p className="text-xs text-muted-foreground pt-1">
                    Compatible con <code>Contratos Laborales.xlsx</code> (Cédula, Nombre, Cargo, Fecha Desde, Estado...) y Plantilla EVD (.xlsx, .xls, .csv)
                  </p>
                </div>
              </div>
            </motion.div>
          )}

          {syncStep === "analyzing" && (
            <motion.div
              key="sync-analyzing"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="py-10"
            >
              <LoadingProgress
                progress={analyzeProgress}
                title="Comparando Excel contra la base de datos..."
                description="Identificando nuevos ingresos (≤ 6m y > 6m), actualizaciones y posibles retiros en modo solo lectura"
              />
            </motion.div>
          )}

          {syncStep === "preview" && previewData && (
            <motion.div
              key="sync-preview"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              className="space-y-5"
            >
              {/* Barra del archivo */}
              <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-2xl border bg-card shadow-xs">
                <div className="flex items-center gap-3 min-w-0">
                  <div className="w-10 h-10 rounded-xl bg-success-500/10 text-success-600 flex items-center justify-center flex-shrink-0">
                    <FileCheck2 className="w-5 h-5" />
                  </div>
                  <div className="min-w-0">
                    <p className="text-sm font-bold text-foreground truncate">{syncFile?.name}</p>
                    <p className="text-xs text-muted-foreground">
                      <strong>{previewData.totalExcelRows}</strong> cédulas únicas analizadas ·{" "}
                      <strong className="text-success-600">{previewData.existingUnchangedCount}</strong> existentes sin cambios (intactos)
                      {previewData.protectedSystemProfilesCount > 0 &&
                        ` · ${previewData.protectedSystemProfilesCount} cuentas del sistema protegidas`}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={resetSync}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border hover:bg-muted text-xs font-semibold text-muted-foreground hover:text-foreground cursor-pointer"
                >
                  <X className="w-4 h-4" />
                  Cambiar archivo
                </button>
              </div>

              {/* 4 KPI Cards interactivas */}
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <button
                  type="button"
                  onClick={() => setActivePreviewTab("under6")}
                  className={cn(
                    "p-4 rounded-2xl border text-left transition-all cursor-pointer bg-card",
                    activePreviewTab === "under6"
                      ? "ring-2 ring-[#0084D5] border-[#0084D5]"
                      : "hover:border-[#0084D5]/50"
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Nuevos ≤ 6 meses
                    </span>
                    <Clock className="w-4 h-4 text-[#0084D5]" />
                  </div>
                  <p className="text-3xl font-extrabold text-[#0084D5] mt-1">
                    {previewData.newUnder6Months.length}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    A Notificaciones (bloqueados EVD)
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setActivePreviewTab("gt6")}
                  className={cn(
                    "p-4 rounded-2xl border text-left transition-all cursor-pointer bg-card",
                    activePreviewTab === "gt6"
                      ? "ring-2 ring-[#012169] dark:ring-[#38bdf8] border-[#012169] dark:border-[#38bdf8]"
                      : "hover:border-[#012169]/50"
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Nuevos &gt; 6 meses
                    </span>
                    <UserPlus className="w-4 h-4 text-[#012169] dark:text-[#38bdf8]" />
                  </div>
                  <p className="text-3xl font-extrabold text-[#012169] dark:text-[#38bdf8] mt-1">
                    {previewData.newEligibleGt6.length}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Habilitados · Alerta asignar líder
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setActivePreviewTab("update")}
                  className={cn(
                    "p-4 rounded-2xl border text-left transition-all cursor-pointer bg-card",
                    activePreviewTab === "update"
                      ? "ring-2 ring-success-500 border-success-500"
                      : "hover:border-success-500/50"
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Existentes con cambios
                    </span>
                    <RefreshCw className="w-4 h-4 text-success-600" />
                  </div>
                  <p className="text-3xl font-extrabold text-success-600 mt-1">
                    {previewData.existingToUpdate.length}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    Actualiza datos sin tocar EVD
                  </p>
                </button>

                <button
                  type="button"
                  onClick={() => setActivePreviewTab("missing")}
                  className={cn(
                    "p-4 rounded-2xl border text-left transition-all cursor-pointer bg-card",
                    activePreviewTab === "missing"
                      ? "ring-2 ring-amber-500 border-amber-500"
                      : "hover:border-amber-500/50"
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold uppercase tracking-wider text-muted-foreground">
                      Ausentes del Excel
                    </span>
                    <UserMinus className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                  </div>
                  <p className="text-3xl font-extrabold text-amber-600 dark:text-amber-400 mt-1">
                    {previewData.missingActiveInDb.length}
                  </p>
                  <p className="text-[11px] text-muted-foreground mt-1">
                    {selectedMissingIds.size} seleccionado(s) p/ inactivar
                  </p>
                </button>
              </div>

              {/* Opciones de aplicación */}
              <div className="rounded-2xl border bg-card p-4 space-y-2.5">
                <p className="text-xs font-bold uppercase tracking-wider text-muted-foreground">
                  Acciones a aplicar al confirmar
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5 text-xs">
                  <label className="flex items-center gap-2.5 p-2.5 rounded-xl border bg-muted/20 cursor-pointer hover:bg-muted/40">
                    <input
                      type="checkbox"
                      checked={includeNewUnder6m}
                      onChange={(e) => setIncludeNewUnder6m(e.target.checked)}
                      className="rounded border-border accent-[#0084D5] w-4 h-4"
                    />
                    <span>
                      Crear <strong>{previewData.newUnder6Months.length}</strong> nuevos (≤ 6m) bloqueados y en seguimiento en Notificaciones
                    </span>
                  </label>

                  <label className="flex items-center gap-2.5 p-2.5 rounded-xl border bg-muted/20 cursor-pointer hover:bg-muted/40">
                    <input
                      type="checkbox"
                      checked={includeNewGt6m}
                      onChange={(e) => setIncludeNewGt6m(e.target.checked)}
                      className="rounded border-border accent-[#012169] w-4 h-4"
                    />
                    <span>
                      Crear <strong>{previewData.newEligibleGt6.length}</strong> nuevos (&gt; 6m) y notificar para asignar líder
                    </span>
                  </label>

                  <label className="flex items-center gap-2.5 p-2.5 rounded-xl border bg-muted/20 cursor-pointer hover:bg-muted/40">
                    <input
                      type="checkbox"
                      checked={updateExisting}
                      onChange={(e) => setUpdateExisting(e.target.checked)}
                      className="rounded border-border accent-success-600 w-4 h-4"
                    />
                    <span>
                      Actualizar <strong>{previewData.existingToUpdate.length}</strong> existentes con fechas/cargos del Excel
                    </span>
                  </label>

                  <div className="flex items-center justify-between gap-2 p-2.5 rounded-xl border bg-muted/20">
                    <span className="text-xs text-muted-foreground">
                      Inactivar ausentes seleccionados:{" "}
                      <strong className="text-foreground">{selectedMissingIds.size}</strong> de{" "}
                      {previewData.missingActiveInDb.length}
                    </span>
                    {previewData.missingActiveInDb.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setActivePreviewTab("missing")}
                        className="text-[11px] font-bold text-[#0084D5] hover:underline cursor-pointer whitespace-nowrap"
                      >
                        Revisar lista
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Tabla de detalle según categoría activa */}
              <div className="rounded-2xl border bg-card overflow-hidden shadow-xs">
                <div className="p-4 border-b bg-muted/20 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                  <div>
                    <h3 className="text-sm font-bold text-foreground">
                      {activePreviewTab === "under6" &&
                        `Nuevos colaboradores ≤ 6 meses (${previewData.newUnder6Months.length})`}
                      {activePreviewTab === "gt6" &&
                        `Nuevos colaboradores > 6 meses (${previewData.newEligibleGt6.length})`}
                      {activePreviewTab === "update" &&
                        `Colaboradores existentes con cambios (${previewData.existingToUpdate.length})`}
                      {activePreviewTab === "missing" &&
                        `Activos en BD ausentes en este Excel (${previewData.missingActiveInDb.length})`}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      {activePreviewTab === "under6" &&
                        "Quedarán registrados en el sistema, bloqueados para EVD y listados en Notificaciones hasta superar los 6 meses."}
                      {activePreviewTab === "gt6" &&
                        "Ya superan los 6 meses. Se crearán habilitados y generarán alerta en Notificaciones para asignarles líder."}
                      {activePreviewTab === "update" &&
                        "Se actualizarán sus datos desde el Excel conservando intactas todas las evaluaciones realizadas."}
                      {activePreviewTab === "missing" &&
                        "Por seguridad NO se inactivan automáticamente. Marca solo los que confirmes que ya salieron o no renovaron."}
                    </p>
                  </div>

                  <div className="flex items-center gap-2">
                    {activePreviewTab === "missing" && previewData.missingActiveInDb.length > 0 && (
                      <button
                        type="button"
                        onClick={toggleAllMissing}
                        className="px-3 py-1.5 rounded-xl border bg-card hover:bg-muted text-xs font-semibold text-foreground cursor-pointer whitespace-nowrap"
                      >
                        {selectedMissingIds.size === previewData.missingActiveInDb.length
                          ? "Desmarcar todos"
                          : "Seleccionar todos"}
                      </button>
                    )}
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-muted-foreground absolute left-3 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={previewSearch}
                        onChange={(e) => setPreviewSearch(e.target.value)}
                        placeholder="Buscar nombre o CC..."
                        className="pl-8 pr-3 py-1.5 rounded-xl border bg-background text-xs text-foreground focus:outline-none focus:ring-2 focus:ring-[#0084D5]/40 w-52"
                      />
                    </div>
                  </div>
                </div>

                {activePreviewItems.length === 0 ? (
                  <div className="p-10 text-center text-xs text-muted-foreground">
                    No hay registros en esta categoría{previewSearch ? " con ese filtro" : ""}.
                  </div>
                ) : (
                  <div className="overflow-x-auto max-h-[380px]">
                    <table className="w-full text-xs">
                      <thead className="bg-muted/30 border-b sticky top-0 z-10">
                        <tr>
                          {activePreviewTab === "missing" && (
                            <th className="px-3 py-2.5 text-left font-bold text-muted-foreground w-10">
                              Inact.
                            </th>
                          )}
                          <th className="px-3 py-2.5 text-left font-bold text-muted-foreground">Cédula</th>
                          <th className="px-3 py-2.5 text-left font-bold text-muted-foreground">Colaborador</th>
                          <th className="px-3 py-2.5 text-left font-bold text-muted-foreground">Cargo / Área</th>
                          <th className="px-3 py-2.5 text-left font-bold text-muted-foreground">Fecha Ingreso</th>
                          <th className="px-3 py-2.5 text-left font-bold text-muted-foreground">Detalle</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-border">
                        {activePreviewItems.slice(0, 200).map((item) => {
                          const isChecked = item.dbId ? selectedMissingIds.has(item.dbId) : false;
                          return (
                            <tr
                              key={`${activePreviewTab}-${item.document_number}`}
                              className={cn(
                                "hover:bg-muted/20 transition-colors",
                                activePreviewTab === "missing" && isChecked && "bg-danger-500/5"
                              )}
                            >
                              {activePreviewTab === "missing" && (
                                <td className="px-3 py-2.5">
                                  <input
                                    type="checkbox"
                                    checked={isChecked}
                                    onChange={() => item.dbId && toggleMissingId(item.dbId)}
                                    className="rounded border-border accent-danger-600 w-4 h-4 cursor-pointer"
                                  />
                                </td>
                              )}
                              <td className="px-3 py-2.5 font-mono text-muted-foreground whitespace-nowrap">
                                {item.document_number}
                              </td>
                              <td className="px-3 py-2.5 font-semibold text-foreground">
                                {item.full_name}
                              </td>
                              <td className="px-3 py-2.5 text-muted-foreground">
                                <div className="font-medium text-foreground">{item.cargo}</div>
                                <div className="text-[11px]">{item.area}</div>
                              </td>
                              <td className="px-3 py-2.5 whitespace-nowrap text-foreground">
                                {item.hire_date ? formatDate(item.hire_date) : "Sin fecha"}
                              </td>
                              <td className="px-3 py-2.5">
                                {activePreviewTab === "under6" && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-[#0084D5]/10 text-[#0084D5]">
                                    <Clock className="w-3 h-3" />
                                    {item.eligibleDate
                                      ? `Cumple 6m el ${formatDate(item.eligibleDate)} (faltan ${item.daysUntilSixMonths}d)`
                                      : "Sin fecha válida"}
                                  </span>
                                )}
                                {activePreviewTab === "gt6" && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-success-500/10 text-success-600">
                                    <CheckCircle2 className="w-3 h-3" />
                                    {item.months} meses · Alerta asignar líder
                                  </span>
                                )}
                                {activePreviewTab === "update" && (
                                  <div className="flex flex-wrap gap-1">
                                    {(item.changes || []).map((ch, idx) => (
                                      <span
                                        key={idx}
                                        className="px-2 py-0.5 rounded-md bg-muted text-foreground text-[11px] font-medium"
                                      >
                                        {ch}
                                      </span>
                                    ))}
                                  </div>
                                )}
                                {activePreviewTab === "missing" && (
                                  <div className="flex flex-wrap gap-1">
                                    {item.hasEvaluation && (
                                      <span className="px-2 py-0.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 text-[10px] font-bold">
                                        Tiene EVD (se conserva)
                                      </span>
                                    )}
                                    {item.hasPendingAssignment && (
                                      <span className="px-2 py-0.5 rounded-full bg-amber-100 dark:bg-amber-950/40 text-amber-800 dark:text-amber-300 text-[10px] font-bold">
                                        Asignación pendiente (se limpiará si inactivas)
                                      </span>
                                    )}
                                    {!item.hasEvaluation && !item.hasPendingAssignment && (
                                      <span className="text-muted-foreground">Sin evaluaciones pendientes</span>
                                    )}
                                  </div>
                                )}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                    {activePreviewItems.length > 200 && (
                      <div className="p-3 text-center text-[11px] text-muted-foreground border-t bg-muted/10">
                        Mostrando primeros 200 de {activePreviewItems.length} registros. Todos se procesarán al confirmar.
                      </div>
                    )}
                  </div>
                )}
              </div>

              {/* Botones inferiores */}
              <div className="flex flex-col sm:flex-row items-center justify-between gap-3 pt-1">
                <button
                  type="button"
                  onClick={resetSync}
                  className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors cursor-pointer w-full sm:w-auto justify-center"
                >
                  <ChevronLeft className="w-4 h-4" />
                  Cargar otro Excel
                </button>

                <button
                  type="button"
                  disabled={totalActionsSelected === 0}
                  onClick={handleExecuteSync}
                  className="inline-flex items-center gap-2 px-6 py-2.5 rounded-xl bg-[#012169] hover:bg-[#011646] text-white text-xs font-bold transition-colors shadow-md disabled:opacity-50 cursor-pointer w-full sm:w-auto justify-center"
                >
                  <RefreshCw className="w-4 h-4" />
                  Confirmar y Aplicar ({totalActionsSelected}{" "}
                  {totalActionsSelected === 1 ? "cambio" : "cambios"})
                </button>
              </div>
            </motion.div>
          )}

          {syncStep === "executing" && (
            <motion.div
              key="sync-executing"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="py-10"
            >
              <LoadingProgress
                progress={executeProgress}
                title="Aplicando sincronización de nómina..."
                description="Creando nuevos registros, actualizando fechas de ingreso y generando notificaciones para Admin y Gestión Humana"
              />
            </motion.div>
          )}

          {syncStep === "done" && syncResult && (
            <motion.div
              key="sync-done"
              initial={{ opacity: 0, scale: 0.97 }}
              animate={{ opacity: 1, scale: 1 }}
              className="rounded-2xl border bg-card p-8 text-center space-y-6 shadow-xs"
            >
              <div className="w-16 h-16 rounded-full bg-success-500/15 text-success-600 flex items-center justify-center mx-auto">
                <CheckCircle2 className="w-9 h-9" />
              </div>

              <div className="space-y-1">
                <h2 className="text-2xl font-bold text-foreground">
                  ¡Sincronización Mensual Completada!
                </h2>
                <p className="text-sm text-muted-foreground max-w-xl mx-auto">
                  Los datos de nómina fueron sincronizados conservando intactas todas las evaluaciones y colaboradores sin cambios.
                </p>
              </div>

              <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 max-w-3xl mx-auto">
                <div className="p-4 rounded-xl border bg-muted/20">
                  <p className="text-2xl font-extrabold text-[#0084D5]">
                    +{syncResult.createdUnder6m}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Nuevos ≤ 6m en Notificaciones
                  </p>
                </div>
                <div className="p-4 rounded-xl border bg-muted/20">
                  <p className="text-2xl font-extrabold text-[#012169] dark:text-[#38bdf8]">
                    +{syncResult.createdEligibleGt6}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Nuevos &gt; 6m p/ asignar líder
                  </p>
                </div>
                <div className="p-4 rounded-xl border bg-muted/20">
                  <p className="text-2xl font-extrabold text-success-600">
                    {syncResult.updatedExisting}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Existentes actualizados
                  </p>
                </div>
                <div className="p-4 rounded-xl border bg-muted/20">
                  <p className="text-2xl font-extrabold text-slate-600 dark:text-slate-300">
                    {syncResult.inactivatedMissing}
                  </p>
                  <p className="text-xs text-muted-foreground mt-1">
                    Inactivados ({syncResult.cleanedPendingAssignments} asig. limpiadas)
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-center gap-3 pt-2">
                <Link
                  href="/notificaciones"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#012169] hover:bg-[#011646] text-white text-xs font-bold transition-colors shadow-sm"
                >
                  <Bell className="w-4 h-4" />
                  Ir al Centro de Notificaciones
                </Link>
                {syncResult.createdEligibleGt6 > 0 && (
                  <Link
                    href="/administracion/asignaciones"
                    className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-[#0084D5] hover:bg-[#006db3] text-white text-xs font-bold transition-colors shadow-sm"
                  >
                    Asignar Líderes
                    <ArrowRight className="w-4 h-4" />
                  </Link>
                )}
                <Link
                  href="/colaboradores"
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors"
                >
                  Ver Colaboradores
                </Link>
                <button
                  type="button"
                  onClick={resetSync}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl border bg-card hover:bg-muted text-xs font-semibold text-foreground transition-colors cursor-pointer"
                >
                  Nueva Sincronización
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      )}

      {/* =================================================================== */}
      {/* MODO 2: IMPORTACIÓN SIMPLE (PLANTILLA EVD ORIGINAL)                 */}
      {/* =================================================================== */}
      {mode === "simple" && (
        <AnimatePresence mode="wait">
          {step === "upload" && (
            <motion.div
              key="upload"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              className="space-y-4"
            >
              <div className="flex items-start gap-3 p-4 rounded-xl border border-brand-200 bg-brand-50 dark:bg-brand-950/20">
                <Info className="w-5 h-5 text-brand-500 mt-0.5 flex-shrink-0" />
                <div className="text-sm space-y-1">
                  <p className="font-semibold text-brand-700 dark:text-brand-400">Instrucciones</p>
                  <ul className="text-brand-600/80 dark:text-brand-400/80 space-y-0.5 text-xs list-disc list-inside">
                    <li>Descarga la plantilla oficial y llénala con los datos de los colaboradores</li>
                    <li>No modifiques los nombres de las columnas</li>
                    <li>La fecha de ingreso debe estar en formato YYYY-MM-DD (regla de 6 meses activa automáticamente)</li>
                    <li>Si necesitas comparar cambios mensuales contra nómina, usa la pestaña «Sincronizar Nómina / Contratos (Excel)»</li>
                  </ul>
                </div>
              </div>

              <button
                type="button"
                onClick={downloadTemplate}
                className="flex items-center gap-3 w-full p-4 rounded-xl border border-dashed hover:border-primary hover:bg-accent transition-colors group cursor-pointer"
              >
                <div className="w-10 h-10 rounded-xl bg-success-50 dark:bg-success-950/30 flex items-center justify-center group-hover:bg-success-100 transition-colors">
                  <Download className="w-5 h-5 text-success-600" />
                </div>
                <div className="text-left">
                  <p className="font-semibold text-sm">Descargar Plantilla Excel</p>
                  <p className="text-xs text-muted-foreground">
                    plantilla_colaboradores_evd.xlsx — Con instrucciones incluidas
                  </p>
                </div>
                <FileSpreadsheet className="w-5 h-5 text-success-500 ml-auto" />
              </button>

              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={cn(
                  "relative flex flex-col items-center justify-center gap-4 p-12 rounded-xl border-2 border-dashed transition-all cursor-pointer",
                  isDragging
                    ? "border-primary bg-primary/5 scale-[1.01]"
                    : "border-border hover:border-primary/50 hover:bg-accent/30"
                )}
                onClick={() => document.getElementById("file-input")?.click()}
              >
                <input
                  id="file-input"
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={handleFileInput}
                  className="hidden"
                />

                <div
                  className={cn(
                    "w-16 h-16 rounded-2xl flex items-center justify-center transition-colors",
                    isDragging ? "bg-primary/10" : "bg-muted"
                  )}
                >
                  <Upload
                    className={cn("w-8 h-8", isDragging ? "text-primary" : "text-muted-foreground")}
                  />
                </div>

                <div className="text-center">
                  <p className="font-semibold text-lg">
                    {isDragging ? "Suelta el archivo aquí" : "Arrastra tu plantilla aquí"}
                  </p>
                  <p className="text-muted-foreground text-sm mt-1">
                    o{" "}
                    <span className="text-primary font-medium cursor-pointer hover:underline">
                      haz clic para seleccionar
                    </span>
                  </p>
                  <p className="text-xs text-muted-foreground mt-2">
                    Formatos aceptados: .xlsx, .csv · Máximo 10 MB
                  </p>
                </div>
              </div>
            </motion.div>
          )}

          {step === "preview" && (
            <motion.div
              key="preview"
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              className="space-y-4"
            >
              <div className="grid grid-cols-3 gap-4">
                <div className="p-4 rounded-xl border bg-card text-center">
                  <p className="text-3xl font-bold">{rows.length}</p>
                  <p className="text-sm text-muted-foreground">Total registros</p>
                </div>
                <div className="p-4 rounded-xl border bg-success-50 dark:bg-success-950/20 text-center border-success-200">
                  <p className="text-3xl font-bold text-success-600">{validCount}</p>
                  <p className="text-sm text-success-600/80">Válidos</p>
                </div>
                <div
                  className={cn(
                    "p-4 rounded-xl border text-center",
                    errorCount > 0
                      ? "bg-danger-50 dark:bg-danger-950/20 border-danger-200"
                      : "bg-card"
                  )}
                >
                  <p
                    className={cn(
                      "text-3xl font-bold",
                      errorCount > 0 ? "text-danger-600" : "text-muted-foreground"
                    )}
                  >
                    {errorCount}
                  </p>
                  <p
                    className={cn(
                      "text-sm",
                      errorCount > 0 ? "text-danger-600/80" : "text-muted-foreground"
                    )}
                  >
                    Con errores
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-3 p-3 rounded-xl border bg-card">
                <FileSpreadsheet className="w-5 h-5 text-success-500" />
                <span className="text-sm font-medium">{file?.name}</span>
                <button
                  type="button"
                  onClick={() => {
                    setFile(null);
                    setRows([]);
                    setStep("upload");
                  }}
                  className="ml-auto p-1 rounded-lg hover:bg-accent transition-colors cursor-pointer"
                >
                  <X className="w-4 h-4 text-muted-foreground" />
                </button>
              </div>

              <div className="rounded-xl border overflow-hidden">
                <div className="bg-muted/30 px-4 py-2 border-b flex items-center justify-between">
                  <p className="text-sm font-semibold">Vista previa (primeros 20)</p>
                  <p className="text-xs text-muted-foreground">{file?.name}</p>
                </div>
                <div className="overflow-x-auto max-h-64">
                  <table className="w-full text-xs">
                    <thead className="bg-muted/20 border-b">
                      <tr>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">#</th>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">Estado</th>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">Documento</th>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">Nombre</th>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">Área</th>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">Tipo Nómina</th>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">Cargo</th>
                        <th className="px-3 py-2 text-left font-medium text-muted-foreground">Errores</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-border">
                      {rows.slice(0, 20).map((row, i) => (
                        <tr
                          key={i}
                          className={cn(row.isValid ? "" : "bg-danger-50/30 dark:bg-danger-950/10")}
                        >
                          <td className="px-3 py-2 text-muted-foreground">{i + 1}</td>
                          <td className="px-3 py-2">
                            {row.isValid ? (
                              <CheckCircle2 className="w-4 h-4 text-success-500" />
                            ) : (
                              <AlertCircle className="w-4 h-4 text-danger-500" />
                            )}
                          </td>
                          <td className="px-3 py-2">
                            {row.tipo_documento} {row.numero_documento}
                          </td>
                          <td className="px-3 py-2 font-medium">
                            {row.nombres} {row.apellidos}
                          </td>
                          <td className="px-3 py-2">{row.area}</td>
                          <td className="px-3 py-2">{row.payroll_type || "—"}</td>
                          <td className="px-3 py-2">{row.cargo}</td>
                          <td className="px-3 py-2 text-danger-500">{row.errors?.join("; ")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>

              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => {
                    setFile(null);
                    setRows([]);
                    setStep("upload");
                  }}
                  className="flex items-center gap-2 px-4 py-2 rounded-xl border text-sm hover:bg-accent transition-colors cursor-pointer"
                >
                  <ChevronLeft className="w-4 h-4" />
                  Cargar otro archivo
                </button>
                <button
                  type="button"
                  onClick={handleImport}
                  disabled={validCount === 0}
                  className="flex items-center gap-2 px-6 py-2 rounded-xl gradient-brand text-white text-sm font-semibold hover:opacity-90 transition-opacity shadow-md disabled:opacity-50 cursor-pointer"
                >
                  <Users className="w-4 h-4" />
                  Importar {validCount} colaboradores
                </button>
              </div>
            </motion.div>
          )}

          {step === "importing" && (
            <motion.div
              key="importing"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              className="flex flex-col items-center justify-center py-16 gap-6"
            >
              <div className="w-20 h-20 rounded-2xl gradient-brand flex items-center justify-center animate-pulse-slow">
                <Users className="w-10 h-10 text-white" />
              </div>
              <div className="text-center">
                <p className="text-xl font-bold">Importando colaboradores...</p>
                <p className="text-muted-foreground mt-1">
                  {importedCount} de {validCount} procesados
                </p>
              </div>
              <div className="w-full max-w-sm">
                <div className="h-2 bg-muted rounded-full overflow-hidden">
                  <motion.div
                    className="h-full gradient-brand rounded-full"
                    animate={{ width: `${importProgress}%` }}
                    transition={{ duration: 0.3 }}
                  />
                </div>
                <p className="text-center text-sm font-semibold mt-2">{importProgress}%</p>
              </div>
            </motion.div>
          )}

          {step === "done" && (
            <motion.div
              key="done"
              initial={{ opacity: 0, scale: 0.95 }}
              animate={{ opacity: 1, scale: 1 }}
              className="flex flex-col items-center justify-center py-16 gap-6 text-center"
            >
              <motion.div
                initial={{ scale: 0 }}
                animate={{ scale: 1 }}
                transition={{ type: "spring", stiffness: 300, delay: 0.2 }}
                className="w-20 h-20 rounded-full bg-success-100 dark:bg-success-950/30 flex items-center justify-center"
              >
                <CheckCircle2 className="w-10 h-10 text-success-500" />
              </motion.div>
              <div>
                <h2 className="text-2xl font-bold">¡Importación completada!</h2>
                <p className="text-muted-foreground mt-2">
                  <strong>{validCount}</strong> colaboradores fueron importados exitosamente.
                  {errorCount > 0 && ` ${errorCount} registros fueron omitidos por errores.`}
                </p>
              </div>
              <div className="flex items-center gap-3">
                <Link href="/colaboradores">
                  <button
                    type="button"
                    className="px-6 py-2 rounded-xl gradient-brand text-white text-sm font-semibold hover:opacity-90 transition-opacity shadow-md cursor-pointer"
                  >
                    Ver Colaboradores
                  </button>
                </Link>
                <button
                  type="button"
                  onClick={() => {
                    setFile(null);
                    setRows([]);
                    setStep("upload");
                    setImportProgress(0);
                    setImportedCount(0);
                  }}
                  className="px-6 py-2 rounded-xl border text-sm font-medium hover:bg-accent transition-colors cursor-pointer"
                >
                  Nueva Importación
                </button>
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      )}
    </div>
  );
}
