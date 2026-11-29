import { useEffect, useRef, useState } from 'react';
import { corregirRespuestaEscrita, mensajeProactivoMentor } from '../api/cliente.js';
import { Boton } from '../componentes/Boton.jsx';
import { IconoMentor } from '../componentes/Iconos.jsx';
import { Pato } from '../componentes/Pato.jsx';
import { Pantalla } from '../componentes/Pantalla.jsx';
import { contextoIA, progresoIA } from '../api/mentor.js';
import { actividadesGuardadas } from '../api/progreso.js';
import { EnlaceMentor, useAbrirMentorDeLeccion } from '../componentes/EnlaceMentor.jsx';
import { useEstado } from '../hooks/useEstado.jsx';
import comun from './comun.module.css';
import estilos from './Actividades.module.css';

/** Fallos en una lección a partir de los cuales el mentor interviene sin que se lo pidan. */
const FALLOS_PARA_AYUDA = 2;

/**
 * Pantalla 4 del boceto: actividades de verdadero/falso y de respuesta escrita.
 * Seguimiento continuo: cada respuesta se registra como evento de aprendizaje.
 */
export function Actividades({ leccion, paso, numero, total, cuentaComoLeccion, alSiguiente, alSalir, navegar }) {
  const { estado, registrarEvento, anadirMensaje, completarLeccion, guardarActividades } = useEstado();
  const abrirMentor = useAbrirMentorDeLeccion(navegar);
  // Si el alumno fue al mentor y vuelve, sigue donde estaba (api/progreso.js, actividadesGuardadas).
  const pasoSesion = numero - 1;
  const [guardadas] = useState(() => actividadesGuardadas(estado, pasoSesion, leccion.id));
  const [indice, setIndice] = useState(guardadas?.indice ?? 0);
  const [respuesta, setRespuesta] = useState(guardadas?.respuesta ?? null);
  const [resultado, setResultado] = useState(guardadas?.resultado ?? null);
  const [comprobando, setComprobando] = useState(false);
  const [aciertos, setAciertos] = useState(guardadas?.aciertos ?? 0);
  const [pistaMentor, setPistaMentor] = useState(null);
  const fallos = useRef(guardadas?.fallos ?? 0);
  // Actividad en pantalla, para descartar una pista del mentor que llegue cuando el alumno ya ha pasado a otra.
  const indiceActual = useRef(indice);
  indiceActual.current = indice;

  // Foco para el teclado y el lector de pantalla: al pasar de actividad, al enunciado nuevo; al terminar de comprobar,
  // al botón si se había perdido (se desactiva mientras se corrige una respuesta escrita).
  const enunciado = useRef(null);
  const botonPrincipal = useRef(null);
  const primeraActividad = useRef(true);
  useEffect(() => {
    if (primeraActividad.current) {
      primeraActividad.current = false;
      return;
    }
    enunciado.current?.focus();
  }, [indice]);
  useEffect(() => {
    if (resultado && (!document.activeElement || document.activeElement === document.body)) botonPrincipal.current?.focus();
  }, [resultado]);

  useEffect(() => {
    // La respuesta solo se guarda una vez comprobada: mientras escribe, no hace falta.
    guardarActividades(pasoSesion, {
      leccionId: leccion.id,
      indice,
      aciertos,
      fallos: fallos.current,
      resultado,
      respuesta: resultado ? respuesta : null,
    });
    // Se guarda al cambiar de actividad, de aciertos o al comprobar (la respuesta y los fallos van con ellos). El paso y la
    // lección no cambian: Sesion.jsx vuelve a montar esta pantalla en cada paso (key={indice}). La pista del mentor no se
    // guarda: al volver, ya está en la conversación. La respuesta escrita se queda en el móvil hasta que termina la sesión.
  }, [indice, aciertos, resultado]);

  const actividades = leccion.actividades;
  const terminado = indice >= actividades.length;
  const actividad = actividades[indice];

  const comprobar = async () => {
    setComprobando(true);
    let correcta;
    let solucion;
    let comentario = null;
    if (actividad.tipo === 'vf') {
      correcta = respuesta === actividad.correcta;
    } else {
      const corregida = await corregirRespuestaEscrita(actividad, respuesta ?? '', contextoIA(estado));
      ({ correcta, solucion } = corregida);
      // Solo se muestra el comentario de la IA cuando el backend confirma que lo ha redactado ella.
      if (corregida.origen === 'api' && corregida.redactadoPorIa === true) comentario = corregida.comentario;
    }
    setComprobando(false);
    setResultado({ correcta, solucion, comentario });
    registrarEvento('actividad_respondida', { leccionId: leccion.id, actividadId: actividad.id, correcta });

    if (correcta) {
      setAciertos((a) => a + 1);
    } else {
      fallos.current += 1;
      if (fallos.current === FALLOS_PARA_AYUDA && estado.mentorIA) {
        const enActividad = indice;
        const texto = await mensajeProactivoMentor(leccion, {
          cursoId: estado.cursoId,
          ...contextoIA(estado),
          progreso: progresoIA(estado),
        });
        anadirMensaje({ autor: 'mentor', texto, proactivo: true });
        registrarEvento('mentor_proactivo', { leccionId: leccion.id, senal: 'fallos_repetidos' });
        // La pista es de esta actividad: si ya ha pasado a otra, queda en la conversación con el mentor.
        if (indiceActual.current === enActividad) setPistaMentor(texto);
      }
    }
  };

  const siguienteActividad = () => {
    const nuevoIndice = indice + 1;
    setIndice(nuevoIndice);
    setRespuesta(null);
    setResultado(null);
    setPistaMentor(null);
    if (nuevoIndice >= actividades.length && cuentaComoLeccion && aciertos >= actividades.length - 1) {
      completarLeccion(leccion.id);
      registrarEvento('leccion_completada', { leccionId: leccion.id });
    }
  };

  const progreso = { valor: numero, maximo: total, etiqueta: `Paso ${numero} de ${total} de la sesión` };

  // El mentor solo se ofrece después de comprobar la respuesta (o al terminar), para que no la dé antes: el botón
  // flotante se oculta en las actividades (componentes/BotonMentor.jsx).
  const enlaceMentor = <EnlaceMentor leccion={leccion} navegar={navegar} />;

  if (terminado) {
    const superada = aciertos >= actividades.length - 1;
    return (
      <Pantalla
        antetitulo={leccion.titulo}
        titulo="Actividades terminadas"
        // Si quedan más pasos, se puede dejar la sesión aquí; en el último, «Continuar» ya lleva al final.
        alVolver={numero < total ? alSalir : undefined}
        textoVolver="Salir de la sesión"
        iconoVolver="cerrar"
        progreso={progreso}
        pie={
          <>
            {enlaceMentor}
            <Boton anchoCompleto onClick={alSiguiente}>
              Continuar
            </Boton>
          </>
        }
      >
        <div className={superada ? comun.correcto : comun.aviso} role="status">
          <strong>
            Has acertado {aciertos} de {actividades.length}.
          </strong>
          <span>
            {superada
              ? cuentaComoLeccion
                ? 'Lección superada. ¡Buen trabajo!'
                : 'Buen repaso. Cuando tengas más tiempo, completa la lección entera.'
              : 'Te recomendamos repasar esta lección: volverá a aparecer en tu próxima sesión.'}
          </span>
        </div>
      </Pantalla>
    );
  }

  const puedeComprobar = actividad.tipo === 'vf' ? respuesta !== null : (respuesta ?? '').trim().length > 0;

  return (
    <Pantalla
      antetitulo={`Actividad ${indice + 1} de ${actividades.length} · ${leccion.titulo}`}
      titulo={actividad.tipo === 'vf' ? '¿Verdadero o falso?' : 'Escribe tu respuesta'}
      alVolver={alSalir}
      textoVolver="Salir de la sesión"
      iconoVolver="cerrar"
      progreso={progreso}
      pie={
        // Siempre el mismo botón (cambia su texto): así no pierde el foco del teclado al comprobar.
        <>
          {resultado && enlaceMentor}
          <Boton
            ref={botonPrincipal}
            anchoCompleto
            disabled={!resultado && (!puedeComprobar || comprobando)}
            onClick={resultado ? siguienteActividad : comprobar}
          >
            {resultado
              ? indice === actividades.length - 1
                ? 'Terminar'
                : 'Siguiente actividad'
              : comprobando
                ? 'Comprobando…'
                : 'Comprobar'}
          </Boton>
        </>
      }
    >
      {actividad.tipo === 'vf' ? (
        <fieldset className={comun.grupo} key={actividad.id} disabled={Boolean(resultado)}>
          <legend className="visualmente-oculto">¿Verdadero o falso?</legend>
          <p ref={enunciado} tabIndex={-1} className={estilos.enunciado}>
            {actividad.enunciado}
          </p>
          <div className={estilos.dosColumnas}>
            {[
              { valor: true, texto: 'Verdadero' },
              { valor: false, texto: 'Falso' },
            ].map(({ valor, texto }) => (
              <label key={texto} className={comun.botonOpcion}>
                <input
                  type="radio"
                  name={actividad.id}
                  checked={respuesta === valor}
                  onChange={() => setRespuesta(valor)}
                />
                {texto}
              </label>
            ))}
          </div>
        </fieldset>
      ) : (
        <div className={comun.grupo} key={actividad.id}>
          <label ref={enunciado} tabIndex={-1} htmlFor={`respuesta-${actividad.id}`} className={estilos.enunciado}>
            {actividad.enunciado}
          </label>
          <input
            id={`respuesta-${actividad.id}`}
            className={comun.campoCodigo}
            type="text"
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            value={respuesta ?? ''}
            readOnly={Boolean(resultado)}
            onChange={(e) => setRespuesta(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && puedeComprobar && !resultado) comprobar();
            }}
          />
        </div>
      )}

      <div role="status" aria-live="polite" className={estilos.respuestas}>
        {resultado && (
          <div className={resultado.correcta ? comun.correcto : comun.incorrecto}>
            <strong>{resultado.correcta ? 'Correcto' : 'No es correcto'}</strong>
            {actividad.tipo === 'vf' && <span>{actividad.explicacion}</span>}
            {resultado.comentario && <span>{resultado.comentario}</span>}
            {actividad.tipo === 'escrita' && !resultado.correcta && (
              <span>
                Una respuesta válida es: <code>{resultado.solucion}</code>
              </span>
            )}
            {resultado.comentario && (
              <span className={estilos.marcaIA}>Corregido con IA. Puede equivocarse: compáralo con la lección.</span>
            )}
            {actividad.tipo === 'escrita' && !resultado.correcta && !resultado.comentario && (
              <span className={estilos.marcaIA}>
                Corregido sin IA, solo por palabras clave. Si lo has escrito de otra forma, compáralo con la solución:
                puede que también valga.
              </span>
            )}
          </div>
        )}
      </div>

      {pistaMentor && (
        <aside className={estilos.pista} aria-label="Ayuda del mentor">
          {estado.ajustes.mentor === 'ninguno' ? (
            <span className={estilos.iconoPista} aria-hidden="true">
              <IconoMentor tamano={20} />
            </span>
          ) : (
            <Pato variante={estado.ajustes.mentor} reposo="animando_c" tamano={52} />
          )}
          <div className={estilos.textoPista}>
            <strong>Tu mentor tiene una pista</strong>
            <span>{pistaMentor}</span>
            <div className={comun.acciones}>
              <button
                type="button"
                className={estilos.botonPista}
                onClick={() => abrirMentor(leccion)}
              >
                Hablar con el mentor
              </button>
              <button type="button" className={estilos.botonAhoraNo} onClick={() => setPistaMentor(null)}>
                Ahora no
              </button>
            </div>
          </div>
        </aside>
      )}
    </Pantalla>
  );
}
