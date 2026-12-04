"use client";

import React, { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import {
  CheckCircle2,
  AlertTriangle,
  PenTool,
  ShieldCheck,
  User,
  Briefcase,
  CreditCard,
  Loader2,
} from "lucide-react";
import { toast } from "sonner";
import { SignatureInput } from "@/components/ui/signature-input";
import {
  getCollaboratorSignaturePublicInfo,
  submitCollaboratorPublicSignature,
} from "@/app/actions/signature-invites";

export default function PublicCollaboratorSignaturePage() {
  const params = useParams();
  const token = typeof params?.token === "string" ? params.token : "";

  const [loading, setLoading] = useState(true);
  const [info, setInfo] = useState<{
    valid: boolean;
    fullName?: string;
    documentNumber?: string;
    position?: string;
    area?: string;
    alreadySigned?: boolean;
    signaturePreview?: string | null;
    error?: string;
  } | null>(null);

  const [signature, setSignature] = useState<string | null>(null);
  const [acceptedPolicy, setAcceptedPolicy] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const res = await getCollaboratorSignaturePublicInfo(token);
        if (active) {
          setInfo(res);
          if (res.alreadySigned) {
            setCompleted(true);
            setSignature(res.signaturePreview || null);
          }
        }
      } catch {
        if (active) {
          setInfo({ valid: false, error: "Error de conexión al validar el enlace." });
        }
      } finally {
        if (active) setLoading(false);
      }
    }
    if (token) load();
    else {
      setInfo({ valid: false, error: "Enlace de firma incompleto." });
      setLoading(false);
    }
    return () => {
      active = false;
    };
  }, [token]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!signature) {
      toast.error("Por favor dibuja tu firma o sube una imagen primero.");
      return;
    }
    if (!acceptedPolicy) {
      toast.error("Debes aceptar la política de tratamiento de datos personales.");
      return;
    }

    setSubmitting(true);
    try {
      const res = await submitCollaboratorPublicSignature(token, signature, acceptedPolicy);
      if (!res.success) {
        toast.error(res.error || "No se pudo registrar la firma.");
        return;
      }
      setCompleted(true);
      toast.success("¡Firma registrada exitosamente!");
    } catch {
      toast.error("Error inesperado al guardar la firma. Intenta nuevamente.");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-100 via-blue-50/40 to-slate-100 dark:from-slate-950 dark:via-slate-900 dark:to-slate-950 flex flex-col items-center justify-center p-4 sm:p-6">
      <div className="w-full max-w-lg space-y-5">
        {/* Header Corporativo */}
        <div className="rounded-2xl overflow-hidden shadow-lg border bg-card">
          <div className="bg-gradient-to-r from-[#012169] via-[#003594] to-[#0084D5] px-6 py-5 text-white text-center space-y-1.5">
            <div className="flex items-center justify-center gap-2.5">
              <img
                src="/logo.png"
                alt="Flota Sugamuxi"
                className="w-9 h-9 object-contain bg-white rounded-lg p-1 shadow-xs"
              />
              <div className="text-left">
                <p className="text-[10px] font-bold uppercase tracking-widest text-blue-100">
                  Flota Sugamuxi S.A.
                </p>
                <h1 className="text-base sm:text-lg font-bold leading-tight">
                  Registro de Firma Digital — EVD
                </h1>
              </div>
            </div>
          </div>

          <div className="p-5 sm:p-6">
            {loading ? (
              <div className="py-12 flex flex-col items-center justify-center gap-3 text-center">
                <Loader2 className="w-8 h-8 animate-spin text-[#0084D5]" />
                <p className="text-sm font-medium text-muted-foreground">
                  Validando enlace personal...
                </p>
              </div>
            ) : !info?.valid ? (
              <div className="py-8 text-center space-y-3">
                <div className="w-14 h-14 rounded-2xl bg-danger-100 dark:bg-danger-950/30 text-danger-600 flex items-center justify-center mx-auto">
                  <AlertTriangle className="w-7 h-7" />
                </div>
                <h2 className="text-lg font-bold text-foreground">Enlace no válido</h2>
                <p className="text-sm text-muted-foreground max-w-sm mx-auto">
                  {info?.error || "Este enlace no es válido o ya expiró."}
                </p>
                <p className="text-xs text-muted-foreground pt-2">
                  Si necesitas un nuevo enlace, solicítalo al área de Gestión Humana o a tu líder inmediato.
                </p>
              </div>
            ) : completed ? (
              <div className="py-6 text-center space-y-4">
                <div className="w-16 h-16 rounded-full bg-success-100 dark:bg-success-950/30 text-success-600 flex items-center justify-center mx-auto">
                  <CheckCircle2 className="w-9 h-9" />
                </div>
                <div className="space-y-1">
                  <h2 className="text-xl font-bold text-foreground">
                    ¡Firma registrada con éxito!
                  </h2>
                  <p className="text-sm text-muted-foreground">
                    Gracias, <strong>{info.fullName}</strong>. Tu firma digital quedó guardada automáticamente en el sistema de Evaluación de Desempeño.
                  </p>
                </div>

                {signature && (
                  <div className="mx-auto max-w-xs rounded-xl border border-dashed bg-white p-4 flex flex-col items-center gap-2">
                    <img
                      src={signature}
                      alt="Firma registrada"
                      className="max-h-24 object-contain"
                    />
                    <span className="text-[11px] font-semibold text-success-700">
                      Firma verificada · CC {info.documentNumber}
                    </span>
                  </div>
                )}

                <div className="rounded-xl bg-muted/40 border p-3.5 text-xs text-muted-foreground flex items-start gap-2.5 text-left">
                  <ShieldCheck className="w-4 h-4 text-[#0084D5] mt-0.5 flex-shrink-0" />
                  <span>
                    Tu líder ya puede proceder con tu evaluación de desempeño y esta firma quedará registrada de forma segura en tu reporte. Ya puedes cerrar esta ventana.
                  </span>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmit} className="space-y-5">
                {/* Datos del colaborador */}
                <div className="rounded-xl border bg-muted/25 p-4 space-y-2 text-xs sm:text-sm">
                  <div className="flex items-center gap-2 text-foreground font-bold">
                    <User className="w-4 h-4 text-[#0084D5] flex-shrink-0" />
                    <span>{info.fullName}</span>
                  </div>
                  <div className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-muted-foreground">
                    <span className="inline-flex items-center gap-1.5">
                      <CreditCard className="w-3.5 h-3.5" />
                      CC {info.documentNumber}
                    </span>
                    {info.position && (
                      <span className="inline-flex items-center gap-1.5">
                        <Briefcase className="w-3.5 h-3.5" />
                        {info.position}
                      </span>
                    )}
                  </div>
                </div>

                {/* Instrucciones claras */}
                <div className="space-y-1">
                  <div className="flex items-center gap-2 text-sm font-bold text-foreground">
                    <PenTool className="w-4 h-4 text-[#012169] dark:text-[#38bdf8]" />
                    <span>Registra tu firma digital</span>
                  </div>
                  <p className="text-xs text-muted-foreground leading-relaxed">
                    Puedes <strong>dibujar tu firma</strong> con el dedo (desde el celular) o con el mouse (en computador) y pulsar <em>Confirmar Firma</em>, o cambiar a la pestaña <strong>Subir Imagen</strong> para cargar una foto de tu firma.
                  </p>
                </div>

                {/* Componente de firma (Dibujar + Subir Imagen) */}
                <SignatureInput
                  value={signature}
                  onChange={(val) => setSignature(val)}
                  placeholder="Dibuja tu firma aquí con el dedo o el mouse"
                />

                {/* Habeas Data */}
                <div className="flex items-start gap-2.5 p-3 rounded-xl border bg-muted/20">
                  <input
                    type="checkbox"
                    id="public-habeas-data"
                    checked={acceptedPolicy}
                    onChange={(e) => setAcceptedPolicy(e.target.checked)}
                    className="mt-0.5 h-4 w-4 rounded border-slate-300 accent-[#012169] cursor-pointer flex-shrink-0"
                  />
                  <label
                    htmlFor="public-habeas-data"
                    className="text-xs text-muted-foreground leading-relaxed select-none cursor-pointer"
                  >
                    Confirmo que soy <strong>{info.fullName}</strong> y acepto la{" "}
                    <a
                      href="https://flotasugamuxisa.com.co/privacidad/#habeas-data"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#0084D5] hover:underline font-semibold"
                    >
                      política de tratamiento de datos personales (Habeas Data)
                    </a>{" "}
                    para registrar mi firma digital en el sistema de Evaluación de Desempeño de Flota Sugamuxi S.A.{" "}
                    <span className="text-danger-500">*</span>
                  </label>
                </div>

                {/* Botón Confirmar */}
                <button
                  type="submit"
                  disabled={!signature || !acceptedPolicy || submitting}
                  className="w-full py-3 px-4 rounded-xl bg-[#012169] hover:bg-[#011646] text-white text-sm font-bold shadow-md transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2 cursor-pointer"
                >
                  {submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" />
                      Guardando firma...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-4 h-4" />
                      Confirmar y Guardar Firma
                    </>
                  )}
                </button>
              </form>
            )}
          </div>
        </div>

        <p className="text-center text-[11px] text-muted-foreground">
          Flota Sugamuxi S.A. · Sistema de Evaluación de Desempeño (EVD)
        </p>
      </div>
    </div>
  );
}
