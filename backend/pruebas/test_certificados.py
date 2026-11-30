"""Pruebas del certificado de curso completado (H10, issue #77).

El backend emite el certificado si el alumno ha aprobado el test final del curso (H11), y
cualquiera puede verificarlo con su código. Debe
ser original, único y no modificable.
"""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterator
from typing import Any

import pytest
from app.config import obtener_configuracion
from app.persistencia import conexion
from fastapi.testclient import TestClient

CURSO = "python-desde-cero"
CONTRASENA = "secreta123"
FORMATO_CODIGO = re.compile(r"^R480(-[0-9A-HJKMNP-TV-Z]{4}){4}$")


def _poner_clave(monkeypatch: pytest.MonkeyPatch, clave: str) -> None:
    monkeypatch.setenv("CERTIFICADOS_CLAVE", clave)
    obtener_configuracion.cache_clear()


@pytest.fixture
def cliente_bd(
    con_base_de_datos: str,
    monkeypatch: pytest.MonkeyPatch,
    examen_de_prueba: list[dict[str, Any]],
) -> Iterator[TestClient]:
    """Cliente contra la base de datos temporal, con la clave puesta y un test final de prueba."""
    _poner_clave(monkeypatch, "clave-de-pruebas")
    from app.main import crear_app

    with TestClient(crear_app()) as cliente_local:
        yield cliente_local


def _con(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _alta(cliente: TestClient, nombre: str = "Ana") -> str:
    """Crea una cuenta y devuelve su token."""
    respuesta = cliente.post(
        "/api/cuenta",
        json={
            "empresa": "Acme",
            "nombre": nombre,
            "apellidos": "López",
            "email": f"alumno-{uuid.uuid4().hex[:8]}@ejemplo.com",
            "contrasena": CONTRASENA,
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


def _superar(cliente: TestClient, token: str, dominadas: list[str], completadas: list[str]) -> None:
    """Hace el test dominando `dominadas` y completa `completadas` en una sesión."""
    cabeceras = _con(token)
    assert cliente.put(f"/api/cursos/{CURSO}/matricula", headers=cabeceras).status_code == 200
    respuesta = cliente.put(
        f"/api/cursos/{CURSO}/test/resultado",
        headers=cabeceras,
        json={"dominio": dict.fromkeys(dominadas, True)},
    )
    assert respuesta.status_code == 200, respuesta.json()
    if not completadas:
        return
    respuesta = cliente.post(
        "/api/sesiones",
        headers=cabeceras,
        json={"cursoId": CURSO, "minutos": 20, "audio": True, "lecciones": completadas},
    )
    assert respuesta.status_code == 201, respuesta.json()
    sesion = respuesta.json()["id"]
    for leccion in completadas:
        ruta = f"/api/sesiones/{sesion}/lecciones/{leccion}"
        assert cliente.put(ruta, headers=cabeceras).status_code in (200, 204)


def _aprobar_examen(cliente: TestClient, token: str) -> None:
    """Hace el test final (H11) acertándolo todo."""
    from app.servicios import examen

    with conexion() as bd:
        correctas = {p["id"]: p["correcta"] for p in examen.banco(bd, CURSO)}
    intento = cliente.post(f"/api/cursos/{CURSO}/examen", headers=_con(token))
    assert intento.status_code == 201, intento.json()
    datos = intento.json()
    respuestas = {p["id"]: correctas[p["id"]] for p in datos["preguntas"]}
    respuesta = cliente.post(
        f"/api/examenes/{datos['intentoId']}/respuestas",
        headers=_con(token),
        json={"respuestas": respuestas},
    )
    assert respuesta.json()["aprobado"] is True, respuesta.json()


def _curso_completado(cliente: TestClient, nombre: str = "Ana") -> str:
    """Cuenta con el curso completado: la última lección en una sesión, el resto en el test
    inicial, y el test final aprobado."""
    token = _alta(cliente, nombre)
    lecciones = _lecciones()
    _superar(cliente, token, lecciones[:-1], lecciones[-1:])
    _aprobar_examen(cliente, token)
    return token


def _pedir(cliente: TestClient, token: str, curso: str = CURSO) -> Any:
    return cliente.post(f"/api/cursos/{curso}/certificado", headers=_con(token))


def _verificar(cliente: TestClient, codigo: str) -> Any:
    return cliente.get(f"/api/certificados/{codigo}")


# --- Acceso y configuración ----------------------------------------------------------------


def test_sin_sesion_no_se_puede_pedir_el_certificado(cliente_bd: TestClient) -> None:
    respuesta = cliente_bd.post(f"/api/cursos/{CURSO}/certificado")
    assert respuesta.status_code == 401
    assert respuesta.json()["error"] == "sesion_no_valida"


def test_sin_base_de_datos_los_certificados_responden_503(monkeypatch: pytest.MonkeyPatch) -> None:
    _poner_clave(monkeypatch, "clave-de-pruebas")
    from app.main import crear_app

    with TestClient(crear_app()) as cliente_local:
        assert _pedir(cliente_local, "token").status_code == 503
        assert _verificar(cliente_local, "R480-AAAA-BBBB-CCCC-DDDD").status_code == 503


def test_sin_clave_no_se_emiten_ni_se_verifican_certificados(
    cliente_bd: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    token = _curso_completado(cliente_bd)
    codigo = _pedir(cliente_bd, token).json()["codigo"]
    _poner_clave(monkeypatch, "")
    for respuesta in (_pedir(cliente_bd, token), _verificar(cliente_bd, codigo)):
        assert respuesta.status_code == 503
        assert respuesta.json()["error"] == "certificados_no_disponibles"


# --- Emisión: solo con el curso completado -----------------------------------------------


def test_sin_empezar_el_curso_no_hay_certificado(cliente_bd: TestClient) -> None:
    respuesta = _pedir(cliente_bd, _alta(cliente_bd))
    assert respuesta.status_code == 409
    assert respuesta.json()["error"] == "examen_no_aprobado"


def test_con_una_leccion_sin_superar_no_hay_certificado(cliente_bd: TestClient) -> None:
    token = _alta(cliente_bd)
    _superar(cliente_bd, token, _lecciones()[:-1], [])
    respuesta = _pedir(cliente_bd, token)
    assert respuesta.status_code == 409
    assert respuesta.json()["error"] == "examen_no_aprobado"


def test_un_curso_que_no_existe_da_404(cliente_bd: TestClient) -> None:
    respuesta = _pedir(cliente_bd, _alta(cliente_bd), curso="no-existe")
    assert respuesta.status_code == 404
    assert respuesta.json()["error"] == "curso_no_encontrado"


def test_con_las_lecciones_superadas_pero_sin_el_test_final_no_hay_certificado(
    cliente_bd: TestClient,
) -> None:
    token = _alta(cliente_bd)
    _superar(cliente_bd, token, _lecciones(), [])
    respuesta = _pedir(cliente_bd, token)
    assert respuesta.status_code == 409
    assert respuesta.json()["error"] == "examen_no_aprobado"


def test_con_el_test_final_aprobado_emite_el_certificado(cliente_bd: TestClient) -> None:
    respuesta = _pedir(cliente_bd, _curso_completado(cliente_bd))
    assert respuesta.status_code == 201, respuesta.json()
    certificado = respuesta.json()
    assert FORMATO_CODIGO.match(certificado["codigo"])
    assert certificado["nombreCompleto"] == "Ana López"
    assert certificado["cursoId"] == CURSO
    assert certificado["cursoTitulo"]
    assert certificado["emitidoEn"]


def test_tambien_vale_con_todo_dominado_en_el_test(cliente_bd: TestClient) -> None:
    token = _alta(cliente_bd)
    _superar(cliente_bd, token, _lecciones(), [])
    _aprobar_examen(cliente_bd, token)
    assert _pedir(cliente_bd, token).status_code == 201


# --- Único ---------------------------------------------------------------------------------


def test_pedirlo_otra_vez_devuelve_el_mismo_certificado(cliente_bd: TestClient) -> None:
    token = _curso_completado(cliente_bd)
    primero = _pedir(cliente_bd, token)
    segundo = _pedir(cliente_bd, token)
    assert segundo.status_code == 200
    assert segundo.json() == primero.json()


def test_cada_alumno_tiene_un_codigo_distinto(cliente_bd: TestClient) -> None:
    codigos = {_pedir(cliente_bd, _curso_completado(cliente_bd)).json()["codigo"] for _ in range(3)}
    assert len(codigos) == 3


# --- Verificación pública ------------------------------------------------------------------


def test_verificar_un_certificado_muestra_solo_nombre_curso_y_fecha(cliente_bd: TestClient) -> None:
    certificado = _pedir(cliente_bd, _curso_completado(cliente_bd)).json()
    respuesta = _verificar(cliente_bd, certificado["codigo"])  # sin sesión: es pública
    assert respuesta.status_code == 200, respuesta.json()
    assert respuesta.json() == {
        "codigo": certificado["codigo"],
        "nombreCompleto": "Ana López",
        "cursoTitulo": certificado["cursoTitulo"],
        "emitidoEn": certificado["emitidoEn"],
        "completadoEn": certificado["completadoEn"],
    }


def test_el_codigo_se_puede_escribir_en_minusculas_y_con_espacios(cliente_bd: TestClient) -> None:
    codigo = _pedir(cliente_bd, _curso_completado(cliente_bd)).json()["codigo"]
    assert _verificar(cliente_bd, f" {codigo.lower()} ").status_code == 200
    assert _verificar(cliente_bd, codigo.replace("-", "")).status_code == 200


def test_o_vale_por_cero_e_i_o_l_por_uno() -> None:
    from app.servicios.certificados import normalizar_codigo

    assert normalizar_codigo("r480-o1il-0000-0000-000l") == "R480-0111-0000-0000-0001"
    assert normalizar_codigo("R4800000000000000000") == "R480-0000-0000-0000-0000"


def test_un_codigo_larguisimo_se_rechaza_sin_procesarlo(cliente_bd: TestClient) -> None:
    assert _verificar(cliente_bd, "A" * 500).status_code == 422


@pytest.mark.parametrize(
    "codigo", ["R480-0000-0000-0000-0000", "inventado", "R480-ILOU-0000-0000-0000"]
)
def test_un_codigo_que_no_existe_no_es_valido(cliente_bd: TestClient, codigo: str) -> None:
    respuesta = _verificar(cliente_bd, codigo)
    assert respuesta.status_code == 404
    assert respuesta.json()["error"] == "certificado_no_encontrado"


# --- No modificable ------------------------------------------------------------------------


def test_un_certificado_creado_sin_la_clave_no_es_valido(cliente_bd: TestClient) -> None:
    """Una fila escrita a mano en la base de datos, sin la clave del servidor, no pasa la firma."""
    _alta(cliente_bd, nombre="Falsa")
    with conexion() as bd:
        bd.execute(
            "INSERT INTO certificados (codigo, identidad_id, curso_id, nombre_completo, "
            "curso_titulo, firma, creado_en, completado_en) "
            "SELECT 'R480-FA1S-0000-0000-0001', id, %s, 'Falsa López', 'Python', %s, now(), now() "
            "FROM identidades WHERE nombre = 'Falsa' LIMIT 1",
            (CURSO, "0" * 64),
        )
    respuesta = _verificar(cliente_bd, "R480-FA1S-0000-0000-0001")
    assert respuesta.status_code == 409
    assert respuesta.json()["error"] == "certificado_no_valido"
    assert "Falsa" not in respuesta.text


def test_un_certificado_alterado_tampoco_se_le_entrega_al_alumno(cliente_bd: TestClient) -> None:
    token = _curso_completado(cliente_bd, nombre="Movida")
    with conexion() as bd:
        bd.execute(
            "INSERT INTO certificados (codigo, identidad_id, curso_id, nombre_completo, "
            "curso_titulo, firma, creado_en, completado_en) "
            "SELECT 'R480-FA1S-0000-0000-0002', id, %s, 'Movida López', 'Python', %s, now(), now() "
            "FROM identidades WHERE nombre = 'Movida' LIMIT 1",
            (CURSO, "0" * 64),
        )
    respuesta = _pedir(cliente_bd, token)
    assert respuesta.status_code == 409
    assert respuesta.json()["error"] == "certificado_no_valido"
    assert "Falsa" not in respuesta.text


def test_la_firma_depende_de_la_clave_del_servidor(
    cliente_bd: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    codigo = _pedir(cliente_bd, _curso_completado(cliente_bd)).json()["codigo"]
    _poner_clave(monkeypatch, "otra-clave")
    assert _verificar(cliente_bd, codigo).status_code == 409


def test_cambiar_el_nombre_despues_no_cambia_el_certificado(cliente_bd: TestClient) -> None:
    token = _curso_completado(cliente_bd)
    codigo = _pedir(cliente_bd, token).json()["codigo"]
    respuesta = cliente_bd.patch("/api/cuenta", headers=_con(token), json={"nombre": "Otra"})
    assert respuesta.status_code == 200, respuesta.json()
    assert _verificar(cliente_bd, codigo).json()["nombreCompleto"] == "Ana López"
    assert _pedir(cliente_bd, token).json()["nombreCompleto"] == "Ana López"


def test_eliminar_la_cuenta_invalida_sus_certificados(cliente_bd: TestClient) -> None:
    token = _curso_completado(cliente_bd)
    codigo = _pedir(cliente_bd, token).json()["codigo"]
    respuesta = cliente_bd.request(
        "DELETE", "/api/cuenta", headers=_con(token), json={"contrasena": CONTRASENA}
    )
    assert respuesta.status_code == 204
    assert _verificar(cliente_bd, codigo).status_code == 404


# --- Fechas: cuándo terminó el curso y cuándo se emitió ---------------------------------------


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


def _poner_completado_en(token: str, fecha: str) -> None:
    """Simula que el alumno terminó el curso hace tiempo."""
    with conexion() as bd:
        bd.execute(
            "UPDATE matriculas m SET completado_en = %s FROM accesos a "
            "WHERE a.alumno_id = m.alumno_id AND a.hash_token = encode(sha256(%s::bytea), 'hex') "
            "AND m.curso_id = %s",
            (fecha, token, CURSO),
        )


def test_el_certificado_lleva_la_fecha_en_que_termino_y_la_de_emision(
    cliente_bd: TestClient,
) -> None:
    token = _curso_completado(cliente_bd)
    _poner_completado_en(token, "2026-11-20T10:00:00+00:00")
    certificado = _pedir(cliente_bd, token).json()
    assert certificado["completadoEn"].startswith("2026-11-20T10:00:00")
    assert certificado["emitidoEn"] > certificado["completadoEn"]
    verificado = _verificar(cliente_bd, certificado["codigo"]).json()
    assert verificado["completadoEn"] == certificado["completadoEn"]


def test_repasar_una_leccion_despues_no_cambia_la_fecha_en_que_termino(
    cliente_bd: TestClient,
) -> None:
    token = _curso_completado(cliente_bd)
    _poner_completado_en(token, "2026-11-20T10:00:00+00:00")
    primera = _lecciones()[0]
    cabeceras = _con(token)
    ruta = f"/api/cursos/{CURSO}/dominio/{primera}"
    assert cliente_bd.put(ruta, headers=cabeceras, json={"estudiar": True}).status_code == 200
    _superar(cliente_bd, token, _lecciones()[:-1], [primera])
    assert _matricula(token)["completado_en"].isoformat().startswith("2026-11-20T")
