// Pruebas en un navegador real del modo local (issue #57): la app compilada sin VITE_API_URL ("npm run build:local",
// en dist-local/). Sin backend, la cuenta solo existe en el dispositivo y nunca se llama a las rutas de cuenta.
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import { chromium, devices } from 'playwright';
import { cursos } from '../../src/api/datos.js';

process.env.DIST = fileURLToPath(new URL('../../dist-local/', import.meta.url));
const { arrancarServidor } = await import('./servidor.js');

let servidor;
let navegador;

before(async () => {
  servidor = await arrancarServidor();
  navegador = await chromium.launch();
});

after(async () => {
  await navegador?.close();
  await servidor?.parar();
});

const boton = (pagina, nombre) => pagina.getByRole('button', { name: nombre, exact: true });

describe('modo local, sin backend', () => {
  it('la cuenta se crea, se cierra, se vuelve a abrir y se elimina en el dispositivo, sin llamar al servidor', async () => {
    const contexto = await navegador.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
    const peticiones = [];
    contexto.on('request', (r) => r.url().includes('/api/') && peticiones.push(new URL(r.url()).pathname));
    const pagina = await contexto.newPage();
    const errores = [];
    pagina.on('pageerror', (e) => errores.push(e.message));
    await pagina.goto(servidor.url);

    await boton(pagina, 'Crear cuenta').click();
    await pagina.getByLabel('Empresa').fill('Acme Formación');
    await pagina.getByLabel('Nombre', { exact: true }).fill('Lucía');
    await pagina.getByLabel('Apellidos').fill('García Pérez');
    await pagina.getByLabel('Correo electrónico').fill('lucia@acme.es');
    await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
    await pagina.getByLabel(/política de privacidad/).check();
    await boton(pagina, 'Crear cuenta').last().click();
    await pagina.getByLabel('Fecha de nacimiento').fill('1990-05-10');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText('Elige un curso').waitFor();

    await pagina.goto(servidor.url + '#/perfil');
    await boton(pagina, 'Cerrar sesión').click();
    await boton(pagina, 'Iniciar sesión').click();
    await pagina.getByLabel('Correo electrónico').fill('lucia@acme.es');
    await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
    await boton(pagina, 'Iniciar sesión').click();
    await pagina.waitForFunction(() => location.hash === '#/cursos');

    await pagina.goto(servidor.url + '#/perfil/seguridad');
    await boton(pagina, 'Eliminar mi cuenta').click();
    await pagina.getByLabel('Escribe tu contraseña para confirmar').fill('otra1234');
    await boton(pagina, 'Sí, eliminar mi cuenta').click();
    await pagina.getByText('La contraseña no es correcta.').waitFor();
    await pagina.getByLabel('Escribe tu contraseña para confirmar').fill('clave1234');
    await boton(pagina, 'Sí, eliminar mi cuenta').click();
    await pagina.getByText('Aprende a tu ritmo.').waitFor();

    assert.deepEqual(peticiones.filter((ruta) => /\/api\/(cuenta|sesion)/.test(ruta)), []);
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('el test y las lecciones se guardan solo en el móvil, sin llamar al servidor', async () => {
    const contexto = await navegador.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
    const peticiones = [];
    contexto.on('request', (r) => r.url().includes('/api/') && peticiones.push(new URL(r.url()).pathname));
    const pagina = await contexto.newPage();
    const errores = [];
    pagina.on('pageerror', (e) => errores.push(e.message));
    await pagina.goto(servidor.url);

    await boton(pagina, 'Crear cuenta').click();
    await pagina.getByLabel('Empresa').fill('Acme Formación');
    await pagina.getByLabel('Nombre', { exact: true }).fill('Lucía');
    await pagina.getByLabel('Apellidos').fill('García Pérez');
    await pagina.getByLabel('Correo electrónico').fill('lucia@acme.es');
    await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
    await pagina.getByLabel(/política de privacidad/).check();
    await boton(pagina, 'Crear cuenta').last().click();
    await pagina.getByLabel('Fecha de nacimiento').fill('1990-05-10');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();

    await boton(pagina, 'Empezar el test').click();
    for (let indice = 0; indice < cursos[0].testInicial.length; indice++) {
      await pagina.getByLabel('No lo sé').check();
      await boton(pagina, indice === cursos[0].testInicial.length - 1 ? 'Ver resultado' : 'Siguiente').click();
    }
    const leccion = cursos[0].lecciones[0];
    await pagina.goto(servidor.url + `#/curso/${cursos[0].id}/leccion/${leccion.id}`);
    await pagina.getByRole('button', { name: /^Solo las actividades/ }).click();
    for (const [indice, actividad] of leccion.actividades.entries()) {
      // La opción es una etiqueta con aspecto de botón que tapa el input: se marca sin depender de eso.
      await pagina.getByLabel(actividad.correcta ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
      await boton(pagina, 'Comprobar').click();
      await boton(pagina, indice === leccion.actividades.length - 1 ? 'Terminar' : 'Siguiente actividad').click();
    }
    await boton(pagina, 'Continuar').click();
    await pagina.getByText('¡Sesión completada!').waitFor();

    const guardado = await pagina.evaluate(() => localStorage.getItem('reto480-estado-v5'));
    assert.match(guardado, new RegExp(`"completadas":\\["${leccion.id}"\\]`));
    assert.deepEqual(peticiones, []);
    assert.deepEqual(errores, []);
    await contexto.close();
  });
  it('al volver al paso 1 durante el alta no avisa de otra cuenta y recupera los datos, también la contraseña', async () => {
    const contexto = await navegador.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
    const pagina = await contexto.newPage();
    const errores = [];
    pagina.on('pageerror', (e) => errores.push(e.message));
    await pagina.goto(servidor.url);
    await boton(pagina, 'Crear cuenta').click();
    await pagina.getByLabel('Empresa').fill('Acme Formación');
    await pagina.getByLabel('Nombre', { exact: true }).fill('Lucía');
    await pagina.getByLabel('Apellidos').fill('García Pérez');
    await pagina.getByLabel('Correo electrónico').fill('lucia@acme.es');
    await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
    await pagina.getByLabel(/política de privacidad/).check();
    await boton(pagina, 'Crear cuenta').last().click();
    await pagina.getByText('¿Cuándo naciste?').waitFor();

    await boton(pagina, 'Volver').click();
    await pagina.getByRole('heading', { name: 'Crea tu cuenta' }).waitFor();
    assert.equal(await pagina.getByText(/Ya hay una cuenta en este móvil/).count(), 0);
    assert.equal(await pagina.getByLabel('Apellidos').inputValue(), 'García Pérez');
    assert.equal(await pagina.getByLabel('Contraseña', { exact: true }).inputValue(), 'clave1234');
    await boton(pagina, 'Continuar').click();
    await pagina.getByText('¿Cuándo naciste?').waitFor();

    // «Volver» desde el paso 1 corregido devuelve a la fecha de nacimiento, no a la bienvenida.
    await boton(pagina, 'Volver').click();
    await pagina.getByRole('heading', { name: 'Crea tu cuenta' }).waitFor();
    await boton(pagina, 'Volver').click();
    await pagina.getByText('¿Cuándo naciste?').waitFor();

    // Si llega a la bienvenida y elige crear otra cuenta, el formulario empieza vacío, sin la contraseña.
    await pagina.goto(servidor.url + '#/bienvenida');
    await boton(pagina, 'Crear otra cuenta').click();
    await pagina.getByRole('heading', { name: 'Crea tu cuenta' }).waitFor();
    assert.equal(await pagina.getByLabel('Apellidos').inputValue(), '');
    assert.equal(await pagina.getByLabel('Contraseña', { exact: true }).inputValue(), '');

    const guardado = await pagina.evaluate(() => JSON.stringify({ ...localStorage }));
    assert.ok(!guardado.includes('clave1234'), 'La contraseña no se guarda en el móvil.');
    const eventos = await pagina.evaluate(() => JSON.parse(localStorage.getItem('reto480-estado-v5')).eventos);
    assert.equal(eventos.filter((e) => e.tipo === 'cuenta_creada').length, 1);
    assert.deepEqual(errores, []);
    await contexto.close();
  });
  it('crear otra cuenta en el mismo móvil empieza de cero: pide la fecha y el consentimiento y no hereda nada', async () => {
    const contexto = await navegador.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
    const pagina = await contexto.newPage();
    const errores = [];
    pagina.on('pageerror', (e) => errores.push(e.message));
    await pagina.goto(servidor.url);
    const crear = async (nombre, email) => {
      await pagina.getByLabel('Empresa').fill('Acme Formación');
      await pagina.getByLabel('Nombre', { exact: true }).fill(nombre);
      await pagina.getByLabel('Apellidos').fill('García');
      await pagina.getByLabel('Correo electrónico').fill(email);
      await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
      await pagina.getByLabel(/política de privacidad/).check();
      await boton(pagina, 'Crear cuenta').last().click();
      await pagina.getByText('¿Cuándo naciste?').waitFor();
    };
    // Una adulta completa el alta, elige curso y cierra sesión.
    await boton(pagina, 'Crear cuenta').click();
    await crear('Ana', 'ana@acme.es');
    await pagina.getByLabel('Fecha de nacimiento').fill('1990-05-10');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await pagina.goto(servidor.url + '#/perfil');
    await boton(pagina, 'Cerrar sesión').click();

    // En el mismo móvil, un menor de 12 años crea otra cuenta: tiene que indicar su fecha y pedir el consentimiento.
    await boton(pagina, 'Crear otra cuenta').click();
    await pagina.getByText('Ya hay una cuenta en este móvil. Si creas otra, se borrarán sus datos y su progreso.').waitFor();
    await crear('Bruno', 'bruno@acme.es');
    const hace12 = new Date(Date.now() - 12 * 365.25 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await pagina.getByLabel('Fecha de nacimiento').fill(hace12);
    await boton(pagina, 'Continuar').click();
    await pagina.waitForFunction(() => location.hash === '#/consentimiento');
    const estado = await pagina.evaluate(() => JSON.parse(localStorage.getItem('reto480-estado-v5')));
    assert.equal(estado.cuenta.email, 'bruno@acme.es');
    assert.equal(estado.cursoId, null);
    assert.equal(estado.altaCompleta, false);
    assert.ok(!estado.eventos.some((e) => e.tipo === 'curso_abierto'), 'No hereda los eventos de la cuenta anterior.');
    assert.deepEqual(errores, []);
    await contexto.close();
  });
  it('un menor de 14 años que corrige el paso 1 conserva el consentimiento de su familia', async () => {
    const contexto = await navegador.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
    const pagina = await contexto.newPage();
    const errores = [];
    pagina.on('pageerror', (e) => errores.push(e.message));
    await pagina.goto(servidor.url);
    await boton(pagina, 'Crear cuenta').click();
    await pagina.getByLabel('Empresa').fill('Acme Formación');
    await pagina.getByLabel('Nombre', { exact: true }).fill('Bruno');
    await pagina.getByLabel('Apellidos').fill('García');
    await pagina.getByLabel('Correo electrónico').fill('bruno@acme.es');
    await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
    await pagina.getByLabel(/política de privacidad/).check();
    await boton(pagina, 'Crear cuenta').last().click();
    const hace12 = new Date(Date.now() - 12 * 365.25 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    await pagina.getByLabel('Fecha de nacimiento').fill(hace12);
    await boton(pagina, 'Continuar').click();
    await pagina.getByLabel('Correo de tu madre, padre o tutor legal').fill('familia@correo.es');
    await pagina.getByLabel(/da su consentimiento/).check();
    await boton(pagina, 'Continuar').click();
    await pagina.waitForFunction(() => location.hash === '#/alias');

    // Vuelve hasta el paso 1, corrige el nombre y sigue: no le vuelve a pedir el consentimiento.
    await boton(pagina, 'Volver').click(); // alias → consentimiento
    await boton(pagina, 'Volver').click(); // consentimiento → fecha de nacimiento
    await boton(pagina, 'Volver').click(); // fecha de nacimiento → paso 1
    await pagina.getByLabel('Nombre', { exact: true }).fill('Bruno Luis');
    await boton(pagina, 'Continuar').click();
    await pagina.getByText('¿Cuándo naciste?').waitFor();
    await boton(pagina, 'Continuar').click();
    await pagina.waitForFunction(() => location.hash === '#/alias');
    const estado = await pagina.evaluate(() => JSON.parse(localStorage.getItem('reto480-estado-v5')));
    assert.equal(estado.cuenta.nombre, 'Bruno Luis');
    assert.ok(estado.consentimientoFamilia, 'Se conserva el consentimiento de la familia.');
    assert.equal(estado.fechaNacimiento, hace12);
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});
