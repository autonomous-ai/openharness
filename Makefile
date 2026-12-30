# Convenience targets for this repository.
#
# Pass extra arguments to a target's script via ARGS, e.g.:
#   make install-cli ARGS="--no-restart"
#   make release-cli ARGS="--dry-run"

.PHONY: validate merge-pr desktop-test cli-test install-cli upload-cli-install-sh upload-cli-install-ps1 release-cli mcpb release-backend release-desktop release-device release-web remote-machine upload-circle upload-pro upload-max device-test

# Python runs only the script's own source: -I, so a scripts/json.py beside it cannot shadow a standard module, and a
# fresh bytecode folder, removed on exit, so a committed .pyc never runs.
ISOLATED_PYTHON = cache=$$(mktemp -d "$${TMPDIR:-/tmp}/python.XXXXXX") && trap 'rm -rf "$$cache"' EXIT INT TERM HUP && python3 -I -X pycache_prefix="$$cache"
# The folder of this Makefile: its Python targets run the scripts beside it, never the working folder's (make -f).
# Not abspath: make splits a path on spaces, and "./" for a Makefile in the working folder keeps a folder with spaces.
# A make -f path with spaces is not supported: MAKEFILE_LIST splits it too.
HERE := $(dir $(lastword $(MAKEFILE_LIST)))

## validate: bounded independent checks with logs and a source/timing receipt.
## See docs/validation-and-release.md. ARGS="path/to/plan.json".
validate:
	$(ISOLATED_PYTHON) "$(HERE)scripts/validate-change.py" $(ARGS)

## merge-pr: wait for required CI and verify an already-reviewed PR; add --merge to squash it. Run it from a clean
## checkout of origin/main. See docs/validation-and-release.md for reviewed source arguments and non-CI checks.
merge-pr:
	$(ISOLATED_PYTHON) "$(HERE)scripts/merge-validated-pr.py" $(ARGS)

## desktop-test: bounded VM tests, host-sized workers and recorded startup recovery.
## ARGS="test/affected_test.dart --workers 2"; omit paths for the full VM suite.
desktop-test:
	$(ISOLATED_PYTHON) "$(HERE)scripts/test-desktop.py" $(ARGS)

## cli-test: typecheck + run the CLI test suite.
cli-test:
	cd cli && npm run typecheck && npx vitest run

## release-cli: tag this commit vX.Y.Z_cli and push the tag — CI bundles the CLI, publishes it to
## GCS, and cuts the GitHub Release. The version is bumped from max(last git tag, live
## metadata.json's `cli` key). The `_cli` suffix is a tag-trigger marker only (see cli/RELEASE.md);
## it never appears in the published version. ARGS="--dry-run" to preview.
release-cli:
	bash cli/scripts/release-cli.sh $(ARGS)

## mcpb: build harness-mcp.mcpb (Harness's MCP Bundle, for Claude Desktop, the Official MCP Registry and
## Smithery) and the server.json to publish it with, into cli/packages/harness-mcp/mcpb/dist/, and print its
## sha256. ARGS="X.Y.Z" names the CLI release it goes on (tag vX.Y.Z_cli). Uploads and publishes nothing:
## docs/research/2026-10-11-listing-submissions.md has the steps.
mcpb:
	node cli/packages/harness-mcp/mcpb/build.mjs $(ARGS)

## release-backend: tag this commit vX.Y.Z_backend and push the tag — CI builds the backend's Docker
## image and rolls it out. ARGS=minor|major|X.Y.Z to bump differently, ARGS=--dry-run to preview.
## See backend/scripts/release-be.sh.
release-backend:
	bash backend/scripts/release-be.sh $(ARGS)

## release-desktop: tag this commit vX.Y.Z_desktop and push the tag — CI builds both macOS builds
## and both Linux architectures, publishes to GCS, and cuts the GitHub Release. The version is bumped
## from max(last git tag, live harness/desktop/metadata.json). ARGS="--dry-run" to preview,
## ARGS="--prepare" to package a pushed PR head during final checks, without publishing,
## ARGS="--minor" for a forced-update minor bump, ARGS="X.Y.Z" for an explicit version. The by-hand
## escape hatches (upload-desktop, upload-node-runtime, upload-tmux-runtime) live in desktop/Makefile.
## Linux has none: only release-desktop.yml holds the key its AppImages are signed with.
release-desktop:
	bash desktop/scripts/release-desktop.sh $(ARGS)

## release-device: tag this commit vX.Y.Z_device, push the tag and start release-device.yml on it — CI builds one
## universal macOS app, signs and notarizes it, publishes it to GCS and verifies the downloads. The version is bumped
## from max(last git tag, live harness/device/metadata.json). A release needs ARGS="--notes-file f.md", written for
## people. ARGS="--dry-run" to preview and list the commits, ARGS="--prepare" to build, sign and check main's tip
## without publishing, ARGS="--minor" or ARGS="X.Y.Z". macOS only unless
## ARGS="--platforms all" (Windows and Linux too; temporary, until they ship). See device-app/RELEASE.md.
release-device:
	bash device-app/scripts/release-device.sh $(ARGS)

## release-web: ship the browser app to harness.autonomous.ai — tag this commit vX.Y.Z_web; CI builds
## the Flutter bundle into website/'s image and pushes it (ArgoCD deploys). Re-run with the same version
## to resume waiting on a tag that already exists.
## ARGS="--dry-run" to preview, ARGS="--minor" or ARGS="X.Y.Z" to bump differently.
release-web:
	bash desktop/scripts/release-web.sh $(ARGS)

## install-cli: bundle the CLI from THIS working tree and install it into ~/.harness/cli — the local dev
## loop, nothing published. Restarts the daemon on the new bytes. Self-update stays ON: the build is
## labelled with the published version, which the release you are level with cannot outrank, so your bytes
## survive until a NEWER version ships — then it lands. ARGS="--no-updates" to pin instead.
install-cli:
	bash cli/scripts/install-cli.sh $(ARGS)

## upload-cli-install-sh: publish cli/scripts/install.sh — the `curl ... | bash` installer — to
## harness/cli/install.sh in the release bucket (-> https://cdn.autonomous.ai/harness/cli/install.sh).
## One static file, no version; MAINTAINER ONLY (an authenticated `gcloud storage` with write access
## on the bucket). The CLI bundle itself is never published from a laptop: `make release-cli` tags,
## and CI runs cli/scripts/bundle-cli.sh and upload-cli.sh from the tag (.github/workflows/release.yml). Verify the CDN edge
## serves the new bytes afterwards (the script prints the command).
upload-cli-install-sh:
	bash cli/scripts/upload-install-sh.sh

## upload-cli-install-ps1: publish cli/scripts/install.ps1, the Windows installer (`irm ... | iex`), to STAGING:
## harness/staging/cli/install.ps1, which reads the staging manifests. ARGS="--production" is the owner's step once
## the staging E2E has passed (harness/cli/install.ps1 -> https://cdn.autonomous.ai/harness/cli/install.ps1).
## ARGS="--print" shows what would be uploaded.
upload-cli-install-ps1:
	bash cli/scripts/upload-install-ps1.sh $(ARGS)

## remote-machine: drive a SECOND harness machine in Docker, so the app's remote path (relay ->
## another machine's daemon) can be tested from one laptop. ARGS picks the step:
##   make remote-machine ARGS=build   -> bundle this tree + build the image
##   make remote-machine ARGS=up      -> start the box
##   make remote-machine ARGS=login   -> SSO on the box (interactive)
##   make remote-machine ARGS=link    -> let this Mac's relay reach it
##   make remote-machine ARGS=verify  -> what each remote agent is ACTUALLY running on
##   make remote-machine ARGS=destroy -> throw it away (prints how to drop the machine record)
## See cli/docker/remote-machine/README.md.
remote-machine:
	bash cli/scripts/remote-machine.sh $(ARGS)

## upload-circle: bump version -> build -> publish the dial's firmware OTA. MAINTAINER ONLY.
##
## NOT a tag-triggered release like the three above, and deliberately so: this builds with a local
## ESP-IDF toolchain and writes straight to the GCS bucket every running dial polls, so it needs an
## authenticated `gcloud storage` and a sourced IDF env on the machine that runs it. There is no CI runner with
## a board attached to check the result. See devices/harness-device/firmware/RELEASE.md.
##
## ARGS="--dry-run" first: from a clean tree, it builds into a fresh build-dryrun/ and records the version and sha256;
## the upload, from a clean tree, rebuilds and refuses unless it is that build (#5524). ARGS="X.Y.Z" for an explicit
## version, the same in both. A version that is not higher than the one published in metadata.json stops the upload;
## to roll back, publish the older code under a higher version. A failed read of metadata.json stops the upload,
## whatever the ARGS. A bad release, first: ARGS="--repoint X.Y.Z" points the manifest back at an image this dial
## published earlier, checked (RELEASE.md section 4).
upload-circle:
	bash devices/harness-device/firmware/scripts/upload-firmware.sh $(ARGS)

## upload-pro: next patch version -> build -> publish the Harness Pro's firmware OTA. MAINTAINER ONLY.
## Same constraints as upload-circle (local IDF 5.5.4, authenticated gcloud). ARGS="--dry-run" to preview, which the
## upload needs first (it publishes only the build that dry run recorded), ARGS="--check-only BIN" to just vet an
## image. A bad release, first: ARGS="--repoint X.Y.Z" points the manifest back at an image this board published
## earlier, checked. See devices/harness-pro/firmware/README.md.
upload-pro:
	bash devices/harness-pro/firmware/scripts/upload-firmware.sh $(ARGS)

## upload-max: the same for the Harness Max, with the Pro's script: it writes only the manifest's harness-max key and
## refuses an app that is not harness_max. ARGS as for upload-pro.
upload-max:
	bash devices/harness-pro/firmware/scripts/upload-firmware.sh --board max $(ARGS)

## device-test: the firmware's host-side unit tests — frame codec, machine list, carousel ring.
##
## Plain `cc` on the host, no board and no ESP-IDF: the parts worth testing here are arithmetic and
## parsing, and a test that needed hardware attached is a test nobody runs.
device-test:
	bash devices/harness-device/firmware/test/run.sh

# make never remakes this file: its built-in rules would, from a newer Makefile.sh, SCCS or RCS file a PR adds, and then
# run that file's recipe in place of the reviewed one. Last, so it never becomes the default target.
Makefile: ;
.SUFFIXES:
