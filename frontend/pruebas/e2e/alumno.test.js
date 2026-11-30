// Pruebas de extremo a extremo en un navegador real (Chromium, tamaño de móvil) sobre la versión compilada.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { gzipSync } from 'node:zlib';
import { chromium, devices } from 'playwright';
import { cursos } from '../../src/api/datos.js';
import { arrancarServidor, DIST } from './servidor.js';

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

/** Banco del test final del backend simulado (H11). */
const BANCO_EXAMEN = Array.from({ length: 20 }, (_, i) => ({
  id: `final-${i}`,
  leccionId: cursos[0].lecciones[i].id,
  enunciado: `Afirmación ${i + 1} del test final`,
  correcta: i % 2 === 0,
}));

/**
 * Datos del backend simulado. Dos móviles (contextos) que comparten estos datos ven el mismo servidor.
 * Con `caido`, las rutas del progreso fallan como si no hubiera conexión.
 */
function datosDelServidor() {
  return {
    cuentas: new Map(), // email → { perfil, contrasena }
    tokens: new Map(), // token → email
    progreso: new Map(), // email → { actual, cursos: { [cursoId]: progreso }, sesiones: Map(id → sesión) }
    siguienteToken: 1,
    siguienteSesion: 1,
    certificados: new Map(), // código → { codigo, email, cursoId, cursoTitulo, nombreCompleto, emitidoEn }
    aprobados: new Set(), // `${email}|${cursoId}` con el test final aprobado
    intentos: new Map(), // id → { email, cursoId, respondido }
    siguienteIntento: 1,
    caido: false,
  };
}

/**
 * Backend simulado (issues #57 y #62): responde como las rutas de cuenta (#55) y de progreso (#60) del backend, con
 * los datos en memoria. Guarda cada petición para comprobar qué envía la app.
 */
async function servidorDeCuentas(contexto, datos = datosDelServidor()) {
  const { cuentas, tokens } = datos;
  const peticiones = [];
  const responder = (route, estado, json) =>
    estado === 204 ? route.fulfill({ status: 204 }) : route.fulfill({ status: estado, json });
  const error = (route, estado, codigo) => responder(route, estado, { error: codigo, mensaje: codigo });
  const abrirSesion = (email) => {
    const token = `token-${datos.siguienteToken++}`;
    tokens.set(token, email);
    return { token, perfil: cuentas.get(email).perfil };
  };
  const emailDe = (route) => tokens.get((route.request().headers().authorization ?? '').replace('Bearer ', ''));
  const registrar = (route) => {
    const peticion = route.request();
    const cuerpo = peticion.postData() ? peticion.postDataJSON() : null;
    peticiones.push({ metodo: peticion.method(), ruta: new URL(peticion.url()).pathname, cuerpo, cabeceras: peticion.headers() });
    return cuerpo;
  };
  const crear = (datos) => {
    const { contrasena, consentimientoFamilia, privacidadAceptada, ...resto } = datos;
    const perfil = {
      puesto: '',
      anonimo: true,
      mentorIA: true,
      personalidadMentor: 'amable',
      tratamiento: 'neutro',
      ...resto,
      email: resto.email.toLowerCase(),
      consentimientoFamiliaEn: consentimientoFamilia ? '2026-11-27T10:00:00+00:00' : null,
      creadoEn: '2026-11-27T10:00:00+00:00',
    };
    cuentas.set(perfil.email, { perfil, contrasena });
    return perfil.email;
  };

  await contexto.route('**/api/cuenta', (route) => {
    const cuerpo = registrar(route);
    const metodo = route.request().method();
    if (metodo === 'POST') {
      if (cuentas.has(cuerpo.email.toLowerCase())) return error(route, 409, 'email_registrado');
      return responder(route, 201, abrirSesion(crear(cuerpo)));
    }
    const email = emailDe(route);
    if (!email) return error(route, 401, 'sesion_no_valida');
    const cuenta = cuentas.get(email);
    if (metodo === 'GET') return responder(route, 200, cuenta.perfil);
    if (metodo === 'PATCH') {
      Object.assign(cuenta.perfil, cuerpo);
      return responder(route, 200, cuenta.perfil);
    }
    if (cuerpo?.contrasena !== cuenta.contrasena) return error(route, 403, 'contrasena_incorrecta');
    cuentas.delete(email);
    for (const [token, dueno] of tokens) if (dueno === email) tokens.delete(token);
    return responder(route, 204);
  });
  await contexto.route('**/api/cuenta/contrasena', (route) => {
    const cuerpo = registrar(route);
    const email = emailDe(route);
    if (!email) return error(route, 401, 'sesion_no_valida');
    if (cuerpo.actual !== cuentas.get(email).contrasena) return error(route, 403, 'contrasena_incorrecta');
    cuentas.get(email).contrasena = cuerpo.nueva;
    return responder(route, 204);
  });
  await contexto.route('**/api/sesion', (route) => {
    const cuerpo = registrar(route);
    if (route.request().method() === 'DELETE') {
      tokens.delete((route.request().headers().authorization ?? '').replace('Bearer ', ''));
      return responder(route, 204);
    }
    const cuenta = cuentas.get(cuerpo.email.toLowerCase());
    if (!cuenta || cuenta.contrasena !== cuerpo.contrasena) return error(route, 401, 'credenciales_incorrectas');
    return responder(route, 200, abrirSesion(cuerpo.email.toLowerCase()));
  });

  // Progreso del alumno (#60), por alumno y por curso.
  const progresoDe = (email) => {
    if (!datos.progreso.has(email)) datos.progreso.set(email, { actual: null, cursos: {}, sesiones: new Map() });
    return datos.progreso.get(email);
  };
  const delCurso = (progreso, cursoId) =>
    (progreso.cursos[cursoId] ??= { testHecho: false, dominioTest: {}, dominio: {}, completadas: [] });
  const progresoEn = (progreso, cursoId) => ({ cursoId, ...structuredClone(delCurso(progreso, cursoId)) });
  const SIN_CURSO = { cursoId: null, testHecho: false, dominioTest: {}, dominio: {}, completadas: [] };
  /** Registra la petición, comprueba la sesión y llama a `atender(progreso, cuerpo, partes de la ruta)`. */
  const conAlumno = (route, atender) => {
    const cuerpo = registrar(route);
    if (datos.caido) return route.abort('failed');
    const email = emailDe(route);
    if (!email) return error(route, 401, 'sesion_no_valida');
    const partes = new URL(route.request().url()).pathname.split('/').filter(Boolean);
    return atender(progresoDe(email), cuerpo, partes);
  };

  await contexto.route('**/api/progreso', (route) =>
    conAlumno(route, (progreso) =>
      responder(route, 200, progreso.actual ? progresoEn(progreso, progreso.actual) : SIN_CURSO),
    ),
  );
  await contexto.route('**/api/cursos/*/matricula', (route) =>
    conAlumno(route, (progreso, _cuerpo, [, , cursoId]) => {
      progreso.actual = cursoId;
      return responder(route, 200, progresoEn(progreso, cursoId));
    }),
  );
  await contexto.route('**/api/cursos/*/test/resultado', (route) =>
    conAlumno(route, (progreso, cuerpo, [, , cursoId]) => {
      const dominadas = Object.fromEntries(Object.entries(cuerpo.dominio).filter(([, domina]) => domina));
      Object.assign(delCurso(progreso, cursoId), { testHecho: true, dominioTest: dominadas, dominio: { ...dominadas } });
      progreso.actual = cursoId;
      return responder(route, 200, progresoEn(progreso, cursoId));
    }),
  );
  await contexto.route('**/api/cursos/*/dominio/*', (route) =>
    conAlumno(route, (progreso, cuerpo, [, , cursoId, , leccionId]) => {
      const curso = delCurso(progreso, cursoId);
      if (cuerpo.estudiar) delete curso.dominio[leccionId];
      else if (curso.dominioTest[leccionId]) curso.dominio[leccionId] = true;
      return responder(route, 200, progresoEn(progreso, cursoId));
    }),
  );
  await contexto.route('**/api/sesiones', (route) =>
    conAlumno(route, (progreso, cuerpo) => {
      for (const sesion of progreso.sesiones.values()) if (sesion.estado === 'en_curso') sesion.estado = 'abandonada';
      const id = datos.siguienteSesion++;
      progreso.sesiones.set(id, { cursoId: cuerpo.cursoId, estado: 'en_curso', lecciones: cuerpo.lecciones });
      progreso.actual = cuerpo.cursoId;
      return responder(route, 201, { id });
    }),
  );
  await contexto.route('**/api/sesiones/*', (route) =>
    conAlumno(route, (progreso, cuerpo, [, , id]) => {
      const sesion = progreso.sesiones.get(Number(id));
      if (!sesion) return error(route, 404, 'sesion_no_encontrada');
      sesion.estado = cuerpo.estado;
      return responder(route, 204);
    }),
  );
  await contexto.route('**/api/sesiones/*/lecciones/*', (route) =>
    conAlumno(route, (progreso, _cuerpo, [, , id, , leccionId]) => {
      const sesion = progreso.sesiones.get(Number(id));
      if (!sesion?.lecciones.includes(leccionId)) return error(route, 404, 'leccion_no_encontrada');
      const { completadas } = delCurso(progreso, sesion.cursoId);
      if (!completadas.includes(leccionId)) completadas.push(leccionId);
      return responder(route, 204);
    }),
  );
  await contexto.route('**/api/eventos', (route) => conAlumno(route, () => responder(route, 204)));
  // Certificado (H10): se emite con todas las lecciones superadas, uno por alumno y curso; verificarlo es público.
  await contexto.route('**/api/cursos/*/certificado', (route) =>
    conAlumno(route, (progreso, _cuerpo, [, , cursoId]) => {
      const email = emailDe(route);
      const existente = [...datos.certificados.values()].find((c) => c.email === email && c.cursoId === cursoId);
      const { email: _, ...publico } = existente ?? {};
      if (existente) return responder(route, 200, publico);
      const curso = cursos.find((c) => c.id === cursoId);
      if (!datos.aprobados.has(`${email}|${cursoId}`)) return error(route, 409, 'examen_no_aprobado');
      const { nombre, apellidos } = cuentas.get(email).perfil;
      const codigo = `R480-AAAA-BBBB-CCCC-${String(datos.certificados.size).padStart(4, '0')}`;
      const certificado = { codigo, cursoId, cursoTitulo: curso.titulo, nombreCompleto: `${nombre} ${apellidos}`, completadoEn: '2026-11-29T17:00:00Z', emitidoEn: '2026-11-30T09:00:00Z' };
      datos.certificados.set(codigo, { ...certificado, email });
      return responder(route, 201, certificado);
    }),
  );
  // Test final (H11): 20 de verdadero o falso; la correcta es «Verdadero» en las pares. Se aprueba con 10.
  await contexto.route('**/api/cursos/*/examen', (route) =>
    conAlumno(route, (progreso, _cuerpo, [, , cursoId]) => {
      const email = emailDe(route);
      if (datos.aprobados.has(`${email}|${cursoId}`)) return error(route, 409, 'examen_ya_aprobado');
      const { dominio, completadas } = delCurso(progreso, cursoId);
      const curso = cursos.find((c) => c.id === cursoId);
      if (!curso.lecciones.every((l) => dominio[l.id] || completadas.includes(l.id))) {
        return error(route, 409, 'lecciones_pendientes');
      }
      const intentoId = datos.siguienteIntento++;
      datos.intentos.set(intentoId, { email, cursoId, respondido: false });
      const preguntas = BANCO_EXAMEN.map(({ id, enunciado }) => ({ id, tipo: 'vf', enunciado }));
      return responder(route, 201, { intentoId, preguntas, aprobadoCon: 10 });
    }),
  );
  await contexto.route('**/api/examenes/*/respuestas', (route) =>
    conAlumno(route, (_progreso, cuerpo, [, , id]) => {
      const intento = datos.intentos.get(Number(id));
      if (!intento || intento.email !== emailDe(route)) return error(route, 404, 'intento_no_encontrado');
      if (intento.respondido) return error(route, 409, 'intento_ya_respondido');
      intento.respondido = true;
      const falladas = BANCO_EXAMEN.filter((p) => cuerpo.respuestas[p.id] !== p.correcta);
      const aciertos = BANCO_EXAMEN.length - falladas.length;
      const aprobado = aciertos >= 10;
      if (aprobado) {
        datos.aprobados.add(`${intento.email}|${intento.cursoId}`);
        delCurso(_progreso, intento.cursoId).testFinalAprobado = true;
      }
      return responder(route, 200, {
        aciertos,
        total: BANCO_EXAMEN.length,
        aprobado,
        aprobadoCon: 10,
        leccionesARepasar: [...new Set(falladas.map((p) => p.leccionId))],
      });
    }),
  );
  await contexto.route('**/api/certificados/*', (route) => {
    registrar(route);
    const codigo = decodeURIComponent(new URL(route.request().url()).pathname.split('/').pop());
    if (codigo === 'R480-0000-0000-0000-0BAD') return error(route, 409, 'certificado_no_valido');
    const certificado = datos.certificados.get(codigo);
    if (!certificado) return error(route, 404, 'certificado_no_encontrado');
    const { codigo: c, nombreCompleto, cursoTitulo, completadoEn, emitidoEn } = certificado;
    return responder(route, 200, { codigo: c, nombreCompleto, cursoTitulo, completadoEn, emitidoEn });
  });

  return { cuentas, tokens, peticiones, crear, datos };
}

/**
 * Abre la app en un móvil nuevo, sin datos guardados, y recoge los errores de JavaScript. Con `datos` usa el mismo
 * backend simulado que otro móvil.
 */
async function abrir({ datos } = {}) {
  const contexto = await navegador.newContext({ ...devices['Pixel 7'], serviceWorkers: 'block' });
  const servidorCuentas = await servidorDeCuentas(contexto, datos);
  const pagina = await contexto.newPage();
  const errores = [];
  pagina.on('pageerror', (e) => errores.push(e.message));
  await pagina.goto(servidor.url);
  await pagina.getByText('Aprende a tu ritmo.').waitFor();
  return { contexto, pagina, errores, servidorCuentas };
}

const estadoGuardado = (pagina) => pagina.evaluate(() => localStorage.getItem('reto480-estado-v5') ?? '');
/** Todo lo que la app ha guardado en este móvil, con todas sus claves. */
const todoLoGuardado = (pagina) =>
  pagina.evaluate(() => Object.keys(localStorage).map((clave) => `${clave}=${localStorage.getItem(clave)}`).join('\n'));

/** Espera a que una condición de la prueba (no de la página) se cumpla, como mucho 3 segundos. */
async function esperarCondicion(condicion) {
  for (let intento = 0; intento < 30; intento++) {
    if (condicion()) return;
    await new Promise((resolver) => setTimeout(resolver, 100));
  }
  assert.fail('La condición no se ha cumplido a tiempo.');
}

const ruta = (pagina) => pagina.evaluate(() => location.hash.replace(/^#/, ''));
const boton = (pagina, nombre) => pagina.getByRole('button', { name: nombre, exact: true });

/** Crea una cuenta y la lleva hasta el paso de la edad. */
async function crearCuenta(pagina) {
  await boton(pagina, 'Crear cuenta').click();
  await pagina.getByLabel('Empresa').fill('Acme Formación');
  await pagina.getByLabel('Nombre', { exact: true }).fill('Lucía');
  await pagina.getByLabel('Apellidos').fill('García Pérez');
  await pagina.getByLabel('Correo electrónico').fill('lucia@acme.es');
  await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
  await pagina.getByLabel(/política de privacidad/).check();
  await pagina.getByRole('button', { name: 'Crear cuenta' }).last().click();
  await pagina.getByText('¿Cuándo naciste?').waitFor();
}

/** Indica la fecha de nacimiento (AAAA-MM-DD) y continúa. */
async function indicarNacimiento(pagina, fecha) {
  await pagina.getByLabel('Fecha de nacimiento').fill(fecha);
  await boton(pagina, 'Continuar').click();
}

/** Completa el alta de un alumno adulto. En las preferencias se puede elegir el mentor. */
async function completarAlta(pagina, { personalidad, tratamiento } = {}) {
  await crearCuenta(pagina);
  await indicarNacimiento(pagina, '1990-05-10');
  await pagina.getByText('¿Cómo quieres que te llamemos?').waitFor();
  await boton(pagina, 'Continuar').click();
  await pagina.getByText('Hazla a tu medida').waitFor();
  // El pie fijo con el botón puede tapar las opciones: se pulsan sin depender de la posición en pantalla.
  if (personalidad) await pagina.getByRole('radio', { name: new RegExp(`^${personalidad}`) }).dispatchEvent('click');
  if (tratamiento) await pagina.getByRole('radio', { name: tratamiento, exact: true }).dispatchEvent('click');
  await boton(pagina, 'Empezar a aprender').click();
  await pagina.getByText('Elige un curso').waitFor();
}

/** Inicia sesión desde la bienvenida. */
async function entrar(pagina, email, contrasena) {
  // En un móvil donde aún no se ha entrado, la bienvenida ofrece "Ya tengo cuenta" en lugar de "Iniciar sesión".
  await pagina.getByRole('button', { name: /^(Iniciar sesión|Ya tengo cuenta)$/ }).first().click();
  await pagina.getByLabel('Correo electrónico').fill(email);
  await pagina.getByLabel('Contraseña', { exact: true }).fill(contrasena);
  await boton(pagina, 'Iniciar sesión').click();
}

async function cerrarSesion(pagina) {
  await pagina.goto(servidor.url + '#/perfil');
  await boton(pagina, 'Cerrar sesión').click();
  await pagina.getByText('Aprende a tu ritmo.').waitFor();
}

/** Hace el test inicial del curso respondiendo «No lo sé» a todo. */
async function hacerTest(pagina) {
  await boton(pagina, 'Empezar el test').click();
  for (let indice = 0; indice < cursos[0].testInicial.length; indice++) {
    await pagina.getByLabel('No lo sé').check();
    await boton(pagina, indice === cursos[0].testInicial.length - 1 ? 'Ver resultado' : 'Siguiente').click();
  }
  await pagina.getByRole('heading', { name: 'Tu punto de partida' }).waitFor();
}

/** Completa la primera lección del curso con «Solo las actividades», acertándolas todas. */
async function completarPrimeraLeccion(pagina) {
  const leccion = cursos[0].lecciones[0];
  await pagina.goto(servidor.url + `#/curso/${cursos[0].id}/leccion/${leccion.id}`);
  await pagina.getByRole('button', { name: /^Solo las actividades/ }).click();
  for (const [indice, actividad] of leccion.actividades.entries()) {
    assert.equal(actividad.tipo, 'vf');
    // La opción es una etiqueta con aspecto de botón que tapa el input: se marca sin depender de eso.
    await pagina.getByLabel(actividad.correcta ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
    await boton(pagina, 'Comprobar').click();
    await boton(pagina, indice === leccion.actividades.length - 1 ? 'Terminar' : 'Siguiente actividad').click();
  }
  await boton(pagina, 'Continuar').click();
  await pagina.getByText('¡Sesión completada!').waitFor();
}

describe('alta del alumno', () => {
  it('el registro marca los campos obligatorios vacíos', async () => {
    const { contexto, pagina, errores } = await abrir();
    await boton(pagina, 'Crear cuenta').click();
    await pagina.getByRole('button', { name: 'Crear cuenta' }).last().click();
    assert.equal(await pagina.locator('[aria-invalid="true"]').count() >= 5, true);
    assert.equal(await ruta(pagina), '/registro');
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('un adulto completa el alta en cuatro pasos y llega al catálogo', async () => {
    const { contexto, pagina, errores } = await abrir();
    await completarAlta(pagina);
    assert.equal(await ruta(pagina), '/cursos');
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('un menor de 14 años necesita el consentimiento de su familia para continuar', async () => {
    const { contexto, pagina } = await abrir();
    await crearCuenta(pagina);
    await indicarNacimiento(pagina, '2015-03-01');
    await pagina.getByText('Necesitamos el permiso de tu familia').waitFor();
    await pagina.goto(servidor.url + '#/progreso');
    await pagina.waitForTimeout(300);
    assert.equal(await ruta(pagina), '/consentimiento');
    await contexto.close();
  });
});

describe('contenido del curso', () => {
  it('muestra en la lección el contenido recibido desde la API', async () => {
    const { contexto, pagina, errores } = await abrir();
    const curso = structuredClone(cursos[0]);
    curso.lecciones[0].titulo = 'Lección enviada por API';
    curso.lecciones[0].duracionVideo = 9;
    curso.lecciones[0].resumen = 'Resumen enviado por API';
    curso.lecciones[0].actividades[0].enunciado = 'Actividad enviada por API';
    delete curso.testInicial;
    let detalleSolicitado = false;

    await pagina.route('**/salud', (route) =>
      route.fulfill({ json: { estado: 'ok', servicio: 'prueba', version: 'test' } }),
    );
    await pagina.route('**/api/cursos', (route) =>
      route.fulfill({
        json: {
          cursos: [
            {
              id: curso.id,
              titulo: curso.titulo,
              descripcion: curso.descripcion,
              nivel: curso.nivel,
              numeroLecciones: curso.lecciones.length,
            },
          ],
        },
      }),
    );
    await pagina.route('**/api/cursos/python-desde-cero/test', (route) =>
      route.fulfill({
        json: {
          preguntas: cursos[0].testInicial.map(({ id, leccionId, enunciado, opciones }) => ({
            id,
            leccionId,
            enunciado,
            opciones,
          })),
        },
      }),
    );
    await pagina.route('**/api/cursos/python-desde-cero/test/evaluacion', (route) =>
      route.fulfill({ json: { dominio: {}, mensaje: 'Empezamos por el principio.', redactadoPorIa: false } }),
    );
    await pagina.route('**/api/cursos/python-desde-cero/lecciones', (route) => {
      detalleSolicitado = true;
      return route.fulfill({ json: curso });
    });

    await completarAlta(pagina);
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await boton(pagina, 'Empezar el test').click();
    for (let indice = 0; indice < cursos[0].testInicial.length; indice++) {
      await pagina.getByLabel('No lo sé').check();
      await boton(pagina, indice === cursos[0].testInicial.length - 1 ? 'Ver resultado' : 'Siguiente').click();
    }
    await pagina.getByRole('heading', { name: 'Tu punto de partida' }).waitFor();
    await pagina.getByText('Lección enviada por API', { exact: true }).waitFor();

    await pagina.evaluate(() => {
      location.hash = '#/progreso';
    });
    await pagina.getByRole('heading', { name: 'Tu recorrido' }).waitFor();
    await pagina.getByText('Lección enviada por API', { exact: true }).waitFor();
    await boton(pagina, 'Continuar con Lección enviada por API').click();
    await pagina.getByText('Resumen rápido', { exact: true }).waitFor();
    await boton(pagina, 'Empezar · 3 min').click();
    await pagina.getByText('Resumen enviado por API', { exact: true }).waitFor();
    await boton(pagina, 'Continuar con las actividades').click();
    await pagina.getByText('Actividad enviada por API', { exact: true }).waitFor();

    assert.equal(detalleSolicitado, true);
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});

describe('alta: fecha de nacimiento', () => {
  it('no acepta una fecha de nacimiento futura', async () => {
    const { contexto, pagina } = await abrir();
    await crearCuenta(pagina);
    await indicarNacimiento(pagina, '2099-01-01');
    await pagina.getByText('La fecha no puede ser posterior a hoy.').waitFor();
    assert.equal(await ruta(pagina), '/edad');
    await contexto.close();
  });
});

describe('mentor', () => {
  it('responde con la personalidad y el trato elegidos en el alta', async () => {
    const { contexto, pagina, errores } = await abrir();
    await completarAlta(pagina, { personalidad: 'Gracioso', tratamiento: 'Femenino' });
    await pagina.goto(servidor.url + '#/mentor');
    await pagina.locator('#pregunta-mentor').fill('¿Qué es una variable?');
    await pagina.keyboard.press('Enter');
    // El texto aparece letra a letra; el lector de pantalla recibe la respuesta completa desde el principio.
    await pagina.getByText(/Cuac, esta me la sé/).first().waitFor({ state: 'attached', timeout: 15000 });
    // Sin IA, la respuesta es de respaldo y la app lo dice; nunca se marca como redactada con IA.
    await pagina.getByText(/Respuesta automática: la IA no está disponible/).first().waitFor();
    assert.equal(await pagina.getByText('Redactado con IA').count(), 0);
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('con IA, envía la conversación y el progreso y abre la lección que propone', async () => {
    const { contexto, pagina, errores } = await abrir();
    const enviados = [];
    await pagina.route('**/salud', (route) =>
      route.fulfill({ json: { estado: 'ok', servicio: 'prueba', version: 'test' } }),
    );
    await pagina.route('**/api/mentor/mensaje', (route) => {
      enviados.push(route.request().postDataJSON());
      return route.fulfill({
        json: {
          texto: 'Ábrela y prueba el ejemplo del minuto 1.',
          derivado: false,
          leccionId: 'que-es-un-if',
          leccionTitulo: 'Qué es una condicional (if)',
          redactadoPorIa: true,
        },
      });
    });
    await completarAlta(pagina, { personalidad: 'Estricto', tratamiento: 'Masculino' });
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await pagina.goto(servidor.url + '#/mentor');
    for (const pregunta of ['No entiendo las condicionales', 'Dame otro ejemplo']) {
      await pagina.locator('#pregunta-mentor').fill(pregunta);
      await pagina.keyboard.press('Enter');
      await pagina.getByText('Ábrela y prueba el ejemplo del minuto 1.').last().waitFor({ state: 'attached' });
      await pagina.waitForFunction(() => !document.querySelector('[aria-label="El mentor está escribiendo"]'));
    }
    assert.equal(enviados.length, 2);
    assert.equal(enviados[1].texto, 'Dame otro ejemplo');
    assert.equal(enviados[1].personalidad, 'estricto');
    assert.equal(enviados[1].tratamiento, 'masculino');
    assert.deepEqual(Object.keys(enviados[1].progreso).sort(), ['completadas', 'dominadas']);
    assert.deepEqual(
      enviados[1].historial.slice(-2).map((m) => m.autor),
      ['alumno', 'mentor'],
    );
    assert.ok(!JSON.stringify(enviados).match(/Lucía|lucia@acme|Acme/));
    await pagina.getByText('Redactado con IA').first().waitFor();
    assert.equal(await pagina.getByText(/Respuesta automática/).count(), 0);
    await pagina.getByRole('button', { name: 'Ir a «Qué es una condicional (if)»' }).last().click();
    await pagina.waitForFunction(() => location.hash === '#/curso/python-desde-cero/leccion/que-es-un-if');
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});

describe('cuenta y sesión', () => {
  it('el correo y la empresa no se pueden editar, y la edad no se puede volver a elegir', async () => {
    const { contexto, pagina } = await abrir();
    await completarAlta(pagina);
    await pagina.goto(servidor.url + '#/perfil/cuenta');
    await pagina.getByText('Datos de la cuenta').waitFor();
    assert.equal(await pagina.getByLabel('Empresa').count(), 0);
    assert.equal(await pagina.getByLabel('Correo electrónico').count(), 0);
    assert.equal(await pagina.getByLabel('Nombre', { exact: true }).count(), 1);
    for (const destino of ['/edad', '/consentimiento', '/preferencias', '/registro']) {
      await pagina.goto(servidor.url + '#' + destino);
      await pagina.waitForTimeout(200);
      assert.notEqual(await ruta(pagina), destino, destino);
    }
    await contexto.close();
  });

  it('sin sesión no se ve nada privado y la contraseña incorrecta se rechaza', async () => {
    const { contexto, pagina } = await abrir();
    await completarAlta(pagina);
    await pagina.goto(servidor.url + '#/perfil');
    await boton(pagina, 'Cerrar sesión').click();
    await pagina.getByText('Aprende a tu ritmo.').waitFor();
    await pagina.goto(servidor.url + '#/progreso');
    await pagina.waitForTimeout(200);
    assert.equal(await ruta(pagina), '/bienvenida');
    await boton(pagina, 'Iniciar sesión').click();
    await pagina.getByLabel('Correo electrónico').fill('lucia@acme.es');
    await pagina.getByLabel('Contraseña', { exact: true }).fill('otra1234');
    await boton(pagina, 'Iniciar sesión').click();
    await pagina.getByText('El correo o la contraseña no son correctos.').waitFor();
    await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
    await boton(pagina, 'Iniciar sesión').click();
    await pagina.waitForFunction(() => location.hash === '#/cursos');
    await contexto.close();
  });
});

describe('PWA, accesibilidad y rendimiento', () => {
  it('funciona sin conexión una vez cargada', async () => {
    const contexto = await navegador.newContext(devices['Pixel 7']);
    const pagina = await contexto.newPage();
    await pagina.goto(servidor.url);
    // Espera a que el service worker esté activo y haya guardado la app; después recarga para que la controle.
    await pagina.evaluate(() => navigator.serviceWorker.ready.then(() => true));
    await pagina.reload();
    await pagina.waitForFunction(() => navigator.serviceWorker.controller !== null, null, { timeout: 10000 });
    await contexto.setOffline(true);
    await pagina.reload();
    await pagina.getByText('Aprende a tu ritmo.').waitFor();
    await contexto.close();
  });

  it('cada pantalla pública tiene un solo h1 y no hay botones ni campos sin nombre', async () => {
    const { contexto, pagina } = await abrir();
    for (const destino of ['/bienvenida', '/registro', '/entrar', '/legal/privacidad', '/verificar']) {
      await pagina.goto(servidor.url + '#' + destino);
      await pagina.waitForTimeout(200);
      const revision = await pagina.evaluate(() => ({
        h1: document.querySelectorAll('h1').length,
        botonesSinNombre: [...document.querySelectorAll('button')].filter(
          (b) => !b.textContent.trim() && !b.getAttribute('aria-label'),
        ).length,
        camposSinEtiqueta: [...document.querySelectorAll('input:not([type=hidden])')].filter(
          (i) => !i.labels?.length && !i.getAttribute('aria-label'),
        ).length,
      }));
      assert.deepEqual(revision, { h1: 1, botonesSinNombre: 0, camposSinEtiqueta: 0 }, destino);
    }
    await contexto.close();
  });

  it('el JavaScript inicial pesa menos de 200 KB comprimido (carga en 4G)', () => {
    const carpeta = join(DIST, 'assets');
    const total = readdirSync(carpeta)
      .filter((f) => f.endsWith('.js'))
      .reduce((suma, f) => suma + gzipSync(readFileSync(join(carpeta, f))).length, 0);
    assert.ok(total < 200 * 1024, `${Math.round(total / 1024)} KB`);
  });
});

describe('vídeo por trozos', () => {
  it('el vídeo se para al final del trozo de la lección y se puede volver a ver', async () => {
    const { contexto, pagina, errores } = await abrir();
    // Reproductor de YouTube simulado: informa del tiempo como el de verdad y anota las órdenes que recibe.
    const ordenes = [];
    pagina.on('console', (m) => m.text().startsWith('YT ') && ordenes.push(m.text()));
    await contexto.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
    await contexto.route('https://www.youtube-nocookie.com/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: `<script>
          let t = 205, empezado = false;
          addEventListener('message', (e) => {
            const d = JSON.parse(e.data);
            console.log('YT ' + (d.func || d.event) + ' ' + JSON.stringify(d.args || []));
            if (d.func === 'seekTo') t = d.args[0];
            if (d.event === 'listening' && !empezado) {
              empezado = true;
              setInterval(() => { t += 3; parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: { currentTime: t } }), '*'); }, 100);
            }
          });
        </script>`,
      }),
    );

    await completarAlta(pagina);
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await boton(pagina, 'Empezar el test').click();
    for (let indice = 0; indice < cursos[0].testInicial.length; indice++) {
      await pagina.getByLabel('No lo sé').check();
      await boton(pagina, indice === cursos[0].testInicial.length - 1 ? 'Ver resultado' : 'Siguiente').click();
    }
    await boton(pagina, 'Empezar la lección de hoy').click();
    await pagina.getByRole('button', { name: /^Empezar · / }).click();
    await pagina.getByText('Este trozo va del principio al 3:34 del vídeo.').waitFor();
    await pagina.getByRole('button', { name: /Reproducir vídeo/ }).click();

    const fin = cursos[0].lecciones[0].finS;
    assert.match(await pagina.locator('iframe').getAttribute('src'), new RegExp(`enablejsapi=1.*&end=${fin}`));
    await pagina.getByText('Has terminado este trozo del vídeo.').waitFor({ timeout: 10000 });
    assert.ok(ordenes.some((o) => o.startsWith('YT pauseVideo')));
    await boton(pagina, 'Volver a verlo').click();
    await pagina.getByText('Has terminado este trozo del vídeo.').waitFor({ state: 'detached' });
    // Los mensajes de la consola del reproductor llegan con un pequeño retraso.
    const vuelveAlInicio = `YT seekTo [${cursos[0].lecciones[0].inicioS},true]`;
    for (let i = 0; i < 20 && !ordenes.includes(vuelveAlInicio); i++) await pagina.waitForTimeout(100);
    assert.ok(ordenes.includes(vuelveAlInicio));
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});

describe('vídeo por trozos: inicio', () => {
  it('al empezar un trozo que no está al principio no avisa de que se ha retrocedido', async () => {
    const { contexto, pagina, errores } = await abrir();
    const leccion = cursos[0].lecciones[1];
    // Como YouTube al cargar: primero informa del segundo 0 y, tras saltar al inicio, avanza desde ahí.
    await contexto.route('https://i.ytimg.com/**', (r) => r.fulfill({ status: 204 }));
    await contexto.route('https://www.youtube-nocookie.com/**', (r) =>
      r.fulfill({
        contentType: 'text/html',
        body: `<script>
          let t = 0, empezado = false;
          addEventListener('message', (e) => {
            const d = JSON.parse(e.data);
            if (d.func === 'seekTo') t = d.args[0];
            if (d.event === 'listening' && !empezado) {
              empezado = true;
              setInterval(() => { parent.postMessage(JSON.stringify({ event: 'infoDelivery', info: { currentTime: t } }), '*'); if (t > 0) t += 0.1; }, 100);
              setTimeout(() => { if (t === 0) t = ${leccion.inicioS}; }, 400);
            }
          });
        </script>`,
      }),
    );

    await completarAlta(pagina);
    await pagina.evaluate((id) => {
      location.hash = `#/curso/python-desde-cero/leccion/${id}`;
    }, leccion.id);
    await pagina.getByRole('button', { name: /^Estudiar la lección/ }).click();
    await pagina.getByRole('button', { name: /Reproducir vídeo/ }).click();
    await pagina.waitForTimeout(1500);
    assert.equal(await pagina.getByText(/Has ido a un punto anterior/).count(), 0);
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});

describe('cuenta en el servidor', () => {
  const pablo = {
    empresa: 'Acme Formación',
    nombre: 'Pablo',
    apellidos: 'Ruiz',
    email: 'pablo@acme.es',
    contrasena: 'pablo1234',
    fechaNacimiento: '1985-02-03',
    alias: 'Zorro7',
  };

  it('el alta envía al terminar todos los datos, y la contraseña no se guarda en el móvil', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await abrir();
    await completarAlta(pagina, { personalidad: 'Gracioso' });
    const altas = servidorCuentas.peticiones.filter((p) => p.metodo === 'POST' && p.ruta === '/api/cuenta');
    assert.equal(altas.length, 1);
    assert.deepEqual(
      { ...altas[0].cuerpo },
      {
        empresa: 'Acme Formación',
        nombre: 'Lucía',
        apellidos: 'García Pérez',
        email: 'lucia@acme.es',
        contrasena: 'clave1234',
        puesto: '',
        fechaNacimiento: '1990-05-10',
        consentimientoFamilia: false,
        privacidadAceptada: true,
        alias: JSON.parse(await estadoGuardado(pagina)).alias,
        anonimo: true,
        mentorIA: true,
        personalidadMentor: 'gracioso',
        tratamiento: 'neutro',
      },
    );
    assert.match(await estadoGuardado(pagina), /"token":"token-1"/);
    assert.ok(!(await todoLoGuardado(pagina)).includes('clave1234'));
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('si el correo ya tiene cuenta, lo dice al terminar el alta', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    servidorCuentas.crear({ ...pablo, email: 'lucia@acme.es' });
    await crearCuenta(pagina);
    await indicarNacimiento(pagina, '1990-05-10');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText(/Ya hay una cuenta con ese correo/).waitFor();
    assert.equal(await ruta(pagina), '/preferencias');
    await contexto.close();
  });

  it('si el servidor no responde, avisa, se queda en el paso 4 y deja reintentar', async () => {
    const { contexto, pagina } = await abrir();
    await crearCuenta(pagina);
    await indicarNacimiento(pagina, '1990-05-10');
    await boton(pagina, 'Continuar').click();
    await pagina.route('**/api/cuenta', (route) => route.abort('connectionrefused'));
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText(/No hemos podido conectar/).waitFor();
    assert.equal(await ruta(pagina), '/preferencias');
    await pagina.unroute('**/api/cuenta');
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText('Elige un curso').waitFor();
    await contexto.close();
  });

  it('al recargar a mitad del alta, pide otra vez la contraseña antes de crear la cuenta', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    await crearCuenta(pagina);
    await indicarNacimiento(pagina, '1990-05-10');
    await boton(pagina, 'Continuar').click();
    await pagina.reload();
    await pagina.getByText('Hazla a tu medida').waitFor();
    await pagina.getByLabel('Contraseña', { exact: true }).fill('clave1234');
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText('Elige un curso').waitFor();
    assert.equal(servidorCuentas.cuentas.get('lucia@acme.es').contrasena, 'clave1234');
    await contexto.close();
  });

  it('iniciar sesión con el servidor carga la cuenta y sus ajustes', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    servidorCuentas.crear(pablo);
    await entrar(pagina, 'Pablo@Acme.es', 'otra1234');
    await pagina.getByText('El correo o la contraseña no son correctos.').waitFor();
    await pagina.getByLabel('Contraseña', { exact: true }).fill('pablo1234');
    await boton(pagina, 'Iniciar sesión').click();
    await pagina.waitForFunction(() => location.hash === '#/cursos');
    assert.match(await estadoGuardado(pagina), /"alias":"Zorro7"/);
    await contexto.close();
  });

  it('cerrar sesión avisa al servidor y borra el token del móvil', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    await cerrarSesion(pagina);
    assert.ok(servidorCuentas.peticiones.some((p) => p.metodo === 'DELETE' && p.ruta === '/api/sesion'));
    assert.equal(servidorCuentas.tokens.size, 0);
    // En el estado del móvil no queda nada de la cuenta: ni el token ni sus datos personales.
    const estado = await estadoGuardado(pagina);
    for (const dato of ['token-1', 'Lucía', 'lucia@acme.es', 'Acme']) assert.ok(!estado.includes(dato), dato);
    // Al volver a entrar, la petición ya no lleva la sesión anterior.
    await entrar(pagina, 'lucia@acme.es', 'clave1234');
    await pagina.waitForFunction(() => location.hash === '#/cursos');
    const login = servidorCuentas.peticiones.findLast((p) => p.ruta === '/api/sesion' && p.metodo === 'POST');
    assert.equal(login.cabeceras.authorization, undefined);
    await contexto.close();
  });

  it('eliminar la cuenta pide la contraseña', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    await pagina.goto(servidor.url + '#/perfil/seguridad');
    await boton(pagina, 'Eliminar mi cuenta').click();
    await pagina.getByLabel('Escribe tu contraseña para confirmar').fill('otra1234');
    await boton(pagina, 'Sí, eliminar mi cuenta').click();
    await pagina.getByText('La contraseña no es correcta.').waitFor();
    assert.ok(servidorCuentas.cuentas.has('lucia@acme.es'));
    await pagina.getByLabel('Escribe tu contraseña para confirmar').fill('clave1234');
    await boton(pagina, 'Sí, eliminar mi cuenta').click();
    await pagina.getByText('Aprende a tu ritmo.').waitFor();
    assert.ok(!servidorCuentas.cuentas.has('lucia@acme.es'));
    await contexto.close();
  });

  it('las preguntas al mentor llevan la sesión del alumno', async () => {
    const { contexto, pagina } = await abrir();
    const cabeceras = [];
    await pagina.route('**/salud', (route) => route.fulfill({ json: { estado: 'ok', servicio: 'prueba', version: 'test' } }));
    await pagina.route('**/api/mentor/mensaje', (route) => {
      cabeceras.push(route.request().headers().authorization);
      return route.fulfill({ json: { texto: 'Respuesta del mentor.', derivado: false } });
    });
    await completarAlta(pagina);
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await pagina.goto(servidor.url + '#/mentor');
    await pagina.locator('#pregunta-mentor').fill('¿Qué es una variable?');
    await pagina.keyboard.press('Enter');
    await pagina.getByText('Respuesta del mentor.').last().waitFor({ state: 'attached' });
    assert.deepEqual(cabeceras, ['Bearer token-1']);
    await contexto.close();
  });

  it('cambiar el nombre desde el perfil lo guarda en el servidor', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    await pagina.goto(servidor.url + '#/perfil/cuenta');
    await pagina.getByLabel('Nombre', { exact: true }).fill('Lucía María');
    await boton(pagina, 'Guardar cambios').click();
    await pagina.getByText('Cambios guardados.').waitFor();
    await esperarCondicion(() => servidorCuentas.cuentas.get('lucia@acme.es').perfil.nombre === 'Lucía María');
    await contexto.close();
  });

  it('si la sesión ha caducado, vuelve a pedir que se inicie sesión', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    servidorCuentas.tokens.clear();
    await pagina.goto(servidor.url + '#/perfil/cuenta');
    await pagina.getByLabel('Nombre', { exact: true }).fill('Otra');
    await boton(pagina, 'Guardar cambios').click();
    await pagina.getByText(/Tu sesión ha caducado/).waitFor();
    assert.equal(await ruta(pagina), '/entrar');
    await contexto.close();
  });

  it('al abrir la app con una sesión caducada, pide entrar de nuevo', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    servidorCuentas.tokens.clear();
    await pagina.reload();
    await pagina.getByText(/Tu sesión ha caducado/).waitFor();
    assert.equal(await ruta(pagina), '/entrar');
    assert.ok(!(await estadoGuardado(pagina)).includes('Lucía'));
    await contexto.close();
  });

  it('si un cambio del perfil no se guarda en el servidor, avisa y el móvil sigue como estaba', async () => {
    const { contexto, pagina } = await abrir();
    await completarAlta(pagina);
    await pagina.goto(servidor.url + '#/perfil/privacidad');
    const interruptor = pagina.getByRole('switch', { name: /Mentor con IA/ });
    assert.equal(await interruptor.getAttribute('aria-checked'), 'true');
    await pagina.route('**/api/cuenta', (route) => route.abort('connectionrefused'));
    await interruptor.click();
    await pagina.getByText(/No se ha podido guardar el cambio/).waitFor();
    assert.equal(await interruptor.getAttribute('aria-checked'), 'true');
    assert.match(await estadoGuardado(pagina), /"mentorIA":true/);
    await contexto.close();
  });

  it('eliminar la cuenta con doble clic no muestra errores y borra su progreso del móvil', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await pagina.getByRole('button', { name: 'Empezar el test', exact: true }).waitFor();
    await pagina.goto(servidor.url + '#/perfil/seguridad');
    await boton(pagina, 'Eliminar mi cuenta').click();
    await pagina.getByLabel('Escribe tu contraseña para confirmar').fill('clave1234');
    await boton(pagina, 'Sí, eliminar mi cuenta').dblclick();
    await pagina.getByText('Aprende a tu ritmo.').waitFor();
    assert.equal(servidorCuentas.peticiones.filter((p) => p.metodo === 'DELETE' && p.ruta === '/api/cuenta').length, 1);
    assert.equal(await pagina.getByText(/sesión ha caducado/).count(), 0);
    const guardado = await todoLoGuardado(pagina);
    assert.ok(!guardado.includes('reto480-progreso'), guardado);
    // La bienvenida ya no ofrece entrar con una cuenta que no existe.
    await boton(pagina, 'Crear cuenta').waitFor();
    await contexto.close();
  });

  it('dos cuentas en el mismo móvil: cada una recupera su progreso', async () => {
    const { contexto, pagina, servidorCuentas } = await abrir();
    servidorCuentas.crear(pablo);
    await completarAlta(pagina);
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await pagina.getByRole('button', { name: 'Empezar el test', exact: true }).waitFor();
    await cerrarSesion(pagina);
    await entrar(pagina, 'pablo@acme.es', 'pablo1234');
    await pagina.waitForFunction(() => location.hash === '#/cursos');
    // Pablo no ve nada de Lucía: ni su nombre ni su alias ni su curso.
    const dePablo = await estadoGuardado(pagina);
    assert.match(dePablo, /"alias":"Zorro7"/);
    for (const dato of ['Lucía', 'lucia@acme.es', 'python-desde-cero']) assert.ok(!dePablo.includes(dato), dato);
    await cerrarSesion(pagina);
    await entrar(pagina, 'lucia@acme.es', 'clave1234');
    await pagina.waitForFunction(() => location.hash === '#/curso/python-desde-cero/test');
    await contexto.close();
  });
});

describe('progreso en el servidor', () => {
  const curso = cursos[0].id;
  const leccion = cursos[0].lecciones[0].id;
  const enviadas = (servidorCuentas, metodo, ruta) =>
    servidorCuentas.peticiones.filter((p) => p.metodo === metodo && p.ruta === ruta);

  it('el test y una lección completada se guardan en el servidor, con la sesión del alumno', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await hacerTest(pagina);
    await completarPrimeraLeccion(pagina);
    await esperarCondicion(() => enviadas(servidorCuentas, 'PATCH', '/api/sesiones/1').length === 1);

    assert.equal(enviadas(servidorCuentas, 'PUT', `/api/cursos/${curso}/matricula`).length, 1);
    assert.deepEqual(enviadas(servidorCuentas, 'PUT', `/api/cursos/${curso}/test/resultado`)[0].cuerpo, { dominio: {} });
    assert.deepEqual(enviadas(servidorCuentas, 'POST', '/api/sesiones')[0].cuerpo, {
      cursoId: curso,
      minutos: 10,
      audio: true,
      lecciones: [leccion],
    });
    assert.equal(enviadas(servidorCuentas, 'PUT', `/api/sesiones/1/lecciones/${leccion}`).length, 1);
    assert.deepEqual(enviadas(servidorCuentas, 'PATCH', '/api/sesiones/1')[0].cuerpo, { estado: 'completada' });
    // Todas llevan la sesión del alumno.
    const deProgreso = servidorCuentas.peticiones.filter((p) => /^\/api\/(progreso|sesiones|eventos|cursos\/[^/]+\/(matricula|test\/resultado))/.test(p.ruta));
    for (const peticion of deProgreso) assert.match(peticion.cabeceras.authorization ?? '', /^Bearer token-/, peticion.ruta);

    // Solo eventos de aprendizaje, con la actividad como preguntaId.
    const eventos = enviadas(servidorCuentas, 'POST', '/api/eventos').map((p) => p.cuerpo);
    const tipos = eventos.map((evento) => evento.tipo);
    assert.ok(tipos.includes('leccion_completada'), tipos.join());
    const respuesta = eventos.find((evento) => evento.tipo === 'actividad_respondida');
    assert.equal(respuesta.leccionId, leccion);
    assert.equal(respuesta.preguntaId, cursos[0].lecciones[0].actividades[0].id);
    for (const tipo of ['cuenta_creada', 'alta_completada', 'fecha_nacimiento_indicada', 'perfil_guardado']) {
      assert.ok(!tipos.includes(tipo), tipo);
    }
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('al entrar desde otro móvil recupera el curso, el test y las lecciones completadas', async () => {
    const movil = await abrir();
    await completarAlta(movil.pagina);
    await movil.pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await hacerTest(movil.pagina);
    await completarPrimeraLeccion(movil.pagina);
    await esperarCondicion(() => enviadas(movil.servidorCuentas, 'PATCH', '/api/sesiones/1').length === 1);

    const otro = await abrir({ datos: movil.servidorCuentas.datos });
    await entrar(otro.pagina, 'lucia@acme.es', 'clave1234');
    await otro.pagina.waitForFunction(
      ([cursoId, leccionId]) => {
        const estado = JSON.parse(localStorage.getItem('reto480-estado-v5') ?? '{}');
        return estado.cursoId === cursoId && estado.testHecho === true && estado.completadas?.includes(leccionId);
      },
      [curso, leccion],
    );
    // Entrar en la cuenta no es un evento de aprendizaje: no se envía.
    const tipos = enviadas(otro.servidorCuentas, 'POST', '/api/eventos').map((p) => p.cuerpo.tipo);
    assert.ok(!tipos.includes('acceso_iniciado') && !tipos.includes('sesion_iniciada'), tipos.join());
    assert.deepEqual(otro.errores, []);
    await movil.contexto.close();
    await otro.contexto.close();
  });

  it('si el servidor no guarda el progreso, avisa, deja seguir y lo envía al volver a abrir la app', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await abrir();
    await completarAlta(pagina);
    servidorCuentas.datos.caido = true;
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await pagina.getByText(/Tu progreso está guardado en este móvil/).waitFor();
    await hacerTest(pagina);
    assert.match(await estadoGuardado(pagina), /"testHecho":true/);

    servidorCuentas.datos.caido = false;
    await pagina.reload();
    const enElServidor = () => servidorCuentas.datos.progreso.get('lucia@acme.es');
    await esperarCondicion(() => enElServidor()?.cursos[curso]?.testHecho === true);
    assert.equal(enElServidor().actual, curso);
    // Primero la matrícula y después el test, como se hicieron.
    const reenviadas = servidorCuentas.peticiones.filter((p) => p.metodo === 'PUT').map((p) => p.ruta);
    assert.deepEqual(reenviadas.slice(-2), [`/api/cursos/${curso}/matricula`, `/api/cursos/${curso}/test/resultado`]);
    // El móvil sigue con el test hecho y ya no le queda nada por enviar.
    await pagina.waitForFunction(() => JSON.parse(localStorage.getItem('reto480-estado-v5')).pendientes.length === 0);
    assert.match(await estadoGuardado(pagina), /"testHecho":true/);
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});

describe('sesión a medias y volver desde el mentor', () => {
  const curso = cursos[0].id;
  const barra = (pagina, seccion) =>
    pagina.getByRole('navigation', { name: 'Navegación principal' }).getByRole('link', { name: seccion });
  const enviadas = (servidorCuentas, metodo, ruta) =>
    servidorCuentas.peticiones.filter((p) => p.metodo === metodo && p.ruta === ruta);

  /** En las actividades, el mentor se ofrece después de comprobar: responde la primera y abre el mentor. */
  async function mentorDesdeActividad(pagina) {
    // Si ya la había comprobado (al volver del mentor sigue donde estaba), solo abre el mentor.
    if (await boton(pagina, 'Comprobar').count()) {
      const actividad = cursos[0].lecciones[0].actividades[0];
      await pagina.getByLabel(actividad.correcta ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
      await boton(pagina, 'Comprobar').click();
    }
    await pagina.getByRole('link', { name: /Pregunta al mentor/ }).click();
  }

  /** Alta, curso y test hechos: el alumno está en el resultado del test. */
  async function preparar() {
    const movil = await abrir();
    await completarAlta(movil.pagina);
    await movil.pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await hacerTest(movil.pagina);
    return movil;
  }

  it('tras salir de una sesión por la barra, Hoy ofrece continuarla, y empezar otra la cierra como abandonada', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await preparar();
    await pagina.goto(servidor.url + `#/curso/${curso}/hoy`);
    await pagina.getByRole('button', { name: /^Empezar/ }).click();
    await pagina.waitForFunction((c) => location.hash === `#/curso/${c}/sesion/0`, curso);
    // Pasa del vídeo a las actividades: está en el paso 2 de 2.
    await boton(pagina, 'Continuar con las actividades').click();
    await pagina.waitForFunction((c) => location.hash === `#/curso/${c}/sesion/1`, curso);

    // Abre el mentor desde la sesión y se va por la barra.
    await mentorDesdeActividad(pagina);
    await boton(pagina, 'Volver a la sesión').waitFor();
    await barra(pagina, 'Hoy').click();
    await pagina.getByText('Tienes una sesión a medias').waitFor();
    await pagina.getByText(/paso 2 de 2/).waitFor();
    await boton(pagina, 'Continuar la sesión').click();
    await pagina.waitForFunction((c) => location.hash === `#/curso/${c}/sesion/1`, curso);

    // Vuelve a salir por la barra y empieza otra sesión: la anterior se cierra como abandonada en el servidor.
    await mentorDesdeActividad(pagina);
    await barra(pagina, 'Hoy').click();
    await pagina.getByText('Tienes una sesión a medias').waitFor();
    await pagina.getByRole('button', { name: /^Empezar otra/ }).click();
    await esperarCondicion(() => enviadas(servidorCuentas, 'POST', '/api/sesiones').length === 2);
    await esperarCondicion(() =>
      enviadas(servidorCuentas, 'POST', '/api/eventos').some((p) => p.cuerpo.tipo === 'sesion_abandonada'),
    );
    const abandono = enviadas(servidorCuentas, 'POST', '/api/eventos').find((p) => p.cuerpo.tipo === 'sesion_abandonada');
    assert.deepEqual(abandono.cuerpo.detalles, { cursoId: curso, paso: 1 });
    assert.deepEqual(enviadas(servidorCuentas, 'PATCH', '/api/sesiones/1').map((p) => p.cuerpo), [{ estado: 'abandonada' }]);
    const orden = servidorCuentas.peticiones.filter((p) => p.ruta.startsWith('/api/sesiones')).map((p) => `${p.metodo} ${p.ruta}`);
    assert.deepEqual(orden, ['POST /api/sesiones', 'PATCH /api/sesiones/1', 'POST /api/sesiones']);
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('la ficha de una lección avisa de la sesión a medias y deja continuarla antes de empezar otra cosa', async () => {
    const { contexto, pagina, errores } = await preparar();
    const otra = cursos[0].lecciones[3];
    const enlaceDeOtra = () =>
      pagina.getByRole('link', { name: new RegExp(`^${otra.titulo.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`) });

    // Sin sesión a medias, la ficha no avisa de nada.
    await pagina.goto(servidor.url + '#/progreso');
    await enlaceDeOtra().click();
    await pagina.getByRole('heading', { name: otra.titulo }).waitFor();
    assert.equal(await pagina.getByText('Tienes una sesión a medias').count(), 0);

    await pagina.goto(servidor.url + `#/curso/${curso}/hoy`);
    await pagina.getByRole('button', { name: /^Empezar/ }).click();
    await boton(pagina, 'Continuar con las actividades').click();
    await mentorDesdeActividad(pagina);
    await barra(pagina, 'Progreso').click();

    // Abre otra lección desde Progreso: antes de estudiarla, ve que tiene una sesión a medias.
    await enlaceDeOtra().click();
    await pagina.getByText('Tienes una sesión a medias').waitFor();
    await pagina.getByText(/Si empiezas esta lección, la sesión que tienes a medias se quedará sin terminar/).waitFor();
    await pagina.getByRole('button', { name: /^Estudiar la lección/ }).waitFor();
    await boton(pagina, 'Continuar la sesión').click();
    await pagina.waitForFunction((c) => location.hash === `#/curso/${c}/sesion/1`, curso);
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  /** Responde bien las actividades de verdadero o falso de una lección y llega a «Actividades terminadas». */
  async function responderActividades(pagina, leccion) {
    for (const [indice, actividad] of leccion.actividades.entries()) {
      assert.equal(actividad.tipo, 'vf');
      await pagina.getByLabel(actividad.correcta ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
      await boton(pagina, 'Comprobar').click();
      await boton(pagina, indice === leccion.actividades.length - 1 ? 'Terminar' : 'Siguiente actividad').click();
    }
    await pagina.getByRole('heading', { name: 'Actividades terminadas' }).waitFor();
  }

  it('en «Actividades terminadas» se puede salir de la sesión si quedan más lecciones; en el último paso, no hace falta', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await preparar();
    // Sesión de 10 minutos sin audio: dos lecciones (lectura y actividades de cada una).
    await pagina.goto(servidor.url + `#/curso/${curso}/hoy`);
    await pagina.getByRole('radio', { name: /^No/ }).check({ force: true });
    await pagina.getByRole('button', { name: /^Empezar/ }).click();
    await boton(pagina, 'Continuar con las actividades').click();
    await responderActividades(pagina, cursos[0].lecciones[0]);
    await boton(pagina, 'Salir de la sesión').click();
    await pagina.waitForFunction((c) => location.hash === `#/curso/${c}/hoy`, curso);
    assert.equal(await pagina.getByText('Tienes una sesión a medias').count(), 0);
    await esperarCondicion(() => enviadas(servidorCuentas, 'PATCH', '/api/sesiones/1').length === 1);
    assert.deepEqual(enviadas(servidorCuentas, 'PATCH', '/api/sesiones/1')[0].cuerpo, { estado: 'abandonada' });
    // La lección terminada cuenta: se completó antes de salir.
    const deLaSesion = servidorCuentas.peticiones.filter((p) => p.ruta.startsWith('/api/sesiones/1')).map((p) => `${p.metodo} ${p.ruta}`);
    assert.deepEqual(deLaSesion, [`PUT /api/sesiones/1/lecciones/${cursos[0].lecciones[0].id}`, 'PATCH /api/sesiones/1']);

    // Una lección suelta, solo las actividades: es el último paso y basta con «Continuar».
    await pagina.goto(servidor.url + `#/curso/${curso}/leccion/${cursos[0].lecciones[0].id}`);
    await pagina.getByRole('button', { name: /^Solo las actividades/ }).click();
    await responderActividades(pagina, cursos[0].lecciones[0]);
    assert.equal(await boton(pagina, 'Salir de la sesión').count(), 0);
    await boton(pagina, 'Continuar').waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('mientras responde una actividad no puede abrir el mentor; después de comprobarla, sí', async () => {
    const { contexto, pagina, errores } = await preparar();
    await pagina.goto(servidor.url + `#/curso/${curso}/hoy`);
    await pagina.getByRole('button', { name: /^Empezar/ }).click();
    await boton(pagina, 'Continuar con las actividades').click();
    await pagina.getByRole('heading', { name: '¿Verdadero o falso?' }).waitFor();
    const abrirMentor = () => pagina.getByRole('button', { name: /^Preguntar al mentor sobre|^Abrir el mentor$/ });
    const enlaceMentor = () => pagina.getByRole('link', { name: /Pregunta al mentor/ });
    assert.equal(await abrirMentor().count(), 0);
    assert.equal(await enlaceMentor().count(), 0);

    const actividad = cursos[0].lecciones[0].actividades[0];
    await pagina.getByLabel(actividad.correcta ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
    await boton(pagina, 'Comprobar').click();
    await enlaceMentor().click();
    await pagina.getByRole('heading', { name: 'Mentor' }).waitFor();
    await boton(pagina, 'Volver a la sesión').waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('al volver del mentor, las actividades siguen donde estaban, con sus aciertos', async () => {
    const { contexto, pagina, errores } = await preparar();
    await pagina.goto(servidor.url + `#/curso/${curso}/hoy`);
    await pagina.getByRole('button', { name: /^Empezar/ }).click();
    await boton(pagina, 'Continuar con las actividades').click();
    const [primera, segunda] = cursos[0].lecciones[0].actividades;

    // Acierta la primera, pregunta al mentor y vuelve: sigue en la primera, ya comprobada.
    await mentorDesdeActividad(pagina);
    await boton(pagina, 'Volver a la sesión').click();
    await pagina.getByText('Actividad 1 de 2', { exact: false }).waitFor();
    await pagina.getByText('Correcto', { exact: true }).waitFor();
    assert.equal(await pagina.getByLabel(primera.correcta ? 'Verdadero' : 'Falso', { exact: true }).isChecked(), true);

    await boton(pagina, 'Siguiente actividad').click();
    await pagina.getByLabel(segunda.correcta ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
    await boton(pagina, 'Comprobar').click();
    await boton(pagina, 'Terminar').click();
    await pagina.getByText('Has acertado 2 de 2.').waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('tras 2 fallos, el mentor da una pista; al hablar con él y volver, sigue en la misma actividad', async () => {
    const { contexto, pagina, errores } = await preparar();
    await pagina.goto(servidor.url + `#/curso/${curso}/hoy`);
    await pagina.getByRole('button', { name: /^Empezar/ }).click();
    await boton(pagina, 'Continuar con las actividades').click();
    const [primera, segunda] = cursos[0].lecciones[0].actividades;
    // Falla las dos.
    await pagina.getByLabel(primera.correcta ? 'Falso' : 'Verdadero', { exact: true }).check({ force: true });
    await boton(pagina, 'Comprobar').click();
    await boton(pagina, 'Siguiente actividad').click();
    await pagina.getByLabel(segunda.correcta ? 'Falso' : 'Verdadero', { exact: true }).check({ force: true });
    await boton(pagina, 'Comprobar').click();
    await pagina.getByText('Tu mentor tiene una pista').waitFor();

    await boton(pagina, 'Hablar con el mentor').click();
    await pagina.getByRole('heading', { name: 'Mentor' }).waitFor();
    await boton(pagina, 'Volver a la sesión').click();
    await pagina.getByText('Actividad 2 de 2', { exact: false }).waitFor();
    await pagina.getByText('No es correcto', { exact: true }).waitFor();
    await boton(pagina, 'Terminar').click();
    await pagina.getByText('Has acertado 0 de 2.').waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('con el teclado, el foco no se pierde al comprobar ni al pasar a la actividad siguiente', async () => {
    const { contexto, pagina, errores } = await preparar();
    // Una lección con una actividad de verdadero o falso y otra de respuesta escrita.
    const leccion = cursos[0].lecciones[1];
    await pagina.goto(servidor.url + `#/curso/${curso}/leccion/${leccion.id}`);
    await pagina.getByRole('button', { name: /^Solo las actividades/ }).click();
    const enfocado = () => pagina.evaluate(() => ({ etiqueta: document.activeElement?.tagName, texto: document.activeElement?.textContent?.trim() }));

    await pagina.getByLabel(leccion.actividades[0].correcta ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
    await boton(pagina, 'Comprobar').focus();
    await pagina.keyboard.press('Enter');
    await boton(pagina, 'Siguiente actividad').waitFor();
    assert.deepEqual(await enfocado(), { etiqueta: 'BUTTON', texto: 'Siguiente actividad' });

    // Al pasar a la siguiente, el foco va a su enunciado (el botón «Comprobar» empieza desactivado).
    await pagina.keyboard.press('Enter');
    await pagina.getByRole('heading', { name: 'Escribe tu respuesta' }).waitFor();
    assert.equal((await enfocado()).texto, leccion.actividades[1].enunciado);

    // Respuesta escrita: mientras se corrige, el botón se desactiva; al terminar, el foco vuelve a él.
    await pagina.getByRole('textbox').fill('no lo sé');
    await boton(pagina, 'Comprobar').focus();
    await pagina.keyboard.press('Enter');
    await boton(pagina, 'Terminar').waitFor();
    assert.deepEqual(await enfocado(), { etiqueta: 'BUTTON', texto: 'Terminar' });
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('con el mentor con IA desactivado, no hay botón flotante y la pestaña del mentor solo ofrece un tutor', async () => {
    const { contexto, pagina, errores } = await preparar();
    await pagina.goto(servidor.url + '#/perfil/privacidad');
    await pagina.getByRole('switch', { name: /Mentor con IA/ }).click();
    await pagina.goto(servidor.url + '#/progreso');
    await pagina.getByRole('heading', { level: 1 }).waitFor();
    assert.equal(await boton(pagina, 'Abrir el mentor').count(), 0);

    await barra(pagina, 'Mentor').click();
    await pagina.getByText('Has desactivado el mentor con IA').waitFor();
    await boton(pagina, 'Hablar con un tutor de la academia').waitFor();
    assert.equal(await pagina.getByPlaceholder('¿Dudas?').count(), 0);

    // En las actividades, después de comprobar, el enlace ofrece hablar con un tutor.
    await pagina.goto(servidor.url + `#/curso/${curso}/leccion/${cursos[0].lecciones[0].id}`);
    await pagina.getByRole('button', { name: /^Solo las actividades/ }).click();
    await pagina.getByLabel('Verdadero', { exact: true }).check({ force: true });
    await boton(pagina, 'Comprobar').click();
    await pagina.getByRole('link', { name: '¿Dudas? Habla con un tutor' }).waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('el mentor vuelve a la pantalla de la que se abrió, y no a una sesión que el alumno ya dejó', async () => {
    const { contexto, pagina, errores } = await preparar();

    // Desde Progreso, con el botón flotante.
    await pagina.goto(servidor.url + '#/progreso');
    await boton(pagina, 'Abrir el mentor').click();
    await boton(pagina, 'Volver a tu progreso').click();
    await pagina.waitForFunction(() => location.hash === '#/progreso');

    // Desde una lección, también después de dejar de hablar de ella.
    const leccion = cursos[0].lecciones[1];
    await pagina.goto(servidor.url + `#/curso/${curso}/leccion/${leccion.id}`);
    await pagina.getByRole('button', { name: `Preguntar al mentor sobre ${leccion.titulo}` }).click();
    await pagina.getByRole('button', { name: /^Dejar de hablar de/ }).click();
    await boton(pagina, 'Volver a la lección').click();
    await pagina.waitForFunction((ruta) => location.hash === `#${ruta}`, `/curso/${curso}/leccion/${leccion.id}`);

    // Deja una sesión por la barra: desde Progreso, el mentor vuelve a Progreso, no a la sesión.
    await pagina.goto(servidor.url + `#/curso/${curso}/hoy`);
    await pagina.getByRole('button', { name: /^Empezar/ }).click();
    await pagina.getByRole('button', { name: /^Preguntar al mentor sobre/ }).click();
    await barra(pagina, 'Progreso').click();
    await boton(pagina, 'Abrir el mentor').click();
    await boton(pagina, 'Volver a tu progreso').waitFor();
    assert.equal(await boton(pagina, 'Volver a la sesión').count(), 0);

    // Desde la pestaña del mentor no hay botón de volver.
    await barra(pagina, 'Hoy').click();
    await barra(pagina, 'Mentor').click();
    await pagina.getByRole('heading', { name: 'Mentor' }).waitFor();
    assert.equal(await pagina.locator('header button[aria-label^="Volver"]').count(), 0);
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});

describe('alta: volver desde la fecha de nacimiento', () => {
  const valor = (pagina, etiqueta) => pagina.getByLabel(etiqueta, { exact: true }).inputValue();

  it('vuelve al paso 1 con los datos rellenos, se pueden corregir y la cuenta se crea con la misma contraseña', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await abrir();
    await crearCuenta(pagina);
    await boton(pagina, 'Volver').click();
    await pagina.getByRole('heading', { name: 'Crea tu cuenta' }).waitFor();
    assert.equal(await valor(pagina, 'Nombre'), 'Lucía');
    assert.equal(await valor(pagina, 'Correo electrónico'), 'lucia@acme.es');
    assert.equal(await valor(pagina, 'Contraseña'), 'clave1234');
    assert.equal(await pagina.getByLabel(/política de privacidad/).isChecked(), true);

    await pagina.getByLabel('Nombre', { exact: true }).fill('Lucía María');
    await boton(pagina, 'Continuar').click();
    await indicarNacimiento(pagina, '1990-05-10');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText('Elige un curso').waitFor();
    const alta = servidorCuentas.peticiones.find((p) => p.metodo === 'POST' && p.ruta === '/api/cuenta');
    assert.equal(alta.cuerpo.nombre, 'Lucía María');
    assert.equal(alta.cuerpo.contrasena, 'clave1234');
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('«Cambiar el correo» abre el paso 1 relleno, vuelve al paso 4 y crea la cuenta con el correo nuevo', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await abrir();
    // Otra persona ya tiene cuenta con el correo que va a usar Lucía.
    servidorCuentas.crear({
      empresa: 'Acme Formación',
      nombre: 'Pablo',
      apellidos: 'Ruiz',
      email: 'lucia@acme.es',
      contrasena: 'pablo1234',
      fechaNacimiento: '1985-02-03',
      alias: 'Zorro7',
    });
    await crearCuenta(pagina);
    await indicarNacimiento(pagina, '1990-05-10');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText(/Ya hay una cuenta con ese correo/).waitFor();

    await boton(pagina, 'Cambiar el correo').click();
    assert.equal(await valor(pagina, 'Correo electrónico'), 'lucia@acme.es');
    assert.equal(await valor(pagina, 'Contraseña'), 'clave1234');
    // «Volver» lleva a donde estaba, no a la bienvenida.
    await boton(pagina, 'Volver').click();
    await pagina.getByText('Hazla a tu medida').waitFor();
    await boton(pagina, 'Empezar a aprender').click();
    await boton(pagina, 'Cambiar el correo').click();
    await pagina.getByLabel('Correo electrónico').fill('lucia.garcia@acme.es');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Continuar').click(); // fecha de nacimiento, ya indicada
    await boton(pagina, 'Continuar').click(); // alias
    await boton(pagina, 'Empezar a aprender').click();
    await pagina.getByText('Elige un curso').waitFor();
    const altas = servidorCuentas.peticiones.filter((p) => p.metodo === 'POST' && p.ruta === '/api/cuenta');
    assert.equal(altas.at(-1).cuerpo.email, 'lucia.garcia@acme.es');
    assert.equal(altas.at(-1).cuerpo.contrasena, 'clave1234');
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('quien llega al registro para crear una cuenta lo encuentra vacío, aunque antes se dejara una corrección a medias', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await abrir();
    servidorCuentas.crear({
      empresa: 'Acme Formación',
      nombre: 'Pablo',
      apellidos: 'Ruiz',
      email: 'lucia@acme.es',
      contrasena: 'pablo1234',
      fechaNacimiento: '1985-02-03',
      alias: 'Zorro7',
    });
    await crearCuenta(pagina);
    await indicarNacimiento(pagina, '1990-05-10');
    await boton(pagina, 'Continuar').click();
    await boton(pagina, 'Empezar a aprender').click();
    // Va a cambiar el correo, se arrepiente y vuelve sin enviar el paso 1.
    await boton(pagina, 'Cambiar el correo').click();
    await boton(pagina, 'Volver').click();
    await boton(pagina, 'Empezar a aprender').click();
    // Elige iniciar sesión y, desde ahí, crear una cuenta: empieza vacío, sin los datos ni la contraseña de antes.
    await boton(pagina, 'Iniciar sesión').click();
    await pagina.getByRole('link', { name: 'Crea una' }).click();
    await pagina.getByRole('heading', { name: 'Crea tu cuenta' }).waitFor();
    assert.equal(await valor(pagina, 'Nombre'), '');
    assert.equal(await valor(pagina, 'Contraseña'), '');
    await boton(pagina, 'Crear cuenta').waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('si la app se recargó, al volver al paso 1 pide otra vez la contraseña', async () => {
    const { contexto, pagina, errores } = await abrir();
    await crearCuenta(pagina);
    await pagina.reload();
    await pagina.getByText('¿Cuándo naciste?').waitFor();
    await boton(pagina, 'Volver').click();
    assert.equal(await valor(pagina, 'Nombre'), 'Lucía');
    assert.equal(await valor(pagina, 'Contraseña'), '');
    await boton(pagina, 'Continuar').click();
    await pagina.getByText(/Debe tener al menos/).waitFor();
    assert.equal(await ruta(pagina), '/registro');
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});

describe('certificado del curso (H10)', () => {
  const curso = cursos[0];

  /** Responde el test final: todo bien, o todo mal. */
  async function responderTestFinal(pagina, { bien }) {
    for (const [indice, pregunta] of BANCO_EXAMEN.entries()) {
      await pagina.getByRole('heading', { name: pregunta.enunciado }).waitFor();
      const elige = bien ? pregunta.correcta : !pregunta.correcta;
      await pagina.getByLabel(elige ? 'Verdadero' : 'Falso', { exact: true }).check({ force: true });
      await boton(pagina, indice === BANCO_EXAMEN.length - 1 ? 'Entregar el test' : 'Siguiente').click();
    }
  }

  /** Alumno con todas las lecciones superadas en el servidor (y, si se pide, el test final aprobado). */
  async function alumnoConElCursoTerminado({ aprobado = false } = {}) {
    const primero = await abrir();
    await completarAlta(primero.pagina);
    await primero.contexto.close();
    const { datos } = primero.servidorCuentas;
    const todas = Object.fromEntries(curso.lecciones.map((l) => [l.id, true]));
    datos.progreso.set('lucia@acme.es', {
      actual: curso.id,
      cursos: {
        [curso.id]: { testHecho: true, dominioTest: todas, dominio: { ...todas }, completadas: [], testFinalAprobado: aprobado },
      },
      sesiones: new Map(),
    });
    if (aprobado) datos.aprobados.add(`lucia@acme.es|${curso.id}`);
    const movil = await abrir({ datos });
    await entrar(movil.pagina, 'lucia@acme.es', 'clave1234');
    await movil.pagina.waitForFunction(() => JSON.parse(localStorage.getItem('reto480-estado-v5') ?? '{}').testHecho === true);
    return movil;
  }

  it('al aprobar el test final, el alumno obtiene su certificado y cualquiera puede verificarlo con el enlace', async () => {
    const { contexto, pagina, errores, servidorCuentas } = await alumnoConElCursoTerminado();
    await pagina.goto(servidor.url + '#/progreso');
    await pagina.getByText('¡Lecciones superadas! Falta el test final').waitFor();
    await boton(pagina, 'Test final y certificado').click();
    // Durante el test final no se ofrece el mentor.
    await pagina.getByRole('heading', { name: BANCO_EXAMEN[0].enunciado }).waitFor();
    assert.equal(await pagina.getByRole('button', { name: /mentor/i }).count(), 0, 'sin mentor en el examen');
    await responderTestFinal(pagina, { bien: true });
    await pagina.getByRole('heading', { name: '¡Has aprobado el test final!' }).waitFor();
    await pagina.getByText('Has acertado 20 de 20').waitFor();
    await boton(pagina, 'Consigue tu certificado').click();

    await pagina.getByText('Lucía García Pérez').waitFor();
    await pagina.getByText(curso.titulo, { exact: true }).waitFor();
    // Las dos fechas: cuándo terminó el curso y cuándo se emitió el certificado.
    await pagina.getByText('el 29 de noviembre de 2026', { exact: true }).waitFor();
    await pagina.getByText('Emitido el 30 de noviembre de 2026').waitFor();
    const [{ codigo }] = servidorCuentas.datos.certificados.values();
    await pagina.getByText(codigo, { exact: true }).waitFor();
    assert.ok(await boton(pagina, 'Guardar o imprimir').isVisible());
    assert.equal(await pagina.getByRole('button', { name: /mentor/i }).count(), 0, 'sin botón del mentor');
    const enlace = await pagina.getByRole('link', { name: /verificar/i }).getAttribute('href');
    assert.equal(enlace, `${servidor.url}#/verificar/${codigo}`);
    assert.deepEqual(errores, []);
    await contexto.close();

    // Otra persona, sin cuenta, abre el enlace.
    const visitante = await abrir({ datos: servidorCuentas.datos });
    await visitante.pagina.goto(enlace);
    await visitante.pagina.getByRole('heading', { name: 'Certificado válido' }).waitFor();
    await visitante.pagina.getByText('Lucía García Pérez').waitFor();
    await visitante.pagina.getByText(curso.titulo, { exact: true }).waitFor();
    await visitante.pagina.getByText('29 de noviembre de 2026', { exact: true }).waitFor();
    await visitante.pagina.getByText('30 de noviembre de 2026', { exact: true }).waitFor();
    assert.equal(await visitante.pagina.getByRole('button', { name: /mentor/i }).count(), 0, 'sin botón del mentor');
    assert.deepEqual(visitante.errores, []);
    await visitante.contexto.close();
  });

  it('pedirlo otra vez muestra el mismo certificado, y el test final aprobado no se repite', async () => {
    const { contexto, pagina, servidorCuentas } = await alumnoConElCursoTerminado({ aprobado: true });
    await pagina.goto(servidor.url + `#/curso/${curso.id}/certificado`);
    await pagina.getByText('Lucía García Pérez').waitFor();
    await pagina.goto(servidor.url + `#/curso/${curso.id}/test-final`);
    await pagina.getByText('Ya has aprobado el test final de este curso.').waitFor();
    await boton(pagina, 'Consigue tu certificado').click();
    await pagina.getByText('Lucía García Pérez').waitFor();
    assert.equal(servidorCuentas.datos.certificados.size, 1);
    await contexto.close();
  });

  it('con el curso a medias no ofrece el certificado', async () => {
    const { contexto, pagina } = await abrir();
    await completarAlta(pagina);
    await pagina.getByRole('button', { name: /Python desde cero/ }).click();
    await hacerTest(pagina);
    await pagina.goto(servidor.url + '#/progreso');
    await pagina.getByText('Tu recorrido').first().waitFor();
    assert.equal(await boton(pagina, 'Test final y certificado').count(), 0);
    await contexto.close();
  });

  it('con el test final aprobado, Progreso y Hoy dan el curso por completado y llevan al certificado', async () => {
    const { contexto, pagina, errores } = await alumnoConElCursoTerminado({ aprobado: true });
    await pagina.goto(servidor.url + '#/progreso');
    await pagina.getByText('¡Curso completado!').waitFor();
    assert.equal(await boton(pagina, 'Test final y certificado').count(), 0);
    await boton(pagina, 'Ver mi certificado').click();
    await pagina.getByText('Lucía García Pérez').waitFor();

    await pagina.goto(servidor.url + `#/curso/${curso.id}/hoy`);
    await pagina.getByRole('heading', { name: '¡Curso completado!' }).waitFor();
    await boton(pagina, 'Ver mi certificado').waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('si suspende el test final, ve qué repasar y puede repetirlo; sin aprobarlo no hay certificado', async () => {
    const { contexto, pagina, errores } = await alumnoConElCursoTerminado();
    await pagina.goto(servidor.url + `#/curso/${curso.id}/certificado`);
    await pagina.getByText('Aprueba el test final del curso para conseguir tu certificado.').waitFor();
    await boton(pagina, 'Hacer el test final').click();

    await responderTestFinal(pagina, { bien: false });
    await pagina.getByRole('heading', { name: 'Esta vez no ha salido' }).waitFor();
    await pagina.getByText('Has acertado 0 de 20. Necesitas 10 para aprobar.').waitFor();
    await pagina.getByRole('button', { name: curso.lecciones[0].titulo }).waitFor();
    assert.equal(await boton(pagina, 'Consigue tu certificado').count(), 0);

    await boton(pagina, 'Intentarlo de nuevo').click();
    await pagina.getByRole('heading', { name: BANCO_EXAMEN[0].enunciado }).waitFor();
    assert.deepEqual(errores, []);
    await contexto.close();
  });

  it('se puede escribir el código a mano, y uno inventado no es válido', async () => {
    const { contexto, pagina, errores } = await abrir();
    await pagina.goto(servidor.url + '#/verificar');
    await pagina.getByLabel('Código del certificado').fill('r480-zzzz-zzzz-zzzz-zzzz');
    await boton(pagina, 'Comprobar').click();
    await pagina.getByRole('heading', { name: 'Certificado no encontrado' }).waitFor();
    assert.equal(await ruta(pagina), '/verificar/R480-ZZZZ-ZZZZ-ZZZZ-ZZZZ');

    await pagina.goto(servidor.url + '#/verificar/R480-0000-0000-0000-0BAD');
    await pagina.getByRole('heading', { name: 'Certificado no válido' }).waitFor();
    await pagina.getByRole('alert').getByText(/no coinciden con los que se emitieron/).waitFor();

    await pagina.goto(servidor.url + '#/verificar');
    await pagina.getByLabel('Código del certificado').fill('hola');
    await boton(pagina, 'Comprobar').click();
    await pagina.getByText(/^Escribe el código completo/).waitFor();
    assert.equal(await ruta(pagina), '/verificar');
    assert.deepEqual(errores, []);
    await contexto.close();
  });
});
