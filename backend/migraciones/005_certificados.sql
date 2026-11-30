-- Certificados de curso completado (H10, issue #77): petición del cliente del 30/11/2026.
--
-- El backend emite el certificado cuando el alumno tiene superadas todas las lecciones del curso, y
-- cualquiera puede comprobarlo con su código en la página pública de verificación. Para que sea:
-- - Original: solo lo crea el backend, tras comprobar el progreso guardado. El código no se puede
--   adivinar (80 bits aleatorios en base32 de Crockford, sin I, L, O ni U para no confundirlas).
-- - Único: el código es único, y hay un solo certificado por alumno y curso.
-- - No modificable: guarda una copia del nombre, el curso y la fecha del momento en que se emitió,
--   así que no cambia si luego cambian la identidad o el curso. Un trigger impide cualquier UPDATE, y
--   la firma (HMAC-SHA256 con una clave que solo tiene el servidor, CERTIFICADOS_CLAVE) permite al
--   backend detectar una fila alterada sin la clave. La firma incluye identidad_id: una fila movida a
--   otra identidad tampoco vale. Lo que no puede detectar es una fila borrada y vuelta a insertar tal
--   cual (desde una copia de seguridad): borrar la cuenta invalida sus certificados porque borra las filas.
--
-- Cuelga de identidades, no de alumnos: guarda el nombre completo, que es un dato personal, y desde
-- alumnos no debe haber ningún camino hacia los datos personales (SPEC §6). Borrar la identidad (o el
-- alumno) borra sus certificados, que dejan de poder verificarse. Nunca llega a la IA.
--
-- No tiene actualizado_en: nunca se actualiza. Un curso con certificados no se puede borrar
-- (ON DELETE RESTRICT): el certificado tiene que seguir siendo verificable.
CREATE TABLE certificados (
  id              bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  codigo          text NOT NULL UNIQUE CHECK (codigo ~ '^R480(-[0-9A-HJKMNP-TV-Z]{4}){4}$'),
  identidad_id    bigint NOT NULL REFERENCES identidades ON DELETE CASCADE,
  curso_id        slug NOT NULL REFERENCES cursos ON DELETE RESTRICT,
  nombre_completo text NOT NULL CHECK (btrim(nombre_completo) <> ''),
  curso_titulo    text NOT NULL CHECK (btrim(curso_titulo) <> ''),
  firma           text NOT NULL CHECK (firma ~ '^[0-9a-f]{64}$'),
  -- Fecha de emisión. La pone el backend, porque forma parte de lo que firma.
  creado_en       timestamptz NOT NULL,
  UNIQUE (identidad_id, curso_id)
);

CREATE FUNCTION impedir_cambios_certificado() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'Un certificado emitido no se puede modificar (código %).', OLD.codigo;
END $$;

CREATE TRIGGER certificados_inmutables BEFORE UPDATE ON certificados
  FOR EACH ROW EXECUTE FUNCTION impedir_cambios_certificado();
