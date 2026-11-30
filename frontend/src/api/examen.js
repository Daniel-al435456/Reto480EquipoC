/*
 * Test final del curso (H11, issue #78). Reglas puras, sin React.
 * Las preguntas llegan del backend sin las respuestas, y es el backend quien corrige
 * (backend/app/servicios/examen.py). Aquí solo se decide cómo se ofrecen y qué se repasa.
 */

/** Opciones de una pregunta: la posición de la opción (test) o true/false (vf), como espera el backend. */
export function opcionesDePregunta(pregunta) {
  if (pregunta.tipo === 'vf') {
    return [
      { texto: 'Verdadero', valor: true },
      { texto: 'Falso', valor: false },
    ];
  }
  return pregunta.opciones.map((texto, valor) => ({ texto, valor }));
}

/** Lecciones de las preguntas falladas, en el orden del curso y con su título. */
export function leccionesParaRepasar(curso, ids) {
  const falladas = new Set(ids);
  return curso.lecciones.filter((l) => falladas.has(l.id)).map(({ id, titulo }) => ({ id, titulo }));
}
