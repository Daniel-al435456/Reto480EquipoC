"""Test final del curso (H11, issue #78).

- Se ofrece cuando el alumno tiene superadas todas las lecciones (`progreso.curso_completado`).
- Cada intento tiene 20 preguntas al azar, sin repetirse, de la tabla `preguntas_examen` (se carga
  con `migraciones/cargar_examen.sh` desde `app/datos/examenes/<curso>.json`). El alumno recibe los
  enunciados, nunca las respuestas.
- Lo corrige el backend. Se aprueba con el 50 % de aciertos; una pregunta sin responder, o con
  una respuesta del tipo equivocado, es un fallo. Cada intento se corrige una sola vez.
- Aprobar completa el curso (`matriculas.completado_en`), que da acceso al certificado (H10).
  Suspender no cuesta nada: se puede repetir cuando se quiera, con otras preguntas.
"""

from __future__ import annotations

import math
import secrets
from typing import Any

from app.errores import ErrorDeNegocio
from app.esquemas import (
    EntradaRespuestasExamen,
    PreguntaExamen,
    ResultadoExamen,
    SalidaExamen,
)
from app.persistencia import Conexion, conexion
from app.servicios import progreso

PREGUNTAS_POR_INTENTO = 20
PROPORCION_PARA_APROBAR = 0.5


def banco(bd: Conexion, curso_id: str) -> list[dict[str, Any]]:
    """Las preguntas del test final del curso, con sus respuestas. Solo para el backend.

    `correcta` es la posición de la opción (test) o True/False (vf), como en el fichero del banco.
    """
    filas = bd.execute(
        "SELECT id, leccion_id, tipo, enunciado, opciones, opcion_correcta, verdadera "
        "FROM preguntas_examen WHERE curso_id = %s ORDER BY id",
        (curso_id,),
    ).fetchall()
    if not filas:
        raise ErrorDeNegocio("examen_no_disponible", "Este curso todavía no tiene test final.", 503)
    return [
        {
            "id": f["id"],
            "leccionId": f["leccion_id"],
            "tipo": f["tipo"],
            "enunciado": f["enunciado"],
            "opciones": f["opciones"],
            "correcta": f["opcion_correcta"] if f["tipo"] == "test" else f["verdadera"],
        }
        for f in filas
    ]


def aprobado_con(total: int) -> int:
    """Aciertos necesarios para aprobar un intento de `total` preguntas."""
    return math.ceil(total * PROPORCION_PARA_APROBAR)


def _correcta(pregunta: dict[str, Any], respuesta: Any) -> bool:
    """Compara también el tipo: en Python, True == 1, y no debe valer como la opción 1."""
    esperada = pregunta["correcta"]
    return type(respuesta) is type(esperada) and respuesta == esperada


def _salida(intento_id: int, elegidas: list[dict[str, Any]]) -> SalidaExamen:
    return SalidaExamen(
        intento_id=intento_id,
        preguntas=[
            PreguntaExamen(
                id=p["id"], tipo=p["tipo"], enunciado=p["enunciado"], opciones=p.get("opciones")
            )
            for p in elegidas
        ],
        aprobado_con=aprobado_con(len(elegidas)),
    )


def _elegir(preguntas: list[dict[str, Any]], anteriores: set[str]) -> list[dict[str, Any]]:
    """20 al azar, primero entre las que no salieron en el intento anterior.

    Así, al repetirlo, el alumno ve otras preguntas mientras el banco tenga bastantes.
    """
    azar = secrets.SystemRandom()
    nuevas = [p for p in preguntas if p["id"] not in anteriores]
    repetidas = [p for p in preguntas if p["id"] in anteriores]
    azar.shuffle(nuevas)
    azar.shuffle(repetidas)
    return (nuevas + repetidas)[:PREGUNTAS_POR_INTENTO]


def empezar(alumno_id: int, curso_id: str) -> tuple[SalidaExamen, bool]:
    """El intento abierto del alumno en ese curso, o uno nuevo con preguntas al azar.

    Devuelve también si es nuevo. Las preguntas van sin las respuestas. Si ya tenía uno sin
    corregir (salió de la pantalla o la recargó), recibe el mismo: abrir y cerrar la pantalla no
    sirve para buscar preguntas más fáciles, y la tabla no crece sin control.
    """
    with conexion() as bd:
        # Un intento abierto a la vez: dos peticiones seguidas (un doble toque) esperan aquí.
        bd.execute("SELECT 1 FROM alumnos WHERE id = %s FOR UPDATE", (alumno_id,))
        progreso._exigir_curso(bd, curso_id)
        preguntas = banco(bd, curso_id)
        aprobado = bd.execute(
            "SELECT 1 FROM matriculas WHERE alumno_id = %s AND curso_id = %s "
            "AND completado_en IS NOT NULL",
            (alumno_id, curso_id),
        ).fetchone()
        if aprobado:
            raise ErrorDeNegocio(
                "examen_ya_aprobado", "Ya has aprobado el test final de este curso.", 409
            )
        if not progreso.curso_completado(bd, alumno_id, curso_id):
            raise ErrorDeNegocio(
                "lecciones_pendientes",
                "Supera todas las lecciones del curso para hacer el test final.",
                409,
            )
        por_id = {p["id"]: p for p in preguntas}
        abierto = bd.execute(
            "SELECT id, preguntas FROM intentos_examen "
            "WHERE alumno_id = %s AND curso_id = %s AND respondido_en IS NULL "
            "ORDER BY creado_en DESC LIMIT 1",
            (alumno_id, curso_id),
        ).fetchone()
        if abierto:
            elegidas = [por_id[i] for i in abierto["preguntas"] if i in por_id]
            return _salida(int(abierto["id"]), elegidas), False
        anterior = bd.execute(
            "SELECT preguntas FROM intentos_examen WHERE alumno_id = %s AND curso_id = %s "
            "ORDER BY respondido_en DESC LIMIT 1",
            (alumno_id, curso_id),
        ).fetchone()
        elegidas = _elegir(preguntas, set(anterior["preguntas"]) if anterior else set())
        fila = bd.execute(
            "INSERT INTO intentos_examen (alumno_id, curso_id, preguntas) "
            "VALUES (%s, %s, %s) RETURNING id",
            (alumno_id, curso_id, [p["id"] for p in elegidas]),
        ).fetchone()
    if fila is None:
        raise ErrorDeNegocio("interno", "No se ha podido preparar el test final.", 500)
    return _salida(int(fila["id"]), elegidas), True


def corregir(alumno_id: int, intento_id: int, entrada: EntradaRespuestasExamen) -> ResultadoExamen:
    """Corrige el intento, guarda el resultado y, si aprueba, completa el curso."""
    with conexion() as bd:
        # Bloqueado hasta el final: dos envíos a la vez no se corrigen dos veces.
        intento = bd.execute(
            "SELECT curso_id, preguntas, respondido_en FROM intentos_examen "
            "WHERE id = %s AND alumno_id = %s FOR UPDATE",
            (intento_id, alumno_id),
        ).fetchone()
        if intento is None:
            raise ErrorDeNegocio("intento_no_encontrado", "No se encuentra ese test final.", 404)
        if intento["respondido_en"] is not None:
            raise ErrorDeNegocio("intento_ya_respondido", "Este test final ya está corregido.", 409)
        por_id = {p["id"]: p for p in banco(bd, intento["curso_id"])}
        preguntas = [por_id[i] for i in intento["preguntas"] if i in por_id]
        falladas = [p for p in preguntas if not _correcta(p, entrada.respuestas.get(p["id"]))]
        total = len(intento["preguntas"])
        aciertos = len(preguntas) - len(falladas)
        aprobado = aciertos >= aprobado_con(total)
        bd.execute(
            "UPDATE intentos_examen SET aciertos = %s, aprobado = %s, respondido_en = now() "
            "WHERE id = %s",
            (aciertos, aprobado, intento_id),
        )
        if aprobado:
            bd.execute(
                "UPDATE matriculas SET estado = 'completado', "
                "completado_en = coalesce(completado_en, now()) "
                "WHERE alumno_id = %s AND curso_id = %s",
                (alumno_id, intento["curso_id"]),
            )
    return ResultadoExamen(
        aciertos=aciertos,
        total=total,
        aprobado=aprobado,
        aprobado_con=aprobado_con(total),
        lecciones_a_repasar=list(dict.fromkeys(p["leccionId"] for p in falladas)),
    )
