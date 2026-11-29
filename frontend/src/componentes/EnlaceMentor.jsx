import { rutaSesion } from '../api/mentor.js';
import { useEstado } from '../hooks/useEstado.jsx';
import comun from '../pantallas/comun.module.css';
import { IconoMentor } from './Iconos.jsx';

/**
 * Enlace al mentor dentro de una sesión (vídeo y actividades), hablando de la lección y con vuelta al paso en curso.
 * Con el mentor con IA desactivado, el mentor ofrece hablar con un tutor de la academia, y el enlace lo dice.
 */
export function EnlaceMentor({ leccion, navegar }) {
  const { estado } = useEstado();
  const abrirMentor = useAbrirMentorDeLeccion(navegar);
  return (
    <a
      href="#/mentor"
      className={comun.enlaceAccion}
      onClick={(e) => {
        e.preventDefault();
        abrirMentor(leccion);
      }}
    >
      <IconoMentor tamano={18} /> {estado.mentorIA ? '¿Dudas? Pregunta al mentor' : '¿Dudas? Habla con un tutor'}
    </a>
  );
}

/** Abre el mentor hablando de una lección de la sesión, con vuelta al paso en curso (también la pista del mentor). */
export function useAbrirMentorDeLeccion(navegar) {
  const { estado, ponerContextoMentor } = useEstado();
  return (leccion) => {
    ponerContextoMentor({ leccionId: leccion.id, titulo: leccion.titulo, origen: rutaSesion(estado) });
    navegar('/mentor');
  };
}
