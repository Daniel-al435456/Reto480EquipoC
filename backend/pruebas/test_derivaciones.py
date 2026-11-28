"""Pruebas de las derivaciones a un tutor (H7, issue #29).

Con sesión, pedir un tutor o que el mentor derive por malestar guarda una fila en
`derivaciones` y el evento `derivacion_tutor`, sin el texto de la consulta. Sin sesión, o sin
base de datos, la respuesta es la misma y no se guarda nada.
"""

from __future__ import annotations

import io
import json
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from app import privacidad
from app.config import obtener_configuracion
from app.persistencia import conexion
from fastapi.testclient import TestClient

CURSO = "python-desde-cero"
CONFIRMACION = "He avisado a tu tutor. Te responderá lo antes posible."


@pytest.fixture
def cliente_bd(con_base_de_datos: str) -> Iterator[TestClient]:
    from app.main import crear_app

    with TestClient(crear_app()) as cliente_local:
        yield cliente_local


def _alta(cliente: TestClient) -> tuple[str, int]:
    """Crea una cuenta y devuelve su token y el id del alumno."""
    email = f"tutor-{uuid.uuid4().hex[:8]}@ejemplo.com"
    respuesta = cliente.post(
        "/api/cuenta",
        json={
            "empresa": "Acme",
            "nombre": "Ana",
            "apellidos": "López",
            "email": email,
            "contrasena": "secreta123",
            "puesto": "Administrativa",
            "fechaNacimiento": "2000-05-01",
            "consentimientoFamilia": False,
            "privacidadAceptada": True,
            "alias": "Lince42",
            "anonimo": True,
            "mentorIA": True,
            "personalidadMentor": "amable",
            "tratamiento": "neutro",
        },
    )
    assert respuesta.status_code == 201, respuesta.json()
    with conexion() as bd:
        fila = bd.execute("SELECT alumno_id FROM identidades WHERE email = %s", (email,)).fetchone()
    assert fila is not None
    return respuesta.json()["token"], int(fila["alumno_id"])


def _derivaciones(alumno_id: int) -> list[dict[str, Any]]:
    with conexion() as bd:
        return bd.execute(
            "SELECT curso_id, leccion_id, motivo, estado FROM derivaciones "
            "WHERE alumno_id = %s ORDER BY id",
            (alumno_id,),
        ).fetchall()


def _eventos(alumno_id: int) -> list[dict[str, Any]]:
    with conexion() as bd:
        return bd.execute(
            "SELECT leccion_id, detalles FROM eventos "
            "WHERE alumno_id = %s AND tipo = 'derivacion_tutor' ORDER BY id",
            (alumno_id,),
        ).fetchall()


def _con(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


@pytest.fixture
def ia_que_deriva(monkeypatch: pytest.MonkeyPatch) -> None:
    """Groq simulado: el mentor responde con la acción de derivar a un tutor."""
    monkeypatch.setenv("GROQ_API_KEY", "clave-de-prueba")
    obtener_configuracion.cache_clear()
    contenido = json.dumps(
        {"mensaje": "Siento que estés así. Te paso con un tutor.", "accion": "derivar_tutor"}
    )

    def urlopen_falso(peticion: Any, timeout: float) -> io.BytesIO:
        return io.BytesIO(json.dumps({"choices": [{"message": {"content": contenido}}]}).encode())

    monkeypatch.setattr(privacidad.urllib.request, "urlopen", urlopen_falso)


def test_pedir_un_tutor_con_sesion_guarda_la_derivacion(cliente_bd: TestClient) -> None:
    token, alumno_id = _alta(cliente_bd)
    respuesta = cliente_bd.post(
        "/api/mentor/derivacion",
        json={"cursoId": CURSO, "leccionId": "que-es-un-if"},
        headers=_con(token),
    )
    assert respuesta.status_code == 200
    assert respuesta.json() == {"texto": CONFIRMACION}
    assert _derivaciones(alumno_id) == [
        {"curso_id": CURSO, "leccion_id": "que-es-un-if", "motivo": "alumno", "estado": "pendiente"}
    ]
    [evento] = _eventos(alumno_id)
    assert evento["leccion_id"] == "que-es-un-if"
    assert evento["detalles"]["motivo"] == "alumno"


def test_desde_la_pestana_del_mentor_se_guarda_sin_leccion(cliente_bd: TestClient) -> None:
    token, alumno_id = _alta(cliente_bd)
    cliente_bd.post("/api/mentor/derivacion", json={"cursoId": CURSO}, headers=_con(token))
    assert _derivaciones(alumno_id)[0]["leccion_id"] is None
    assert _derivaciones(alumno_id)[0]["curso_id"] == CURSO


def test_el_curso_de_la_derivacion_es_el_de_su_leccion(cliente_bd: TestClient) -> None:
    token, alumno_id = _alta(cliente_bd)
    cliente_bd.post(
        "/api/mentor/derivacion",
        json={"cursoId": "no-existe", "leccionId": "que-es-un-if"},
        headers=_con(token),
    )
    assert _derivaciones(alumno_id)[0]["curso_id"] == CURSO


def test_una_leccion_que_no_existe_no_impide_guardarla(cliente_bd: TestClient) -> None:
    token, alumno_id = _alta(cliente_bd)
    respuesta = cliente_bd.post(
        "/api/mentor/derivacion",
        json={"cursoId": CURSO, "leccionId": "no-existe"},
        headers=_con(token),
    )
    assert respuesta.status_code == 200
    assert _derivaciones(alumno_id)[0]["leccion_id"] is None


def test_sin_sesion_responde_igual_y_no_guarda_nada(cliente_bd: TestClient) -> None:
    with conexion() as bd:
        antes = bd.execute("SELECT count(*) AS n FROM derivaciones").fetchone()["n"]
    respuesta = cliente_bd.post("/api/mentor/derivacion", json={"cursoId": CURSO})
    assert respuesta.json() == {"texto": CONFIRMACION}
    respuesta = cliente_bd.post(
        "/api/mentor/derivacion", json={}, headers=_con("token-que-no-existe")
    )
    assert respuesta.status_code == 200
    with conexion() as bd:
        assert bd.execute("SELECT count(*) AS n FROM derivaciones").fetchone()["n"] == antes


def test_sin_base_de_datos_responde_igual(cliente: TestClient) -> None:
    respuesta = cliente.post("/api/mentor/derivacion", json={}, headers=_con("cualquier-token"))
    assert respuesta.status_code == 200
    assert respuesta.json() == {"texto": CONFIRMACION}


def test_si_el_mentor_deriva_por_malestar_se_guarda_sin_el_texto(
    cliente_bd: TestClient, ia_que_deriva: None
) -> None:
    token, alumno_id = _alta(cliente_bd)
    texto = "Estoy muy agobiado con todo esto"
    respuesta = cliente_bd.post(
        "/api/mentor/mensaje",
        json={"cursoId": CURSO, "leccionId": "que-es-un-if", "texto": texto},
        headers=_con(token),
    )
    assert respuesta.json()["derivado"] is True
    [derivacion] = _derivaciones(alumno_id)
    assert derivacion["motivo"] == "malestar"
    assert derivacion["leccion_id"] == "que-es-un-if"
    with conexion() as bd:
        filas = bd.execute(
            "SELECT d.*, e.detalles FROM derivaciones d JOIN eventos e "
            "ON e.alumno_id = d.alumno_id AND e.tipo = 'derivacion_tutor' WHERE d.alumno_id = %s",
            (alumno_id,),
        ).fetchall()
    assert "agobiado" not in json.dumps(filas, default=str)


def test_una_respuesta_normal_del_mentor_no_guarda_derivacion(cliente_bd: TestClient) -> None:
    token, alumno_id = _alta(cliente_bd)
    cliente_bd.post(
        "/api/mentor/mensaje",
        json={"cursoId": CURSO, "texto": "¿Qué es una variable?"},
        headers=_con(token),
    )
    assert _derivaciones(alumno_id) == []
