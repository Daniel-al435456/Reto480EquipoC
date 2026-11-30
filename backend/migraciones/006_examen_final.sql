-- Intentos del test final de un curso (H11, issue #78): petición del cliente del 30/11/2026.
--
-- El backend crea un intento con 20 preguntas al azar cuando el alumno tiene superadas todas las
-- lecciones, y lo corrige cuando el alumno envía sus respuestas. Aprobarlo completa el curso
-- (matriculas.completado_en, migración 005) y da acceso al certificado.
--
-- Cuándo completó el alumno el curso: al aprobar el test final. Lo anota servicios/examen.py y no
-- cambia aunque después repase alguna lección.
ALTER TABLE matriculas ADD COLUMN completado_en timestamptz;
ALTER TABLE matriculas ADD CONSTRAINT matriculas_completado_con_fecha
  CHECK (estado <> 'completado' OR completado_en IS NOT NULL);

-- El certificado (migración 005) copia esa fecha al emitirse y la firma junto con la de emisión
-- (creado_en). Las dos aparecen en él. Nunca es posterior a la emisión.
ALTER TABLE certificados ADD COLUMN completado_en timestamptz NOT NULL;
ALTER TABLE certificados ADD CONSTRAINT certificados_completado_antes_de_emitir
  CHECK (completado_en <= creado_en);

-- Las preguntas del examen van en su propia tabla, preguntas_examen, y no en preguntas: ninguna
-- consulta del contenido que se envía al frontend la toca, así que sus respuestas nunca llegan al
-- alumno. Se cargan con cargar_examen.sh desde app/datos/examenes/<curso>.json, versiones
-- reformuladas de las preguntas del curso para que no se respondan de memoria.
CREATE TABLE preguntas_examen (
  id              slug PRIMARY KEY,
  curso_id        slug NOT NULL REFERENCES cursos ON DELETE CASCADE,
  -- La lección que conviene repasar si se falla. Que sea del curso lo comprueba cargar_examen.sql.
  leccion_id      slug NOT NULL REFERENCES lecciones ON DELETE CASCADE,
  tipo            text NOT NULL CHECK (tipo IN ('test', 'vf')),
  enunciado       text NOT NULL CHECK (btrim(enunciado) <> ''),
  -- De tipo test: las opciones y la posición de la correcta (desde 0). De verdadero o falso: la respuesta.
  opciones        text[],
  opcion_correcta smallint,
  verdadera       boolean,
  creado_en       timestamptz NOT NULL DEFAULT now(),
  actualizado_en  timestamptz NOT NULL DEFAULT now(),
  -- Con NULL, cardinality() y BETWEEN dan NULL y el CHECK pasaría: por eso los IS NOT NULL.
  CHECK (tipo <> 'test' OR (opciones IS NOT NULL AND opcion_correcta IS NOT NULL AND verdadera IS NULL
                            AND cardinality(opciones) >= 2
                            AND opcion_correcta BETWEEN 0 AND cardinality(opciones) - 1)),
  CHECK (tipo <> 'vf' OR (opciones IS NULL AND opcion_correcta IS NULL AND verdadera IS NOT NULL))
);
CREATE INDEX preguntas_examen_curso ON preguntas_examen (curso_id);

CREATE TRIGGER preguntas_examen_actualizado_en BEFORE UPDATE ON preguntas_examen
  FOR EACH ROW EXECUTE FUNCTION establecer_actualizado_en();

-- Los intentos guardan los identificadores de sus preguntas sin clave foránea: si una pregunta se
-- quita del banco, el intento la cuenta como fallada pero no se pierde.
--
-- Son datos de aprendizaje: cuelgan del alumno y se borran con él, como sesiones y eventos.
CREATE TABLE intentos_examen (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  alumno_id      bigint NOT NULL REFERENCES alumnos ON DELETE CASCADE,
  curso_id       slug NOT NULL REFERENCES cursos ON DELETE CASCADE,
  preguntas      text[] NOT NULL CHECK (cardinality(preguntas) BETWEEN 1 AND 50),
  -- Se rellenan juntos al corregirlo; hasta entonces, el intento está abierto.
  aciertos       smallint CHECK (aciertos BETWEEN 0 AND cardinality(preguntas)),
  aprobado       boolean,
  respondido_en  timestamptz,
  creado_en      timestamptz NOT NULL DEFAULT now(),
  actualizado_en timestamptz NOT NULL DEFAULT now(),
  CHECK ((aciertos IS NULL) = (aprobado IS NULL) AND (aprobado IS NULL) = (respondido_en IS NULL))
);
CREATE INDEX intentos_examen_alumno_curso ON intentos_examen (alumno_id, curso_id);

CREATE TRIGGER intentos_examen_actualizado_en BEFORE UPDATE ON intentos_examen
  FOR EACH ROW EXECUTE FUNCTION establecer_actualizado_en();
