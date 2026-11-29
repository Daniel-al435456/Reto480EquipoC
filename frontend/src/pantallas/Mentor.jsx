import { useCallback, useEffect, useRef, useState } from 'react';
import { estadoServidor, preguntarMentor, solicitarTutorHumano } from '../api/cliente.js';
import { Boton } from '../componentes/Boton.jsx';
import { IconoCerrar, IconoEnviar, IconoMentor } from '../componentes/Iconos.jsx';
import { Pato } from '../componentes/Pato.jsx';
import { TextoTecleado } from '../componentes/TextoTecleado.jsx';
import { Pantalla } from '../componentes/Pantalla.jsx';
import { contextoIA, historialIA, progresoIA, volverDesdeMentor } from '../api/mentor.js';
import { useEstado } from '../hooks/useEstado.jsx';
import comun from './comun.module.css';
import estilos from './Mentor.module.css';

const SUGERENCIAS = ['No entiendo las condicionales', '¿Qué es una variable?', 'Dame un ejemplo'];

/**
 * Pantalla 5 del boceto: mentor virtual (agente Mentor, propuesta P1).
 * Responde dudas y, además, escribe por iniciativa propia cuando detecta que el alumno se atasca.
 * Si se abre desde una lección, sabe de qué lección se habla (historia H9).
 */
export function Mentor({ navegar }) {
  const { estado, anadirMensaje, marcarMentorLeido, registrarEvento, ponerContextoMentor, cambiarMentorIA } = useEstado();
  const contexto = estado.contextoMentor;
  const avatar = estado.ajustes.mentor;

  // Los mensajes que llegan mientras la pantalla está abierta se muestran letra a letra.
  const vistos = useRef(new Set(estado.mensajesMentor.map((m) => m.id)));
  const [tecleando, setTecleando] = useState(null);
  const [caraPato, setCaraPato] = useState(null);
  useEffect(() => {
    const ultimo = estado.mensajesMentor[estado.mensajesMentor.length - 1];
    if (ultimo && !vistos.current.has(ultimo.id)) {
      vistos.current.add(ultimo.id);
      if (ultimo.autor === 'mentor') setTecleando(ultimo.id);
    }
  }, [estado.mensajesMentor]);
  const alTerminar = useCallback(() => {
    setTecleando(null);
    setCaraPato(null);
  }, []);
  const ultimoMentor = [...estado.mensajesMentor].reverse().find((m) => m.autor === 'mentor');
  const datosConsulta = {
    cursoId: estado.cursoId,
    leccionId: contexto?.leccionId,
    ...contextoIA(estado),
    progreso: progresoIA(estado),
  };
  const [conectado, setConectado] = useState(null);
  useEffect(() => {
    estadoServidor().then(setConectado);
  }, []);
  const [texto, setTexto] = useState('');
  const [esperando, setEsperando] = useState(false);
  const finConversacion = useRef(null);

  useEffect(() => {
    marcarMentorLeido();
  }, [marcarMentorLeido]);

  useEffect(() => {
    finConversacion.current?.scrollIntoView({ block: 'end' });
  }, [estado.mensajesMentor.length, esperando]);

  const enviar = async (pregunta) => {
    const limpia = pregunta.trim();
    if (!limpia || esperando) return;
    // La conversación anterior se toma antes de añadir la pregunta nueva, que va aparte.
    const historial = historialIA(estado.mensajesMentor.slice(1));
    anadirMensaje({ autor: 'alumno', texto: limpia });
    registrarEvento('pregunta_mentor', { cursoId: estado.cursoId, leccionId: contexto?.leccionId });
    setTexto('');
    setEsperando(true);
    const respuesta = await preguntarMentor(limpia, { ...datosConsulta, historial });
    anadirMensaje({
      autor: 'mentor',
      texto: respuesta.texto,
      // Transparencia: se indica cuándo la respuesta la ha redactado la IA y cuándo es una de respaldo
      // (sin clave de IA, si la IA falla o sin conexión con el servidor), que es más sencilla.
      ia: respuesta.origen === 'api' && respuesta.redactadoPorIa === true,
      respaldo: !(respuesta.origen === 'api' && respuesta.redactadoPorIa === true),
      // El mentor puede proponer abrir una lección: se muestra un botón para ir a ella.
      ...(respuesta.leccionId && respuesta.leccionTitulo
        ? { leccionId: respuesta.leccionId, leccionTitulo: respuesta.leccionTitulo }
        : {}),
    });
    if (respuesta.derivado) registrarEvento('derivacion_tutor', { cursoId: estado.cursoId, porMentor: true });
    setEsperando(false);
  };

  const pedirHumano = async () => {
    setEsperando(true);
    registrarEvento('derivacion_tutor', { cursoId: estado.cursoId });
    anadirMensaje({ autor: 'alumno', texto: 'Quiero hablar con un tutor.' });
    anadirMensaje({ autor: 'mentor', texto: await solicitarTutorHumano(datosConsulta) });
    setEsperando(false);
  };

  // Vuelve a la pantalla desde la que se abrió; desde la pestaña de la barra no hay botón (api/mentor.js).
  const volver = volverDesdeMentor(contexto, estado);
  const alVolver = volver ? () => navegar(volver.ruta) : undefined;

  if (!estado.mentorIA) {
    return (
      <Pantalla titulo="Mentor" icono={<IconoMentor tamano={22} />} alVolver={alVolver} textoVolver={volver?.texto}>
        <div className={comun.tarjeta}>
          <h2>Has desactivado el mentor con IA</h2>
          <p className={comun.medio}>
            Puedes seguir estudiando con normalidad. Si tienes una duda, escribe a un tutor de la academia.
          </p>
          <div className={comun.acciones}>
            <Boton onClick={pedirHumano} disabled={esperando}>
              Hablar con un tutor de la academia
            </Boton>
            <Boton variante="texto" onClick={() => cambiarMentorIA(true)}>
              Activar el mentor con IA
            </Boton>
          </div>
        </div>
        {estado.mensajesMentor.length > 1 && (
          <p className={comun.secundario}>{estado.mensajesMentor[estado.mensajesMentor.length - 1].texto}</p>
        )}
      </Pantalla>
    );
  }

  return (
    <Pantalla
      titulo="Mentor"
      subtitulo="Responde con el contenido de tu curso"
      icono={<IconoMentor tamano={22} />}
      alVolver={alVolver}
      textoVolver={volver?.texto}
    >
      {contexto?.leccionId && (
        <div className={estilos.contexto}>
          <span>
            Hablando de: <strong>{contexto.titulo}</strong>
          </span>
          <button
            type="button"
            className={estilos.quitarContexto}
            // Deja de hablar de la lección, pero se sigue pudiendo volver a donde estaba.
            onClick={() => ponerContextoMentor(contexto.origen ? { origen: contexto.origen } : null)}
            aria-label={`Dejar de hablar de ${contexto.titulo} y preguntar sobre cualquier tema`}
          >
            <IconoCerrar tamano={16} />
          </button>
        </div>
      )}

      <p className={comun.secundario}>
        Respuestas basadas en el contenido del curso. El mentor usa IA y puede equivocarse: si algo no te
        cuadra, revísalo en la lección o habla con un tutor de la academia.
        {conectado === false && ' Sin conexión con el servidor, las respuestas son de ejemplo.'}
      </p>

      <ol className={estilos.conversacion} role="log" aria-label="Conversación con el mentor" aria-live="polite">
        {estado.mensajesMentor.map((m) => {
          const burbuja = (
            <div className={m.autor === 'mentor' ? estilos.mentor : estilos.alumno}>
              <span className="visualmente-oculto">{m.autor === 'mentor' ? 'Mentor:' : 'Tú:'}</span>
              {m.proactivo && <span className={estilos.marca}>Te he visto atascado</span>}
              {tecleando === m.id ? (
                <span>
                  <TextoTecleado
                    texto={m.texto}
                    alHablar={(c) => setCaraPato(m.proactivo ? (c === 'abierto' ? 'animando' : 'animando_c') : c)}
                    alTerminar={alTerminar}
                  />
                </span>
              ) : (
                m.texto
              )}
              {m.ia && tecleando !== m.id && <span className={estilos.marcaIA}>Redactado con IA</span>}
              {m.respaldo && tecleando !== m.id && (
                <span className={estilos.marcaIA}>
                  Respuesta automática: la IA no está disponible ahora mismo, así que puede ser menos precisa.
                </span>
              )}
              {m.leccionId && estado.cursoId && tecleando !== m.id && (
                <button
                  type="button"
                  className={`${estilos.sugerencia} ${estilos.irLeccion}`}
                  onClick={() => {
                    ponerContextoMentor({ leccionId: m.leccionId, titulo: m.leccionTitulo });
                    navegar(`/curso/${estado.cursoId}/leccion/${m.leccionId}`);
                  }}
                >
                  Ir a «{m.leccionTitulo}»
                </button>
              )}
            </div>
          );
          // El pato acompaña al último mensaje del mentor (salvo mientras escribe la respuesta siguiente).
          const conPato = avatar !== 'ninguno' && m.id === ultimoMentor?.id && !esperando;
          return (
            <li key={m.id} className={m.autor === 'mentor' ? estilos.filaMentor : estilos.filaAlumno}>
              {conPato && (
                <Pato variante={avatar} cara={caraPato} reposo={m.proactivo ? 'animando_c' : 'cerrado'} tamano={56} />
              )}
              {burbuja}
            </li>
          );
        })}
        {esperando && (
          <li className={estilos.filaMentor} aria-label="El mentor está escribiendo">
            {avatar !== 'ninguno' && <Pato variante={avatar} cara="pensando" tamano={56} />}
            <div className={estilos.mentor}>
              <span className={estilos.escribiendo} aria-hidden="true">
                <span />
                <span />
                <span />
              </span>
            </div>
          </li>
        )}
      </ol>
      <div ref={finConversacion} />

      <div className={estilos.sugerencias} aria-label="Preguntas sugeridas" role="group">
        {SUGERENCIAS.map((s) => (
          <button key={s} type="button" className={estilos.sugerencia} onClick={() => enviar(s)} disabled={esperando}>
            {s}
          </button>
        ))}
        <button type="button" className={estilos.sugerencia} onClick={pedirHumano} disabled={esperando}>
          Hablar con un tutor de la academia
        </button>
      </div>

      <form
        className={estilos.formulario}
        onSubmit={(e) => {
          e.preventDefault();
          enviar(texto);
        }}
      >
        <label htmlFor="pregunta-mentor" className="visualmente-oculto">
          Escribe tu pregunta
        </label>
        <input
          id="pregunta-mentor"
          className={comun.campo}
          type="text"
          placeholder="¿Dudas?"
          value={texto}
          onChange={(e) => setTexto(e.target.value)}
          autoComplete="off"
          enterKeyHint="send"
        />
        <button type="submit" className={estilos.enviar} disabled={!texto.trim() || esperando} aria-label="Enviar pregunta">
          <IconoEnviar />
        </button>
      </form>
    </Pantalla>
  );
}
