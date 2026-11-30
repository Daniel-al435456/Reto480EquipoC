import { useEffect, useState } from 'react';
import { usaBackend, empezarExamenServidor, enviarExamenServidor } from '../api/cliente.js';
import { leccionesParaRepasar, opcionesDePregunta } from '../api/examen.js';
import { mensajeDeError } from '../api/sesion.js';
import { Boton } from '../componentes/Boton.jsx';
import { Pantalla } from '../componentes/Pantalla.jsx';
import { useCurso } from '../hooks/useCurso.js';
import comun from './comun.module.css';

const AVISOS = {
  examen_ya_aprobado: 'Ya has aprobado el test final de este curso.',
  // Progreso solo lo ofrece con todas las lecciones superadas en este móvil: si el servidor dice que faltan, lo más
  // probable es que el progreso aún no haya llegado.
  lecciones_pendientes:
    'Aún no nos consta que hayas superado todas las lecciones. Si acabas de terminar una, espera unos segundos y vuelve a intentarlo.',
  examen_no_disponible: 'Este curso todavía no tiene test final.',
  intento_ya_respondido: 'Este intento ya estaba corregido. Empieza uno nuevo.',
};

/**
 * Test final del curso (H11): una pregunta por pantalla, como el test inicial. Las preguntas llegan sin las
 * respuestas y lo corrige el backend. Aprobarlo da acceso al certificado (H10); si suspende, ve qué repasar y puede
 * repetirlo con otras preguntas.
 */
export function TestFinal({ cursoId, navegar }) {
  const curso = useCurso(cursoId);
  const [intento, setIntento] = useState(0);
  const [examen, setExamen] = useState(null);
  const [error, setError] = useState(null);
  const [indice, setIndice] = useState(0);
  const [respuestas, setRespuestas] = useState({});
  const [enviando, setEnviando] = useState(false);
  const [errorEnvio, setErrorEnvio] = useState('');
  const [resultado, setResultado] = useState(null);

  useEffect(() => {
    if (!usaBackend) return undefined;
    let vigente = true;
    setExamen(null);
    setError(null);
    setResultado(null);
    setIndice(0);
    setRespuestas({});
    empezarExamenServidor(cursoId)
      .then((datos) => vigente && setExamen(datos))
      .catch((e) => vigente && setError(e));
    return () => {
      vigente = false;
    };
  }, [cursoId, intento]);

  const volver = () => navegar('/progreso');
  const alCertificado = () => navegar(`/curso/${cursoId}/certificado`);

  if (!usaBackend) {
    return (
      <Pantalla titulo="Test final" alVolver={volver}>
        <p>El test final necesita conexión con la academia, y esta versión de la app funciona sin ella.</p>
      </Pantalla>
    );
  }

  if (error) {
    const aviso = AVISOS[error.codigo];
    return (
      <Pantalla titulo="Test final" alVolver={volver}>
        <p role="alert" className={`${comun.aviso} ${aviso ? '' : comun.incorrecto}`}>
          {aviso ?? mensajeDeError(error)}
        </p>
        {error.codigo === 'examen_ya_aprobado' ? (
          <Boton anchoCompleto onClick={alCertificado}>
            Consigue tu certificado
          </Boton>
        ) : error.codigo === 'examen_no_disponible' ? (
          <Boton anchoCompleto onClick={volver}>
            Volver a tu recorrido
          </Boton>
        ) : (
          <Boton anchoCompleto onClick={() => setIntento((n) => n + 1)}>
            Reintentar
          </Boton>
        )}
      </Pantalla>
    );
  }

  if (!examen) {
    return (
      <Pantalla titulo="Test final" alVolver={volver}>
        <p role="status">Preparando tus preguntas…</p>
      </Pantalla>
    );
  }

  if (resultado) {
    const { aciertos, total, aprobado, aprobadoCon, leccionesARepasar } = resultado;
    if (aprobado) {
      return (
        <Pantalla
          titulo="¡Has aprobado el test final!"
          pie={
            <Boton anchoCompleto onClick={alCertificado}>
              Consigue tu certificado
            </Boton>
          }
        >
          <p role="status">
            Has acertado {aciertos} de {total}.
          </p>
        </Pantalla>
      );
    }
    const repasar = curso ? leccionesParaRepasar(curso, leccionesARepasar) : [];
    return (
      <Pantalla
        titulo="Esta vez no ha salido"
        alVolver={volver}
        pie={
          <Boton anchoCompleto onClick={() => setIntento((n) => n + 1)}>
            Intentarlo de nuevo
          </Boton>
        }
      >
        <p role="status">
          Has acertado {aciertos} de {total}. Necesitas {aprobadoCon} para aprobar.
        </p>
        {repasar.length > 0 && (
          <>
            <h2>Te conviene repasar</h2>
            <ul className={comun.listaCompacta}>
              {repasar.map((leccion) => (
                <li key={leccion.id}>
                  <Boton variante="texto" onClick={() => navegar(`/curso/${cursoId}/leccion/${leccion.id}`)}>
                    {leccion.titulo}
                  </Boton>
                </li>
              ))}
            </ul>
          </>
        )}
        <p className={comun.secundario}>Cada intento tiene otras preguntas. Puedes repetirlo cuando quieras.</p>
      </Pantalla>
    );
  }

  const { preguntas } = examen;
  const pregunta = preguntas[indice];
  const elegida = respuestas[pregunta.id];
  const ultima = indice === preguntas.length - 1;

  const siguiente = async () => {
    if (!ultima) {
      setIndice(indice + 1);
      return;
    }
    setEnviando(true);
    setErrorEnvio('');
    try {
      setResultado(await enviarExamenServidor(examen.intentoId, respuestas));
    } catch (e) {
      // Si la corrección llegó al servidor pero se perdió la respuesta, ese intento ya no vale: se empieza otro.
      if (e.codigo === 'intento_ya_respondido') setError(e);
      else setErrorEnvio(mensajeDeError(e));
    } finally {
      setEnviando(false);
    }
  };

  return (
    <Pantalla
      etiqueta={`Test final${curso ? ` · ${curso.titulo}` : ''}`}
      titulo={pregunta.enunciado}
      alVolver={indice > 0 ? () => setIndice(indice - 1) : volver}
      textoVolver={indice > 0 ? 'Pregunta anterior' : 'Salir del test final'}
      progreso={{ valor: indice + 1, maximo: preguntas.length, etiqueta: `Pregunta ${indice + 1} de ${preguntas.length}` }}
      pie={
        <>
          {errorEnvio && (
            <p role="alert" className={`${comun.aviso} ${comun.incorrecto}`}>
              {errorEnvio}
            </p>
          )}
          <Boton anchoCompleto disabled={elegida === undefined || enviando} onClick={siguiente}>
            {enviando ? 'Corrigiendo…' : ultima ? 'Entregar el test' : 'Siguiente'}
          </Boton>
        </>
      }
    >
      <fieldset className={comun.grupo} key={pregunta.id}>
        <legend className="visualmente-oculto">{pregunta.enunciado}</legend>
        <div className={comun.opciones}>
          {opcionesDePregunta(pregunta).map(({ texto, valor }) => (
            <label key={String(valor)} className={comun.opcion}>
              <input
                type="radio"
                name={pregunta.id}
                checked={elegida === valor}
                onChange={() => setRespuestas({ ...respuestas, [pregunta.id]: valor })}
              />
              <span className={pregunta.tipo === 'test' ? comun.codigo : undefined}>{texto}</span>
            </label>
          ))}
        </div>
      </fieldset>
    </Pantalla>
  );
}
