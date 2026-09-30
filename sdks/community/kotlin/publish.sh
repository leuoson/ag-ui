#!/usr/bin/env bash
# Credential-free staging and artifact-only deployment for the Kotlin SDK.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd)"
LIBRARY="$SCRIPT_DIR/library"
HELPER="$REPO_ROOT/scripts/release/kotlin-release.py"
PYTHON="${RELEASE_PYTHON:-python3}"
stage_only=false
deploy_only=false
dry_run=false
repository=""
inventory=""
registry_url="${KOTLIN_REGISTRY_URL:-https://repo1.maven.org/maven2}"
while [ "$#" -gt 0 ]; do
  case "$1" in
    --stage-only) stage_only=true; shift ;;
    --deploy-only) deploy_only=true; shift ;;
    --dry-run) dry_run=true; shift ;;
    --repository|--inventory|--registry-url)
      option="$1"
      [ "$#" -ge 2 ] || { echo "ERROR: $option needs a value" >&2; exit 1; }
      case "$option" in --repository) repository="$2" ;; --inventory) inventory="$2" ;; --registry-url) registry_url="$2" ;; esac
      shift 2 ;;
    -h|--help)
      echo "Usage: $0 [--stage-only | --dry-run | --deploy-only --repository DIR --inventory FILE] [--registry-url URL]"
      echo "Default: clean, test, stage, validate, filter missing coordinates, deploy, verify."
      echo "Dry run performs real staging and validation without deployment or credentials."
      exit 0 ;;
    *) echo "ERROR: unknown option $1" >&2; exit 1 ;;
  esac
done
if { [ "$stage_only" = true ] || [ "$dry_run" = true ]; } && [ "$deploy_only" = true ]; then
  echo "ERROR: stage/dry-run and deploy-only are mutually exclusive; cannot combine" >&2
  exit 1
fi
if [ "$deploy_only" = false ] && { [ -n "$repository" ] || [ -n "$inventory" ]; }; then
  echo "ERROR: explicit repository/inventory options require deploy-only" >&2
  exit 1
fi
[ "$dry_run" = false ] || stage_only=true
repository="${repository:-$LIBRARY/build/staging-deploy}"
inventory="${inventory:-$LIBRARY/build/release/inventory.json}"
if [ "$deploy_only" = false ]; then mkdir -p "$(dirname "$repository")"; fi
# Resolve paths before changing into the library (downloaded artifacts may live elsewhere).
repository="$(cd "$(dirname "$repository")" && pwd)/$(basename "$repository")"
inventory_parent="$(dirname "$inventory")"
if [ "$deploy_only" = false ]; then mkdir -p "$inventory_parent"; fi
inventory="$(cd "$inventory_parent" && pwd)/$(basename "$inventory")"
source_sha="$(dirname "$inventory")/source-sha.txt"
gradle_args=(--no-daemon --max-workers=2 --no-parallel
  '-Dorg.gradle.jvmargs=-Xmx1536m -XX:MaxMetaspaceSize=384m -Dfile.encoding=UTF-8'
  -Pkotlin.compiler.execution.strategy=in-process)
cd "$LIBRARY"

if [ "$deploy_only" = false ]; then
  echo "Staging unsigned Kotlin artifacts (no deployment credentials needed)." >&2
  ./gradlew clean "${gradle_args[@]}"
  # clean removes current results and staging. Never retain stale test XML.
  rm -rf "$LIBRARY/build/staging-deploy"
  mkdir -p "$(dirname "$inventory")"
  source=$(git -C "$REPO_ROOT" rev-parse HEAD)
  ./gradlew exportReleaseInventory "-PreleaseSourceSha=$source" "-PreleaseInventory=$inventory" "${gradle_args[@]}"
  ./gradlew allTests "${gradle_args[@]}"
  "$PYTHON" "$HELPER" tests --library "$LIBRARY" >&2
  ./gradlew publish "${gradle_args[@]}"
  printf '%s\n' "$source" > "$source_sha"
  "$PYTHON" "$HELPER" validate --inventory "$inventory" --repository "$repository" --source-sha "$source_sha" >&2
  if [ "$stage_only" = true ]; then
    echo "Staging and validation complete: $repository (no deployment)." >&2
    exit 0
  fi
fi

# Credentialed mode only consumes the immutable original staging repository.
# Retry compares every existing remote file before preparing any deployment.
"$PYTHON" "$HELPER" validate --inventory "$inventory" --repository "$repository" --source-sha "$source_sha" >&2
retry_parent=$(mktemp -d "${TMPDIR:-/tmp}/kotlin-release-retry.XXXXXX")
trap 'rm -rf "$retry_parent"' EXIT
retry_repository="$retry_parent/repository-missing"
retry_json=$("$PYTHON" "$HELPER" retry --inventory "$inventory" --repository "$repository" --output "$retry_repository" --registry-url "$registry_url")
printf '%s\n' "$retry_json" >&2
deploy_required=$(printf '%s' "$retry_json" | "$PYTHON" -c 'import json,sys; print("true" if json.load(sys.stdin)["deployRequired"] else "false")')
if [ "$deploy_required" = true ]; then
  for variable in JRELEASER_MAVENCENTRAL_SONATYPE_USERNAME JRELEASER_MAVENCENTRAL_SONATYPE_PASSWORD \
    JRELEASER_GPG_PASSPHRASE JRELEASER_GPG_PUBLIC_KEY JRELEASER_GPG_SECRET_KEY; do
    if [ -z "${!variable:-}" ]; then echo "ERROR: missing required deployment variable $variable" >&2; exit 1; fi
  done
  # Task graph verified: no publish/test/build dependencies. JReleaser signs
  # and uploads the filtered original files only. Never Gradle --dry-run here.
  ./gradlew jreleaserDeploy "-PreleaseStagingRepository=$retry_repository" "${gradle_args[@]}"
fi
"$PYTHON" "$HELPER" verify --inventory "$inventory" --registry-url "$registry_url"
