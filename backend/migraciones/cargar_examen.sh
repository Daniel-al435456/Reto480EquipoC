#!/usr/bin/env bash
# Carga el banco del test final (H11) en la base de datos: preguntas_examen. Ejecutar después de
# cargar_curso.sh, porque cada pregunta es de una lección del curso.
# Uso: ./cargar_examen.sh [base_de_datos] [fichero.json ...]
#   (por defecto, $PGDATABASE o reto480, y todos los ficheros de app/datos/examenes/)
# La conexión usa las variables de entorno estándar de PostgreSQL: nunca credenciales en el repositorio.
set -euo pipefail
shopt -s nullglob

BD="${1:-${PGDATABASE:-reto480}}"
shift || true
ficheros=("$@")
[ ${#ficheros[@]} -gt 0 ] || ficheros=("$(dirname "$0")"/../app/datos/examenes/*.json)
if [ ${#ficheros[@]} -eq 0 ]; then
  echo "No hay ningún test final que cargar en app/datos/examenes/." >&2
  exit 1
fi

export PGOPTIONS="-c client_min_messages=warning"
for fichero in "${ficheros[@]}"; do
  if [ ! -f "$fichero" ]; then
    echo "No existe el fichero del test final: $fichero" >&2
    exit 1
  fi
  export ARCHIVO_EXAMEN="$fichero"
  if ! salida="$(psql -X -q -v ON_ERROR_STOP=1 --single-transaction -d "$BD" \
                   -f "$(dirname "$0")/cargar_examen.sql" 2>&1)"; then
    mensaje="$(sed -e 's/^psql:[^:]*:[0-9]*: //' -e 's/^ERROR:  //' -e '/^CONTEXT:/,$d' <<< "$salida")"
    if [[ "$mensaje" != "El test final no se ha cargado"* ]]; then
      echo "El test final no se ha cargado por un error de la base de datos:" >&2
    fi
    echo "$mensaje" >&2
    exit 1
  fi
  echo "Test final cargado en $BD desde $fichero"
done
