# Changesets

Release intent is recorded here with [Changesets](https://github.com/changesets/changesets). Every pull request that changes published behavior adds one
changeset (`npm run changeset`) naming the packages it affects, the SemVer bump, and a human sentence that groups under additions, fixes, deprecations,
breaks or migration actions. The version pull request is produced from these files; nothing in this folder publishes anything.

The policy for what each bump level means is in [docs/project/versioning-and-deprecation.md](../docs/project/versioning-and-deprecation.md); the release
procedure is in [docs/project/release-process.md](../docs/project/release-process.md).
