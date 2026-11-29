import { Boton } from './Boton.jsx';
import comun from '../pantallas/comun.module.css';

/**
 * Aviso de una sesión a medias (sesionAMedias en api/planificador.js), en Hoy y en la ficha de una lección: en qué
 * lección y en qué paso va, qué pasa si empieza otra cosa (`consecuencia`) y un botón para continuarla.
 * `variante` es la del botón: principal en Hoy, secundaria en la ficha, donde la acción principal es la lección.
 */
export function AvisoSesionAMedias({ aMedias, consecuencia, navegar, variante }) {
  if (!aMedias) return null;
  return (
    <section className={comun.tarjeta} aria-labelledby="titulo-a-medias">
      <h2 id="titulo-a-medias">Tienes una sesión a medias</h2>
      <p className={comun.secundario}>
        {aMedias.titulo} · paso {aMedias.paso} de {aMedias.pasos}. {consecuencia}
      </p>
      <Boton anchoCompleto variante={variante} onClick={() => navegar(aMedias.ruta)}>
        Continuar la sesión
      </Boton>
    </section>
  );
}
