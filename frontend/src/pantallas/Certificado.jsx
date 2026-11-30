import { useEffect, useState } from 'react';
import { enlaceVerificacion, fechaCertificado } from '../api/certificado.js';
import { pedirCertificadoServidor } from '../api/cliente.js';
import { mensajeDeError } from '../api/sesion.js';
import { Boton } from '../componentes/Boton.jsx';
import { Pantalla } from '../componentes/Pantalla.jsx';
import comun from './comun.module.css';
import estilos from './Certificado.module.css';

const ERRORES = {
  examen_no_aprobado: 'Aprueba el test final del curso para conseguir tu certificado.',
  certificados_no_disponibles: 'Los certificados no están disponibles ahora mismo. Inténtalo más tarde.',
};

/** Certificado del curso completado (H10). Lo emite el backend; aquí se muestra para guardarlo o imprimirlo. */
export function Certificado({ cursoId, navegar }) {
  const [certificado, setCertificado] = useState(null);
  const [error, setError] = useState(null);
  const [sinExamen, setSinExamen] = useState(false);
  const [copiado, setCopiado] = useState(null); // null, 'si' o 'no'
  const [intento, setIntento] = useState(0);

  useEffect(() => {
    let vigente = true;
    setError(null);
    pedirCertificadoServidor(cursoId)
      .then((datos) => vigente && setCertificado(datos))
      .catch((e) => {
        if (!vigente) return;
        setSinExamen(e.codigo === 'examen_no_aprobado');
        setError(ERRORES[e.codigo] ?? mensajeDeError(e));
      });
    return () => {
      vigente = false;
    };
  }, [cursoId, intento]);

  const volver = () => navegar('/progreso');

  if (!certificado) {
    return (
      <Pantalla titulo="Tu certificado" alVolver={volver}>
        {error ? (
          <>
            <p role="alert" className={`${comun.aviso} ${comun.incorrecto}`}>
              {error}
            </p>
            {sinExamen ? (
              <Boton anchoCompleto onClick={() => navegar(`/curso/${cursoId}/test-final`)}>
                Hacer el test final
              </Boton>
            ) : (
              <Boton anchoCompleto onClick={() => setIntento((n) => n + 1)}>
                Reintentar
              </Boton>
            )}
          </>
        ) : (
          <p role="status">Preparando tu certificado…</p>
        )}
      </Pantalla>
    );
  }

  const enlace = enlaceVerificacion(window.location.href, certificado.codigo);
  const copiar = async () => {
    try {
      await navigator.clipboard.writeText(enlace);
      setCopiado('si');
    } catch {
      setCopiado('no');
    }
  };

  return (
    <Pantalla
      titulo="Tu certificado"
      alVolver={volver}
      pie={
        <div className={estilos.acciones}>
          <Boton anchoCompleto onClick={() => window.print()}>
            Guardar o imprimir
          </Boton>
          <Boton anchoCompleto variante="secundario" onClick={copiar}>
            Copiar enlace
          </Boton>
          {copiado && (
            <p role="status" className={comun.secundario}>
              {copiado === 'si'
                ? 'Enlace copiado.'
                : 'No hemos podido copiarlo. Mantén pulsado «Verificar este certificado» para copiar el enlace.'}
            </p>
          )}
        </div>
      }
    >
      <article className={estilos.certificado} aria-label="Certificado">
        <p className={estilos.marca}>480 Academy</p>
        <p className={estilos.tipo}>Certificado de finalización</p>
        <p>certifica que</p>
        <p className={estilos.nombre}>{certificado.nombreCompleto}</p>
        <p>ha completado el curso</p>
        <p className={estilos.curso}>{certificado.cursoTitulo}</p>
        <p>
          el <time dateTime={certificado.completadoEn}>{fechaCertificado(certificado.completadoEn)}</time>
        </p>
        <div className={estilos.verificacion}>
          <p>Código de verificación</p>
          <code className={estilos.codigo}>{certificado.codigo}</code>
          <p>
            Emitido el <time dateTime={certificado.emitidoEn}>{fechaCertificado(certificado.emitidoEn)}</time>
          </p>
          <a className={estilos.enlace} href={enlace}>
            Verificar este certificado
          </a>
        </div>
      </article>
      <p className={comun.secundario}>
        Cualquiera puede comprobar que es auténtico con el código o el enlace: solo verá tu nombre, el curso y las
        fechas.
      </p>
    </Pantalla>
  );
}
