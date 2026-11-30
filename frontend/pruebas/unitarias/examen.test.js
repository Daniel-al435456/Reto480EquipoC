// Test final del curso (H11, issue #78): opciones de cada pregunta y lecciones que repasar.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { leccionesParaRepasar, opcionesDePregunta } from '../../src/api/examen.js';

describe('opciones de una pregunta del test final', () => {
  it('las de tipo test responden con la posición de la opción, como espera el backend', () => {
    assert.deepEqual(opcionesDePregunta({ tipo: 'test', opciones: ['int', 'float'] }), [
      { texto: 'int', valor: 0 },
      { texto: 'float', valor: 1 },
    ]);
  });

  it('las de verdadero o falso responden con true o false', () => {
    assert.deepEqual(opcionesDePregunta({ tipo: 'vf' }), [
      { texto: 'Verdadero', valor: true },
      { texto: 'Falso', valor: false },
    ]);
  });

  it('no ofrece «No lo sé»: en el examen hay que elegir', () => {
    assert.ok(!opcionesDePregunta({ tipo: 'vf' }).some((o) => /no lo sé/i.test(o.texto)));
  });
});

describe('lecciones que repasar tras suspender', () => {
  const curso = {
    lecciones: [
      { id: 'a', titulo: 'Primera' },
      { id: 'b', titulo: 'Segunda' },
      { id: 'c', titulo: 'Tercera' },
    ],
  };

  it('van en el orden del curso, con su título', () => {
    assert.deepEqual(leccionesParaRepasar(curso, ['c', 'a']), [
      { id: 'a', titulo: 'Primera' },
      { id: 'c', titulo: 'Tercera' },
    ]);
  });

  it('ignora una lección que este móvil no conoce', () => {
    assert.deepEqual(leccionesParaRepasar(curso, ['x', 'b']), [{ id: 'b', titulo: 'Segunda' }]);
  });
});
