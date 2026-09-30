# Kotlin release integration verification — 2026-09-30

The implementation passed local integration checks on branch
`contextablemark/kotlin-create-pr-publish`, source HEAD
`b8d3762faf6f6b9d2981567da604a4c701e0e10e` with Task4 changes uncommitted.
Kotlin remains at0.4.1. No deployment, tags, push, workflow dispatch or release
notification was performed. The independent Kotlin publisher was deleted only
after the real shared staging adapter passed.

## Historical local native investigation

These local results were collected against the preserved combined checkpoint
`a0715dc029ee2764b9397f492d27374cd2b9f312` on
`contextablemark/kotlin-release-native-ci-checkpoint`, before the release/native
scope split. They are historical evidence, not tests of the scope-split release
HEAD or an enforced release gate. Both architectures freshly EXECUTED all three
module tasks: core 238, client 244, tools 11 (493 each), with zero failures,
errors or skips. ARM64 used Android Studio JDK21.0.10; x64 used
Temurin21.0.12.1 via Rosetta. The local toolchain was Xcode27.0 with universal
iOS26.2 build23C54, Android36/build-tools36.0.0 and Python3.12.

Commands, device identities, task states, XML/HTML and per-module JSON remain
outside source under
`/Users/mark/.local/share/copilotkit/cr/tiamat-kotlin-release/task-4-{aarch64,x64}/`;
`ios-x64-test-report.md` and `native-test-task-packet.md` retain the earlier
investigation. The x64 JDK remains in that ledger's
`toolchain/jdk-21.0.12.1+1/Contents/Home`. Native CI tooling and the optional
release-gate proposal are preserved separately on
`contextablemark/kotlin-native-ci-followup`.

## Real dry-run staging and immutable retry

```sh
JAVA_HOME='/Applications/Android Studio.app/Contents/jbr/Contents/Home' \
ANDROID_HOME=/Users/mark/Library/Android/sdk \
ANDROID_SDK_ROOT=/Users/mark/Library/Android/sdk \
PATH='/Applications/Android Studio.app/Contents/jbr/Contents/Home/bin:/opt/homebrew/bin:/Users/mark/Library/Android/sdk/cmdline-tools/latest/bin:'"$PATH" \
./sdks/community/kotlin/publish.sh --dry-run
```

Exit0 in67.78s: clean → inventory export → allTests → XML validation → publish to
local unsigned staging → full18-publication validation. No publication/signing
credentials were supplied or required and no JReleaser task ran. The XML validator
reported1,973 test cases in117 XML files: core953, client976, tools44. All reported
failures/errors/skips were zero. JVM and Android test tasks restored cached passing
reports; ARM native tasks executed. The ARM JVM conditionally skipped all3 x64
tasks in this staging run. The staging run proves artifact completeness; the separate historical local
x64 investigation proves local feasibility. It does not establish an enforced
release gate or fresh x64 execution during staging.

The copied original unsigned stage validated again with the source stamp above.
Loopback HTTP fixtures using its actual bytes passed all18-absent (deployRequired
true) and all18-present (false) retry cases; partially visible coordinates and
conflicting bytes failed before output staging. Full inventory is retained for
post-deployment verification. No HTTP request wrote to a registry.

| Module        | Publication         | Coordinate (version0.4.1)                                   | Payload extensions |
| ------------- | ------------------- | ----------------------------------------------------------- | ------------------ |
| kotlin-core   | androidRelease      | `com.ag-ui.community:kotlin-core-android:0.4.1`             | .aar               |
| kotlin-core   | iosArm64            | `com.ag-ui.community:kotlin-core-iosarm64:0.4.1`            | .jar, .klib        |
| kotlin-core   | iosSimulatorArm64   | `com.ag-ui.community:kotlin-core-iossimulatorarm64:0.4.1`   | .jar, .klib        |
| kotlin-core   | iosX64              | `com.ag-ui.community:kotlin-core-iosx64:0.4.1`              | .jar, .klib        |
| kotlin-core   | jvm                 | `com.ag-ui.community:kotlin-core-jvm:0.4.1`                 | .jar               |
| kotlin-core   | kotlinMultiplatform | `com.ag-ui.community:kotlin-core:0.4.1`                     | .jar, .json        |
| kotlin-client | androidRelease      | `com.ag-ui.community:kotlin-client-android:0.4.1`           | .aar               |
| kotlin-client | iosArm64            | `com.ag-ui.community:kotlin-client-iosarm64:0.4.1`          | .jar, .klib        |
| kotlin-client | iosSimulatorArm64   | `com.ag-ui.community:kotlin-client-iossimulatorarm64:0.4.1` | .jar, .klib        |
| kotlin-client | iosX64              | `com.ag-ui.community:kotlin-client-iosx64:0.4.1`            | .jar, .klib        |
| kotlin-client | jvm                 | `com.ag-ui.community:kotlin-client-jvm:0.4.1`               | .jar               |
| kotlin-client | kotlinMultiplatform | `com.ag-ui.community:kotlin-client:0.4.1`                   | .jar, .json        |
| kotlin-tools  | androidRelease      | `com.ag-ui.community:kotlin-tools-android:0.4.1`            | .aar               |
| kotlin-tools  | iosArm64            | `com.ag-ui.community:kotlin-tools-iosarm64:0.4.1`           | .jar, .klib        |
| kotlin-tools  | iosSimulatorArm64   | `com.ag-ui.community:kotlin-tools-iossimulatorarm64:0.4.1`  | .jar, .klib        |
| kotlin-tools  | iosX64              | `com.ag-ui.community:kotlin-tools-iosx64:0.4.1`             | .jar, .klib        |
| kotlin-tools  | jvm                 | `com.ag-ui.community:kotlin-tools-jvm:0.4.1`                | .jar               |
| kotlin-tools  | kotlinMultiplatform | `com.ag-ui.community:kotlin-tools:0.4.1`                    | .jar, .json        |

Deployment graph inspection with `--no-build-cache` and the copied staging path
ran `./gradlew jreleaserDeploy --dry-run -PreleaseStagingRepository=<copy>`:
only `:jreleaserDeploy SKIPPED`, no build/test/publish/assemble dependencies.
This is task-graph evidence, not a deployment simulation. Source review confirms
`dependsOnAssemble=false`, the configurable staging property and all9 iOS
`.klib` overrides. Official sources:
[JReleaser Gradle plugin](https://jreleaser.org/guide/latest/tools/jreleaser-gradle.html),
[Maven Central deployment DSL](https://jreleaser.org/guide/latest/reference/deploy/maven/maven-central.html),
[Gradle dry-run semantics](https://docs.gradle.org/current/userguide/command_line_interface.html).

An additional `jreleaserConfig --deploy` display attempt failed to resolve HEAD
in this linked worktree. An ordinary temporary checkout with the canonical GitHub
remote resolved that limitation and reached the expected missing signing keys /
Sonatype credentials validation. That command exited1; **authenticated plugin
configuration/deployment has not been tested**. Its environment explicitly stripped
credential-like names; no dummy or production credentials were provided.

## CI and release behavior

The shared release workflow retains its existing secretless macOS tests/staging
path, immutable envelope recovery and serialized publishing topology. Kotlin
Gradle declarations and `publish.sh` trigger release-script tests and release
lint; shellcheck includes the Kotlin release helper. The Linux JVM unit workflow
is unchanged byte-for-byte from Task3 baseline `b8d3762f`. Persistent native
simulator CI and additional mandatory release gating are separate policy work.

A review-attributed Task3 defect was repaired: tag-only cross-day retries filter
already published notes across all daily releases before both daily-note helpers;
full detected packages still drive tags, final global record verification and
published outputs. Other registry lanes and shared note helpers are unchanged.

## Local checks and boundaries

The combined checkpoint's historical checks passed 349 release tests and 17
native-helper fixtures, including bounded SIGTERM cleanup; its actual cross-day
record-step fixtures passed all three scenarios. Its expanded security finding
count changed 11 to 10 by updating the unit Gradle action. That unit-workflow
change is absent from the release branch, so that reduction is not a claim about
the scope-split release. Original `task-4-*.log`/JSON evidence remains immutable
under the ledger above.

Fresh scope-split release checks passed 326/326 tests (20.876s), with zero
failures, cancellations or skips; all three actual cross-day record scenarios
passed. Config-manifest, scope-dropdown, Nx-allowlist and Python-pin guards,
scoped actionlint/shellcheck and explicit TypeScript checks on all 14
release-branch TypeScript files passed. Core zizmor results match the preserved
checkpoint: 14 total findings, 12 active, no new active findings (exit13).
The current release lint/test-workflow scope matches its saved baseline: 8 total
findings, 8 active, no new active findings. This scope excludes the unchanged
unit workflow; no removed archived-action finding is claimed for this branch.
Command logs and normalized comparison are `scope-split-*.log`/JSON in the
external ledger above.

Earlier actual
staging and immutable retry evidence remains valid: Gradle declarations, release
helpers, version0.4.1 and all 18 publication targets are unchanged. No expensive
native or staging build was rerun for this workflow/document scope split.

A future authorized production release must verify authenticated Central
configuration/signing/upload, complete registry visibility and reviewed
tags/notes. No publication, workflow dispatch or remote native run is claimed.
