// Certificado de curso completado (H10, issue #77): cuándo se ofrece, el código y el enlace de verificación.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  codigoConFormato,
  enlaceVerificacion,
  fechaCertificado,
  normalizarCodigo,
  opcionTestFinal,
} from '../../src/api/certificado.js';

const CODIGO = 'R480-7K3M-Q9XA-2BHD-W5TZ';

describe('cuándo se ofrecen el test final y el certificado', () => {
  it('con todas las lecciones superadas y conexión con la academia, se puede pedir', () => {
    assert.equal(opcionTestFinal(0, true), 'pedir');
  });

  it('sin backend (modo local) avisa de que necesita conexión, porque nadie podría verificarlo', () => {
    assert.equal(opcionTestFinal(0, false), 'sin_conexion');
  });

  it('con el test final aprobado, se ofrece ver el certificado directamente', () => {
    assert.equal(opcionTestFinal(0, true, true), 'certificado');
  });

  it('mientras no se sabe si lo aprobó (aún no ha respondido el servidor), se ofrece el test final', () => {
    assert.equal(opcionTestFinal(0, true, null), 'pedir');
  });

  it('con alguna lección pendiente no se ofrece', () => {
    assert.equal(opcionTestFinal(1, true), null);
    assert.equal(opcionTestFinal(3, false), null);
  });
});

describe('código del certificado', () => {
  it('acepta el código escrito a mano: en minúsculas y con espacios', () => {
    assert.equal(normalizarCodigo(` ${CODIGO.toLowerCase()} `), CODIGO);
    assert.equal(normalizarCodigo('r480 - 7k3m-q9xa-2bhd-w5tz'), CODIGO);
    assert.equal(normalizarCodigo(CODIGO.replaceAll('-', '')), CODIGO);
  });

  it('O vale por 0 e I o L por 1, como en base32 de Crockford', () => {
    assert.equal(normalizarCodigo('r480-o1il-0000-0000-000l'), 'R480-0111-0000-0000-0001');
  });

  it('solo da por bueno el formato R480 y cuatro grupos de base32 de Crockford', () => {
    assert.equal(codigoConFormato(CODIGO), true);
    assert.equal(codigoConFormato('R480-ILOU-0000-0000-0000'), false);
    assert.equal(codigoConFormato('R480-7K3M-Q9XA-2BHD'), false);
    assert.equal(codigoConFormato('X480-7K3M-Q9XA-2BHD-W5TZ'), false);
    assert.equal(codigoConFormato(''), false);
  });
});

describe('enlace de verificación', () => {
  it('lleva a la página pública de verificación de esta misma app', () => {
    assert.equal(
      enlaceVerificacion('https://reto480equipoc.netlify.app/', CODIGO),
      `https://reto480equipoc.netlify.app/#/verificar/${CODIGO}`,
    );
  });

  it('no arrastra la pantalla en la que está el alumno', () => {
    assert.equal(
      enlaceVerificacion('https://reto480equipoc.netlify.app/#/curso/python/certificado', CODIGO),
      `https://reto480equipoc.netlify.app/#/verificar/${CODIGO}`,
    );
  });
});

describe('fecha del certificado', () => {
  it('se escribe en español, con el mes en letra', () => {
    assert.equal(fechaCertificado('2026-11-30T09:00:00Z'), '30 de noviembre de 2026');
  });

  it('es la fecha de España, la vea quien la vea: a las 23:30 en Madrid sigue siendo ese día', () => {
    assert.equal(fechaCertificado('2026-11-30T22:30:00Z'), '30 de noviembre de 2026');
    assert.equal(fechaCertificado('2026-11-30T23:30:00Z'), '1 de diciembre de 2026');
  });
});
