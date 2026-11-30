/*
 * Certificado de curso completado (H10, issue #77). Reglas puras, sin React.
 * El certificado lo emite y lo verifica el backend (backend/app/servicios/certificados.py); aquí solo se decide
 * cuándo ofrecerlo y cómo se escriben el código, el enlace y la fecha.
 */

/** Código de un certificado: R480 y cuatro grupos de base32 de Crockford (sin I, L, O ni U). */
const FORMATO = /^R480(-[0-9A-HJKMNP-TV-Z]{4}){4}$/;

/**
 * Qué se ofrece con todas las lecciones superadas: 'certificado' si ya aprobó el test final; si no, 'pedir' el test
 * final, que da el certificado (H11 y H10); 'sin_conexion' si la app funciona sin backend (nadie podría corregirlo
 * ni verificarlo), o null si aún quedan lecciones por superar. `aprobado` es null mientras el servidor no lo dice.
 */
export function opcionTestFinal(pendientes, conServidor, aprobado = null) {
  if (pendientes > 0) return null;
  if (!conServidor) return 'sin_conexion';
  return aprobado ? 'certificado' : 'pedir';
}

/**
 * El código como lo guarda el backend, para aceptarlo escrito a mano: sin espacios ni guiones y en mayúsculas;
 * O vale por 0 e I o L por 1 (base32 de Crockford). Igual que `normalizar_codigo` del backend.
 */
export function normalizarCodigo(texto) {
  const limpio = String(texto ?? '').replace(/[\s-]+/g, '').toUpperCase();
  if (limpio.length !== 20 || !limpio.startsWith('R480')) return limpio;
  const resto = limpio.slice(4).replace(/O/g, '0').replace(/[IL]/g, '1');
  return ['R480', ...resto.match(/.{4}/g)].join('-');
}

export function codigoConFormato(codigo) {
  return FORMATO.test(codigo);
}

/** Enlace público para verificar el certificado en esta misma app (la navegación va en el hash). */
export function enlaceVerificacion(direccionApp, codigo) {
  return `${direccionApp.split('#')[0]}#/verificar/${codigo}`;
}

/**
 * «30 de noviembre de 2026», con la hora de la academia (España): el certificado dice la misma fecha lo abra quien
 * lo abra, en el PDF y en la página de verificación.
 */
export function fechaCertificado(iso) {
  return new Date(iso).toLocaleDateString('es-ES', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Europe/Madrid',
  });
}
