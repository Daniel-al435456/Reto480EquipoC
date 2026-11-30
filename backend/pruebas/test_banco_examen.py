"""Validación del banco de preguntas del test final (H11, issue #78).

Cada curso con test final tiene su fichero en `app/datos/examenes/`, que `cargar_examen.sh` carga
en preguntas_examen. Estas pruebas comprueban que se puede corregir sin errores y que las
preguntas no son las mismas que el alumno ya vio.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from app.servicios.examen import PREGUNTAS_POR_INTENTO

DATOS = Path(__file__).resolve().parents[1] / "app" / "datos"
CARPETA_EXAMENES = DATOS / "examenes"
CURSOS = json.loads((DATOS / "cursos-ejemplo.json").read_text(encoding="utf-8"))["cursos"]
FICHEROS = sorted(CARPETA_EXAMENES.glob("*.json"))


def _curso(curso_id: str) -> dict[str, Any]:
    return next(c for c in CURSOS if c["id"] == curso_id)


def test_el_curso_de_ejemplo_tiene_test_final() -> None:
    assert CARPETA_EXAMENES / "python-desde-cero.json" in FICHEROS


@pytest.mark.parametrize("fichero", FICHEROS, ids=lambda f: f.stem)
def test_cada_pregunta_se_puede_corregir(fichero: Path) -> None:
    datos = json.loads(fichero.read_text(encoding="utf-8"))
    assert datos["cursoId"] == fichero.stem
    lecciones = {leccion["id"] for leccion in _curso(fichero.stem)["lecciones"]}
    preguntas = datos["preguntas"]
    assert len(preguntas) >= PREGUNTAS_POR_INTENTO
    assert len({p["id"] for p in preguntas}) == len(preguntas), "identificadores repetidos"
    for p in preguntas:
        assert p["leccionId"] in lecciones, p["id"]
        assert p["enunciado"].strip(), p["id"]
        if p["tipo"] == "test":
            opciones = p["opciones"]
            assert len(opciones) >= 2 and len(set(opciones)) == len(opciones), p["id"]
            assert type(p["correcta"]) is int and 0 <= p["correcta"] < len(opciones), p["id"]
        else:
            assert p["tipo"] == "vf", p["id"]
            assert type(p["correcta"]) is bool and "opciones" not in p, p["id"]


@pytest.mark.parametrize("fichero", FICHEROS, ids=lambda f: f.stem)
def test_las_preguntas_estan_reformuladas(fichero: Path) -> None:
    """Ningún enunciado es igual que uno del test inicial o de las actividades del curso."""
    curso = _curso(fichero.stem)
    originales = {p["enunciado"] for p in curso["testInicial"]} | {
        a["enunciado"] for leccion in curso["lecciones"] for a in leccion["actividades"]
    }
    repetidas = [
        p["id"]
        for p in json.loads(fichero.read_text(encoding="utf-8"))["preguntas"]
        if p["enunciado"] in originales
    ]
    assert repetidas == []


@pytest.mark.parametrize("fichero", FICHEROS, ids=lambda f: f.stem)
def test_verdaderas_y_falsas_estan_equilibradas(fichero: Path) -> None:
    """Responder siempre lo mismo no da ventaja. Ojo: con el aprobado en el 50 % y casi todo de
    verdadero o falso, responder al azar aprueba a menudo (decisión del 30/11/2026)."""
    vf = [
        p for p in json.loads(fichero.read_text(encoding="utf-8"))["preguntas"] if p["tipo"] == "vf"
    ]
    verdaderas = sum(p["correcta"] for p in vf) / len(vf)
    assert 0.35 <= verdaderas <= 0.65
