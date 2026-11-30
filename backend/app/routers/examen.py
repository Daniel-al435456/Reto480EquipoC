"""Rutas del test final del curso (H11, issue #78).

Validan la petición y delegan en `servicios/examen.py`. Las dos necesitan una sesión.
"""

from __future__ import annotations

from fastapi import APIRouter, Response, status

from app.esquemas import EntradaRespuestasExamen, ResultadoExamen, SalidaExamen
from app.routers.dependencias import AlumnoConSesion
from app.servicios import examen

router = APIRouter(prefix="/api", tags=["examen"])


@router.post(
    "/cursos/{curso_id}/examen",
    response_model=SalidaExamen,
    status_code=status.HTTP_201_CREATED,
    summary="Empieza un intento del test final (o devuelve el abierto): preguntas sin respuestas",
)
def empezar_examen(curso_id: str, alumno_id: AlumnoConSesion, response: Response) -> SalidaExamen:
    salida, nuevo = examen.empezar(alumno_id, curso_id)
    if not nuevo:
        response.status_code = status.HTTP_200_OK
    return salida


@router.post(
    "/examenes/{intento_id}/respuestas",
    response_model=ResultadoExamen,
    summary="Corrige un intento del test final (una sola vez)",
)
def corregir_examen(
    intento_id: int, entrada: EntradaRespuestasExamen, alumno_id: AlumnoConSesion
) -> ResultadoExamen:
    return examen.corregir(alumno_id, intento_id, entrada)
