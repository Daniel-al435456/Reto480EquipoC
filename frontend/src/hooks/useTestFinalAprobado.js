import { useEffect, useState } from 'react';
import { obtenerProgresoServidor } from '../api/cliente.js';

/**
 * Si el alumno ya aprobó el test final del curso (H11), según el servidor: true, false o null mientras no responde.
 * Solo pregunta cuando `activo` (todas las lecciones superadas y con backend). No se guarda en el estado del móvil:
 * se pregunta al abrir la pantalla, así que vale igual desde cualquier dispositivo.
 */
export function useTestFinalAprobado(cursoId, activo) {
  const [aprobado, setAprobado] = useState(null);

  useEffect(() => {
    if (!activo) return undefined;
    let vigente = true;
    obtenerProgresoServidor()
      .then((progreso) => vigente && setAprobado(progreso?.cursoId === cursoId && Boolean(progreso.testFinalAprobado)))
      .catch(() => vigente && setAprobado(false));
    return () => {
      vigente = false;
    };
  }, [cursoId, activo]);

  return activo ? aprobado : null;
}
