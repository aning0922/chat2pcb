# Releasing CopperBrief

1. Review the diff against the last public commit and the source allowlist. Exclude captures, project data, research kits, proprietary models, local paths and credentials. Keep the original copyright and regenerate the bundled dependency notices.
2. Pick an unused prerelease version. Align package, lockfile, plugin, runtime version, README links, notes and metadata. Keep the client and marketplace identifiers stable.
3. Follow [the clean build checks](../CONTRIBUTING.md). Check the full npm audit, dependencies included in the bundles, both languages and the packaged examples. Extract the runtime in an empty directory and run `node scripts/verify-package.mjs /absolute/path/to/runtime --runtime` from source.
4. Verify the public commit and hosted CI. Use a matching tag and a prerelease draft with both ZIPs, both manifests, SHA256SUMS and packages.json. Review the draft, check the downloaded bytes and confirm the published release is still marked as a prerelease. Never replace previously released assets.
