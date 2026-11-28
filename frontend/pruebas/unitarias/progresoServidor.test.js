// Envío del progreso al servidor (issue #62): la lista de pendientes con un servidor falso. Comprueba el orden, los
// reintentos sin conexión, los rechazos, la sesión caducada, el cierre de sesión con un envío en marcha y que un
// progreso del servidor pedido antes de un cambio no lo deshace.
import assert from 'node:assert/strict';
import { after, describe, it } from 'node:test';
import { estadoTrasDominio } from '../../src/api/progreso.js';
import { accionesDeProgreso, AVISO_SIN_GUARDAR } from '../../src/hooks/progresoServidor.js';

const fetchOriginal = globalThis.fetch;
after(() => {
  globalThis.fetch = fetchOriginal;
});

const PROGRESO = { cursoId: 'c', testHecho: false, dominioTest: {}, dominio: {}, completadas: [] };

/**
 * Estado y servidor falsos. `responder(peticion)` devuelve la respuesta del servidor ({ metodo, ruta, cuerpo }) o lanza
 * un error si no hay conexión. setEstado aplica el cambio al momento.
 */
function preparar(inicial, responder) {
  const estadoActual = {
    current: { pendientes: [], idsSesion: {}, sesion: null, avisoGlobal: '', ...PROGRESO, ...inicial },
  };
  const setEstado = (cambio) => {
    estadoActual.current = typeof cambio === 'function' ? cambio(estadoActual.current) : cambio;
  };
  const peticiones = [];
  const caducadas = [];
  globalThis.fetch = async (ruta, opciones = {}) => {
    const peticion = { metodo: opciones.method, ruta, cuerpo: opciones.body ? JSON.parse(opciones.body) : undefined };
    peticiones.push(peticion);
    return responder(peticion);
  };
  const acciones = accionesDeProgreso({ estadoActual, setEstado, caducarSesion: () => caducadas.push(true) });
  const enviadas = () => peticiones.map((p) => `${p.metodo} ${p.ruta}`);
  return { estadoActual, setEstado, acciones, peticiones, caducadas, enviadas };
}

const json = (datos, status = 200) =>
  new Response(JSON.stringify(datos), { status, headers: { 'Content-Type': 'application/json' } });
const vacia = () => new Response(null, { status: 204 });
const sinConexion = () => {
  throw new TypeError('fetch failed');
};
/** Espera a que se cumpla una condición, dejando correr las promesas pendientes. */
async function esperar(condicion) {
  for (let i = 0; i < 100 && !condicion(); i++) await new Promise((resolver) => setImmediate(resolver));
  assert.ok(condicion(), 'La condición no se ha cumplido.');
}

const crearSesion = { id: 'p1', accion: 'crearSesion', sesion: 'local-1', cursoId: 'c', minutos: 10, audio: true, lecciones: ['a'] };
const completar = { id: 'p2', accion: 'completar', sesion: 'local-1', leccionId: 'a' };
const terminar = { id: 'p3', accion: 'terminar', sesion: 'local-1', estado: 'completada' };
const matricula = { id: 'p4', accion: 'matricula', cursoId: 'c' };

describe('envío de los cambios pendientes', () => {
  it('una lección hecha sin conexión se envía después, en orden y con el id que da el servidor a la sesión', async () => {
    let conexion = false;
    const { estadoActual, acciones, enviadas } = preparar(
      { token: 't1', pendientes: [crearSesion, completar, terminar], sesion: { idLocal: 'local-1' } },
      (peticion) => {
        if (!conexion) sinConexion();
        return peticion.metodo === 'POST' ? json({ id: 42 }, 201) : vacia();
      },
    );
    await acciones.enviarPendientes();
    assert.equal(estadoActual.current.pendientes.length, 3);
    assert.equal(estadoActual.current.avisoGlobal, AVISO_SIN_GUARDAR);

    conexion = true;
    await acciones.enviarPendientes();
    assert.deepEqual(enviadas().slice(1), ['POST /api/sesiones', 'PUT /api/sesiones/42/lecciones/a', 'PATCH /api/sesiones/42']);
    assert.deepEqual(estadoActual.current.pendientes, []);
    // El id se conserva mientras siga la sesión en curso, y el aviso se quita al haberlo enviado todo.
    assert.deepEqual(estadoActual.current.idsSesion, { 'local-1': 42 });
    assert.equal(estadoActual.current.avisoGlobal, '');
  });

  it('si el servidor rechaza un cambio, lo descarta y sigue; lo que dependía de esa sesión también se descarta', async () => {
    const { estadoActual, acciones, enviadas } = preparar({ token: 't1', pendientes: [crearSesion, completar, matricula] }, (p) =>
      p.metodo === 'POST' ? json({ error: 'lecciones_no_validas', mensaje: 'No' }, 422) : json(PROGRESO),
    );
    await acciones.enviarPendientes();
    assert.deepEqual(enviadas(), ['POST /api/sesiones', 'PUT /api/cursos/c/matricula']);
    assert.deepEqual(estadoActual.current.pendientes, []);
  });

  it('una respuesta que no es del backend (una página HTML) se descarta y no bloquea la lista', async () => {
    const test = { id: 'p5', accion: 'test', cursoId: 'c', dominio: {} };
    const { estadoActual, acciones, enviadas } = preparar({ token: 't1', pendientes: [matricula, test] }, (p) =>
      p.ruta.endsWith('/matricula') ? new Response('<html></html>', { status: 404 }) : json({ ...PROGRESO, testHecho: true }),
    );
    await acciones.enviarPendientes();
    assert.deepEqual(enviadas(), ['PUT /api/cursos/c/matricula', 'PUT /api/cursos/c/test/resultado']);
    assert.deepEqual(estadoActual.current.pendientes, []);
    assert.equal(estadoActual.current.avisoGlobal, '');
  });

  it('con la sesión caducada, para, la cierra y guarda los cambios para cuando vuelva a entrar', async () => {
    const { estadoActual, acciones, caducadas } = preparar({ token: 't1', pendientes: [matricula] }, () =>
      json({ error: 'sesion_no_valida', mensaje: '' }, 401),
    );
    await acciones.enviarPendientes();
    assert.equal(caducadas.length, 1);
    assert.deepEqual(estadoActual.current.pendientes, [matricula]);
    assert.equal(estadoActual.current.avisoGlobal, '');
  });

  it('un cambio hecho mientras se envía otro sale detrás, sin esperar al siguiente cambio', async () => {
    let soltar;
    const { setEstado, estadoActual, acciones, enviadas } = preparar({ token: 't1', pendientes: [matricula] }, (p) =>
      p.ruta.endsWith('/matricula') ? new Promise((resolver) => (soltar = () => resolver(json(PROGRESO)))) : json(PROGRESO),
    );
    const envio = acciones.enviarPendientes();
    await esperar(() => soltar);
    const test = { id: 'p5', accion: 'test', cursoId: 'c', dominio: {} };
    setEstado((e) => ({ ...e, pendientes: [...e.pendientes, test] }));
    const segundo = acciones.enviarPendientes();
    soltar();
    await Promise.all([envio, segundo]);
    assert.deepEqual(enviadas(), ['PUT /api/cursos/c/matricula', 'PUT /api/cursos/c/test/resultado']);
    assert.deepEqual(estadoActual.current.pendientes, []);
  });

  it('al volver a entrar, reenvía lo que se estaba enviando al cerrar sesión', async () => {
    let soltar;
    const { setEstado, estadoActual, acciones, peticiones } = preparar({ token: 't1', pendientes: [matricula] }, () =>
      soltar ? json(PROGRESO) : new Promise((resolver) => (soltar = () => resolver(json(PROGRESO)))),
    );
    const envio = acciones.enviarPendientes();
    await esperar(() => soltar);
    // Cierra sesión: el cambio se guarda con el progreso de la cuenta en el móvil (api/sesion.js, CAMPOS_PROGRESO).
    setEstado((e) => ({ ...e, token: null, pendientes: [] }));
    soltar();
    await envio;
    // Vuelve a entrar sin recargar la app y recupera el cambio guardado.
    setEstado((e) => ({ ...e, token: 't2', pendientes: [matricula] }));
    await acciones.enviarPendientes();
    assert.equal(peticiones.length, 2);
    assert.deepEqual(estadoActual.current.pendientes, []);
  });
});

describe('progreso traído del servidor', () => {
  it('no se junta si lo pidió antes de que el servidor recibiera un cambio', async () => {
    let soltarConsulta;
    const antiguo = { ...PROGRESO, testHecho: true, dominioTest: { a: true }, dominio: { a: true } };
    const { estadoActual, setEstado, acciones } = preparar(
      { token: 't1', testHecho: true, dominioTest: { a: true }, dominio: { a: true } },
      (p) =>
        p.metodo === 'GET'
          ? new Promise((resolver) => (soltarConsulta = () => resolver(json(antiguo))))
          : json({ ...antiguo, dominio: {} }),
    );
    const sincronizando = acciones.sincronizar();
    await esperar(() => soltarConsulta);
    // Mientras tanto, el alumno elige estudiar igualmente la lección y el servidor lo recibe.
    setEstado((e) => estadoTrasDominio(e, 'a', true, 'p6'));
    await acciones.enviarPendientes();
    soltarConsulta();
    await sincronizando;
    assert.deepEqual(estadoActual.current.dominio, {});
  });

  it('sin cambios por medio, trae lo del servidor', async () => {
    const { estadoActual, acciones } = preparar({ token: 't1' }, () => json({ ...PROGRESO, completadas: ['a'] }));
    await acciones.sincronizar();
    assert.deepEqual(estadoActual.current.completadas, ['a']);
  });
});
