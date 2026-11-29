"""Derivaciones a un tutor de la academia (H7, issue #29).

Cada vez que un alumno con sesión pide hablar con un tutor, o el mentor lo deriva por señales de
malestar, se guarda una fila en `derivaciones` (migración 003) y el evento `derivacion_tutor` en
`eventos`, como prevé la ficha del mentor. No se guarda el texto de la consulta: es texto libre y
puede contener datos personales.

Guardarla no puede estropear la conversación: si no hay base de datos o falla, el alumno recibe
la misma respuesta y el motivo queda en el registro, sin datos del alumno.
"""

from __future__ import annotations

import json
import logging
from typing import Literal

from app.errores import ErrorDeNegocio
from app.persistencia import conexion, hay_base_de_datos

logger = logging.getLogger(__name__)

Motivo = Literal["alumno", "malestar", "sin_ia"]

#: Si la petición trae una lección, su curso manda (backend/README.md, «Reglas que comprueba el
#: backend»: el curso de una derivación es el de su lección). Una lección o un curso que no existen
#: se guardan como vacíos en lugar de rechazar la derivación.
INSERTAR = """
    INSERT INTO derivaciones (alumno_id, curso_id, leccion_id, motivo)
    SELECT %(alumno)s, coalesce(v.curso_id, c.id), l.id, %(motivo)s
    FROM (SELECT 1) AS una_fila
    LEFT JOIN lecciones l ON l.id = %(leccion)s
    LEFT JOIN videos v ON v.id = l.video_id
    LEFT JOIN cursos c ON c.id = %(curso)s
    RETURNING id, leccion_id
"""

EVENTO = """
    INSERT INTO eventos (alumno_id, tipo, leccion_id, detalles)
    VALUES (%(alumno)s, 'derivacion_tutor', %(leccion)s, %(detalles)s::jsonb)
"""


def registrar(
    alumno_id: int | None,
    motivo: Motivo,
    curso_id: str | None = None,
    leccion_id: str | None = None,
) -> int | None:
    """Guarda la derivación y su evento. Devuelve su id, o `None` si no se ha podido guardar."""
    if alumno_id is None or not hay_base_de_datos():
        return None
    try:
        with conexion() as bd:
            fila = bd.execute(
                INSERTAR,
                {"alumno": alumno_id, "motivo": motivo, "curso": curso_id, "leccion": leccion_id},
            ).fetchone()
            if fila is None:
                return None
            bd.execute(
                EVENTO,
                {
                    "alumno": alumno_id,
                    "leccion": fila["leccion_id"],
                    "detalles": json.dumps({"motivo": motivo, "derivacionId": fila["id"]}),
                },
            )
            return int(fila["id"])
    except ErrorDeNegocio as error:
        logger.warning("No se ha guardado la derivación a un tutor (%s).", error.codigo)
        return None
