/*
 * Contraseña del alta mientras se completan sus cuatro pasos (issue #57).
 *
 * Con backend, la cuenta se crea en el servidor al terminar el paso 4, porque necesita los datos de todos
 * los pasos. La contraseña se escribe en el paso 1, así que hay que guardarla hasta entonces: solo en memoria,
 * nunca en localStorage, donde quedaría en claro en el móvil. Si el alumno recarga la app a mitad del alta,
 * se pierde y el paso 4 se la vuelve a pedir.
 *
 * En los dos modos (con y sin backend) sirve también para rellenar el campo si el alumno vuelve al paso 1 a corregir
 * sus datos (issue #70). Se olvida al terminar el alta, al entrar con el servidor, al cerrar sesión y al elegir
 * ir a crear una cuenta desde la bienvenida o desde entrar.
 */

let contrasena = null;
/** Pantalla del alta desde la que el alumno ha vuelto al paso 1 a corregir sus datos, y a la que vuelve. */
let correccion = null;

/** El alumno vuelve al paso 1 para corregir sus datos desde `origen` (la fecha de nacimiento o las preferencias). */
export function pedirCorreccionAlta(origen) {
  correccion = origen;
}

/** Pantalla desde la que se pidió corregir el paso 1, o null si el alumno llega a él para crear una cuenta. */
export function correccionAlta() {
  return correccion;
}

export function guardarContrasenaAlta(valor) {
  contrasena = valor;
}

/** La contraseña del alta, o null si no hay (por ejemplo, tras recargar la app). */
export function contrasenaAlta() {
  return contrasena;
}

export function olvidarContrasenaAlta() {
  contrasena = null;
  correccion = null;
}

/**
 * El alumno va al registro a crear una cuenta (desde la bienvenida o desde entrar): se olvidan la contraseña y la
 * corrección de un alta a medias, para que el formulario empiece vacío y la cuenta nueva no herede nada.
 */
export function empezarCuentaNueva() {
  olvidarContrasenaAlta();
}
