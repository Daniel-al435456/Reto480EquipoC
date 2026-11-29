/*
 * Envío del progreso al servidor (issue #62), para useEstado.jsx. Las reglas son funciones puras de api/progreso.js,
 * con sus pruebas; aquí se coordinan con las peticiones. Sin React, para poder probarlo (pruebas/unitarias).
 *
 * - Cada cambio del progreso se aplica en el móvil y se añade a `pendientes`. Se envían de uno en uno y en orden: si
 *   no hay conexión, se paran, se avisa y se reintentan al abrir la app, al volver a ella o con el siguiente cambio.
 * - Si el servidor rechaza un cambio, se descarta: reenviarlo daría el mismo error.
 * - Al cerrar sesión, lo pendiente se guarda con el progreso de esa cuenta en el móvil y se envía cuando vuelva a
 *   entrar desde aquí.
 * - Los eventos de aprendizaje se envían aparte y, si fallan, se pierden: son un registro, no progreso.
 */
import { enviarProgresoServidor, obtenerProgresoServidor } from '../api/cliente.js';
import {
  estadoAlCompletarLeccion,
  estadoAlEmpezarSesion,
  estadoAlTerminarSesion,
  estadoConActividades,
  estadoTrasDominio,
  estadoTrasTest,
  eventoParaServidor,
  idsSesionEnUso,
  mezclarProgreso,
  peticionDePendiente,
  queHacerConError,
} from '../api/progreso.js';

export const AVISO_SIN_GUARDAR =
  'Tu progreso está guardado en este móvil. Lo guardaremos en tu cuenta cuando vuelva la conexión.';

/** Identificador de un cambio pendiente o de una sesión en el móvil. */
export const nuevoId = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

/**
 * estadoActual: referencia al estado de este momento (useRef). setEstado: el de useState. caducarSesion: la de
 * hooks/sesionServidor.js, para cuando el servidor dice que la sesión ha caducado.
 */
export function accionesDeProgreso({ estadoActual, setEstado, caducarSesion }) {
  /** Envío en curso (una promesa) y si hay que volver a mirar la lista al terminarlo. */
  let enCurso = null;
  let otraVez = false;
  /** Cambios que el servidor ya ha recibido. Con un progreso del servidor pedido antes, no se mezcla. */
  let recibidos = 0;
  /**
   * Cambios ya enviados e ids de sesión recién recibidos, que el estado puede no tener guardados todavía. Son de la
   * sesión `tokenDeLaLista`: con otra (al volver a entrar), se olvidan.
   */
  let tokenDeLaLista = null;
  const enviados = new Set();
  let idsRecibidos = {};

  /** Quita un cambio de la lista y, si el servidor respondió con el progreso, lo junta con el del móvil. */
  const retirar = (token, id, { idsSesion = {}, progreso = null } = {}) => {
    recibidos += 1;
    setEstado((e) => {
      if (e.token !== token) return e;
      const pendientes = e.pendientes.filter((p) => p.id !== id);
      const ids = idsSesionEnUso({ ...e.idsSesion, ...idsSesion }, pendientes, e.sesion);
      const siguiente = { ...e, pendientes, idsSesion: ids };
      return progreso ? mezclarProgreso(siguiente, progreso, { pendientes: pendientes.length }) : siguiente;
    });
  };

  const avisar = (token) => setEstado((e) => (e.token === token ? { ...e, avisoGlobal: AVISO_SIN_GUARDAR } : e));
  const quitarAviso = () =>
    setEstado((e) => (e.avisoGlobal === AVISO_SIN_GUARDAR ? { ...e, avisoGlobal: '' } : e));

  /** Envía un cambio y lo retira de la lista. Devuelve false si hay que parar (sin conexión o sesión caducada). */
  const enviarUno = async (token, pendiente, idsSesion) => {
    const peticion = peticionDePendiente(pendiente, { ...idsSesion, ...idsRecibidos });
    if (!peticion) {
      // Depende de una sesión que el servidor no llegó a crear.
      enviados.add(pendiente.id);
      retirar(token, pendiente.id);
      return true;
    }
    let respuesta;
    try {
      respuesta = await enviarProgresoServidor(peticion);
    } catch (error) {
      if (queHacerConError(error) === 'reintentar') {
        if (error.codigo === 'sesion_no_valida') caducarSesion(error.token);
        else avisar(token);
        return false;
      }
      respuesta = null;
    }
    enviados.add(pendiente.id);
    if (pendiente.accion === 'crearSesion' && Number.isInteger(respuesta?.id)) {
      idsRecibidos[pendiente.sesion] = respuesta.id;
      retirar(token, pendiente.id, { idsSesion: { [pendiente.sesion]: respuesta.id } });
    } else {
      // Un rechazo, una sesión sin id (lo que dependa de ella se descartará) o un cambio con su respuesta.
      retirar(token, pendiente.id, { progreso: respuesta?.cursoId !== undefined ? respuesta : null });
    }
    return true;
  };

  const recorrerLista = async () => {
    do {
      otraVez = false;
      for (;;) {
        const { token, pendientes, idsSesion } = estadoActual.current;
        if (!token) return;
        if (token !== tokenDeLaLista) {
          tokenDeLaLista = token;
          enviados.clear();
          idsRecibidos = {};
        }
        const pendiente = pendientes.find((p) => !enviados.has(p.id));
        if (!pendiente) break;
        if (!(await enviarUno(token, pendiente, idsSesion))) return;
      }
    } while (otraVez);
    quitarAviso();
  };

  /** Envía los cambios pendientes en orden. Si ya se están enviando, espera a que termine y vuelve a mirar la lista. */
  const enviarPendientes = () => {
    if (enCurso) {
      otraVez = true;
      return enCurso;
    }
    enCurso = recorrerLista().finally(() => {
      enCurso = null;
    });
    return enCurso;
  };

  /** Trae el progreso del servidor y lo junta con el del móvil. */
  const actualizarDesdeServidor = async () => {
    const tokenUsado = estadoActual.current.token;
    if (!tokenUsado) return;
    const recibidosAntes = recibidos;
    try {
      const progreso = await obtenerProgresoServidor();
      // Si mientras tanto el servidor ha recibido un cambio, esta respuesta puede ser de antes: se espera a la próxima.
      if (recibidos !== recibidosAntes) return;
      setEstado((e) =>
        e.token === tokenUsado ? mezclarProgreso(e, progreso, { pendientes: e.pendientes.length }) : e,
      );
    } catch (error) {
      if (error.codigo === 'sesion_no_valida') caducarSesion(error.token);
      // Sin conexión, el móvil sigue con lo que tiene.
    }
  };

  return {
    enviarPendientes,

    /** Al entrar, al abrir la app y al volver a ella: envía lo pendiente y después trae lo del servidor. */
    sincronizar: async () => {
      await enviarPendientes();
      await actualizarDesdeServidor();
    },

    /** Envía un evento de aprendizaje, si hay sesión y el servidor lo admite. Si falla, no pasa nada. */
    enviarEvento: (tipo, datos) => {
      const evento = estadoActual.current.token ? eventoParaServidor(tipo, datos) : null;
      if (evento) enviarProgresoServidor({ metodo: 'POST', ruta: '/api/eventos', cuerpo: evento }).catch(() => {});
    },
  };
}

/**
 * Acciones del estudio para useEstado.jsx: test, dominio, sesiones y lecciones completadas. Cambian el estado del móvil
 * y, con sesión, añaden el cambio a la lista de pendientes (api/progreso.js).
 */
export function accionesDeEstudio(setEstado) {
  return {
    guardarTest: (dominio) => setEstado((e) => estadoTrasTest(e, dominio, nuevoId())),
    /** El alumno decide estudiar (o volver a saltarse) un tema que el test marcó como dominado. */
    estudiarIgualmente: (leccionId, estudiar) =>
      setEstado((e) => estadoTrasDominio(e, leccionId, estudiar, nuevoId())),
    empezarSesion: (modo, plan) =>
      setEstado((e) => estadoAlEmpezarSesion(e, modo, plan, nuevoId(), nuevoId(), nuevoId())),
    /** estadoSesion: 'completada' o 'abandonada'. */
    terminarSesion: (estadoSesion = 'completada') =>
      setEstado((e) => estadoAlTerminarSesion(e, estadoSesion, nuevoId())),
    completarLeccion: (leccionId) => setEstado((e) => estadoAlCompletarLeccion(e, leccionId, nuevoId())),
    /** Actividades a medias de un paso, para retomarlas al volver del mentor. Solo en el móvil. */
    guardarActividades: (paso, datos) => setEstado((e) => estadoConActividades(e, paso, datos)),
  };
}
