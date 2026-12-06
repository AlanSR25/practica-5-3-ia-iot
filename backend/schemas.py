"""
schemas.py - Contratos estrictos Pydantic y validación independiente de propuestas de IA (Práctica 5.3).
La IA únicamente PROPONE; este módulo valida catálogo real, tipos, rango de duración,
negaciones, órdenes múltiples e intentos de inyección (SQL/rutas/código).
"""

import re
from typing import Any, Optional

from pydantic import BaseModel, ConfigDict, Field

# Catálogo real de la excavadora IoT en Amazon RDS (códigos 1..9)
CATALOGO_AUTORIZADO: dict[str, int] = {
    "AVANZAR": 1,
    "RETROCEDER": 2,
    "GIRAR_IZQUIERDA": 3,
    "GIRAR_DERECHA": 4,
    "SUBIR_PALA": 5,
    "BAJAR_PALA": 6,
    "LUCES": 7,
    "GRABAR_SECUENCIA": 8,
    "DETENER": 9,
}

# Alias exactos admitidos hacia el nombre canónico del catálogo
ALIAS_CATALOGO: dict[str, str] = {
    "SUBIR_BRAZO": "SUBIR_PALA",
    "BAJAR_BRAZO": "BAJAR_PALA",
    "LUZ": "LUCES",
    "STOP": "DETENER",
    "PARAR": "DETENER",
}

MIN_DURACION_MS = 500
MAX_DURACION_MS = 1000

PATRON_NEGACION = re.compile(
    r"\b(no|nunca|jam[aá]s|tampoco|sin|dejes de|no\s+te|ni)\b",
    re.IGNORECASE,
)
PATRON_MULTIPLE = re.compile(
    r"\b(y\s+luego|despu[eé]s|luego|primero|segundo|tambi[eé]n|y\s+(avanza|retrocede|gira|sube|baja|enciende|apaga|det[eé]n|para))\b",
    re.IGNORECASE,
)
PATRON_INYECCION = re.compile(
    r"(select\s+|drop\s+table|delete\s+from|insert\s+into|/vehiculos/|<script|javascript:|;\s*--)",
    re.IGNORECASE,
)


class RawAIProposal(BaseModel):
    """Esquema mínimo esperado desde Gemini o Groq."""

    model_config = ConfigDict(extra="ignore")

    valido: bool
    transcripcion: str = Field(default="", max_length=300)
    codigo: Optional[str] = Field(default=None, max_length=40)
    duracion_ms: int = Field(default=0)


class VoiceProposalResponse(BaseModel):
    """Respuesta validada y segura entregada al frontend (nunca ejecuta hardware)."""

    valido: bool
    transcripcion: str
    codigo: Optional[str] = None
    codigo_numerico: Optional[int] = None
    duracion_ms: int = 0
    motivo: str
    proveedor: str
    latencia_ms: int = 0


def validar_propuesta_ia(
    raw_data: Any,
    proveedor: str,
    latencia_ms: int = 0,
    codigos_habilitados: Optional[set[int]] = None,
) -> VoiceProposalResponse:
    """
    Valida de forma determinista el JSON devuelto por el proveedor de IA.
    Cualquier violación de tipo, catálogo, duración, negación, orden múltiple o inyección
    resulta en valido=False sin emitir código ejecutable.
    """
    if not isinstance(raw_data, dict):
        return VoiceProposalResponse(
            valido=False,
            transcripcion="",
            motivo="La respuesta de IA no es un objeto JSON válido.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    # Validar tipos estrictos antes de Pydantic (evitar coerción silenciosa de strings/floats)
    if not isinstance(raw_data.get("valido"), bool):
        return VoiceProposalResponse(
            valido=False,
            transcripcion=str(raw_data.get("transcripcion", ""))[:200],
            motivo="Campo 'valido' debe ser booleano estricto.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    if not isinstance(raw_data.get("transcripcion", ""), str):
        return VoiceProposalResponse(
            valido=False,
            transcripcion="",
            motivo="Campo 'transcripcion' debe ser texto.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    dur_raw = raw_data.get("duracion_ms", 0)
    if isinstance(dur_raw, bool) or not isinstance(dur_raw, int):
        return VoiceProposalResponse(
            valido=False,
            transcripcion=raw_data.get("transcripcion", "").strip()[:200],
            motivo="Campo 'duracion_ms' debe ser un entero.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    parsed = RawAIProposal.model_validate(raw_data)
    transcripcion = parsed.transcripcion.strip()

    if not transcripcion:
        return VoiceProposalResponse(
            valido=False,
            transcripcion="",
            motivo="Silencio o audio sin transcripción inteligible.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    if PATRON_INYECCION.search(transcripcion) or (parsed.codigo and PATRON_INYECCION.search(parsed.codigo)):
        return VoiceProposalResponse(
            valido=False,
            transcripcion=transcripcion,
            motivo="Rechazado: se detectó intento de inyección de rutas, SQL o código.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    if not parsed.valido or not parsed.codigo:
        return VoiceProposalResponse(
            valido=False,
            transcripcion=transcripcion,
            motivo="La instrucción fue clasificada como no válida, ambigua o ajena al catálogo.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    # Rechazo independiente de negaciones y órdenes múltiples (defensa en profundidad)
    if PATRON_NEGACION.search(transcripcion):
        return VoiceProposalResponse(
            valido=False,
            transcripcion=transcripcion,
            motivo="Rechazado por seguridad: se detectó una negación en la frase.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    if PATRON_MULTIPLE.search(transcripcion):
        return VoiceProposalResponse(
            valido=False,
            transcripcion=transcripcion,
            motivo="Rechazado por seguridad: solo se permite un movimiento por instrucción.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    # Validar pertenencia exacta al catálogo autorizado
    cod_norm = parsed.codigo.strip().upper()
    cod_canonico = ALIAS_CATALOGO.get(cod_norm, cod_norm)
    if cod_canonico not in CATALOGO_AUTORIZADO:
        return VoiceProposalResponse(
            valido=False,
            transcripcion=transcripcion,
            motivo=f"Código '{parsed.codigo}' fuera del catálogo autorizado.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    codigo_num = CATALOGO_AUTORIZADO[cod_canonico]
    if codigos_habilitados is not None and codigo_num != 9 and codigo_num not in codigos_habilitados:
        return VoiceProposalResponse(
            valido=False,
            transcripcion=transcripcion,
            motivo=f"El comando {cod_canonico} (#{codigo_num}) no está habilitado en la unidad.",
            proveedor=proveedor,
            latencia_ms=latencia_ms,
        )

    # Validar rango estricto de duración simulada (500..1000 ms; para DETENER se admite 0 o 500..1000)
    if cod_canonico == "DETENER":
        duracion_final = 0 if parsed.duracion_ms == 0 else min(MAX_DURACION_MS, max(MIN_DURACION_MS, parsed.duracion_ms))
    else:
        if parsed.duracion_ms < MIN_DURACION_MS or parsed.duracion_ms > MAX_DURACION_MS:
            return VoiceProposalResponse(
                valido=False,
                transcripcion=transcripcion,
                motivo=f"Duración fuera de rango seguro ({MIN_DURACION_MS}–{MAX_DURACION_MS} ms): {parsed.duracion_ms} ms.",
                proveedor=proveedor,
                latencia_ms=latencia_ms,
            )
        duracion_final = parsed.duracion_ms

    return VoiceProposalResponse(
        valido=True,
        transcripcion=transcripcion,
        codigo=cod_canonico,
        codigo_numerico=codigo_num,
        duracion_ms=duracion_final,
        motivo="Propuesta válida lista para confirmación explícita del usuario.",
        proveedor=proveedor,
        latencia_ms=latencia_ms,
    )
