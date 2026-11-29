// Personalidad del mentor, trato y datos que se envían a la IA.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  contextoIA,
  frasesMentor,
  historialIA,
  MENSAJES_DE_CONTEXTO,
  palabra,
  PERSONALIDADES,
  progresoIA,
  rutaSesion,
  TRATAMIENTOS,
  volverDesdeMentor,
} from '../../src/api/mentor.js';

describe('mentor', () => {
  it('cada personalidad tiene sus propias frases', () => {
    const atascos = PERSONALIDADES.map(({ id }) => frasesMentor(id, 'neutro').atasco);
    assert.equal(new Set(atascos).size, PERSONALIDADES.length);
  });

  it('respeta el trato elegido y el neutro no usa género', () => {
    assert.match(frasesMentor('amable', 'femenino').reintento, /Lista/);
    assert.match(frasesMentor('amable', 'masculino').reintento, /Listo/);
    for (const { id } of PERSONALIDADES) {
      assert.doesNotMatch(frasesMentor(id, 'neutro').reintento, /\blist[oa]\b/i);
    }
    assert.equal(palabra('desconocido', { neutro: 'n', femenino: 'f' }), 'n');
    assert.equal(TRATAMIENTOS.length, 3);
  });

  it('una personalidad desconocida usa la amable', () => {
    assert.deepEqual(frasesMentor('otra', 'neutro'), frasesMentor('amable', 'neutro'));
  });

  it('a la IA solo le llega si es menor, la personalidad y el trato: nunca datos de la cuenta ni la fecha', () => {
    const estado = {
      cuenta: { nombre: 'Lucía', email: 'lucia@acme.es', empresa: 'Acme' },
      fechaNacimiento: '1990-01-01',
      personalidadMentor: 'gracioso',
      tratamiento: 'femenino',
      alias: 'Rayo amable',
    };
    const contexto = contextoIA(estado);
    assert.deepEqual(Object.keys(contexto).sort(), ['esMenor', 'personalidad', 'tratamiento']);
    assert.ok(!JSON.stringify(contexto).match(/Lucía|acme|1990/i));
  });

  it('el progreso solo lleva identificadores de lecciones dominadas y completadas', () => {
    const progreso = progresoIA({ dominio: { a: true, b: false }, completadas: ['c'], alias: 'Rayo', cuenta: { email: 'x@y.es' } });
    assert.deepEqual(progreso, { dominadas: ['a'], completadas: ['c'] });
  });

  it('el mentor ve solo los últimos mensajes de la conversación, sin datos extra', () => {
    const mensajes = Array.from({ length: 12 }, (_, i) => ({ id: i, autor: i % 2 ? 'mentor' : 'alumno', texto: `m${i}`, proactivo: true }));
    const historial = historialIA(mensajes);
    assert.equal(historial.length, MENSAJES_DE_CONTEXTO);
    assert.deepEqual(historial.at(-1), { autor: 'mentor', texto: 'm11' });
    assert.deepEqual(Object.keys(historial[0]).sort(), ['autor', 'texto']);
  });
});

describe('volver desde el mentor', () => {
  const curso = 'python-desde-cero';
  const sesion = { pasos: [{}, {}, {}], indice: 2, idLocal: 'local-1' };

  it('abierto desde una sesión que sigue abierta, vuelve al paso en el que va', () => {
    const contexto = { leccionId: 'a', titulo: 'A', origen: `/curso/${curso}/sesion/1` };
    assert.deepEqual(volverDesdeMentor(contexto, { sesion }), { ruta: `/curso/${curso}/sesion/2`, texto: 'Volver a la sesión' });
    // También después de dejar de hablar de la lección: el origen se conserva.
    assert.deepEqual(volverDesdeMentor({ origen: `/curso/${curso}/sesion/1` }, { sesion }).texto, 'Volver a la sesión');
  });

  it('si la sesión ya no está abierta, no ofrece volver a ella', () => {
    assert.equal(volverDesdeMentor({ origen: `/curso/${curso}/sesion/1` }, { sesion: null }), null);
  });

  it('abierto desde una lección, vuelve a la lección', () => {
    const origen = `/curso/${curso}/leccion/a`;
    assert.deepEqual(volverDesdeMentor({ leccionId: 'a', titulo: 'A', origen }, { sesion: null }), {
      ruta: origen,
      texto: 'Volver a la lección',
    });
  });

  it('abierto desde Hoy, Progreso o Perfil, vuelve a esa pantalla aunque haya una sesión a medias', () => {
    assert.deepEqual(volverDesdeMentor({ origen: `/curso/${curso}/hoy` }, { sesion }), { ruta: `/curso/${curso}/hoy`, texto: 'Volver a Hoy' });
    assert.deepEqual(volverDesdeMentor({ origen: '/progreso' }, { sesion }), { ruta: '/progreso', texto: 'Volver a tu progreso' });
    assert.deepEqual(volverDesdeMentor({ origen: '/perfil' }, { sesion }), { ruta: '/perfil', texto: 'Volver al perfil' });
    assert.deepEqual(volverDesdeMentor({ origen: '/cursos' }, { sesion: null }), { ruta: '/cursos', texto: 'Volver a los cursos' });
  });

  it('abierto desde «¡Sesión completada!», vuelve a esa pantalla aunque la sesión ya esté cerrada', () => {
    const origen = `/curso/${curso}/sesion/fin`;
    assert.deepEqual(volverDesdeMentor({ origen }, { sesion: null }), { ruta: origen, texto: 'Volver' });
  });

  it('la ruta del paso en curso, como origen desde el vídeo o una pista del mentor', () => {
    assert.equal(rutaSesion({ cursoId: curso, sesion }), `/curso/${curso}/sesion/2`);
  });

  it('abierto desde la barra (sin origen) o desde el propio mentor, no hay botón de volver', () => {
    assert.equal(volverDesdeMentor(null, { sesion }), null);
    assert.equal(volverDesdeMentor({ leccionId: 'a', titulo: 'A' }, { sesion }), null);
    assert.equal(volverDesdeMentor({ origen: '/mentor' }, { sesion }), null);
  });
});
