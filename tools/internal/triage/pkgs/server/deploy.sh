#!/usr/bin/env bash
# Copyright 2024 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

# Builds the hosted triage UI with Cloud Build and deploys it to Corp Run
# (Cloud Run behind UberProxy). See HOSTING.md.
#
# Usage:
#   tools/internal/triage/pkgs/server/deploy.sh --project <id> [options]
#
# Options:
#   --project <id>      The Corp Run GCP project (or $CORPRUN_PROJECT_ID).
#   --region <region>   The Cloud Run region (default: us-west1).
#   --service <name>    The Cloud Run service (default: a2ui-triage).
#   --env-file <path>   The secrets (default: ~/.config/a2ui-triage/deploy.env).
#                       Without the default file, or without SESSION_SECRET in
#                       the file, the deployed service keeps its secrets.
#   --skip-build        Deploy the image of the current commit, built before.
#   --skip-setup        Skip the one-time setup: the APIs, the image repository,
#                       the Cloud Build bucket, their roles and the service's
#                       service account. Use it to redeploy a service that was
#                       deployed before, with fewer roles than the setup needs.
#   --dry-run           Print the commands that change GCP, without running them.
#   -h, --help          Show this help.

set -euo pipefail

project="${CORPRUN_PROJECT_ID:-}"
region="us-west1"
service="a2ui-triage"
env_file="${HOME}/.config/a2ui-triage/deploy.env"
env_file_set=0
skip_build=0
skip_setup=0
dry_run=0

usage() { sed -n '/^# Builds/,/^#   -h, --help/p' "$0" | sed 's/^# \{0,1\}//'; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --project) project="$2"; shift 2 ;;
    --region) region="$2"; shift 2 ;;
    --service) service="$2"; shift 2 ;;
    --env-file) env_file="$2"; env_file_set=1; shift 2 ;;
    --skip-build) skip_build=1; shift ;;
    --skip-setup) skip_setup=1; shift ;;
    --dry-run) dry_run=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ -z "${project}" ]]; then
  echo "Pass --project <Corp Run project ID>." >&2
  exit 2
fi
# The service runs as a service account of the same name.
if [[ ! "${service}" =~ ^[a-z][-a-z0-9]{4,28}[a-z0-9]$ ]]; then
  echo "The service name must be 6 to 30 lowercase letters, digits or dashes," \
    "starting with a letter and not ending with a dash." >&2
  exit 2
fi

# The temporary files, which hold the source and the secrets.
stage=""
env_yaml=""
cleanup() {
  if [[ -n "${stage}" ]]; then rm -rf "${stage}"; fi
  if [[ -n "${env_yaml}" ]]; then rm -f "${env_yaml}"; fi
}
trap cleanup EXIT

if command -v gcloud >/dev/null 2>&1; then
  gcloud_bin="$(command -v gcloud)"
elif [[ -x /google/bin/releases/cloud-sdk-build/gcloud.par ]]; then
  gcloud_bin=/google/bin/releases/cloud-sdk-build/gcloud.par
else
  echo "Cannot find gcloud." >&2
  exit 1
fi

# A missing file passed with --env-file is a mistake, not a request to keep
# the deployed secrets: deploying the old secrets could undo a rotation.
if [[ "${env_file_set}" -eq 1 && ! -f "${env_file}" ]]; then
  echo "Missing ${env_file}." >&2
  exit 1
fi
if [[ -f "${env_file}" ]]; then
  # Read the secrets without printing them.
  set -a
  # shellcheck disable=SC1090
  source "${env_file}"
  set +a
fi
# Without a SESSION_SECRET, keep the secrets of the deployed service, so that
# other deployers need no copy of them. This script then never reads them:
# Cloud Run keeps the environment variables that the deployment doesn't set.
keep_secrets=0
if [[ -z "${SESSION_SECRET:-}" ]]; then
  keep_secrets=1
  if [[ -n "${GITHUB_OAUTH_CLIENT_ID:-}${GITHUB_OAUTH_CLIENT_SECRET:-}" ]]; then
    echo "${env_file} sets the OAuth App settings, so it must set SESSION_SECRET too." >&2
    exit 1
  fi
fi
if [[ -n "${GITHUB_OAUTH_CLIENT_ID:-}" && -z "${GITHUB_OAUTH_CLIENT_SECRET:-}" ]] ||
   [[ -z "${GITHUB_OAUTH_CLIENT_ID:-}" && -n "${GITHUB_OAUTH_CLIENT_SECRET:-}" ]]; then
  echo "Set both GITHUB_OAUTH_CLIENT_ID and GITHUB_OAUTH_CLIENT_SECRET, or neither." >&2
  exit 1
fi

# A YAML string with the value of $1.
yaml_string() {
  local value="${1//\\/\\\\}"
  printf '"%s"' "${value//\"/\\\"}"
}

run() {
  if [[ "${dry_run}" -eq 1 ]]; then
    printf '[dry-run] '; printf '%q ' "$@"; printf '\n'
  else
    "$@"
  fi
}

repo_root="$(git -C "$(dirname "${BASH_SOURCE[0]}")" rev-parse --show-toplevel)"
commit="$(git -C "${repo_root}" rev-parse --short=12 HEAD)"
if [[ -n "$(git -C "${repo_root}" status --porcelain)" ]]; then
  echo "Warning: uncommitted changes are not deployed; commit ${commit} is." >&2
fi

project_number="$("${gcloud_bin}" projects describe "${project}" --format='value(projectNumber)')"
public_url="${PUBLIC_URL:-https://${service}-${project_number}.cr.gclb.goog}"
image="${region}-docker.pkg.dev/${project}/cr-images/${service}:${commit}"
# The service only calls GitHub, so its account has no roles. Without its
# own account, it would run as the project's default compute service
# account, which other services in a shared project may have given roles.
runtime_sa="${service}@${project}.iam.gserviceaccount.com"
# Cloud Build runs as the default compute service account.
build_sa="${project_number}-compute@developer.gserviceaccount.com"
build_bucket="gs://${project}_cloudbuild"

echo "Project:      ${project} (${project_number}), ${region}"
echo "Service:      ${service}, running as ${runtime_sa}"
echo "Image:        ${image}"
echo "Public URL:   ${public_url}"
echo "Callback URL: ${public_url}/auth/callback"
if [[ "${keep_secrets}" -eq 1 ]]; then
  echo "Secrets:      kept from the deployed service"
else
  echo "Secrets:      from ${env_file}"
  echo "Sign in with GitHub: $([[ -n "${GITHUB_OAUTH_CLIENT_ID:-}" ]] && echo on || echo off)"
fi
echo

# Before building, so that a missing secret fails fast.
if [[ "${keep_secrets}" -eq 1 ]]; then
  # Check the names only, so that the values are not read.
  # gcloud prints its own error, such as a missing login or service.
  if ! deployed_env="$("${gcloud_bin}" run services describe "${service}" \
      --project="${project}" --region="${region}" \
      --format='value(spec.template.spec.containers[0].env[].name)')"; then
    echo "Cannot read ${service} to keep its secrets. If it is not deployed" \
      "yet, set SESSION_SECRET in ${env_file}. See HOSTING.md, step 3." >&2
    exit 1
  fi
  # gcloud separates the names with ";".
  if [[ ";${deployed_env};" != *";SESSION_SECRET;"* ]]; then
    echo "${service} has no SESSION_SECRET to keep, so set one in ${env_file}." \
      "See HOSTING.md, step 3." >&2
    exit 1
  fi
fi

if [[ "${skip_build}" -eq 0 && "${skip_setup}" -eq 0 ]]; then
  echo "--> Enabling the APIs"
  run "${gcloud_bin}" services enable run.googleapis.com \
    cloudbuild.googleapis.com artifactregistry.googleapis.com \
    iam.googleapis.com \
    --project="${project}"

  echo "--> Creating the image repository, if it does not exist"
  if ! "${gcloud_bin}" artifacts repositories describe cr-images \
      --project="${project}" --location="${region}" >/dev/null 2>&1; then
    run "${gcloud_bin}" artifacts repositories create cr-images \
      --project="${project}" --location="${region}" \
      --repository-format=docker
  fi

  echo "--> Creating the Cloud Build bucket, if it does not exist"
  # Cloud Build reads the source from it and writes the logs to it.
  if ! "${gcloud_bin}" storage buckets describe "${build_bucket}" \
      --project="${project}" >/dev/null 2>&1; then
    run "${gcloud_bin}" storage buckets create "${build_bucket}" \
      --project="${project}" --location="${region}" \
      --uniform-bucket-level-access
  fi

  echo "--> Letting Cloud Build write logs and images"
  # Only on the Cloud Build bucket and the image repository, not on the
  # project, which other services may share.
  for role in roles/storage.legacyBucketReader roles/storage.objectAdmin; do
    run "${gcloud_bin}" storage buckets add-iam-policy-binding "${build_bucket}" \
      --member="serviceAccount:${build_sa}" --role="${role}" --format=none
  done
  run "${gcloud_bin}" artifacts repositories add-iam-policy-binding cr-images \
    --project="${project}" --location="${region}" \
    --member="serviceAccount:${build_sa}" \
    --role=roles/artifactregistry.writer --format=none
  run "${gcloud_bin}" projects add-iam-policy-binding "${project}" \
    --member="serviceAccount:${build_sa}" --role=roles/logging.logWriter \
    --condition=None --format=none
fi

if [[ "${skip_build}" -eq 0 ]]; then
  echo "--> Building the image with Cloud Build"
  # Only the committed files, so the build is the same as the commit. The
  # Dockerfile goes to the root, where Cloud Build looks for it.
  stage="$(mktemp -d)"
  git -C "${repo_root}" archive --format=tar HEAD | tar -x -C "${stage}"
  cp "${repo_root}/tools/internal/triage/pkgs/server/Dockerfile" "${stage}/Dockerfile"
  # The project's own bucket for the logs: Corp Run admins cannot read the
  # default Cloud Build logs bucket.
  run "${gcloud_bin}" builds submit "${stage}" \
    --project="${project}" --tag="${image}" \
    --gcs-log-dir="${build_bucket}/logs"
fi

if [[ "${skip_setup}" -eq 0 ]] && ! "${gcloud_bin}" iam service-accounts \
    describe "${runtime_sa}" --project="${project}" >/dev/null 2>&1; then
  echo "--> Creating the service's service account"
  run "${gcloud_bin}" iam service-accounts create "${service}" \
    --project="${project}" \
    --display-name="${service} on Cloud Run, without roles"
fi

if [[ "${keep_secrets}" -eq 1 ]]; then
  # PUBLIC_URL is not secret, so it can be on the command line.
  env_flag="--update-env-vars=PUBLIC_URL=${public_url}"
else
  # The secrets go in a file only this user can read, so they are not on the
  # command line. Corp Run admins cannot grant access to Secret Manager.
  env_yaml="$(mktemp -t a2ui-triage-env.XXXXXX.yaml)"
  chmod 600 "${env_yaml}"
  {
    echo "PUBLIC_URL: $(yaml_string "${public_url}")"
    echo "SESSION_SECRET: $(yaml_string "${SESSION_SECRET}")"
    if [[ -n "${GITHUB_OAUTH_CLIENT_ID:-}" ]]; then
      echo "GITHUB_OAUTH_CLIENT_ID: $(yaml_string "${GITHUB_OAUTH_CLIENT_ID}")"
      echo "GITHUB_OAUTH_CLIENT_SECRET: $(yaml_string "${GITHUB_OAUTH_CLIENT_SECRET}")"
    fi
  } > "${env_yaml}"
  env_flag="--env-vars-file=${env_yaml}"
fi

echo "--> Deploying to Cloud Run"

# Only UberProxy may call the service (--no-allow-unauthenticated and the
# project's run.invoker binding), so only Googlers reach it.
run "${gcloud_bin}" run deploy "${service}" \
  --project="${project}" \
  --region="${region}" \
  --image="${image}" \
  --service-account="${runtime_sa}" \
  --ingress=internal-and-cloud-load-balancing \
  --no-allow-unauthenticated \
  --network=cr-infra-vpc-network \
  --subnet=cr-infra-subnetwork \
  --vpc-egress=private-ranges-only \
  --cpu=1 \
  --memory=512Mi \
  --min-instances=0 \
  --max-instances=3 \
  --port=8080 \
  "${env_flag}"

echo
if [[ "${dry_run}" -eq 0 ]]; then
  echo "Deployed. Open ${public_url}"
fi
