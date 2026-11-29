/*
 * Personalidad del mentor y forma de dirigirse al alumno. El alumno las elige en el alta o en su perfil.
 * Con backend, ambas se envían al agente Mentor para que redacte con ese tono; sin backend, se usan aquí
 * para las respuestas de ejemplo. No son datos personales identificativos.
 */

import { esMenor } from './edad.js';
import { coincide } from './rutas.js';

export const PERSONALIDADES = [
  { id: 'amable', nombre: 'Amable', descripcion: 'Paciente y cercano. Te explica con calma.' },
  { id: 'motivador', nombre: 'Motivador', descripcion: 'Te anima y celebra cada avance.' },
  { id: 'gracioso', nombre: 'Gracioso', descripcion: 'Explica con humor y algún que otro "cuac".' },
  { id: 'estricto', nombre: 'Estricto', descripcion: 'Directo y sin rodeos. Te pide un poco más.' },
];

export const TRATAMIENTOS = [
  { id: 'femenino', nombre: 'Femenino', ejemplo: '¿Lista para empezar?' },
  { id: 'masculino', nombre: 'Masculino', ejemplo: '¿Listo para empezar?' },
  { id: 'neutro', nombre: 'Neutro', ejemplo: '¿Te parece si empezamos?' },
];

export const PERSONALIDAD_INICIAL = 'amable';
export const TRATAMIENTO_INICIAL = 'neutro';

/** Elige la palabra según el tratamiento: palabra('femenino', { femenino: 'lista', masculino: 'listo', neutro: 'a punto' }). */
export function palabra(tratamiento, formas) {
  return formas[tratamiento] ?? formas.neutro;
}

/**
 * Frases con las que el mentor abre y cierra sus mensajes según su personalidad y el tratamiento.
 * Las usan las respuestas de ejemplo mientras no hay backend.
 */
export function frasesMentor(personalidad = PERSONALIDAD_INICIAL, tratamiento = TRATAMIENTO_INICIAL) {
  const listo = palabra(tratamiento, { femenino: '¿Lista para intentarlo otra vez?', masculino: '¿Listo para intentarlo otra vez?', neutro: '¿Lo intentamos otra vez?' });
  const frases = {
    amable: {
      atasco: 'Veo que este tema se te está resistiendo, es normal. Te lo cuento de otra forma:',
      respuesta: 'Te lo explico:',
      aclarar: 'Buena pregunta. ¿Me dices de qué tema es?',
      cierre: 'Si quieres, lo repasamos juntos en la lección.',
      reintento: listo,
    },
    motivador: {
      atasco: '¡Vas por buen camino! Un tropiezo es parte de aprender. Míralo así:',
      respuesta: '¡Buena pregunta!',
      aclarar: '¡Me encanta que preguntes! ¿De qué tema es?',
      cierre: '¡Tú puedes con esto!',
      reintento: listo,
    },
    gracioso: {
      atasco: 'Cuac, este tema se ha puesto rebelde. Vamos a domarlo:',
      respuesta: 'Cuac, esta me la sé:',
      aclarar: 'Cuac, me he perdido. ¿De qué tema hablamos?',
      cierre: 'Y si no queda claro, te lo repito hasta que lo entienda hasta mi pato de goma.',
      reintento: listo,
    },
    estricto: {
      atasco: 'Dos fallos en el mismo tema. Repasa esto con atención:',
      respuesta: 'Respuesta corta:',
      aclarar: 'Concreta: ¿de qué tema es la duda?',
      cierre: 'Repasa la lección y haz las actividades otra vez.',
      reintento: palabra(tratamiento, { femenino: 'Cuando estés lista, inténtalo de nuevo.', masculino: 'Cuando estés listo, inténtalo de nuevo.', neutro: 'Cuando puedas, inténtalo de nuevo.' }),
    },
  };
  return frases[personalidad] ?? frases[PERSONALIDAD_INICIAL];
}

/**
 * Lo único del alumno que se envía a la IA junto a su consulta: si es menor, la personalidad elegida para el mentor
 * y el tratamiento. Nunca el nombre, el correo, la empresa ni la fecha de nacimiento (SPEC §6).
 */
export function contextoIA(estado) {
  return {
    esMenor: esMenor(estado),
    personalidad: estado.personalidadMentor ?? PERSONALIDAD_INICIAL,
    tratamiento: estado.tratamiento ?? TRATAMIENTO_INICIAL,
  };
}

/**
 * Progreso del alumno para el mentor: qué lecciones domina y cuáles ha completado. Solo identificadores de
 * lecciones del curso, para que pueda decirle qué le falta o qué viene después. No es un dato personal.
 */
export function progresoIA(estado) {
  return {
    dominadas: Object.keys(estado.dominio ?? {}).filter((id) => estado.dominio[id]),
    completadas: estado.completadas ?? [],
  };
}

/** Mensajes que el mentor ve de la conversación anterior para no perder el hilo. */
export const MENSAJES_DE_CONTEXTO = 8;

/** Los últimos mensajes de la conversación, como los espera el backend: { autor, texto }. */
export function historialIA(mensajes) {
  return mensajes
    .filter((m) => m.autor === 'alumno' || m.autor === 'mentor')
    .slice(-MENSAJES_DE_CONTEXTO)
    .map((m) => ({ autor: m.autor, texto: m.texto.slice(0, 1500) }));
}

/** Ruta del paso de la sesión en curso, como origen del mentor cuando se abre desde el vídeo o una pista. */
export const rutaSesion = (estado) => `/curso/${estado.cursoId}/sesion/${estado.sesion?.indice ?? 0}`;

/** Texto del botón de volver según la pantalla desde la que se abrió el mentor. */
const VOLVER_A = [
  ['/curso/:cursoId/leccion/:leccionId', 'Volver a la lección'],
  ['/curso/:cursoId/hoy', 'Volver a Hoy'],
  ['/progreso', 'Volver a tu progreso'],
  ['/perfil', 'Volver al perfil'],
  ['/cursos', 'Volver a los cursos'],
  // «¡Sesión completada!»: se ve aunque la sesión ya esté cerrada.
  ['/curso/:cursoId/sesion/fin', 'Volver'],
];

/**
 * Adónde lleva el botón de volver del mentor: { ruta, texto }, o null si no hay que mostrarlo.
 * `contexto.origen` es la pantalla desde la que se abrió (botón flotante, vídeo o pista del mentor); desde la pestaña
 * de la barra no hay origen. A una sesión solo se vuelve si sigue abierta, y al paso en el que va.
 */
export function volverDesdeMentor(contexto, estado) {
  const origen = contexto?.origen;
  if (!origen) return null;
  const enSesion = coincide('/curso/:cursoId/sesion/:paso', origen);
  if (enSesion && enSesion.paso !== 'fin') {
    if (!estado.sesion) return null;
    return { ruta: `/curso/${enSesion.cursoId}/sesion/${estado.sesion.indice}`, texto: 'Volver a la sesión' };
  }
  const destino = VOLVER_A.find(([patron]) => coincide(patron, origen));
  return destino ? { ruta: origen, texto: destino[1] } : null;
}
