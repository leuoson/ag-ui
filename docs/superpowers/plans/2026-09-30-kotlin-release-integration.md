# Kotlin Release Integration Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `sdk-kotlin` participate in the standard create-PR and stable publish flow, including every multiplatform publication and retry-safe release records.

**Architecture:** Keep Kotlin in the Maven ecosystem and route Gradle packages through a separate adapter. Export configured Gradle publications, validate a secretless macOS staging artifact, and deploy that exact artifact in a serialized credentialed job. Registry completeness and automated release intent are separate inputs so a successful upload followed by a failed tag/release API call remains repairable.

**Tech Stack:** TypeScript/tsx/node:test, Python 3.12 standard library, Bash 3.2-compatible scripts, Gradle Kotlin DSL/KMP, JReleaser 1.20.0, GitHub Actions, JDK 21, Android SDK 36, Xcode.

---

## Execution context and limits

- Scope clarification (2026-09-30): persistent ARM64/x64 simulator CI and any additional mandatory release gate are separate follow-up work; current release scope retains existing tests and all 18 publication targets. The local combined checkpoint is preserved at `contextablemark/kotlin-release-native-ci-checkpoint` (`a0715dc029ee2764b9397f492d27374cd2b9f312`); separate proposals stack onto the cleaned release branch at `contextablemark/kotlin-native-ci-followup`.

- Approved spec: `docs/superpowers/specs/2026-09-30-kotlin-release-integration-design.md`.
- Existing isolated worktree: `/Users/mark/orca/workspaces/ag-ui/tiamat`, branch `contextablemark/kotlin-create-pr-publish`. Keep this branch; do not create another worktree.
- Execute four tasks **sequentially**, with fresh implementation context and independent spec/quality review between tasks. Do not modify another task's owned files except to repair an explicitly identified interface defect; notify the orchestrator first.
- User authorization already covers implementation and verification. No further design approval is needed. Do not publish a production/test version, push tags, dispatch a publishing workflow, or send Slack messages during implementation.
- Read root `AGENTS.md`. Nx MCP tools were unavailable to the planner. Release scripts are not Nx projects; CI's authoritative command is `pnpm exec node --test --import tsx scripts/release/*.test.ts`. Use Nx for other project checks if applicable; do not invent a release Nx project.
- Root dependencies already installed with `pnpm install --filter ag-ui --ignore-scripts`. No lockfile change is required for Python stdlib helpers.
- Follow TDD for behavior changes. Commit after a task's tests pass only if the orchestrator authorizes commits; planner created no implementation changes or commits.

## Durable baseline, collected 2026-09-30

| Check               | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| Release tests       | `pnpm exec node --test --import tsx scripts/release/*.test.ts`: exit 0, 182 tests, 182 pass, 0 failed/skipped, 16.5 seconds.                                                                                                                                                                                                                                                                                                                              |
| Scope/config guards | Dropdown, config-manifest, Nx allowlist and Python toolchain pin guards all exit 0. Config guard used `PATH=/opt/homebrew/bin:$PATH` to select modern Python.                                                                                                                                                                                                                                                                                             |
| actionlint          | Selected release/prepare/canary/lint/test workflows exit 0.                                                                                                                                                                                                                                                                                                                                                                                               |
| shellcheck          | `find scripts/release .github/actions -name '\*.sh' -type f -print0                                                                                                                                                                                                                                                                                                                                                                                       | xargs -0 shellcheck --severity=warning`: exit 0. |
| Python              | Default `python3` is 3.9.6, unsuitable for `tomllib`. uv exists at `/opt/homebrew/bin/uv`; installed interpreters include 3.11.15, 3.12.13, 3.13.13 and Homebrew 3.14.6. Use `uv run --python 3.12 --no-project` or put `/opt/homebrew/bin` first for shell guards.                                                                                                                                                                                       |
| JDK                 | `/usr/libexec/java_home -V` reports no registered JDK. Android Studio bundles JDK **21.0.10** at `/Applications/Android Studio.app/Contents/jbr/Contents/Home`; set `JAVA_HOME` explicitly. Homebrew JDK 17/26 also exist but are not the required Kotlin JDK.                                                                                                                                                                                            |
| Android/Xcode       | `/Users/mark/Library/Android/sdk/platforms/android-36`, `build-tools/36.0.0`, `cmdline-tools/latest/bin/sdkmanager` exist. `xcodebuild -version`: Xcode 27.0, build 27A266a.                                                                                                                                                                                                                                                                              |
| Security baseline   | `uvx zizmor --config .github/zizmor.yml --persona=auditor` on prepare/publish/canary exits 14 with 15 findings: 7 informational, 3 low, 4 medium, 1 high. Existing high: canary.yml `Guard ref` interpolates `github.ref` directly in shell. Existing medium findings concern existing secret/environment wiring. Record baseline and require no new findings; fix the touched canary interpolation in Task 3. Do not claim the whole baseline was clean. |

Independent credential-free baseline staging subsequently succeeded: `allTests publish` completed in 3m18s with all 18 publications. Evidence: `/Users/mark/.local/share/copilotkit/cr/tiamat-kotlin-release/kotlin-baseline-evidence.md` and `kotlin-baseline-publications.json`. It reused caches and skipped all three iosX64Test tasks on arm64; it does **not** establish iOS x64 coverage or validate the new staging adapter. Task 4 must verify the implemented staging path. Actual Android artifact suffix is `-android`, while publication name is `androidRelease`; always derive artifact IDs from Gradle, never infer the suffix from the publication name. Subsequent dedicated Rosetta proof ran all three iosX64Test tasks freshly: core238/client244/tools11 (493 total), zero failures/errors/skips, all expected tasks executed, with x64 JDK21 and universal iOS26.2 runtime. Evidence/reusable command: `/Users/mark/.local/share/copilotkit/cr/tiamat-kotlin-release/ios-x64-test-report.md`; implementation packet: `native-test-task-packet.md`. This historical local investigation establishes feasibility; persistent native CI and release-gate policy are separate follow-up work. The implemented staging path remains Task 4 release work.

## File boundaries

| Task                              | Ownership                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — enrollment/version/changelog  | `scripts/release/release.config.json`, `scripts/release/prepare-release.ts`, `scripts/release/prepare-release.test.ts`, new `scripts/release/lib/gradle-version.ts`, new `scripts/release/gradle-version.py`, `scripts/release/collect-accumulated-bumps.py`, new `scripts/release/collect-accumulated-bumps.test.ts`, `scripts/release/generate-changelog-entries.test.ts`, `scripts/release/extract-changelog-entry.test.ts`.                                  |
| 2 — inventory/registry/staging    | New `scripts/release/kotlin-release.py`, new `scripts/release/kotlin-release.test.ts`, `scripts/release/detect-java-version-changes.sh`, new `scripts/release/detect-java-version-changes.test.ts`, `scripts/release/verify-config-manifest-names.sh`, `sdks/community/kotlin/library/build.gradle.kts`, `sdks/community/kotlin/publish.sh`.                                                                                                                     |
| 3 — orchestration/reporting       | `.github/workflows/prepare-release.yml`, `.github/workflows/publish-release.yml`, `.github/workflows/canary.yml`, `scripts/release/verify-release-scope-dropdowns.sh`, new `scripts/release/kotlin-workflow.test.ts`, `scripts/release/build-release-notification.ts`, `scripts/release/lib/build-release-notification.ts`, both notification test files, `scripts/release/create-or-update-release.sh`, new `scripts/release/create-or-update-release.test.ts`. |
| 4 — integration verification/docs | `.github/workflows/test-release-scripts.yml`, `.github/workflows/lint-release-workflows.yml`, delete `.github/workflows/publish-kotlin-sdk.yml` after staging succeeds, `sdks/community/kotlin/README.md`, new `docs/superpowers/plans/2026-09-30-kotlin-release-integration-verification.md`. Fix regressions in prior tasks only with explicit review attribution.                                                                                             |

## Frozen handoff contracts

1. Gradle literal parser returns `{version, start, end}` character offsets of the **value without quotes**, ignoring comments, plugin versions, strings and nested blocks. Both TS/Python adapters reject zero/multiple/computed top-level `version` assignments. Names below are fixed across tasks.
2. `kotlin-release.py` owns the Python CLI described in Task 2. stdout is JSON only, diagnostics stderr, invalid inputs/transport/parse/conflict errors exit nonzero. It imports `gradle-version.py` via `importlib.util` because the filename has a hyphen.
3. Inventory schema is `{schemaVersion:1, sourceSha, packages:[LogicalPackage], publications:[Publication]}`. `LogicalPackage` is `{name,version,path,file,groupId,buildSystem:"gradle"}`. `Publication` is `{packageName,projectPath,publicationName,groupId,artifactId,version,files:[{path,role}]}`. File paths are repository-relative Maven paths **inside staging**, never absolute; roles are `pom`, `module`, `payload`, `sources`, `javadoc`. Export publication artifact IDs from `MavenPublication.artifactId`; POM display names are not coordinates.
4. Detection schema is `{packages,count,missingPublications,metadataOnly,sourceSha}`. `packages` is the logical union of incomplete modules and automated modules with unfinished records, deduplicated by name/version. `count === packages.length`; `metadataOnly` means full remote inventory is present and only automated release records need repair. `missingPublications` contains `{groupId,artifactId,version,packageName}` coordinate objects, not a list of root artifacts. `metadataOnly` is false for a complete no-op with count zero.
5. Staged artifact: `kotlin-release-<sourceSha>` containing `inventory.json`, `release-intent.json`, `source-sha.txt`, and `repository/` (full unsigned Maven staging). It is immutable for that source SHA. Retain it 90 days for partial-upload repairs. Build job outputs `packages` (compact JSON), `count` (decimal string), `source_sha`, `metadata_only` (`true|false`), `artifact_name`. Publish job output `published_packages` contains only logical packages that passed full remote verification and record reconciliation.
6. Release intent schema: `{sourceSha,packages,automated:true}` or `{sourceSha,packages:[],automated:false}`. Recover from the corresponding **merged `release/next` PR** whose diff bumped enrolled Kotlin; use GitHub's commit-to-PR association plus local git version diffs, not missing tags alone. Resolve the merge/source commit even on retry after main advances. Check that the current release version equals that intent's version. A config lacking sdk-kotlin at the pre-bump ref is pre-enrollment and is excluded. Registry differences remain publishable without inventing historical automation intent.
7. Do not let Gradle `--dry-run` stand in for release simulation. `publish.sh --dry-run` performs tests, staging and validation, then exits without deploying; CI dry run follows the same staging path, skips deployment/record writes/cleanup/notification.

### Task 1: Enroll Kotlin and preserve shared bump/changelog semantics

**Files:** Task 1 ownership above. This task does not edit workflow dropdowns; those drift guards temporarily fail until Task 3.

- [x] **Add parser regression tests before implementation.** Export `parseGradleVersion` and `replaceGradleVersion` from the new TS library. Use a fixture with CRLF, a commented fake assignment, a plugin version, and inherited nested assignments:

```typescript
import { parseGradleVersion, replaceGradleVersion } from "./lib/gradle-version";
const text =
  '// version = "9.9.9"\r\nplugins { kotlin("multiplatform") version "2.1.20" }\r\nversion = "0.4.1" // release\r\nsubprojects { version = rootProject.version }\r\n';
assert.equal(parseGradleVersion(text).version, "0.4.1");
assert.equal(replaceGradleVersion(text, "0.4.2"), text.replace('"0.4.1"', '"0.4.2"'));
for (const source of [
  'plugins { id("x") version "1.2.3" }',
  'version = providers.gradleProperty("version")',
  'version = "1.2.3"\nversion = "1.2.4"',
]) {
  assert.throws(() => parseGradleVersion(source), /literal|ambiguous|version/);
}
```

Add tests for multiline block comments containing braces/versions, escaped strings, nested version assignments, assignment with semicolon/trailing comment, and unbalanced syntax. Run `pnpm exec node --test --import tsx scripts/release/prepare-release.test.ts`; expected initial failure is missing parser export.

- [x] **Implement matching literal parsers and enroll the exact scope.** Use a small lexical scan with comment/string states and brace depth; collect every identifier `version` followed by `=` at depth zero. Require exactly one such assignment and a quoted semver literal, then preserve original bytes by slicing its value span. Do not use a global version regex or parse nested assignments as root. The public TS interface and replacement body are:

```typescript
export interface GradleVersion {
  version: string;
  start: number;
  end: number;
}
export function replaceGradleVersion(content: string, nextVersion: string): string {
  if (!/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(nextVersion))
    throw new Error(`Invalid version: ${nextVersion}`);
  const { start, end } = parseGradleVersion(content);
  return content.slice(0, start) + nextVersion + content.slice(end);
}
```

The Python equivalent `parse_gradle_version(content: str) -> tuple[str,int,int]` in `gradle-version.py` uses the same lexical contract and fixtures. Include a CLI: `python3 scripts/release/gradle-version.py <file>` prints the version only and rejects malformed content nonzero. Use `Path.read_bytes().decode('utf-8')` to preserve CRLF when offsets matter. Enroll this config value under `.scopes`:

```json
"sdk-kotlin": {
  "description": "Kotlin Multiplatform SDK (community, Maven Central; stable releases only)",
  "sharedVersion": true,
  "versionSource": "sdks/community/kotlin/library/build.gradle.kts",
  "packages": [
    {"name":"kotlin-core","path":"sdks/community/kotlin/library/core","ecosystem":"maven","buildSystem":"gradle","groupId":"com.ag-ui.community"},
    {"name":"kotlin-client","path":"sdks/community/kotlin/library/client","ecosystem":"maven","buildSystem":"gradle","groupId":"com.ag-ui.community"},
    {"name":"kotlin-tools","path":"sdks/community/kotlin/library/tools","ecosystem":"maven","buildSystem":"gradle","groupId":"com.ag-ui.community"}
  ]
}
```

- [x] **Thread buildSystem through every version read/write call.** Extend `PackageConfig.buildSystem` to `"uv" | "poetry" | "maven" | "gradle"`; Maven defaults to POM when unspecified. Change `readVersionFile(filePath, ecosystem, buildSystem?)` and `writeVersionFile(repoRoot,filePath,ecosystem,newVersion,buildSystem?)`; pass the first shared package's build system as well as each nonshared package's. The Maven branch must have this routing before the existing POM logic:

```typescript
if (ecosystem === "maven" && buildSystem === "gradle") {
  return parseGradleVersion(fs.readFileSync(filePath, "utf8")).version;
}
```

```typescript
if (ecosystem === "maven" && buildSystem === "gradle") {
  const original = fs.readFileSync(filePath, "utf8");
  fs.writeFileSync(filePath, replaceGradleVersion(original, newVersion), "utf8");
  return [filePath];
}
```

Call `readMavenModuleParentVersions` only when ecosystem is Maven **and** build system is not Gradle. Preserve existing dry-run `files: []`, three package records with the shared source, inherited groupId/buildSystem, and one actual written file. Fixture-root tests should use existing `PREPARE_RELEASE_ROOT`, never mutate the checked-in Kotlin version.

- [x] **Add end-to-end bump tests.** For patch/minor/major dry runs assert three names, one shared version source, unchanged fixture bytes and `files:[]`. For a real patch assert `files:[source]`, no other file changes, exact literal substitution and read-back. Test comments/CRLF and invalid/computed/ambiguous inputs through the actual CLI; keep existing Java parent-POM tests passing.

- [x] **Extend accumulated shared-source collection and add real git fixtures.** Recognize enrolled `build.gradle.kts` via packages' buildSystem, not all `.kts` files. Load the Python parser with `importlib.util.spec_from_file_location`; choose it for Gradle sources while preserving .NET and POM parsers. Keep output `{scope,name,path,file,ecosystem,oldVersion,newVersion}` and include `buildSystem`/`groupId` for Maven packages if available. Factor collector `main` to accept `COLLECT_RELEASE_ROOT` as a fixture-only root override, defaulting to its repository location. Use disposable git repositories to test Kotlin only, Kotlin then npm, npm then Kotlin, unchanged Kotlin, and module-only edits. A fixture expected assertion is:

```typescript
assert.deepEqual(
  bumps
    .filter((p: { scope: string }) => p.scope === "sdk-kotlin")
    .map((p: { name: string; newVersion: string }) => [p.name, p.newVersion]),
  [
    ["kotlin-core", "0.4.2"],
    ["kotlin-client", "0.4.2"],
    ["kotlin-tools", "0.4.2"],
  ],
);
```

- [x] **Prove automatic changelog reuse with fixtures.** Feed all three Maven logical records into the existing stubbed-model generator tests. Assert it creates all three module CHANGELOG.md entries, marks absent previous tags as an approximate history range, keeps breaking changes, and survives real extractor round-trip. Stack another scope both ways and assert already committed maintainer-edited Kotlin text is byte-identical. Preserve generator failure warning/result behavior; do not make model/API calls in tests or create historical tags.

- [x] **Verify and hand off.** Run `PATH=/opt/homebrew/bin:$PATH pnpm exec node --test --import tsx scripts/release/prepare-release.test.ts scripts/release/collect-accumulated-bumps.test.ts scripts/release/generate-changelog-entries.test.ts scripts/release/extract-changelog-entry.test.ts`. All pass; report files, interfaces and any intentional temporary dropdown/config guard failures. Do not commit or bump checked-in Kotlin for verification.

### Task 2: Export publications and implement completeness, staging and safe retry

**Files:** Task 2 ownership above. This task owns all new Python helper functionality and the Gradle/local script bridge. It does not add workflow jobs.

- [x] **Create node:test coverage that drives Python helpers.** Use a temporary repository/inventory/staging tree and a local Node HTTP server. Spawn Python asynchronously so the HTTP fixture server remains responsive. Make the registry base URL configurable with `--registry-url` (default `https://repo1.maven.org/maven2`). Probe one missing iOS coordinate when all roots exist; assert `count === 1` for its logical module. Add cases: all 18 coordinates complete; entirely new version; local older than registry; HTTP 403/429/500, connection reset and invalid metadata fail; missing binary with existing POM; wrong POM coordinate/version; missing module; zero tests; wrong source SHA; path traversal; immutable byte conflict; fully published automated version with no tags; fully recorded automated release; historical manual version without tags.

Use this Python-helper runner in `kotlin-release.test.ts`:

```typescript
async function runHelper(args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.env.RELEASE_TEST_PYTHON ?? "python3", [
      "scripts/release/kotlin-release.py",
      ...args,
    ]);
    let out = "",
      err = "";
    child.stdout.on("data", (b) => {
      out += b;
    });
    child.stderr.on("data", (b) => {
      err += b;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
  });
}
```

Run `RELEASE_TEST_PYTHON=/opt/homebrew/bin/python3.12 pnpm exec node --test --import tsx scripts/release/kotlin-release.test.ts`; initial missing-file failure must become green.

- [x] **Implement the fixed CLI and validation rules.** Use argparse subcommands and Python stdlib `json`, `urllib.request`, `xml.etree.ElementTree`, `hashlib`, `pathlib`, `subprocess`, `zipfile`, `time`. Define these exact commands:

```bash
python3 scripts/release/kotlin-release.py manifest --repo-root .
python3 scripts/release/kotlin-release.py intent --repo-root . --head HEAD --merged-prs merged-prs.json
python3 scripts/release/kotlin-release.py detect --inventory inventory.json --intent release-intent.json --records release-records.json
python3 scripts/release/kotlin-release.py validate --inventory inventory.json --repository repository --source-sha source-sha.txt
python3 scripts/release/kotlin-release.py tests --library sdks/community/kotlin/library
python3 scripts/release/kotlin-release.py retry --inventory inventory.json --repository repository --output repository-missing
python3 scripts/release/kotlin-release.py verify --inventory inventory.json --attempts 60 --interval 30
```

`manifest`: statically verify settings' `include(":kotlin-core")`/project-directory mappings for core/client/tools, inherited group/literal version, and release config coordinates; never use `pom.name` as artifactId. Return the three logical package records. Reject missing or duplicate mappings/group IDs.

`intent`: `merged-prs.json` is an array of GitHub PR API objects associated with candidate first-parent commits changing Kotlin's version source. Eligible objects have non-null `merged_at`, `head.ref === "release/next"`, and a reachable `merge_commit_sha`. Compare that commit to its first parent with the shared version parser and require sdk-kotlin was already enrolled at the parent. Select the newest matching **current local version** and return that merge SHA as sourceSha plus all three records. Reject API failure/malformed data upstream, never treat unavailable history/API as `automated:false`. Return false only when valid inspected history has no automated enrolled bump. Fixtures cover merge, squash and retry after unrelated main commits.

`detect`: validate inventory version/shape; fetch metadata for **each configured coordinate**, require correct metadata group/artifact, nonempty semver-valid stable versions on 200 (404 means absent, every other status/transport is error). Check exact POM and all listed payload/module files, not merely metadata/root POM. Compare stable version numeric tuples; a local version below any published newer release is not new and is not redeployed. Missing files at current version indicate repair. `--records` JSON is `{tags:{"kotlin-core@0.4.2":true},notes:{"kotlin-core@0.4.2":true}}`, populated from read-only remote queries; absence means missing **only after successful queries**. Add complete modules to packages only for a matching automated intent with absent tag or absent `ag-ui-published` release marker. Fully published historical manual versions remain a no-op.

`validate`: require the six configured publication names for each logical package, exactly 18 unique coordinates, matching group/version/POM artifactId, all exported files nonempty, appropriate real platform payload (JVM jar, Android aar, iOS klib; root metadata payload as exported), and `.module` when its Gradle generation task is enabled. Reject unexpected staged POMs, mixed versions, escaping paths and source-sha mismatch. Parse POM **direct project children**, not display names or dependency coordinates.

`tests`: parse every fresh `*/build/test-results/**/TEST-*.xml`, fail on missing results, total executed zero, any failures/errors, or no JVM results for any logical module. `clean` occurs before tests; do not let stale XML establish success.

`retry`: for each coordinate, 404 POM means copy the entire publication directory to a new output repository. An existing POM requires every exported immutable file available and SHA-256 equal to the original unsigned staged file before skipping it. Exclude signatures/checksum sidecars and repository-level maven-metadata.xml from byte identity; signatures are generated at deployment. A partially visible coordinate with missing payload is a visibility error/limited polling opportunity, never an invitation to overwrite the same immutable coordinate. Only copy **missing coordinates**, preserving full inventory for later verification. Return `{missingPublications:[...],deployRequired:boolean}`. An existing-coordinate mismatch fails before any deployment.

`verify`: poll every POM and required file using bounded attempts. Treat transient 404 as not yet visible; malformed XML/conflicting coordinates or non-404 HTTP/transport errors fail. On success return `{verified:true,packages:[...]}`. No success records before this returns.

The registry primitive should distinguish 404 explicitly:

```python
from urllib.error import HTTPError
from urllib.request import urlopen

def fetch(url: str) -> bytes | None:
    try:
        with urlopen(url, timeout=30) as response:
            if response.status != 200:
                raise ValueError(f"Unexpected HTTP {response.status}: {url}")
            return response.read()
    except HTTPError as error:
        if error.code == 404:
            return None
        raise
```

- [x] **Export the real configured publication inventory in Gradle.** Add `exportReleaseInventory`, evaluated after all subprojects are configured. Import `groovy.json.JsonOutput` and `GenerateModuleMetadata`; accept `-PreleaseSourceSha=<40 hex SHA>` and `-PreleaseInventory=<output path>`. Iterate subprojects' `PublishingExtension.publications.withType(MavenPublication::class.java)` and their artifacts, not hardcoded artifact suffixes. Expected publication **names** enforce six targets, while artifact IDs come from Gradle. Populate required POM, generated module metadata when enabled, and artifact extension/classifier filenames. The essential coordinate/path code is:

```kotlin
val base = "${publication.groupId.replace('.', '/')}/${publication.artifactId}/${publication.version}"
val stem = "${publication.artifactId}-${publication.version}"
val payloads = publication.artifacts.map { artifact ->
    val classifier = artifact.classifier?.takeIf { it.isNotBlank() }?.let { "-$it" } ?: ""
    mapOf("path" to "$base/$stem$classifier.${artifact.extension}",
          "role" to when (artifact.classifier) { "sources" -> "sources"; "javadoc" -> "javadoc"; else -> "payload" })
}
```

Use project paths `:kotlin-core`, `:kotlin-client`, `:kotlin-tools` from settings (directories are core/client/tools). Export logical records from task 1's release config and cross-check names/paths/group/version. Write JSON to disk, keep Gradle logs off JSON stdout. Configure archive tasks to remove ordinary JAR timestamp/order nondeterminism:

```kotlin
tasks.withType<AbstractArchiveTask>().configureEach {
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
}
```

This does **not** prove klib reproducibility. Inventory validation and actual full staging remain mandatory.

- [x] **Refactor local entry point into staging/deployment operations.** Preserve `./publish.sh` as convenience stage then deploy. Add `--stage-only`, `--deploy-only --repository library/build/staging-deploy --inventory library/build/release/inventory.json`, `--dry-run`; reject incompatible flags. `--dry-run` implies stage-only and never requires Sonatype/GPG environment. Stage does `clean`, exports inventory, `allTests`, verifies XML, `publish`, validates repository, writes source SHA. Deployment validates the downloaded repository, performs retry filtering, runs only JReleaser against `repository-missing`, then full inventory visibility verification; no clean/tests/package tasks in credentialed mode.

Make the JReleaser staging path configurable using `-PreleaseStagingRepository=<absolute dir>` with existing default `build/staging-deploy`, keep all nine iOS artifactOverride rules. Read official JReleaser 1.20.0 docs/plugin sources to choose the supported deployment configuration; verify its task graph has **no** `publish`/test/build dependency. Do not freeze an unverified JReleaser API. `./gradlew jreleaserDeploy --dry-run` is only task graph inspection, never deployment simulation. Credential names remain JRELEASER_MAVENCENTRAL_SONATYPE_USERNAME/PASSWORD and JRELEASER_GPG_PASSPHRASE/PUBLIC_KEY/SECRET_KEY.

- [x] **Make timestamp/retry behavior explicit.** Reuse the exact original artifact for a partial publication rather than rebuilding and assuming bytes match. If original staging is unavailable, a same-SHA rebuild is allowed only if immutable remote files compare exactly; any timestamp-induced mismatch fails with instructions to recover the original artifact. Do not normalize remote ZIP timestamps to make unequal bytes appear identical or silently skip conflicts. Metadata-only complete retries need remote inventory verification and release records, not a rebuild/hash comparison against newly generated binaries. Local script emits precise conflict diagnostics; later workflow must preserve/reuse its artifact.

- [x] **Keep POM detection and config guards separated.** Change Java detector selectors to `.ecosystem == "maven" and (.buildSystem // "maven") != "gradle"`; verify Gradle config never reaches XML/mvn. Add PATH-stub curl/Python fixtures to assert the Java detector includes only POM packages. Route the Gradle branch of verify-config-manifest-names to `kotlin-release.py manifest` once, then compare logical name/path/group with config; other packages stay on existing branches. Run the helper tests, Java detector tests, existing release tests and modern-Python config guard. Return the exact helper contract and results to Task 3.

### Task 3: Wire stable jobs, reconciliation, cleanup and notifications

**Files:** Task 3 ownership above. Use only Task 2's CLI/schema; coordinate helper corrections explicitly.

- [x] **Add workflow and notification failures first.** `kotlin-workflow.test.ts` should parse/check the real YAML plus exercise a small pure condition model. Cover Kotlin-only, Java+Kotlin, other registries+Kotlin, omitted Kotlin, early Kotlin detection failure, Kotlin staging failure, Java deployment failure, skipped earlier publishers, cancelled build, dry run, canary and metadata-only retry. Assert every stable publisher needs successful required Kotlin build; publication order and branch cleanup; publish job has Maven environment/credentials, build does not; deployment step never calls all-in-one script. Existing node tests already support TS test discovery; use installed YAML package only if already resolvable, otherwise structural text checks with explicit job-block extraction.

A useful condition model in the test is:

```typescript
const canPublish = (build: string, kotlinBuild: string, predecessors: string[]) =>
  build === "success" &&
  ["success", "skipped"].includes(kotlinBuild) &&
  predecessors.every((result) => ["success", "skipped"].includes(result));
assert.equal(canPublish("success", "failure", ["success"]), false);
assert.equal(canPublish("success", "success", ["success", "skipped", "failure"]), false);
assert.equal(canPublish("success", "skipped", ["skipped"]), true);
```

- [x] **Add all scope projections and safe canary behavior.** Add sdk-kotlin to prepare/publish/canary options. Add `sdks/community/kotlin/library/build.gradle.kts` to publish push paths and MAVEN_VERSION_SOURCES; map sdk-kotlin to Maven in dispatch intent. Extend guard extraction for quoted `(pom.xml|build.gradle.kts)` paths and assert config-derived sources exactly match both lists. Reject Kotlin canary with current Maven stable-only guidance before deployment; use scope ecosystem from config in shared prerelease guard. Fix touched existing canary shell interpolation through env:

```yaml
env:
  RELEASE_REF: ${{ github.ref }}
run: |
  echo "::error::Canary publishes are for non-main branches only (got '$RELEASE_REF'). To release from main, use the 'release / publish' workflow with mode=stable."
  exit 1
```

- [x] **Resolve source commit and intent before publishing.** Shared build outputs `source_sha` from its actual checkout; stable jobs checkout that SHA rather than a moving main. Use read-only GitHub API to collect commit-associated merged PR metadata for Kotlin version-source history and remote tag/release markers, then call `intent`/`detect`. Use `GH_TOKEN` through env, `gh api --paginate`, and JSON files; API errors stop detection and remain notification failures. Exact tag absence after complete upload makes `metadata_only=true,count=3` for an automated three-module release; missing notes is equivalent. Historical manual release without tags remains `count=0`. Never backfill historical tags at current HEAD. Reuse the source merge SHA for all Kotlin tags and changelog reads on retry after main advances.

- [x] **Add secretless `build-kotlin`, with outputs from the frozen contract.** Job `needs: build`, `runs-on: macos-latest`, timeout 90 minutes, permissions contents:read plus actions:read for staging-artifact reuse and pull-requests:read for automated intent lookup. Stable only; skip on prerelease and when a scope explicitly selects a non-Gradle lane. Unscoped stable push/dispatch checks Kotlin completeness and intent. Pin existing setup-java/Gradle/setup-android actions from retired workflow; JDK21 + Android36/build-tools36.0.0; use repo Python pins and modern Python setup. Export full inventory (configuration-only, no compile), detect modules, and for dry-run or missing coordinates run stage-only.

On a partial publication, locate a prior unexpired artifact named `kotlin-release-<sourceSha>` via `gh api repos/$GITHUB_REPOSITORY/actions/artifacts --paginate`, excluding current run artifacts, then download by artifact ID with read-only auth. Validate SHA/inventory/repository before reuse; refuse multiple incompatible candidates. Download artifact ZIPs only from this repository with the matching source, reject escaping paths and symlinks before extraction, and do not execute content from the artifact. Otherwise build original stage. Metadata-only retry may use freshly configured inventory to verify visibility without staging a new repository. Before artifact upload, include exact source SHA and intent; set `if-no-files-found:error`, retention 90. Outputs must be present and valid (`packages=[]`, `count=0`) even when detection completes with nothing to do. A no-op build can report success without compilation; dry-run must run actual staging even if all current coordinates are already published, without deployment.

- [x] **Gate and serialize every stable publisher.** Add build-kotlin to `publish`, `publish-dotnet`, `publish-maven` needs; each `always()` condition requires `needs.build.result == 'success'` and `(needs['build-kotlin'].result == 'success' || needs['build-kotlin'].result == 'skipped')` in addition to existing conditions. Append `publish-kotlin` with needs `[build,build-kotlin,publish,publish-dotnet,publish-maven]`, macOS, timeout 90, environment maven, contents:write for tags/releases and actions:read for artifact reuse. Its condition is:

```yaml
if: >
  always() && needs.build.result == 'success' &&
  needs['build-kotlin'].result == 'success' &&
  (needs.publish.result == 'success' || needs.publish.result == 'skipped') &&
  (needs['publish-dotnet'].result == 'success' || needs['publish-dotnet'].result == 'skipped') &&
  (needs['publish-maven'].result == 'success' || needs['publish-maven'].result == 'skipped') &&
  needs.build.outputs.mode == 'stable' &&
  needs['build-kotlin'].outputs.count != '0' &&
  (github.event_name != 'workflow_dispatch' || inputs.dry_run != true)
```

Download original stage when needed; checkout recorded source SHA; install JDK/Python/Gradle configuration prerequisites, including Android SDK for Gradle configuration, but no Gradle caches/build outputs assumed. Validate downloaded input before injecting credentials. Map existing environment secrets SONATYPE_USERNAME/PASSWORD and GPG_PASSPHRASE/PUBLIC_KEY/PRIVATE_KEY exactly to current JReleaser names. `--deploy-only` filters to missing coordinates. Metadata-only path calls full `verify`, then common record helpers. Only after full verification run `create-tags.sh`, `create-or-update-release.sh maven`, and `reconcile-release.sh maven`; set `published_packages` after all record operations pass. Failures retain staging and branch. Keep concurrency group release-publish/cancel-in-progress false.

- [x] **Delay cleanup until the last successful lane.** Earlier three cleanup conditions must include Kotlin count zero (and build-kotlin success/skipped) so they cannot delete on pending Kotlin reconciliation or failed Kotlin detection. Kotlin cleanup is last, only after records succeed. Do not turn git remote/network failure into "already gone"; inspect branch existence and distinguish absence from deletion failure. Include Kotlin in stable no-op/dry-run summaries; suppress misleading shared-build "nothing to publish" when Kotlin detection has not completed. `dry_run_summary` needs both builds and includes full inventory/staging evidence without uploading release artifacts to a deploy job or any write/notification.

- [x] **Attribute Java/Kotlin reporting independently.** Keep existing Java Maven inputs; add optional Kotlin inputs to notification library and wrapper:

```typescript
kotlinIntended?: string;
kotlinResult?: JobResult;
kotlinBuildResult?: JobResult;
kotlinPackages?: PublishedPackage[];
```

Wrapper env names `KOTLIN_INTENDED`, `KOTLIN_RESULT`, `KOTLIN_BUILD_RESULT`, `KOTLIN_PACKAGES`; packages come from publish-kotlin `published_packages` for successes and detected packages for failures. Keep Java `MAVEN_*` attribution unchanged. Independently evaluate both build/publish outcome pairs; render verified successes via Maven line(s), and emit Maven failure if either intended lane fails. Java success cannot hide Kotlin failure; Kotlin success cannot hide Java failure. Add test matrices for both failures, both successes, one skipped, zero packages, early detection failure, cancellation, canary and dry-run. `notify` needs both Kotlin jobs and intent fallback distinguishes Java and Kotlin even before output exists (MAVEN_INTENDED remains aggregate if desired; separate JAVA_INTENDED/KOTLIN_INTENDED prevents cross-attribution). Preserve destination, never send a test message.

- [x] **Use registry-wide Maven release labels and approved text.** Replace both `### Java (Maven Central)` constructions with `### Maven Central` in create-or-update-release.sh. Add stub-gh fixture test that renders three Kotlin entries and preserves exact committed changelog text/markers; a second call is idempotent. Do not change historical release bodies automatically or lose existing Java records. Run all release tests, dropdown guard, actionlint on changed workflows, shellcheck release scripts, and compare zizmor findings to baseline. Fix new findings. Report condition matrix and actual published package outputs to Task 4.

### Task 4: Run full staging, complete CI coverage and document the flow

**Files:** Task 4 ownership above. This task does not publish externally.

- [x] **Complete lint/test trigger coverage.** Add Kotlin library Gradle/settings/publish.sh paths to release test/lint workflow triggers as needed, while retaining current release-script test command. Extend shellcheck scope to include `sdks/community/kotlin/publish.sh`, using a file search compatible with macOS Bash3.2. Add regression fixtures for helper/executor contract gaps uncovered by review. Keep Python setup pins identical to `.github/python-toolchain.env`; verify no implicit Python3.9 dependency. Ensure modified security-sensitive workflows remain SHA-pinned and scripts consume expressions through env.

- [x] **Run actual macOS full test/build/staging with required toolchain.** Use explicit local toolchain setup; this writes build outputs only, not source versions:

```bash
export JAVA_HOME='/Applications/Android Studio.app/Contents/jbr/Contents/Home'
export ANDROID_HOME='/Users/mark/Library/Android/sdk'
export ANDROID_SDK_ROOT="$ANDROID_HOME"
export PATH="$JAVA_HOME/bin:/opt/homebrew/bin:$ANDROID_HOME/cmdline-tools/latest/bin:$PATH"
java -version
python3 --version
xcodebuild -version
sdkmanager --list_installed
./sdks/community/kotlin/publish.sh --dry-run
```

Expected: JDK21, Python>=3.11, Android36/build-tools36.0.0, nonzero passing tests, full 18-publication inventory/staging validation, no credential requirement and **no JReleaser deployment invocation**. JVM-only execution cannot satisfy this check. Keep full build stdout/stderr in a local verification artifact and summarize command, elapsed time, modules/test counts, publication names/coordinates, actual payload extensions and helper result in verification.md. If native compilation exposes an environment problem, repair toolchain or report the exact blocker; do not retire standalone workflow or claim acceptance until full staging succeeds. Do not run CI dispatch as a substitute.

Persistent native simulator CI and additional release-gate policy are separated
from this release integration. Historical local native proof and the combined
checkpoint above are retained; they are not release acceptance blockers.

- [x] **Check deployment configuration without executing it.** Using a copied staged repository, confirm validate/retry fixture behavior and JReleaser task graph/config can target downloaded staging without cached task outputs. `./gradlew jreleaserDeploy --dry-run` may inspect the task graph only; label evidence accordingly. Consult official JReleaser/Gradle primary documentation for plugin-specific syntax and record sources. Do not supply credentials or invoke actual JReleaser deployment. Review that iOS klib artifactOverrides remain active and filtered staging cannot omit required full-inventory post-deployment verification.

- [x] **Document automated and local use, then retire the independent workflow.** Update Kotlin README release instructions: select sdk-kotlin in create-pr, choose stable bump, review three generated notes/approximate first-tag history, merge, shared publisher stages/tests/verifies before records, dispatch stable publish on main for retry, dry-run side effects absent, exact original staging required for partial upload/hash conflicts, metadata-only missing-tag/notes retry, local `publish.sh`/stage-only/deploy-only options. Explain local credentials using names only. Delete `.github/workflows/publish-kotlin-sdk.yml` after successful full staging and update references so only shared CI publishes Kotlin. Never delete the convenience script.

- [x] **Run final integration checks once after final edits.**

```bash
PATH=/opt/homebrew/bin:$PATH pnpm exec node --test --import tsx scripts/release/*.test.ts
PATH=/opt/homebrew/bin:$PATH bash scripts/release/verify-config-manifest-names.sh
bash scripts/release/verify-release-scope-dropdowns.sh
bash scripts/release/verify-nx-release-allowlist.sh
bash scripts/release/verify-python-toolchain-pins.sh
actionlint .github/workflows/prepare-release.yml .github/workflows/publish-release.yml .github/workflows/canary.yml .github/workflows/lint-release-workflows.yml .github/workflows/test-release-scripts.yml
find scripts/release .github/actions -name '*.sh' -type f -print0 | xargs -0 shellcheck --severity=warning
shellcheck --severity=warning sdks/community/kotlin/publish.sh
uvx zizmor --config .github/zizmor.yml --persona=auditor .github/workflows/publish-release.yml .github/workflows/prepare-release.yml .github/workflows/canary.yml
pnpm exec prettier --check scripts/release/*.ts scripts/release/lib/*.ts scripts/release/release.config.json .github/workflows/prepare-release.yml .github/workflows/publish-release.yml .github/workflows/canary.yml .github/workflows/test-release-scripts.yml .github/workflows/lint-release-workflows.yml
 git diff --check
 git status --short
```

Expected: tests/guards/lints clean, no new security findings versus recorded baseline; any remaining baseline zizmor exit must be reported accurately. Format only touched files if pre-existing formatting failures appear. Confirm checked-in Kotlin remains at its starting version, no secrets/logs/staged artifacts committed, no release tags or external messages sent. Re-run full staging only if subsequent edits affect Gradle/staging behavior. Include production release smoke-test acceptance as **future authorized release-flow verification**, never an implementation test upload.

## Planner self-review

- Version/config/shared writes/CRLF/reject-computed/POM preservation: Task 1.
- Accumulation, both stacking orders, three changelogs, breaking changes, edited-note preservation, missing historic tags: Task 1.
- Full configured publication inventory, artifact IDs, registry/metadata/transport policy, older local versions, partial repair, staging coordinates/payloads: Task 2.
- Secretless test/stage, downloaded-stage deployment, iOS klib handling and deliberate byte conflicts: Task 2 plus Task 4 actual build.
- All-build gating, serialized lanes, timeout/concurrency, automated intent/metadata-only missing-tag recovery, source commit, delayed cleanup: Task 3.
- Scope/dropdown/push/intent parity, stable-only canary, independent failure notification, Maven release labels, dry-run side effects: Task 3.
- CI coverage, lint/security baseline, actual macOS multiplatform staging, docs, workflow retirement: Task 4.
- Primary JReleaser APIs are intentionally verified during Task 2/4 rather than asserted from memory. No placeholder tasks or undefined downstream interfaces; fixed helper/job contracts are above.

Implementation verification: [local acceptance evidence](2026-09-30-kotlin-release-integration-verification.md). The Task3 preflight superseded the earlier non-Gradle-scope skip suggestion: every stable dispatch performs full detection. Production smoke-test acceptance remains future authorized release-flow work.
