# Shared by the publish scripts (source it; it sets no shell options). Needs gcloud on PATH for the GCS helpers.

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  else shasum -a 256 "$1" | awk '{print $1}'
  fi
}

# exists <gs url>: 0 if the object exists, 1 if it is confirmed absent, exit 1 on any other failure (auth, network,
# permission), so a failed lookup is never mistaken for "not there". Only gcloud's own words for "nothing there" count,
# as in scripts/gcs_put_once.py's ABSENT: a bare 404 or "not found" may be in a path or a missing credentials file's
# message (#5406). A manifest is read through scripts/gcs_manifest.py, never here (#5434).
exists() {
  local err
  if err="$(gcloud storage ls "$1" 2>&1 >/dev/null)"; then return 0; fi
  if [[ "$err" =~ (matched\ no\ objects|No\ URLs\ matched|not\ found:\ 404([^0-9]|$)|HTTPError\ 404([^0-9]|$)) ]]; then
    return 1
  fi
  echo "error: could not check $1: $err" >&2
  exit 1
}
