# Kotlin SDK integration with the standard release pipeline

Date: 2026-09-30

Status: proposed approach approved; detailed design for review.

## Goal

Make the community Kotlin SDK available through `release / create-pr` and
`release / publish`, with the same version-bump PR, automatic changelog generation,
publication verification, package tags, GitHub Release notes, and release
notifications as the other enrolled SDKs.

The maintainer selects `sdk-kotlin` and a version bump. The existing `release/next`
PR contains the version change and generated notes for all three Kotlin modules.
After merge, the publish workflow tests and stages the multiplatform artifacts,
publishes them to Maven Central, verifies their availability, and records the
release using the reviewed changelog text.

Scope clarification (2026-09-30): persistent ARM64/x64 simulator CI and any
additional mandatory release gate are a separate follow-up. This integration
retains the existing tests and all 18 publication targets.

## Current behavior and cause of the gap

- `scripts/release/release.config.json` enrolls Java and the Spring Java
  integrations, but has no Kotlin scope.
- Commit `f62d5957` integrated Java into the standard pipeline. Kotlin retained
  `.github/workflows/publish-kotlin-sdk.yml`, which only supports manual dispatch.
- Kotlin already publishes `com.ag-ui.community:kotlin-core`, `kotlin-client`, and
  `kotlin-tools` through Gradle and JReleaser. The library's authoritative version
  is the literal `version = "0.4.1"` in
  `sdks/community/kotlin/library/build.gradle.kts`; its subprojects inherit it.
- The shared Maven adapter assumes a reactor `pom.xml`, XML version parsing,
  Maven module manifests, and `mvn` execution. Enrolling Kotlin without extending
  that adapter would fail before publishing.
- The manual Kotlin workflow runs on macOS with JDK 21 and Android SDK 36 to
  include its JVM, Android, and iOS publications. The Java publisher runs on Linux
  with JDK 17.
- `generate-changelog-entries.ts` already accepts package paths and ecosystem
  strings. It can generate Kotlin notes once the accumulated bump collector
  reports Kotlin's shared version change.

## Selected approach

Keep `ecosystem: "maven"` because Kotlin uses the same registry, coordinates,
credentials, stable release policy, and release reporting as Java. Add
`buildSystem: "gradle"` to Kotlin's packages and route version parsing, manifest
validation, build execution, and deployment by build type. Existing Maven packages
without a build type continue using the Maven/POM adapter.

Use dedicated macOS Kotlin build and publish jobs within `publish-release.yml`.
Reuse the existing tag, release-note extraction, GitHub Release reconciliation,
and notification machinery. Keep the current automatic changelog generator.

A standalone automatic Kotlin workflow would duplicate release detection,
reporting, and concurrency handling. Replacing Kotlin's Gradle/JReleaser publishing
with Maven would add a build migration unrelated to the requested release parity.

## Release configuration and versioning

Add the following scope to `scripts/release/release.config.json`:

```json
"sdk-kotlin": {
  "description": "Kotlin Multiplatform SDK (community, Maven Central; stable releases only)",
  "sharedVersion": true,
  "versionSource": "sdks/community/kotlin/library/build.gradle.kts",
  "packages": [
    {
      "name": "kotlin-core",
      "path": "sdks/community/kotlin/library/core",
      "ecosystem": "maven",
      "buildSystem": "gradle",
      "groupId": "com.ag-ui.community"
    },
    {
      "name": "kotlin-client",
      "path": "sdks/community/kotlin/library/client",
      "ecosystem": "maven",
      "buildSystem": "gradle",
      "groupId": "com.ag-ui.community"
    },
    {
      "name": "kotlin-tools",
      "path": "sdks/community/kotlin/library/tools",
      "ecosystem": "maven",
      "buildSystem": "gradle",
      "groupId": "com.ag-ui.community"
    }
  ]
}
```

Extend `prepare-release.ts` to carry the Maven build type through shared-version
reads and writes. The Gradle adapter recognizes the single top-level literal
version assignment, updates only that value, and verifies the result. It rejects
a missing, ambiguous, or computed version rather than reading a plugin version or
guessing. It preserves the file's surrounding content and line endings.

One bump produces three package records with the same old/new versions and
version source, plus one entry in the written-file list. `--dry-run` reports the
same proposed versions and writes no files. Kotlin's version change does not run
the POM parent's version verification.

Extend `collect-accumulated-bumps.py` to recognize enrolled Gradle version sources
and emit all three logical packages when the shared version changes. The collector
must support Kotlin stacked onto an existing release PR containing another scope,
and another scope stacked onto a Kotlin release PR.

## Automatic changelogs and release notes

The existing create-PR workflow generates and commits:

- `sdks/community/kotlin/library/core/CHANGELOG.md`
- `sdks/community/kotlin/library/client/CHANGELOG.md`
- `sdks/community/kotlin/library/tools/CHANGELOG.md`

Each entry uses that module's Git history and includes the existing breaking-change
section. The PR body renders the committed entries. Stacking another release onto
`release/next` preserves existing entries and maintainer edits.

After publication, use `extract-changelog-entry.py` and the existing release
helpers to copy those reviewed entries into the shared GitHub Release. Change the
Maven section label from `Java (Maven Central)` to `Maven Central`, so Kotlin is
identified correctly. Keep tags in the existing form, for example
`kotlin-core@0.4.2`.

Preserve the generator's current failure behavior: a failed generation is surfaced
through its warning and existing notification path, and the PR identifies missing
notes. This integration does not change the release policy for the other SDKs.

Previously published manual versions may lack the tags the generator uses as a
history boundary. In that case, the existing generator uses recent module commits
and explicitly marks the range as approximate. The first Kotlin release PR needs
review of that range. Do not invent or backfill release tags at the current commit
for older published versions.

## Detection and multiplatform completeness

Extend registry detection to distinguish Maven/POM packages from Gradle packages.
Java detection must not attempt to parse Kotlin's build script as XML or build it
as a reactor.

Kotlin has three logical changelog packages, each with several Maven publications:
the multiplatform entry point, JVM, Android release, iOS x64, iOS arm64, and iOS
simulator arm64. Represent their expected coordinates in a machine-readable
publication inventory. Cross-check that inventory against Gradle's configured
publications and the staged POMs, including group, artifact, and version.

The inventory is an internal release artifact; maintainers still select one
`sdk-kotlin` scope, and release notes still cover three logical modules. Derive
target artifact IDs from the configured Gradle publications rather than equating
a POM's display name with its artifact ID.

Registry checks must consider the expected target publications, not only the three
root coordinates. A root POM appearing on Maven Central does not prove that the
JVM, Android, or iOS artifacts are available. Treat transport errors and malformed
registry responses as errors, not as unpublished versions.

Fully published versions produce a no-op. A missing target publication makes the
scope incomplete and eligible for repair. A local version older than a published
version is not a new release.

## Build and deployment jobs

Add a Kotlin build job on macOS, using JDK 21, Android SDK 36, and the checked-in
Gradle wrapper. It performs publication discovery/detection, tests, packaging, and
staging without Sonatype or GPG credentials. Check for failing tests and zero
executed tests, preserving the existing Kotlin release verification intent.

Before uploading the staged repository to the next job, verify that it contains
every expected publication, the payload appropriate to its platform, and consistent
versions and coordinates. Preserve the existing JReleaser handling for iOS `.klib`
artifacts. Carry a publication inventory and the exact source commit with the
staged repository.

The credentialed Kotlin publish job uses the existing `maven` GitHub environment
and the same Sonatype/GPG secret names as the current Kotlin workflow. It downloads
the verified staged repository, checks out the recorded commit, and runs JReleaser
deployment. It does not call the current all-in-one `publish.sh`, which cleans,
retests, and rebuilds inside the credentialed job.

Refactor the local/manual script to share staging and deployment operations with
CI, while retaining its local convenience entry point. JReleaser's signing and
deployment configuration must work against downloaded staging without depending
on task outputs that exist only in the earlier job's Gradle cache.

All stable publishers must wait for the required Kotlin build to succeed when
Kotlin is included. A skipped Kotlin build is acceptable when Kotlin is not in
scope. Preserve the existing serialized publication order and append Kotlin after
the Java Maven publication job. This prevents concurrent updates to the shared
GitHub Release and avoids proceeding after an earlier registry lane fails.

Give the macOS build and Central deployment explicit timeouts appropriate for
native compilation and registry validation. Preserve the shared workflow's
concurrency guard.

## Successful publication, retry, and cleanup

After deployment, poll Maven Central for every expected publication and its
required payload. Do not create success tags or report completion until the full
inventory is available.

On retry, separate already published coordinates from missing coordinates. Verify
published coordinates against the staged release and deploy only missing
publications; fail if an existing immutable publication conflicts with the staged
content. An entirely published module is skipped during deployment but remains
eligible for missing tag/release-note reconciliation. A partially published module
must not be skipped because its root artifact already exists.

Use the existing idempotent tag and GitHub Release helpers after verification.
Ensure a retry can finish metadata reconciliation even if deployment succeeded
before a tag or GitHub API operation failed. Persist or reconstruct the automated
release intent from its corresponding merged version bump and source commit;
registry-diff detection alone must not discard fully published coordinates whose
release records are unfinished. This reconciliation applies to versions belonging
to the automated release, not historical manual publications predating enrollment.

The last successful publication job owns `release/next` cleanup. Earlier jobs must
not delete the branch while Kotlin publication or reconciliation remains pending.
A Kotlin failure retains the branch for investigation and retry.

## Workflow inputs, policy, and notifications

Add `sdk-kotlin` to the create-PR, publish, and canary scope dropdowns, following
the existing dropdown parity requirement. Kotlin follows the repository's current
Maven stable-only publishing policy. A canary dispatch for Kotlin fails with the
existing Maven guidance before any deployment.

Add the authoritative Kotlin build script to the stable push trigger and the
release-intent classifier. Dispatch and push intent must classify Kotlin as Maven,
including when detection/build fails before producing a package list.

Update the notification builder to consume Java and Kotlin build/publish outcomes
without masking one failure with the other's success. Report the actual published
logical package sets through the Maven notification path, and preserve the
existing notification destination. Notification changes are workflow behavior;
implementation verification does not send a test message to the destination.

`release / publish` dry runs exercise detection, testing, staging, and validation
without uploading, tagging, creating a GitHub Release, deleting `release/next`, or
posting a release notification. `release / create-pr` dry runs retain their existing
version-reporting behavior. Do not mistake Gradle's task-execution `--dry-run` for
a deployment simulation.

Retire the standalone Kotlin GitHub publishing workflow after the shared path is
verified, so there is one publishing entry point and one concurrency domain. Keep
documented local publishing available through the script.

## Files and responsibilities

| File or area                                                | Required change                                                                                            |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------- |
| `scripts/release/release.config.json`                       | Enroll the shared-version Kotlin scope and its Gradle build type.                                          |
| `scripts/release/prepare-release.ts` and tests              | Read/write the Gradle version and report all logical packages and written files.                           |
| `scripts/release/collect-accumulated-bumps.py` and coverage | Recognize Gradle version sources in stacked PRs.                                                           |
| Maven registry detection and new Gradle adapter helpers     | Route by build type and check the full Kotlin publication inventory.                                       |
| `scripts/release/verify-config-manifest-names.sh`           | Validate Gradle module mappings and Maven coordinates.                                                     |
| `scripts/release/verify-release-scope-dropdowns.sh`         | Cover the Kotlin input, Gradle push trigger, and Maven release intent.                                     |
| `.github/workflows/prepare-release.yml`                     | Expose Kotlin scope and reuse changelog/PR creation.                                                       |
| `.github/workflows/publish-release.yml`                     | Add macOS build/deploy jobs, dependencies, verification, reconciliation, cleanup, and notification inputs. |
| `.github/workflows/canary.yml`                              | Maintain scope parity and Maven policy.                                                                    |
| Kotlin Gradle configuration and `publish.sh`                | Export publication inventory and separate staging from deployment.                                         |
| `.github/workflows/publish-kotlin-sdk.yml`                  | Retire the independent GitHub publishing entry point.                                                      |
| `scripts/release/create-or-update-release.sh` and tests     | Use the registry-wide Maven label and approved Kotlin changelog entries.                                   |
| Release notification builder and tests                      | Preserve independent Java/Kotlin outcome attribution in the Maven reporting path.                          |
| Release-script and workflow lint CI                         | Include new helpers and regression coverage.                                                               |
| Kotlin release documentation                                | Explain create-PR, merge/publish, dry runs, and retry.                                                     |

## Verification and acceptance criteria

1. A Kotlin patch/minor/major dry run reports the same version for all three
   modules and leaves the worktree unchanged.
2. A real bump changes only the authoritative literal and reports that file
   exactly once. Missing/ambiguous/computed assignments fail; plugin versions,
   comments, formatting, and newline style are preserved.
3. Accumulated bump collection works for Kotlin alone and both stacking orders
   with other SDK scopes. Existing Maven/POM versioning behavior remains covered.
4. Changelog generation writes three module entries. Stacking preserves approved
   edits, and release-note extraction returns the exact committed entry.
5. Registry fixtures cover fully published, never published, and partially
   published target inventories, plus HTTP failures, invalid metadata, and older
   local versions. Partial publication is repairable without reuploading immutable
   coordinates.
6. Staging validation rejects missing target artifacts, incorrect coordinates,
   mixed versions, and conflicting already published content.
7. Workflow fixtures or structural checks cover Kotlin-only and mixed releases,
   build/publish failures, skipped jobs, dry runs, canary rejection, serialized
   release updates, and delayed branch cleanup.
8. Existing release-script tests, config drift guards, actionlint, shellcheck, and
   workflow security checks pass with the new wiring.
9. Run an actual macOS dry-run build/staging path to verify the full target
   inventory. A successful JVM-only test run cannot establish multiplatform
   publication completeness.
10. On the first normal Kotlin release after integration, Maven Central visibility
    verification precedes tags, GitHub Release notes, and success notification.
    This final registry smoke test occurs through the authorized production
    release flow; design or implementation work does not publish a test version.

Prefer Nx targets for project checks. The release scripts currently have no Nx
project: their existing CI entry point is
`pnpm exec node --test --import tsx scripts/release/*.test.ts`. Keep this coverage
working and add new helper tests to the same verification path.

## Implementation sequence

1. Add Gradle version/config support and Kotlin scope with regression coverage.
2. Extend accumulated bumps and verify reuse of the changelog and release helpers.
3. Add publication inventory, completeness detection, and staging validation.
4. Add the macOS build and credentialed deployment jobs, then integrate job
   dependencies, retry/reconciliation, branch cleanup, and notification results.
5. Update drift guards, workflow checks, and Kotlin release documentation.
6. Verify the macOS dry-run path and retire the standalone workflow in the same
   integration change.

This document defines the release behavior and verification bar. The next artifact
is a task-by-task implementation plan after review of this detailed design.
