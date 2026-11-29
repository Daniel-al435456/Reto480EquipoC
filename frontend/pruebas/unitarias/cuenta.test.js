// Reglas de la cuenta: contraseñas y datos que solo puede cambiar la academia.
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  cambiosPermitidos,
  comprobarContrasena,
  datosInicialesRegistro,
  EMAIL_VALIDO,
  errorContrasena,
  nombreVisible,
  resumirContrasena,
} from '../../src/api/cuenta.js';

describe('contraseñas', () => {
  it('exige al menos 8 caracteres, con letras y números', () => {
    assert.ok(errorContrasena('corta1'));
    assert.ok(errorContrasena('solotexto'));
    assert.ok(errorContrasena('12345678'));
    assert.equal(errorContrasena('clave1234'), '');
  });

  it('nunca guarda la contraseña: guarda un resumen que no la contiene', async () => {
    const resumen = await resumirContrasena('clave1234');
    assert.ok(!resumen.includes('clave1234'));
    assert.ok(await comprobarContrasena('clave1234', resumen));
    assert.ok(!(await comprobarContrasena('clave12345', resumen)));
  });
});

describe('datos de la cuenta', () => {
  it('desde el perfil solo se cambian nombre, apellidos y puesto', () => {
    const cambios = {
      nombre: 'Lucía',
      apellidos: 'García',
      puesto: 'Ventas',
      email: 'otro@correo.es',
      empresa: 'Otra',
      hashContrasena: 'x',
    };
    assert.deepEqual(cambiosPermitidos(cambios), { nombre: 'Lucía', apellidos: 'García', puesto: 'Ventas' });
  });

  it('valida el formato del correo', () => {
    assert.ok(EMAIL_VALIDO.test('lucia@acme.es'));
    assert.ok(!EMAIL_VALIDO.test('lucia@acme'));
    assert.ok(!EMAIL_VALIDO.test('lucia acme.es'));
  });

  it('en modo anónimo se muestra el alias y no el nombre real', () => {
    const estado = { anonimo: true, alias: 'Rayo amable', cuenta: { nombre: 'Lucía', apellidos: 'García' } };
    assert.equal(nombreVisible(estado), 'Rayo amable');
    assert.equal(nombreVisible({ ...estado, anonimo: false }), 'Lucía García');
  });
});

describe('paso 1 del alta al volver desde la fecha de nacimiento o para cambiar el correo', () => {
  const cuenta = { empresa: 'Acme', nombre: 'Lucía', apellidos: 'García', email: 'lucia@acme.es', puesto: 'Ventas', creada: 'x' };
  const enAlta = { cuenta, sesionIniciada: true, altaCompleta: false };
  const vacio = { empresa: '', nombre: '', apellidos: '', email: '', contrasena: '', puesto: '' };

  it('sin cuenta, el formulario empieza vacío aunque haya una contraseña en memoria', () => {
    assert.deepEqual(datosInicialesRegistro({ cuenta: null }, 'clave1234', '/edad'), { datos: vacio, acepta: false, corrigiendo: false });
  });

  it('con el alta a medias y la corrección pedida, recupera lo que escribió, también la contraseña si sigue en memoria', () => {
    assert.deepEqual(datosInicialesRegistro(enAlta, 'clave1234', '/edad'), {
      datos: { empresa: 'Acme', nombre: 'Lucía', apellidos: 'García', email: 'lucia@acme.es', contrasena: 'clave1234', puesto: 'Ventas' },
      acepta: true,
      corrigiendo: true,
    });
  });

  it('si la contraseña ya no está en memoria (la app se recargó), hay que escribirla otra vez', () => {
    const { datos, corrigiendo } = datosInicialesRegistro(enAlta, null, '/edad');
    assert.equal(datos.contrasena, '');
    assert.equal(datos.nombre, 'Lucía');
    assert.equal(corrigiendo, true);
  });

  it('sin pedir la corrección (por ejemplo, «Crear otra cuenta» desde la bienvenida), empieza vacío', () => {
    assert.deepEqual(datosInicialesRegistro(enAlta, 'clave1234', null), { datos: vacio, acepta: false, corrigiendo: false });
  });

  it('con el alta ya terminada, empieza vacío: es una cuenta nueva', () => {
    for (const estado of [
      { cuenta, sesionIniciada: false, altaCompleta: true },
      { cuenta, sesionIniciada: true, altaCompleta: true },
    ]) {
      assert.deepEqual(datosInicialesRegistro(estado, 'clave1234', '/edad'), { datos: vacio, acepta: false, corrigiendo: false });
    }
  });
});
