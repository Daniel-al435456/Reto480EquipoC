// Progreso en el servidor (issue #62): qué eventos se envían, qué lecciones lleva una sesión, cómo se junta el progreso
// del servidor con el del móvil y cómo se reenvían los cambios que no se pudieron guardar.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  actividadesGuardadas,
  conPendiente,
  estadoAlCompletarLeccion,
  estadoAlEmpezarSesion,
  estadoAlTerminarSesion,
  estadoConActividades,
  estadoTrasDominio,
  estadoTrasTest,
  eventoParaServidor,
  idsSesionEnUso,
  leccionesDelPlan,
  mezclarProgreso,
  peticionDePendiente,
  queHacerConError,
} from '../../src/api/progreso.js';

describe('eventos que se envían al servidor', () => {
  it('los de aprendizaje se envían con la lección y la actividad fuera de los detalles', () => {
    assert.deepEqual(
      eventoParaServidor('actividad_respondida', { leccionId: 'variables', actividadId: 'variables-1', correcta: true }),
      { tipo: 'actividad_respondida', leccionId: 'variables', preguntaId: 'variables-1', valor: 1, detalles: { correcta: true } },
    );
    assert.deepEqual(eventoParaServidor('actividad_respondida', { leccionId: 'variables', actividadId: 'v-2', correcta: false }), {
      tipo: 'actividad_respondida',
      leccionId: 'variables',
      preguntaId: 'v-2',
      valor: 0,
      detalles: { correcta: false },
    });
    assert.deepEqual(eventoParaServidor('sesion_abandonada', { cursoId: 'python-desde-cero', paso: 2 }), {
      tipo: 'sesion_abandonada',
      detalles: { cursoId: 'python-desde-cero', paso: 2 },
    });
  });

  it('los de la cuenta no se envían', () => {
    for (const tipo of [
      'cuenta_creada',
      'acceso_iniciado',
      'sesion_cerrada',
      'contrasena_cambiada',
      'perfil_guardado',
      'fecha_nacimiento_indicada',
      'consentimiento_familia',
      'alta_completada',
      'datos_descargados',
    ]) {
      assert.equal(eventoParaServidor(tipo, {}), null, tipo);
    }
  });

  it('la derivación a un tutor no se envía: la registra el backend con su derivación', () => {
    assert.equal(eventoParaServidor('derivacion_tutor', { cursoId: 'python-desde-cero', porMentor: true }), null);
  });

  it('sesion_iniciada solo se envía si es una sesión de estudio, con su curso y sus minutos', () => {
    assert.equal(eventoParaServidor('sesion_iniciada', {}), null);
    assert.deepEqual(eventoParaServidor('sesion_iniciada', { cursoId: 'python-desde-cero', minutos: 10, audio: true, pasos: 4 }), {
      tipo: 'sesion_iniciada',
      detalles: { cursoId: 'python-desde-cero', minutos: 10, audio: true, pasos: 4 },
    });
  });

  it('no envía datos que el servidor no admite en los detalles', () => {
    const evento = eventoParaServidor('pregunta_mentor', { cursoId: 'python-desde-cero', leccionId: undefined, texto: 'hola' });
    assert.deepEqual(evento, { tipo: 'pregunta_mentor', detalles: { cursoId: 'python-desde-cero' } });
  });
});

describe('lecciones de una sesión', () => {
  it('son las de los pasos del plan, en orden y sin repetir', () => {
    const plan = {
      pasos: [
        { tipo: 'video', leccionId: 'b' },
        { tipo: 'actividades', leccionId: 'b' },
        { tipo: 'lectura', leccionId: 'a' },
        { tipo: 'actividades', leccionId: 'a' },
      ],
    };
    assert.deepEqual(leccionesDelPlan(plan), ['b', 'a']);
  });
});

describe('progreso del servidor junto con el del móvil', () => {
  const local = {
    alias: 'Lince42',
    cursoId: 'python-desde-cero',
    testHecho: true,
    dominioTest: { a: true, b: true },
    dominio: { a: true },
    completadas: ['c', 'd'],
    sesion: { pasos: [], indice: 0 },
    contextoMentor: { leccionId: 'c', titulo: 'C' },
    mensajesMentor: [{ id: 'bienvenida' }],
    eventos: [{ tipo: 'actividad_respondida', correcta: true }],
    mentorNoLeido: true,
  };
  const delServidor = (cambios = {}) => ({
    cursoId: 'python-desde-cero',
    testHecho: true,
    dominioTest: { a: true },
    dominio: {},
    completadas: ['c', 'e'],
    ...cambios,
  });

  it('en el test y el dominio manda el servidor, y las completadas se suman', () => {
    const estado = mezclarProgreso(local, delServidor());
    assert.equal(estado.testHecho, true);
    assert.deepEqual(estado.dominioTest, { a: true });
    assert.deepEqual(estado.dominio, {});
    assert.deepEqual(estado.completadas, ['c', 'e', 'd']);
    // Lo demás no cambia, tampoco la sesión a medio hacer de este móvil.
    assert.equal(estado.alias, 'Lince42');
    assert.equal(estado.sesion, local.sesion);
  });

  it('si el servidor no tiene el test hecho, se queda el del móvil', () => {
    const estado = mezclarProgreso(local, delServidor({ testHecho: false, dominioTest: {}, dominio: {} }));
    assert.equal(estado.testHecho, true);
    assert.deepEqual(estado.dominioTest, local.dominioTest);
    assert.deepEqual(estado.dominio, local.dominio);
    assert.deepEqual(estado.completadas, ['c', 'e', 'd']);
  });

  it('si el servidor no tiene ningún curso, se queda todo lo del móvil', () => {
    const sinCurso = { cursoId: null, testHecho: false, dominioTest: {}, dominio: {}, completadas: [] };
    assert.equal(mezclarProgreso(local, sinCurso), local);
  });

  it('mientras queden cambios por enviar, lo del servidor no sustituye lo del móvil', () => {
    assert.equal(mezclarProgreso(local, delServidor({ dominio: {}, completadas: [] }), { pendientes: 1 }), local);
  });

  it('si en el servidor está en otro curso, pasa a ese curso y descarta la sesión de este móvil', () => {
    const otro = delServidor({ cursoId: 'otro-curso', testHecho: false, dominioTest: {}, dominio: {}, completadas: ['x'] });
    const estado = mezclarProgreso(local, otro);
    assert.equal(estado.cursoId, 'otro-curso');
    assert.equal(estado.testHecho, false);
    assert.deepEqual(estado.dominioTest, {});
    assert.deepEqual(estado.dominio, {});
    assert.deepEqual(estado.completadas, ['x']);
    // Lo mismo que se limpia al elegir otro curso en el móvil.
    assert.equal(estado.sesion, null);
    assert.equal(estado.contextoMentor, null);
    assert.deepEqual(estado.eventos, []);
    assert.equal(estado.mentorNoLeido, false);
    // La conversación con el mentor no es de un curso: se conserva.
    assert.equal(estado.mensajesMentor, local.mensajesMentor);
  });
});

describe('cambios pendientes de enviar', () => {
  const ids = { 'local-1': 42 };

  it('cada cambio se traduce en su petición', () => {
    assert.deepEqual(peticionDePendiente({ accion: 'matricula', cursoId: 'python-desde-cero' }, ids), {
      metodo: 'PUT',
      ruta: '/api/cursos/python-desde-cero/matricula',
    });
    assert.deepEqual(peticionDePendiente({ accion: 'test', cursoId: 'python-desde-cero', dominio: { a: true } }, ids), {
      metodo: 'PUT',
      ruta: '/api/cursos/python-desde-cero/test/resultado',
      cuerpo: { dominio: { a: true } },
    });
    assert.deepEqual(
      peticionDePendiente({ accion: 'dominio', cursoId: 'python-desde-cero', leccionId: 'a', estudiar: true }, ids),
      { metodo: 'PUT', ruta: '/api/cursos/python-desde-cero/dominio/a', cuerpo: { estudiar: true } },
    );
    const sesion = { accion: 'crearSesion', sesion: 'local-2', cursoId: 'python-desde-cero', minutos: 10, audio: false, lecciones: ['a'] };
    assert.deepEqual(peticionDePendiente(sesion, ids), {
      metodo: 'POST',
      ruta: '/api/sesiones',
      cuerpo: { cursoId: 'python-desde-cero', minutos: 10, audio: false, lecciones: ['a'] },
    });
    assert.deepEqual(peticionDePendiente({ accion: 'completar', sesion: 'local-1', leccionId: 'a' }, ids), {
      metodo: 'PUT',
      ruta: '/api/sesiones/42/lecciones/a',
    });
    assert.deepEqual(peticionDePendiente({ accion: 'terminar', sesion: 'local-1', estado: 'completada' }, ids), {
      metodo: 'PATCH',
      ruta: '/api/sesiones/42',
      cuerpo: { estado: 'completada' },
    });
  });

  it('sin el id de la sesión en el servidor, lo que depende de ella no se puede enviar', () => {
    assert.equal(peticionDePendiente({ accion: 'completar', sesion: 'local-9', leccionId: 'a' }, ids), null);
    assert.equal(peticionDePendiente({ accion: 'terminar', sesion: 'local-9', estado: 'abandonada' }, ids), null);
  });

  it('se reintenta si no hay conexión o falla el servidor, y se descarta si el servidor lo rechaza', () => {
    assert.equal(queHacerConError({ codigo: 'sin_conexion', estado: 0 }), 'reintentar');
    assert.equal(queHacerConError({ codigo: 'base_datos_no_disponible', estado: 503 }), 'reintentar');
    assert.equal(queHacerConError({ codigo: 'interno', estado: 500 }), 'reintentar');
    // Con la sesión caducada se guarda para enviarlo al volver a entrar.
    assert.equal(queHacerConError({ codigo: 'sesion_no_valida', estado: 401 }), 'reintentar');
    assert.equal(queHacerConError({ codigo: 'lecciones_no_validas', estado: 422 }), 'descartar');
    assert.equal(queHacerConError({ codigo: 'sesion_terminada', estado: 409 }), 'descartar');
    assert.equal(queHacerConError({ codigo: 'sesion_no_encontrada', estado: 404 }), 'descartar');
    // Una respuesta que no es del backend (por ejemplo, una página HTML con 404) tampoco se reintenta.
    assert.equal(queHacerConError({ codigo: 'sin_conexion', estado: 404 }), 'descartar');
  });
});

describe('ids de sesión que se conservan', () => {
  it('solo los de los cambios pendientes y el de la sesión en curso', () => {
    const ids = { 'local-1': 1, 'local-2': 2, 'local-3': 3 };
    const pendientes = [{ accion: 'completar', sesion: 'local-2', leccionId: 'a' }, { accion: 'matricula', cursoId: 'c' }];
    assert.deepEqual(idsSesionEnUso(ids, pendientes, { idLocal: 'local-3' }), { 'local-2': 2, 'local-3': 3 });
    assert.deepEqual(idsSesionEnUso(ids, [], null), {});
  });
});

describe('qué cambio queda pendiente tras cada acción del estudio', () => {
  const base = {
    token: 'token-1',
    cursoId: 'python-desde-cero',
    testHecho: false,
    dominioTest: {},
    dominio: {},
    completadas: [],
    sesion: null,
    pendientes: [],
  };

  it('sin sesión en el servidor no queda nada pendiente: el progreso es solo del móvil', () => {
    const estado = estadoTrasTest({ ...base, token: null }, { a: true }, 'p1');
    assert.equal(estado.testHecho, true);
    assert.deepEqual(estado.pendientes, []);
    assert.equal(conPendiente({ token: null, pendientes: [] }, { accion: 'matricula' }, 'p1').pendientes.length, 0);
  });

  it('el test sustituye el dominio y queda pendiente su resultado', () => {
    const estado = estadoTrasTest({ ...base, dominio: { x: true } }, { a: true }, 'p1');
    assert.deepEqual(estado.dominio, { a: true });
    assert.deepEqual(estado.dominioTest, { a: true });
    assert.deepEqual(estado.pendientes, [{ id: 'p1', accion: 'test', cursoId: 'python-desde-cero', dominio: { a: true } }]);
  });

  it('estudiar igualmente y volver a saltar una lección', () => {
    const conTest = { ...base, testHecho: true, dominioTest: { a: true }, dominio: { a: true } };
    const estudiando = estadoTrasDominio(conTest, 'a', true, 'p1');
    assert.deepEqual(estudiando.dominio, {});
    assert.deepEqual(estudiando.pendientes, [
      { id: 'p1', accion: 'dominio', cursoId: 'python-desde-cero', leccionId: 'a', estudiar: true },
    ]);
    assert.deepEqual(estadoTrasDominio(estudiando, 'a', false, 'p2').dominio, { a: true });
    // Una lección que el test no dio por dominada no se puede saltar.
    assert.deepEqual(estadoTrasDominio(conTest, 'b', false, 'p2').dominio, { a: true });
  });

  it('una sesión: empezar, completar sus lecciones y terminar', () => {
    const plan = { pasos: [{ tipo: 'video', leccionId: 'a' }, { tipo: 'actividades', leccionId: 'a' }], minutos: 7 };
    const empezada = estadoAlEmpezarSesion(base, { minutos: 10, audio: true }, plan, 'local-1', 'p1');
    assert.equal(empezada.sesion.idLocal, 'local-1');
    assert.equal(empezada.sesion.indice, 0);
    assert.deepEqual(empezada.pendientes[0], {
      id: 'p1',
      accion: 'crearSesion',
      sesion: 'local-1',
      cursoId: 'python-desde-cero',
      minutos: 10,
      audio: true,
      lecciones: ['a'],
    });

    const completada = estadoAlCompletarLeccion(empezada, 'a', 'p2');
    assert.deepEqual(completada.completadas, ['a']);
    assert.deepEqual(completada.pendientes[1], { id: 'p2', accion: 'completar', sesion: 'local-1', leccionId: 'a' });
    // Un repaso de una lección ya completada también se envía, pero no se repite en la lista.
    const repaso = estadoAlCompletarLeccion(completada, 'a', 'p3');
    assert.deepEqual(repaso.completadas, ['a']);
    assert.equal(repaso.pendientes.length, 3);

    const terminada = estadoAlTerminarSesion(repaso, 'abandonada', 'p4');
    assert.equal(terminada.sesion, null);
    assert.deepEqual(terminada.pendientes[3], { id: 'p4', accion: 'terminar', sesion: 'local-1', estado: 'abandonada' });
  });

  it('empezar una sesión con otra a medias cierra la anterior como abandonada antes de crear la nueva', () => {
    const plan = { pasos: [{ tipo: 'video', leccionId: 'b' }, { tipo: 'actividades', leccionId: 'b' }], minutos: 7 };
    const aMedias = { ...base, sesion: { pasos: [], indice: 1, idLocal: 'local-1' } };
    const nueva = estadoAlEmpezarSesion(aMedias, { minutos: 10, audio: true }, plan, 'local-2', 'p2', 'p1');
    assert.equal(nueva.sesion.idLocal, 'local-2');
    assert.deepEqual(
      nueva.pendientes.map((p) => [p.id, p.accion, p.sesion, p.estado]),
      [
        ['p1', 'terminar', 'local-1', 'abandonada'],
        ['p2', 'crearSesion', 'local-2', undefined],
      ],
    );
    // Sin sesión en el servidor, solo se sustituye la sesión del móvil.
    const sinCuenta = estadoAlEmpezarSesion({ ...aMedias, token: null }, { minutos: 10, audio: true }, plan, 'local-2', 'p2', 'p1');
    assert.equal(sinCuenta.sesion.idLocal, 'local-2');
    assert.deepEqual(sinCuenta.pendientes, []);
    // Una sesión de antes de guardarse en el servidor (sin idLocal) no se envía.
    const antigua = estadoAlEmpezarSesion({ ...base, sesion: { pasos: [], indice: 0 } }, { minutos: 10, audio: true }, plan, 'local-2', 'p2', 'p1');
    assert.deepEqual(antigua.pendientes.map((p) => p.accion), ['crearSesion']);
  });

  it('una sesión de antes de guardarse en el servidor (sin idLocal) no envía nada al terminar ni al completar', () => {
    const antigua = { ...base, sesion: { pasos: [], indice: 0 } };
    assert.deepEqual(estadoAlCompletarLeccion(antigua, 'a', 'p1').pendientes, []);
    assert.deepEqual(estadoAlTerminarSesion(antigua, 'completada', 'p1').pendientes, []);
  });
});

describe('actividades a medias al ir al mentor', () => {
  const sesion = { pasos: [{ tipo: 'video', leccionId: 'a' }, { tipo: 'actividades', leccionId: 'a' }], indice: 1, idLocal: 'l1' };
  const datos = { leccionId: 'a', indice: 1, aciertos: 1, fallos: 0, resultado: { correcta: true }, respuesta: true };

  it('se guardan en la sesión, con el paso, y se recuperan al volver a ese mismo paso', () => {
    const estado = estadoConActividades({ sesion }, 1, datos);
    assert.deepEqual(estado.sesion.actividades, { paso: 1, ...datos });
    assert.deepEqual(actividadesGuardadas(estado, 1, 'a'), datos);
  });

  it('una sesión nueva no hereda las actividades de la anterior', () => {
    const conActividades = { ...estadoConActividades({ sesion, token: null }, 1, datos), cursoId: 'c' };
    const nueva = estadoAlEmpezarSesion(conActividades, { minutos: 10, audio: true }, { pasos: sesion.pasos, minutos: 7 }, 'l2', 'p1', 'p0');
    assert.equal(nueva.sesion.actividades, undefined);
    assert.equal(actividadesGuardadas(nueva, 1, 'a'), null);
  });

  it('no se recuperan en otro paso, de otra lección ni sin sesión', () => {
    const estado = estadoConActividades({ sesion }, 1, datos);
    assert.equal(actividadesGuardadas(estado, 3, 'a'), null);
    assert.equal(actividadesGuardadas(estado, 1, 'b'), null);
    assert.equal(actividadesGuardadas({ sesion: null }, 1, 'a'), null);
    // Sin sesión no se guarda nada.
    assert.deepEqual(estadoConActividades({ sesion: null }, 1, datos), { sesion: null });
  });
});
