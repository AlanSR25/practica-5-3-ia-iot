"""
test_schemas.py - Pruebas unitarias de validación Pydantic del servicio auxiliar (Práctica 5.3).
Ejecutar con: python backend/test_schemas.py
"""

from schemas import validar_propuesta_ia


def run_tests():
    # 1. Propuesta válida
    ok = validar_propuesta_ia(
        {"valido": True, "transcripcion": "levanta la pala", "codigo": "SUBIR_PALA", "duracion_ms": 600},
        proveedor="gemini",
        latencia_ms=320,
    )
    assert ok.valido is True and ok.codigo == "SUBIR_PALA" and ok.codigo_numerico == 5 and ok.duracion_ms == 600

    # 2. Código inventado
    bad_code = validar_propuesta_ia(
        {"valido": True, "transcripcion": "vuela", "codigo": "VOLAR", "duracion_ms": 600},
        proveedor="groq",
    )
    assert bad_code.valido is False and bad_code.codigo is None

    # 3. Negación
    neg = validar_propuesta_ia(
        {"valido": True, "transcripcion": "no avances", "codigo": "AVANZAR", "duracion_ms": 600},
        proveedor="gemini",
    )
    assert neg.valido is False

    # 4. Orden múltiple
    mult = validar_propuesta_ia(
        {"valido": True, "transcripcion": "avanza y luego gira a la derecha", "codigo": "AVANZAR", "duracion_ms": 600},
        proveedor="groq",
    )
    assert mult.valido is False

    # 5. Duración fuera de rango
    dur = validar_propuesta_ia(
        {"valido": True, "transcripcion": "avanza", "codigo": "AVANZAR", "duracion_ms": 2500},
        proveedor="gemini",
    )
    assert dur.valido is False

    # 6. Tipos erróneos
    bad_type = validar_propuesta_ia(
        {"valido": "si", "transcripcion": "avanza", "codigo": "AVANZAR", "duracion_ms": "700"},
        proveedor="gemini",
    )
    assert bad_type.valido is False

    # 7. Inyección SQL / ruta
    inj = validar_propuesta_ia(
        {"valido": True, "transcripcion": "SELECT * FROM usuarios", "codigo": "AVANZAR", "duracion_ms": 600},
        proveedor="gemini",
    )
    assert inj.valido is False

    # 8. DETENER válido con duración 0
    stop = validar_propuesta_ia(
        {"valido": True, "transcripcion": "detente", "codigo": "DETENER", "duracion_ms": 0},
        proveedor="groq",
    )
    assert stop.valido is True and stop.codigo_numerico == 9 and stop.duracion_ms == 0

    print("[PASS] 8/8 pruebas unitarias Pydantic (backend/schemas.py) aprobadas.")


if __name__ == "__main__":
    run_tests()
