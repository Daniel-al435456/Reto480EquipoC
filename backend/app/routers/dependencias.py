"""Dependencias comunes de las rutas: la sesión del alumno (issue #55).

La app envía el token en la cabecera `Authorization: Bearer <token>`. Estas funciones solo lo
leen y delegan en `servicios/cuentas.py`, que es quien lo busca en la base de datos.
"""

from __future__ import annotations

from typing import Annotated

from fastapi import Depends
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.errores import ErrorDeNegocio
from app.servicios import cuentas

#: Sin `auto_error`, una cabecera que falta o no es "Bearer" llega como None y el error lo da
#: `token_de_sesion`, con el formato común y el código `sesion_no_valida`.
_portador = HTTPBearer(auto_error=False, description="Token de la sesión del alumno")

Credenciales = Annotated[HTTPAuthorizationCredentials | None, Depends(_portador)]


def token_de_sesion(credenciales: Credenciales) -> str:
    """El token de la petición, o un error 401 si no viene."""
    token = credenciales.credentials.strip() if credenciales else ""
    if not token:
        raise ErrorDeNegocio(
            "sesion_no_valida",
            "Tu sesión ha caducado o no es válida. Vuelve a iniciar sesión.",
            401,
        )
    return token


def alumno_con_sesion(token: Annotated[str, Depends(token_de_sesion)]) -> int:
    """El alumno de la sesión, o un error 401 si no es válida o ha caducado."""
    return cuentas.alumno_del_token(token)


def datos_del_alumno(credenciales: Credenciales) -> cuentas.DatosParaLaIA:
    """Nombre, apellidos y si es menor el alumno, si la petición trae una sesión válida.

    El nombre solo sirve para quitarlo de lo que se envía a la IA. Sin sesión, los datos están
    vacíos y la ruta funciona igual: el mentor y la corrección no exigen haber iniciado sesión.
    """
    return (
        cuentas.datos_del_token(credenciales.credentials.strip())
        if credenciales
        else (cuentas.DatosParaLaIA())
    )


def alumno_si_hay_sesion(credenciales: Credenciales) -> int | None:
    """El alumno de la sesión, o `None` si no hay sesión válida o no hay base de datos.

    Para las rutas que funcionan igual sin sesión, como pedir un tutor: con sesión, además, se
    guarda lo que haya que guardar.
    """
    token = credenciales.credentials.strip() if credenciales else ""
    if not token:
        return None
    try:
        # Sin base de datos, alumno_del_token también da un ErrorDeNegocio (503).
        return cuentas.alumno_del_token(token)
    except ErrorDeNegocio:
        return None


TokenSesion = Annotated[str, Depends(token_de_sesion)]
AlumnoConSesion = Annotated[int, Depends(alumno_con_sesion)]
DatosDelAlumno = Annotated[cuentas.DatosParaLaIA, Depends(datos_del_alumno)]
AlumnoSiHaySesion = Annotated[int | None, Depends(alumno_si_hay_sesion)]
