# Working on integrations

Each directory under **packages** is independent. Keep its README, changelog, tests and version with the integration. A change to one integration does not require a release of another.

## Changes

Describe the user task, which host version you tested and how to reproduce the result with synthetic inputs. Include a regression test for behavior changes. Keep prompts, recordings, model responses, access tokens and customer identifiers out of issues, logs and fixtures. Use an isolated profile for editor checks.

## Releases

- **Open WebUI** — run the Python tests, check import and removal in a clean host, then tag the tested commit as open-webui-vX.Y.Z matching the file header. Attach only the reviewed Python file and its checksum.
- **Node-RED** — run npm test, inspect npm pack, install the archive in both supported Node-RED major versions and exercise the sample. Publish from packages/node-red, then tag node-red-vX.Y.Z matching package.json. Verify the npm tarball and refresh the Flow Library separately.

Use the release tag for immutable installation links. A repository release and an external directory listing are separate steps.
