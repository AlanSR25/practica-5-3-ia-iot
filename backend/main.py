"""
main.py - Servicio Auxiliar FastAPI de Interpretación de Voz con IA (Práctica 5.3).
Puerto local recomendado: 127.0.0.1:8001 (publicado por proxy inverso HTTPS en EC2).
SEPARADO de las 21 APIs existentes: únicamente propone JSON validado, NUNCA ejecuta hardware.
"""

import asyncio
import os
import time
from collections import defaultdict
from pathlib import Path
from typing import Optional

from dotenv import load_dotenv
from fastapi import Depends, FastAPI, File, Form, Header, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware

from providers import PROVIDERS, ProviderConfigError, ProviderQuotaError, get_provider
from schemas import VoiceProposalResponse, validar_propuesta_ia

load_dotenv(Path(__file__).resolve().parent / ".env")

ALLOWED_ORIGINS = [
    o.strip()
    for o in os.environ.get(
        "ALLOWED_ORIGINS",
        "https://alansr25.github.io,http://localhost:5500,http://127.0.0.1:5500,http://localhost:5502",
    ).split(",")
    if o.strip()
]
MAX_AUDIO_BYTES = int(os.environ.get("MAX_AUDIO_BYTES", str(2 * 1024 * 1024)))
MAX_AUDIO_SECONDS = float(os.environ.get("MAX_AUDIO_SECONDS", "8"))
PROVIDER_TIMEOUT_SECONDS = float(os.environ.get("PROVIDER_TIMEOUT_SECONDS", "15"))
RATE_LIMIT_PER_MINUTE = int(os.environ.get("RATE_LIMIT_PER_MINUTE", "15"))

ALLOWED_MIME_TYPES = {
    "audio/webm",
    "audio/ogg",
    "audio/mp4",
    "audio/m4a",
    "audio/wav",
    "audio/x-wav",
    "audio/mpeg",
    "audio/mp3",
}

app = FastAPI(
    title="Servicio Auxiliar IA para IoT (Práctica 5.3)",
    description="Interpreta voz en español con Gemini o Groq y devuelve una propuesta JSON validada con Pydantic. No ejecuta comandos en el vehículo.",
    version="5.3.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=True,
    allow_methods=["GET", "POST", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type", "Accept"],
)

# Control de tasa en memoria por actor/IP (sin almacenar audio ni transcripciones)
_rate_buckets: dict[str, list[float]] = defaultdict(list)


def verificar_autenticacion(authorization: Optional[str] = Header(default=None)) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="Autenticación Bearer JWT requerida.")
    token = authorization.split(" ", 1)[1].strip()
    if len(token) < 16:
        raise HTTPException(status_code=401, detail="Token Bearer inválido.")
    return token


def verificar_rate_limit(request: Request, token: str = Depends(verificar_autenticacion)) -> str:
    actor_key = f"{request.client.host if request.client else 'unknown'}:{token[-12:]}"
    now = time.time()
    recent = [t for t in _rate_buckets[actor_key] if now - t < 60.0]
    if len(recent) >= RATE_LIMIT_PER_MINUTE:
        raise HTTPException(
            status_code=429,
            detail=f"Límite de peticiones excedido ({RATE_LIMIT_PER_MINUTE}/min). Espera unos segundos.",
        )
    recent.append(now)
    _rate_buckets[actor_key] = recent
    return token


@app.get("/health")
def health():
    """Diagnóstico del servicio auxiliar IA (sin exponer claves)."""
    return {
        "servicio": "ok",
        "version": "5.3.0",
        "proveedores_configurados": {name: prov.is_configured() for name, prov in PROVIDERS.items()},
        "max_audio_bytes": MAX_AUDIO_BYTES,
        "max_audio_seconds": MAX_AUDIO_SECONDS,
    }


@app.post("/voice/interpret", response_model=VoiceProposalResponse)
async def voice_interpret(
    proveedor: str = Form(default="gemini"),
    duracion_grabacion_ms: Optional[int] = Form(default=None),
    texto_prueba: Optional[str] = Form(default=None),
    audio: Optional[UploadFile] = File(default=None),
    _token: str = Depends(verificar_rate_limit),
):
    """
    Recibe audio (<= 2 MB, <= 8 s) o texto de prueba, consulta al proveedor IA elegido
    y devuelve una propuesta JSON estrictamente validada. Nunca ejecuta hardware ni guarda audio.
    """
    provider = get_provider(proveedor)
    if not provider:
        raise HTTPException(status_code=400, detail="Proveedor IA inválido. Usa 'gemini' o 'groq'.")

    if not provider.is_configured():
        raise HTTPException(
            status_code=503,
            detail=f"El proveedor '{provider.name}' no tiene API Key configurada en .env del servidor.",
        )

    if duracion_grabacion_ms is not None and duracion_grabacion_ms > int(MAX_AUDIO_SECONDS * 1000) + 500:
        raise HTTPException(status_code=400, detail=f"Duración máxima excedida ({int(MAX_AUDIO_SECONDS)} s).")

    t0 = time.perf_counter()

    try:
        if audio is not None:
            raw_mime = (audio.content_type or "").split(";")[0].strip().lower()
            if raw_mime not in ALLOWED_MIME_TYPES:
                raise HTTPException(
                    status_code=415,
                    detail=f"Formato MIME no permitido: '{raw_mime}'. Permitidos: {sorted(ALLOWED_MIME_TYPES)}",
                )
            audio_bytes = await audio.read(MAX_AUDIO_BYTES + 1)
            if len(audio_bytes) == 0:
                raise HTTPException(status_code=400, detail="Archivo de audio vacío.")
            if len(audio_bytes) > MAX_AUDIO_BYTES:
                raise HTTPException(status_code=413, detail=f"El audio excede el límite de {MAX_AUDIO_BYTES // (1024 * 1024)} MB.")

            safe_filename = "voz.webm" if "webm" in raw_mime else "voz.wav" if "wav" in raw_mime else "voz.m4a"
            raw_proposal = await asyncio.wait_for(
                asyncio.to_thread(provider.interpret_audio, audio_bytes, raw_mime, safe_filename),
                timeout=PROVIDER_TIMEOUT_SECONDS,
            )
        elif texto_prueba and texto_prueba.strip():
            raw_proposal = await asyncio.wait_for(
                asyncio.to_thread(provider.interpret_text, texto_prueba.strip()[:250]),
                timeout=PROVIDER_TIMEOUT_SECONDS,
            )
        else:
            raise HTTPException(status_code=400, detail="Debes enviar un archivo 'audio' o 'texto_prueba'.")

    except asyncio.TimeoutError:
        raise HTTPException(status_code=504, detail=f"Timeout consultando proveedor IA '{provider.name}'.")
    except ProviderQuotaError as exc:
        raise HTTPException(status_code=429, detail=str(exc))
    except ProviderConfigError as exc:
        raise HTTPException(status_code=503, detail=str(exc))
    except ValueError as exc:
        lat_ms = int((time.perf_counter() - t0) * 1000)
        return VoiceProposalResponse(
            valido=False,
            transcripcion="",
            motivo=str(exc),
            proveedor=provider.name,
            latencia_ms=lat_ms,
        )

    lat_ms = int((time.perf_counter() - t0) * 1000)
    return validar_propuesta_ia(raw_proposal, proveedor=provider.name, latencia_ms=lat_ms)
