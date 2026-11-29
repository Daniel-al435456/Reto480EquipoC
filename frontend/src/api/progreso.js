/*
 * Progreso del alumno en el servidor (issue #62): reglas puras, sin React, para las rutas del progreso del backend
 * (backend/README.md, "Progreso del alumno").
 *
 * - Los cambios se aplican en el móvil al momento y se envían al servidor desde una lista de pendientes, en orden.
 *   Si no hay conexión, se quedan en la lista y se reenvían más tarde (hooks/progresoServidor.js).
 * - Mientras quede algo por enviar, lo que diga el servidor no sustituye lo del móvil.
 * - El progreso hecho antes de guardarse en el servidor se queda solo en el móvil donde se hizo (docs/despliegue.md).
 */

/** Eventos de aprendizaje que admite el servidor (TipoEvento en backend/app/esquemas.py). */
const TIPOS_EVENTO = [
  'curso_abierto',
  'test_completado',
  'leccion_elegida',
  'sesion_iniciada',
  'video_iniciado',
  'contenido_completado',
  'actividad_respondida',
  'mentor_proactivo',
  'leccion_completada',
  'sesion_completada',
  'sesion_abandonada',
  'pregunta_mentor',
];

/** Datos que admite el servidor en los detalles de un evento (DetallesEvento en backend/app/esquemas.py). */
const CLAVES_DETALLE = [
  'cursoId',
  'formato',
  'senal',
  'minutos',
  'paso',
  'pasos',
  'aciertos',
  'total',
  'audio',
  'soloActividades',
  'repaso',
  'correcta',
];

/**
 * Cuerpo de POST /api/eventos para un evento de la app, o null si no se envía: los de la cuenta y la derivación a un
 * tutor (la registra el backend) se quedan en el móvil. La lección y la actividad van fuera de los detalles.
 */
export function eventoParaServidor(tipo, datos = {}) {
  if (!TIPOS_EVENTO.includes(tipo)) return null;
  if (tipo === 'sesion_iniciada' && (datos.cursoId == null || datos.minutos == null)) return null;
  const detalles = Object.fromEntries(
    CLAVES_DETALLE.filter((clave) => datos[clave] !== undefined && datos[clave] !== null).map((clave) => [clave, datos[clave]]),
  );
  const evento = { tipo };
  if (datos.leccionId) evento.leccionId = datos.leccionId;
  if (datos.actividadId) evento.preguntaId = datos.actividadId;
  if (typeof datos.correcta === 'boolean') evento.valor = datos.correcta ? 1 : 0;
  evento.detalles = detalles;
  return evento;
}

/** Lecciones de una sesión planificada (api/planificador.js), en orden y sin repetir. */
export function leccionesDelPlan(plan) {
  return [...new Set(plan.pasos.map((paso) => paso.leccionId))];
}

/**
 * Junta el progreso del servidor (GET /api/progreso, o la respuesta de una ruta del progreso) con el del móvil.
 *
 * - Sin curso en el servidor, se queda todo lo del móvil: es progreso de antes de guardarse en el servidor.
 * - Con cambios pendientes de enviar, también: el servidor aún no los tiene.
 * - Si en el servidor está en otro curso (lo cambió en otro móvil), pasa a ese curso y se descarta lo de este curso
 *   que solo estaba en el móvil: la sesión a medio hacer y los eventos.
 * - En el mismo curso, el test y el dominio son los del servidor si allí el test está hecho. Las lecciones completadas
 *   se suman, para no perder ninguna.
 */
export function mezclarProgreso(estado, servidor, { pendientes = 0 } = {}) {
  if (!servidor?.cursoId || pendientes > 0) return estado;
  if (servidor.cursoId !== estado.cursoId) {
    return {
      ...estado,
      cursoId: servidor.cursoId,
      testHecho: servidor.testHecho,
      dominioTest: servidor.dominioTest,
      dominio: servidor.dominio,
      completadas: servidor.completadas,
      // Lo mismo que se limpia al elegir otro curso en este móvil (useEstado.jsx, seleccionarCurso).
      sesion: null,
      contextoMentor: null,
      eventos: [],
      mentorNoLeido: false,
    };
  }
  const completadas = [...servidor.completadas, ...estado.completadas.filter((id) => !servidor.completadas.includes(id))];
  if (!servidor.testHecho) return { ...estado, completadas };
  return {
    ...estado,
    testHecho: true,
    dominioTest: servidor.dominioTest,
    dominio: servidor.dominio,
    completadas,
  };
}

const segmento = (texto) => encodeURIComponent(texto);

/**
 * La petición de un cambio pendiente: { metodo, ruta, cuerpo? }. `idsSesion` traduce el id de una sesión en el móvil
 * al que le dio el servidor. Si la sesión aún no tiene id en el servidor (no se pudo crear), devuelve null.
 */
export function peticionDePendiente(pendiente, idsSesion = {}) {
  const curso = `/api/cursos/${segmento(pendiente.cursoId ?? '')}`;
  const sesion = idsSesion[pendiente.sesion];
  switch (pendiente.accion) {
    case 'matricula':
      return { metodo: 'PUT', ruta: `${curso}/matricula` };
    case 'test':
      return { metodo: 'PUT', ruta: `${curso}/test/resultado`, cuerpo: { dominio: pendiente.dominio } };
    case 'dominio':
      return { metodo: 'PUT', ruta: `${curso}/dominio/${segmento(pendiente.leccionId)}`, cuerpo: { estudiar: pendiente.estudiar } };
    case 'crearSesion': {
      const { cursoId, minutos, audio, lecciones } = pendiente;
      return { metodo: 'POST', ruta: '/api/sesiones', cuerpo: { cursoId, minutos, audio, lecciones } };
    }
    case 'completar':
      return sesion ? { metodo: 'PUT', ruta: `/api/sesiones/${sesion}/lecciones/${segmento(pendiente.leccionId)}` } : null;
    case 'terminar':
      return sesion ? { metodo: 'PATCH', ruta: `/api/sesiones/${sesion}`, cuerpo: { estado: pendiente.estado } } : null;
    default:
      return null;
  }
}

/**
 * Qué hacer con un cambio cuyo envío ha fallado ({ codigo, estado } de ErrorCuenta). Se reintenta si no hay conexión
 * (estado 0), si falla el servidor (500 o más) o si la sesión ha caducado (se envía al volver a entrar). Cualquier otro
 * rechazo se descarta, aunque la respuesta no sea del backend (una página HTML): reenviarlo daría el mismo error.
 */
export function queHacerConError(error) {
  const estado = error?.estado ?? 0;
  if (estado === 0 || estado >= 500 || error?.codigo === 'sesion_no_valida') return 'reintentar';
  return 'descartar';
}

/** Ids de sesión que aún hacen falta: los de los cambios pendientes y el de la sesión en curso. */
export function idsSesionEnUso(idsSesion, pendientes, sesion) {
  const enUso = new Set([...pendientes.map((p) => p.sesion), sesion?.idLocal].filter(Boolean));
  return Object.fromEntries(Object.entries(idsSesion).filter(([local]) => enUso.has(local)));
}

/*
 * Cómo cambia el estado con cada acción del estudio. Con sesión en el servidor (token), además se añade el cambio a la
 * lista de pendientes con el id `id`; sin ella, el progreso es solo del móvil.
 */

/** Añade un cambio a la lista de pendientes si hay sesión en el servidor. */
export function conPendiente(estado, pendiente, id) {
  if (!estado.token) return estado;
  return { ...estado, pendientes: [...(estado.pendientes ?? []), { id, ...pendiente }] };
}

/** Resultado del test inicial: sustituye el dominio, también lo que el alumno eligió estudiar igualmente. */
export function estadoTrasTest(estado, dominio, id) {
  const siguiente = { ...estado, testHecho: true, dominio, dominioTest: dominio };
  return conPendiente(siguiente, { accion: 'test', cursoId: estado.cursoId, dominio }, id);
}

/** Estudiar igualmente un tema que el test dio por dominado, o volver a saltarlo (solo si el test lo dio por dominado). */
export function estadoTrasDominio(estado, leccionId, estudiar, id) {
  const dominio = { ...estado.dominio };
  if (estudiar) delete dominio[leccionId];
  else if (estado.dominioTest?.[leccionId]) dominio[leccionId] = true;
  return conPendiente({ ...estado, dominio }, { accion: 'dominio', cursoId: estado.cursoId, leccionId, estudiar }, id);
}

/**
 * Empieza una sesión de estudio. `idLocal` la identifica en el móvil hasta que el servidor le dé su id. Si había otra a
 * medias (el alumno salió por la barra), antes se cierra como abandonada, con el cambio pendiente `idAbandono`.
 */
export function estadoAlEmpezarSesion(estado, modo, plan, idLocal, id, idAbandono) {
  const { minutos, audio } = modo;
  const previo = estado.sesion ? estadoAlTerminarSesion(estado, 'abandonada', idAbandono) : estado;
  const siguiente = { ...previo, modo, sesion: { ...plan, indice: 0, idLocal } };
  const lecciones = leccionesDelPlan(plan);
  const cambio = { accion: 'crearSesion', sesion: idLocal, cursoId: estado.cursoId, minutos, audio, lecciones };
  return conPendiente(siguiente, cambio, id);
}

/** Termina la sesión ('completada' o 'abandonada'). Una de antes de guardarse en el servidor no tiene idLocal. */
export function estadoAlTerminarSesion(estado, estadoSesion, id) {
  const siguiente = { ...estado, sesion: null };
  const idLocal = estado.sesion?.idLocal;
  return idLocal ? conPendiente(siguiente, { accion: 'terminar', sesion: idLocal, estado: estadoSesion }, id) : siguiente;
}

/** Completa una lección. Si ya estaba completada (un repaso), también se envía: queda en la sesión del servidor. */
export function estadoAlCompletarLeccion(estado, leccionId, id) {
  const nueva = !estado.completadas.includes(leccionId);
  const siguiente = nueva ? { ...estado, completadas: [...estado.completadas, leccionId] } : estado;
  const idLocal = estado.sesion?.idLocal;
  return idLocal ? conPendiente(siguiente, { accion: 'completar', sesion: idLocal, leccionId }, id) : siguiente;
}

/*
 * Actividades a medias de un paso de la sesión. Se guardan en la sesión para retomarlas si el alumno va al mentor y
 * vuelve (la pantalla se cierra al salir): en qué actividad va, aciertos, fallos y la respuesta ya comprobada.
 */

/** Guarda las actividades del paso `paso` de la sesión en curso. Sin sesión, no hace nada. */
export function estadoConActividades(estado, paso, datos) {
  if (!estado.sesion) return estado;
  return { ...estado, sesion: { ...estado.sesion, actividades: { paso, ...datos } } };
}

/** Las actividades guardadas de ese paso y esa lección, o null si no hay (o son de otro paso). */
export function actividadesGuardadas(estado, paso, leccionId) {
  const guardadas = estado.sesion?.actividades;
  if (!guardadas || guardadas.paso !== paso || guardadas.leccionId !== leccionId) return null;
  const { paso: _paso, ...datos } = guardadas;
  return datos;
}
