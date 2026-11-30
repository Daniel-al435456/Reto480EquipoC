"""Certificados de curso completado (H10, issue #77).

Cómo se garantiza que un certificado es original, único y no modificable (migración 005):

- **Original:** solo se emite aquí, tras comprobar en la base de datos que el alumno ha aprobado
  el test final del curso (H11), que es cuando queda completado (`matriculas.completado_en`).
- **Único:** el código son 80 bits aleatorios (`secrets`) en base32 de Crockford, imposible de
  adivinar, y la tabla no admite dos iguales. Hay uno por alumno y curso: pedirlo otra vez
  devuelve el mismo.
- **No modificable:** guarda una copia del nombre, el curso y la fecha al emitirse, la base de
  datos impide cambiar la fila, y la firma (HMAC-SHA256 con `CERTIFICADOS_CLAVE`) delata una fila
  escrita o alterada sin la clave: al verificarla, no coincide.

El nombre completo sale de `identidades` y nunca llega a la IA.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import re
import secrets
from datetime import UTC, datetime
from typing import Any

from app.config import obtener_configuracion
from app.errores import ErrorDeNegocio
from app.esquemas import Certificado, VerificacionCertificado
from app.persistencia import Conexion, conexion

#: Base32 de Crockford: sin I, L, O ni U, para que no se confundan al escribir el código.
ALFABETO = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
PREFIJO = "R480"
FORMATO = re.compile(r"^R480(-[0-9A-HJKMNP-TV-Z]{4}){4}$")

_COLUMNAS = (
    "codigo, identidad_id, curso_id, nombre_completo, curso_titulo, firma, creado_en, completado_en"
)

#: Letras que se confunden al escribir el código a mano, como manda base32 de Crockford.
_CONFUSIONES = str.maketrans("OIL", "011")


def _clave() -> bytes:
    clave = obtener_configuracion().clave_certificados
    if not clave:
        raise ErrorDeNegocio(
            "certificados_no_disponibles", "Los certificados no están disponibles ahora mismo.", 503
        )
    return clave.encode()


def nuevo_codigo() -> str:
    """`R480-XXXX-XXXX-XXXX-XXXX`: 16 caracteres de 5 bits, 80 bits aleatorios."""
    numero = secrets.randbits(80)
    caracteres = "".join(ALFABETO[(numero >> (5 * i)) & 31] for i in range(16))
    return "-".join([PREFIJO] + [caracteres[i : i + 4] for i in range(0, 16, 4)])


def normalizar_codigo(codigo: str) -> str:
    """El código como se guarda, para aceptarlo escrito a mano.

    Sin espacios ni guiones y en mayúsculas; O vale por 0 e I o L por 1 (base32 de Crockford). El
    prefijo R480 no se toca. Lo que no tenga 20 caracteres se devuelve tal cual y no será válido.
    """
    limpio = re.sub(r"[\s-]+", "", codigo).upper()
    if len(limpio) != 20 or not limpio.startswith(PREFIJO):
        return limpio
    resto = limpio[len(PREFIJO) :].translate(_CONFUSIONES)
    return "-".join([PREFIJO] + [resto[i : i + 4] for i in range(0, 16, 4)])


def _firmar(
    clave: bytes,
    codigo: str,
    identidad_id: int,
    curso_id: str,
    nombre: str,
    titulo: str,
    fecha: datetime,
    completado: datetime,
) -> str:
    """Firma todo el certificado, también de quién es: una fila movida a otra identidad no vale."""
    contenido = json.dumps(
        [
            codigo,
            identidad_id,
            curso_id,
            nombre,
            titulo,
            fecha.astimezone(UTC).isoformat(),
            completado.astimezone(UTC).isoformat(),
        ],
        ensure_ascii=False,
    )
    return hmac.new(clave, contenido.encode(), hashlib.sha256).hexdigest()


def _firma_correcta(clave: bytes, fila: dict[str, Any]) -> bool:
    esperada = _firmar(
        clave,
        fila["codigo"],
        fila["identidad_id"],
        fila["curso_id"],
        fila["nombre_completo"],
        fila["curso_titulo"],
        fila["creado_en"],
        fila["completado_en"],
    )
    return hmac.compare_digest(esperada, fila["firma"])


def _no_valido() -> ErrorDeNegocio:
    return ErrorDeNegocio(
        "certificado_no_valido",
        "Este certificado no es válido: sus datos no coinciden con los que se emitieron.",
        409,
    )


def _certificado(fila: dict[str, Any]) -> Certificado:
    return Certificado(
        codigo=fila["codigo"],
        curso_id=fila["curso_id"],
        nombre_completo=fila["nombre_completo"],
        curso_titulo=fila["curso_titulo"],
        emitido_en=fila["creado_en"].astimezone(UTC),
        completado_en=fila["completado_en"].astimezone(UTC),
    )


def _existente(bd: Conexion, identidad_id: int, curso_id: str) -> dict[str, Any] | None:
    return bd.execute(
        f"SELECT {_COLUMNAS} FROM certificados WHERE identidad_id = %s AND curso_id = %s",
        (identidad_id, curso_id),
    ).fetchone()


def obtener_o_emitir(alumno_id: int, curso_id: str) -> tuple[Certificado, bool]:
    """El certificado del alumno en ese curso, emitiéndolo si hace falta.

    Devuelve también si se acaba de emitir. Sin el test final aprobado, error 409.
    """
    clave = _clave()
    with conexion() as bd:
        curso = bd.execute("SELECT titulo FROM cursos WHERE id = %s", (curso_id,)).fetchone()
        if curso is None:
            raise ErrorDeNegocio("curso_no_encontrado", f"No existe el curso «{curso_id}».", 404)
        identidad = bd.execute(
            "SELECT id, nombre, apellidos FROM identidades WHERE alumno_id = %s", (alumno_id,)
        ).fetchone()
        if identidad is None:
            raise ErrorDeNegocio("cuenta_no_encontrada", "No encontramos tu cuenta.", 404)

        existente = _existente(bd, identidad["id"], curso_id)
        if existente:
            if not _firma_correcta(clave, existente):
                raise _no_valido()
            return _certificado(existente), False
        # El curso se completa al aprobar el test final (H11): esa es la fecha de finalización.
        matricula = bd.execute(
            "SELECT completado_en FROM matriculas WHERE alumno_id = %s AND curso_id = %s",
            (alumno_id, curso_id),
        ).fetchone()
        completado = matricula["completado_en"] if matricula else None
        if completado is None:
            raise ErrorDeNegocio(
                "examen_no_aprobado",
                "Aprueba el test final del curso para conseguir tu certificado.",
                409,
            )

        codigo = nuevo_codigo()
        nombre = f"{identidad['nombre']} {identidad['apellidos']}".strip()
        fecha = datetime.now(UTC).replace(microsecond=0)
        completado = min(completado, fecha)
        firma = _firmar(
            clave, codigo, identidad["id"], curso_id, nombre, curso["titulo"], fecha, completado
        )
        # Si llegan dos peticiones a la vez, la segunda no inserta y devuelve el de la primera.
        fila = bd.execute(
            "INSERT INTO certificados (codigo, identidad_id, curso_id, nombre_completo, "
            "curso_titulo, firma, creado_en, completado_en) "
            "VALUES (%s, %s, %s, %s, %s, %s, %s, %s) "
            f"ON CONFLICT (identidad_id, curso_id) DO NOTHING RETURNING {_COLUMNAS}",
            (codigo, identidad["id"], curso_id, nombre, curso["titulo"], firma, fecha, completado),
        ).fetchone()
        if fila is None:
            fila = _existente(bd, identidad["id"], curso_id)
            if fila is None:  # la otra petición no llegó a guardarlo
                raise ErrorDeNegocio("interno", "No se ha podido emitir el certificado.", 500)
            return _certificado(fila), False
        return _certificado(fila), True


def verificar(codigo: str) -> VerificacionCertificado:
    """Los datos del certificado, si existe y su firma es correcta (página pública)."""
    clave = _clave()
    codigo = normalizar_codigo(codigo)
    no_encontrado = ErrorDeNegocio(
        "certificado_no_encontrado", "No hay ningún certificado con ese código.", 404
    )
    if not FORMATO.match(codigo):
        raise no_encontrado
    with conexion() as bd:
        fila = bd.execute(
            f"SELECT {_COLUMNAS} FROM certificados WHERE codigo = %s", (codigo,)
        ).fetchone()
    if fila is None:
        raise no_encontrado
    if not _firma_correcta(clave, fila):
        raise _no_valido()
    return VerificacionCertificado(**_certificado(fila).model_dump(exclude={"curso_id"}))
