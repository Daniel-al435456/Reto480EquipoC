"""Rutas del certificado de curso completado (H10, issue #77).

Validan la petición y delegan en `servicios/certificados.py`. Pedir el certificado necesita una
sesión; verificarlo es público, para que cualquiera con el código pueda comprobarlo.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Path, Response, status

from app.esquemas import Certificado, VerificacionCertificado
from app.routers.dependencias import AlumnoConSesion
from app.servicios import certificados

router = APIRouter(prefix="/api", tags=["certificados"])


@router.post(
    "/cursos/{curso_id}/certificado",
    response_model=Certificado,
    status_code=status.HTTP_201_CREATED,
    summary="Emite el certificado del curso completado (si ya existe, devuelve el mismo)",
)
def pedir_certificado(curso_id: str, alumno_id: AlumnoConSesion, response: Response) -> Certificado:
    certificado, nuevo = certificados.obtener_o_emitir(alumno_id, curso_id)
    if not nuevo:
        response.status_code = status.HTTP_200_OK
    return certificado


@router.get(
    "/certificados/{codigo}",
    response_model=VerificacionCertificado,
    summary="Verifica un certificado por su código (pública)",
)
def verificar_certificado(
    codigo: Annotated[str, Path(max_length=64)],
) -> VerificacionCertificado:
    return certificados.verificar(codigo)
