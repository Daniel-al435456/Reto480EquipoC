-- Carga en la base de datos el banco del test final de un curso (H11, issue #78). Lo ejecuta
-- cargar_examen.sh en una sola transacción, después de cargar el curso con cargar_curso.sh.
-- Recibe en ARCHIVO_EXAMEN la ruta del JSON: { "cursoId", "preguntas": [{ id, leccionId, tipo,
-- enunciado, opciones?, correcta }] }, con correcta = posición de la opción (test) o true/false (vf).
--
-- Se puede ejecutar varias veces: lo que ya existe se actualiza y las preguntas que el fichero ya no
-- tiene se borran. Los intentos de los alumnos se conservan.
\set datos `cat -- "$ARCHIVO_EXAMEN"`

CREATE TEMP TABLE examen_json ON COMMIT DROP AS SELECT :'datos'::jsonb AS d;
CREATE TEMP TABLE preguntas_examen_json ON COMMIT DROP AS
SELECT p->>'id' AS id, p FROM examen_json, jsonb_array_elements(d->'preguntas') AS p;

-- Antes de tocar nada se comprueba el fichero entero y se dicen todos los fallos juntos.
DO $$
DECLARE
  curso text := (SELECT d->>'cursoId' FROM examen_json);
  fallos text;
BEGIN
  SELECT string_agg(fallo, E'\n') INTO fallos FROM (
    SELECT format('- el curso «%s» no está cargado: carga antes el curso', curso) AS fallo
    WHERE NOT EXISTS (SELECT 1 FROM cursos WHERE id = curso)
    UNION ALL
    SELECT format('- %s: la lección «%s» no es de este curso', pj.id, pj.p->>'leccionId')
    FROM preguntas_examen_json pj
    WHERE NOT EXISTS (
      SELECT 1 FROM lecciones le JOIN videos v ON v.id = le.video_id
      WHERE le.id = pj.p->>'leccionId' AND v.curso_id = curso)
    UNION ALL
    SELECT format('- %s está repetida', id) FROM preguntas_examen_json GROUP BY id HAVING count(*) > 1
    UNION ALL
    SELECT format('- tiene %s preguntas y cada intento necesita al menos 20', count(*))
    FROM preguntas_examen_json HAVING count(*) < 20
    UNION ALL
    SELECT format('- %s ya es una pregunta del curso «%s»', pe.id, pe.curso_id)
    FROM preguntas_examen pe JOIN preguntas_examen_json pj ON pj.id = pe.id
    WHERE pe.curso_id <> curso
  ) AS f;
  IF fallos IS NOT NULL THEN
    RAISE EXCEPTION E'El test final no se ha cargado:\n%', fallos;
  END IF;
END $$;

INSERT INTO preguntas_examen (id, curso_id, leccion_id, tipo, enunciado, opciones, opcion_correcta, verdadera)
SELECT id, (SELECT d->>'cursoId' FROM examen_json), p->>'leccionId', p->>'tipo', p->>'enunciado',
       CASE WHEN p ? 'opciones' THEN ARRAY(SELECT jsonb_array_elements_text(p->'opciones')) END,
       CASE WHEN p->>'tipo' = 'test' THEN (p->>'correcta')::smallint END,
       CASE WHEN p->>'tipo' = 'vf' THEN (p->>'correcta')::boolean END
FROM preguntas_examen_json
ON CONFLICT (id) DO UPDATE
  SET curso_id = EXCLUDED.curso_id, leccion_id = EXCLUDED.leccion_id, tipo = EXCLUDED.tipo,
      enunciado = EXCLUDED.enunciado, opciones = EXCLUDED.opciones,
      opcion_correcta = EXCLUDED.opcion_correcta, verdadera = EXCLUDED.verdadera;

DELETE FROM preguntas_examen
WHERE curso_id = (SELECT d->>'cursoId' FROM examen_json)
  AND id NOT IN (SELECT id FROM preguntas_examen_json);
