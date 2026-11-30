"""Pruebas del test final del curso (H11, issue #78).

Se ofrece con todas las lecciones superadas: 20 preguntas al azar, sin las respuestas. Lo corrige
el backend; se aprueba con 10 aciertos y, al aprobar, el curso queda completado.
"""

from __future__ import annotations

import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from app.persistencia import conexion
from fastapi.testclient import TestClient

CURSO = "python-desde-cero"


@pytest.fixture
def cliente_bd(con_base_de_datos: str) -> Iterator[TestClient]:
    from app.main import crear_app

    with TestClient(crear_app()) as cliente_local:
        yield cliente_local


def _con(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _alta(cliente: TestClient) -> str:
    respuesta = cliente.post(
        "/api/cuenta",
        json={
            "empresa": "Acme",
            "nombre": "Ana",
            "apellidos": "López",
            "email": f"alumno-{uuid.uuid4().hex[:8]}@ejemplo.com",
            "contrasena": "secreta123",
            "fechaNacimiento": "2000-05-01",
            "privacidadAceptada": True,
            "alias": "Lince42",
        },
    )
    assert respuesta.status_code == 201, respuesta.json()
    return str(respuesta.json()["token"])


def _lecciones() -> list[str]:
    with conexion() as bd:
        filas = bd.execute(
            "SELECT le.id FROM lecciones le JOIN videos v ON v.id = le.video_id "
            "WHERE v.curso_id = %s ORDER BY v.orden, le.inicio_s",
            (CURSO,),
        ).fetchall()
    return [fila["id"] for fila in filas]


def _lecciones_superadas(cliente: TestClient, menos: int = 0) -> str:
    """Cuenta nueva que domina en el test todas las lecciones salvo las `menos` últimas."""
    token = _alta(cliente)
    lecciones = _lecciones()
    dominadas = lecciones[: len(lecciones) - menos]
    cabeceras = _con(token)
    assert cliente.put(f"/api/cursos/{CURSO}/matricula", headers=cabeceras).status_code == 200
    respuesta = cliente.put(
        f"/api/cursos/{CURSO}/test/resultado",
        headers=cabeceras,
        json={"dominio": dict.fromkeys(dominadas, True)},
    )
    assert respuesta.status_code == 200, respuesta.json()
    return token


def _empezar(cliente: TestClient, token: str) -> Any:
    return cliente.post(f"/api/cursos/{CURSO}/examen", headers=_con(token))


def _respuestas(banco: list[dict[str, Any]], ids: list[str], aciertos: int) -> dict[str, Any]:
    """Responde bien las `aciertos` primeras preguntas y mal el resto."""
    por_id = {p["id"]: p for p in banco}
    respuestas: dict[str, Any] = {}
    for indice, pregunta_id in enumerate(ids):
        correcta = por_id[pregunta_id]["correcta"]
        bien = indice < aciertos
        if isinstance(correcta, bool):
            respuestas[pregunta_id] = correcta if bien else not correcta
        else:
            respuestas[pregunta_id] = correcta if bien else correcta + 1
    return respuestas


def _enviar(cliente: TestClient, token: str, intento: int, respuestas: dict[str, Any]) -> Any:
    return cliente.post(
        f"/api/examenes/{intento}/respuestas", headers=_con(token), json={"respuestas": respuestas}
    )


def _hacer(
    cliente: TestClient, token: str, banco: list[dict[str, Any]], aciertos: int
) -> dict[str, Any]:
    examen = _empezar(cliente, token).json()
    ids = [p["id"] for p in examen["preguntas"]]
    respuesta = _enviar(cliente, token, examen["intentoId"], _respuestas(banco, ids, aciertos))
    assert respuesta.status_code == 200, respuesta.json()
    return {"ids": ids, **respuesta.json()}


def _matricula(token: str) -> dict[str, Any]:
    with conexion() as bd:
        fila = bd.execute(
            "SELECT m.estado, m.completado_en FROM matriculas m "
            "JOIN accesos a ON a.alumno_id = m.alumno_id "
            "WHERE a.hash_token = encode(sha256(%s::bytea), 'hex') AND m.curso_id = %s",
            (token, CURSO),
        ).fetchone()
    assert fila is not None
    return dict(fila)


# --- Acceso -----------------------------------------------------------------------------------


def test_sin_sesion_no_hay_examen(cliente_bd: TestClient) -> None:
    assert cliente_bd.post(f"/api/cursos/{CURSO}/examen").status_code == 401
    respuesta = cliente_bd.post("/api/examenes/1/respuestas", json={"respuestas": {}})
    assert respuesta.status_code == 401


def test_sin_base_de_datos_el_examen_responde_503() -> None:
    from app.main import crear_app

    with TestClient(crear_app()) as cliente_local:
        assert _empezar(cliente_local, "token").status_code == 503
        assert _enviar(cliente_local, "token", 1, {}).status_code == 503


def test_con_lecciones_pendientes_no_se_ofrece(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    respuesta = _empezar(cliente_bd, _lecciones_superadas(cliente_bd, menos=1))
    assert respuesta.status_code == 409
    assert respuesta.json()["error"] == "lecciones_pendientes"


def test_un_curso_que_no_existe_da_404(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _alta(cliente_bd)
    respuesta = cliente_bd.post("/api/cursos/no-existe/examen", headers=_con(token))
    assert respuesta.status_code == 404


# --- Preguntas --------------------------------------------------------------------------------


def test_da_20_preguntas_distintas_sin_las_respuestas(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    respuesta = _empezar(cliente_bd, _lecciones_superadas(cliente_bd))
    assert respuesta.status_code == 201, respuesta.json()
    examen = respuesta.json()
    assert examen["aprobadoCon"] == 10
    preguntas = examen["preguntas"]
    assert len(preguntas) == 20
    assert len({p["id"] for p in preguntas}) == 20
    for pregunta in preguntas:
        assert set(pregunta) <= {"id", "tipo", "enunciado", "opciones"}, pregunta
        assert (pregunta["tipo"] == "test") == bool(pregunta.get("opciones"))


def test_al_repetirlo_salen_otras_preguntas(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    primero = _hacer(cliente_bd, token, examen_de_prueba, aciertos=0)
    segundo = _empezar(cliente_bd, token).json()
    assert set(primero["ids"]).isdisjoint(p["id"] for p in segundo["preguntas"])


def test_volver_a_abrirlo_sin_entregar_da_el_mismo_intento(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    primero = _empezar(cliente_bd, token)
    segundo = _empezar(cliente_bd, token)
    assert (primero.status_code, segundo.status_code) == (201, 200)
    assert segundo.json() == primero.json()


# --- Corrección -------------------------------------------------------------------------------


def test_con_10_aciertos_aprueba_y_el_curso_queda_completado(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    assert _matricula(token)["completado_en"] is None
    resultado = _hacer(cliente_bd, token, examen_de_prueba, aciertos=10)
    assert resultado["aciertos"] == 10
    assert resultado["total"] == 20
    assert resultado["aprobado"] is True
    matricula = _matricula(token)
    assert matricula["estado"] == "completado"
    assert matricula["completado_en"] is not None


def test_con_9_aciertos_suspende_y_dice_que_lecciones_repasar(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    resultado = _hacer(cliente_bd, token, examen_de_prueba, aciertos=9)
    assert resultado["aprobado"] is False
    por_id = {p["id"]: p["leccionId"] for p in examen_de_prueba}
    falladas = {por_id[i] for i in resultado["ids"][9:]}
    assert set(resultado["leccionesARepasar"]) == falladas
    assert _matricula(token)["completado_en"] is None
    assert _empezar(cliente_bd, token).status_code == 201  # puede repetirlo, con otro intento


def test_una_respuesta_del_tipo_equivocado_cuenta_como_fallo(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    examen = _empezar(cliente_bd, token).json()
    respuestas = {p["id"]: True for p in examen["preguntas"] if p["tipo"] == "test"}
    resultado = _enviar(cliente_bd, token, examen["intentoId"], respuestas).json()
    assert resultado["aciertos"] == 0


def test_sin_responder_cuenta_como_fallo(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    examen = _empezar(cliente_bd, token).json()
    resultado = _enviar(cliente_bd, token, examen["intentoId"], {}).json()
    assert resultado == {**resultado, "aciertos": 0, "total": 20, "aprobado": False}


def test_responder_preguntas_que_no_son_del_intento_no_suma(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    examen = _empezar(cliente_bd, token).json()
    del_intento = {p["id"] for p in examen["preguntas"]}
    ajenas = {p["id"]: p["correcta"] for p in examen_de_prueba if p["id"] not in del_intento}
    resultado = _enviar(cliente_bd, token, examen["intentoId"], ajenas).json()
    assert resultado["aciertos"] == 0


def test_una_pregunta_quitada_del_banco_cuenta_como_fallo(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    examen = _empezar(cliente_bd, token).json()
    ids = [p["id"] for p in examen["preguntas"]]
    with conexion() as bd:
        bd.execute("DELETE FROM preguntas_examen WHERE id = %s", (ids[0],))
    respuestas = _respuestas(examen_de_prueba, ids, aciertos=20)
    resultado = _enviar(cliente_bd, token, examen["intentoId"], respuestas).json()
    assert (resultado["aciertos"], resultado["total"]) == (19, 20)


def test_un_intento_solo_se_envia_una_vez(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    examen = _empezar(cliente_bd, token).json()
    assert _enviar(cliente_bd, token, examen["intentoId"], {}).status_code == 200
    segunda = _enviar(cliente_bd, token, examen["intentoId"], {})
    assert segunda.status_code == 409
    assert segunda.json()["error"] == "intento_ya_respondido"


def test_no_se_puede_enviar_el_intento_de_otro_alumno(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    examen = _empezar(cliente_bd, _lecciones_superadas(cliente_bd)).json()
    respuesta = _enviar(cliente_bd, _alta(cliente_bd), examen["intentoId"], {})
    assert respuesta.status_code == 404
    assert respuesta.json()["error"] == "intento_no_encontrado"


def test_aprobado_no_se_vuelve_a_hacer(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    _hacer(cliente_bd, token, examen_de_prueba, aciertos=20)
    respuesta = _empezar(cliente_bd, token)
    assert respuesta.status_code == 409
    assert respuesta.json()["error"] == "examen_ya_aprobado"


def test_demasiadas_respuestas_se_rechazan(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    examen = _empezar(cliente_bd, token).json()
    respuestas = {f"x-{i}": True for i in range(500)}
    assert _enviar(cliente_bd, token, examen["intentoId"], respuestas).status_code == 422


# --- El progreso dice si ya aprobó (para ofrecer «Ver mi certificado») ------------------------


def _test_final_aprobado(cliente: TestClient, token: str) -> bool:
    respuesta = cliente.get("/api/progreso", headers=_con(token))
    assert respuesta.status_code == 200, respuesta.json()
    return bool(respuesta.json()["testFinalAprobado"])


def test_el_progreso_dice_si_el_test_final_esta_aprobado(
    cliente_bd: TestClient, examen_de_prueba: list[dict[str, Any]]
) -> None:
    token = _lecciones_superadas(cliente_bd)
    assert _test_final_aprobado(cliente_bd, token) is False
    _hacer(cliente_bd, token, examen_de_prueba, aciertos=9)
    assert _test_final_aprobado(cliente_bd, token) is False
    _hacer(cliente_bd, token, examen_de_prueba, aciertos=10)
    assert _test_final_aprobado(cliente_bd, token) is True


def test_sin_curso_el_test_final_no_esta_aprobado(cliente_bd: TestClient) -> None:
    assert _test_final_aprobado(cliente_bd, _alta(cliente_bd)) is False
