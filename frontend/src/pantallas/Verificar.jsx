import { useEffect, useState } from 'react';
import { codigoConFormato, fechaCertificado, normalizarCodigo } from '../api/certificado.js';
import { usaBackend, verificarCertificadoServidor } from '../api/cliente.js';
import { mensajeDeError } from '../api/sesion.js';
import { Boton } from '../componentes/Boton.jsx';
import { Campo } from '../componentes/Campo.jsx';
import { Pantalla } from '../componentes/Pantalla.jsx';
import comun from './comun.module.css';

const FORMATO = 'R480-XXXX-XXXX-XXXX-XXXX';

/**
 * Verificación pública de un certificado (H10): cualquiera, sin cuenta, comprueba con el código que el certificado
 * existe y no se ha modificado. Solo muestra el nombre completo, el curso y las fechas de finalización y de emisión.
 */
export function Verificar({ codigo: codigoRuta, navegar }) {
  const codigo = codigoRuta ? normalizarCodigo(codigoRuta) : '';
  const [resultado, setResultado] = useState(null); // { certificado } o { error }
  const [intento, setIntento] = useState(0);
  const [texto, setTexto] = useState('');
  const [errorCampo, setErrorCampo] = useState('');

  useEffect(() => {
    if (!codigo || !usaBackend) return undefined;
    if (!codigoConFormato(codigo)) {
      setResultado({ error: 'certificado_no_encontrado' });
      return undefined;
    }
    let vigente = true;
    setResultado(null);
    verificarCertificadoServidor(codigo)
      .then((certificado) => vigente && setResultado({ certificado }))
      .catch((e) => vigente && setResultado({ error: e.codigo, mensaje: mensajeDeError(e) }));
    return () => {
      vigente = false;
    };
  }, [codigo, intento]);

  const comprobar = (evento) => {
    evento.preventDefault();
    const escrito = normalizarCodigo(texto);
    if (!codigoConFormato(escrito)) {
      setErrorCampo(`Escribe el código completo, con la forma ${FORMATO}.`);
      return;
    }
    setErrorCampo('');
    navegar(`/verificar/${escrito}`);
  };

  // Quien llega por un enlace puede no tener cuenta: el inicio le lleva a la bienvenida o a su curso.
  const salir = () => navegar('/');

  const formulario = (
    <form className={comun.grupo} onSubmit={comprobar} noValidate>
      <Campo
        etiqueta="Código del certificado"
        ayuda={`Está en el certificado, con la forma ${FORMATO}.`}
        error={errorCampo}
        valor={texto}
        alCambiar={setTexto}
        autoCapitalize="characters"
        autoComplete="off"
        spellCheck={false}
      />
      <Boton type="submit" anchoCompleto>
        Comprobar
      </Boton>
    </form>
  );

  if (!usaBackend) {
    return (
      <Pantalla alVolver={salir} textoVolver="Ir a 480 Academy" titulo="Verificar un certificado">
        <p>La verificación necesita conexión con la academia, y esta versión de la app funciona sin ella.</p>
      </Pantalla>
    );
  }

  if (!codigo) {
    return (
      <Pantalla alVolver={salir} textoVolver="Ir a 480 Academy" titulo="Verificar un certificado" subtitulo="Comprueba que un certificado de 480 Academy es auténtico.">
        {formulario}
      </Pantalla>
    );
  }

  if (!resultado) {
    return (
      <Pantalla alVolver={salir} textoVolver="Ir a 480 Academy" titulo="Verificar un certificado">
        <p role="status">Comprobando el certificado…</p>
      </Pantalla>
    );
  }

  if (resultado.certificado) {
    const { nombreCompleto, cursoTitulo, completadoEn, emitidoEn } = resultado.certificado;
    return (
      <Pantalla alVolver={salir} textoVolver="Ir a 480 Academy" titulo="Certificado válido">
        <p role="status" className={`${comun.aviso} ${comun.correcto}`}>
          Lo emitió 480 Academy y sus datos no se han modificado.
        </p>
        <dl className={comun.lista}>
          <dt className={comun.secundario}>Nombre</dt>
          <dd>{nombreCompleto}</dd>
          <dt className={comun.secundario}>Curso completado</dt>
          <dd>{cursoTitulo}</dd>
          <dt className={comun.secundario}>Fecha de finalización</dt>
          <dd>
            <time dateTime={completadoEn}>{fechaCertificado(completadoEn)}</time>
          </dd>
          <dt className={comun.secundario}>Fecha de emisión</dt>
          <dd>
            <time dateTime={emitidoEn}>{fechaCertificado(emitidoEn)}</time>
          </dd>
          <dt className={comun.secundario}>Código</dt>
          <dd>
            <code>{codigo}</code>
          </dd>
        </dl>
        <h2>Comprobar otro certificado</h2>
        {formulario}
      </Pantalla>
    );
  }

  const { error, mensaje } = resultado;
  const titulos = {
    certificado_no_encontrado: 'Certificado no encontrado',
    certificado_no_valido: 'Certificado no válido',
  };
  const textos = {
    certificado_no_encontrado: `No hay ningún certificado con el código ${codigo}. Revisa que esté bien escrito.`,
    certificado_no_valido: 'Sus datos no coinciden con los que se emitieron: no lo des por bueno.',
  };
  return (
    <Pantalla alVolver={salir} textoVolver="Ir a 480 Academy" titulo={titulos[error] ?? 'No se ha podido comprobar'}>
      <p role="alert" className={`${comun.aviso} ${comun.incorrecto}`}>
        {textos[error] ?? mensaje}
      </p>
      {!titulos[error] && (
        <Boton anchoCompleto onClick={() => setIntento((n) => n + 1)}>
          Reintentar
        </Boton>
      )}
      <h2>Comprobar otro certificado</h2>
      {formulario}
    </Pantalla>
  );
}
