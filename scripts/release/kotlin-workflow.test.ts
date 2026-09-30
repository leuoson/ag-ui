import test from "node:test";
import assert from "node:assert/strict";
import {
  readFileSync,
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";

const workflow = readFileSync(".github/workflows/publish-release.yml", "utf8");
// No YAML parser is installed in the root. Bound extraction by top-level job
// indentation; evaluate the actual folded GitHub expressions, not a copy.
function job(name: string): string {
  const match = workflow.match(
    new RegExp(
      `^  ${name}:\\n([\\s\\S]*?)(?=^  [a-z][a-z_-]*:|$(?![\\s\\S]))`,
      "m",
    ),
  );
  assert.ok(match, `missing job ${name}`);
  return match[1];
}
function condition(block: string, indent = 4): string {
  const match = block.match(
    new RegExp(
      `^ {${indent}}if: (.*)\\n((?: {${indent + 2}}[^\\n]*\\n)*)`,
      "m",
    ),
  );
  assert.ok(match, "missing condition");
  return match[1] === ">" ? match[2].trim().replace(/\n\s*/g, " ") : match[1];
}
function evaluate(
  expression: string,
  needs: any,
  mode = "stable",
  dry = false,
): boolean {
  return Boolean(
    Function(
      "needs",
      "github",
      "inputs",
      "always",
      `return (${expression});`,
    )(
      needs,
      { event_name: "workflow_dispatch" },
      { mode, dry_run: dry },
      () => true,
    ),
  );
}
function state(kotlin = "success", mode = "stable", count = "3"): any {
  return {
    build: {
      result: "success",
      outputs: {
        mode,
        ts_count: "1",
        py_count: "1",
        dotnet_count: "1",
        java_count: "1",
        pre_ts_count: "1",
        pre_has_py_packages: "true",
        pre_dotnet_count: "1",
      },
    },
    "build-kotlin": {
      result: kotlin,
      outputs: { count, staging_required: count !== "0" ? "true" : "false" },
    },
    publish: { result: "success" },
    "publish-dotnet": { result: "success" },
    "publish-maven": { result: "success" },
  };
}
for (const lane of [
  "publish",
  "publish-dotnet",
  "publish-maven",
  "publish-kotlin",
]) {
  test(`${lane}: real YAML gates failure, cancellation, dry-run and accepts skipped predecessors`, () => {
    const block = job(lane);
    assert.match(block, /needs:\s*\[[^\]]*build-kotlin/);
    const expr = condition(block);
    assert.equal(evaluate(expr, state()), true);
    for (const outcome of ["failure", "cancelled"])
      assert.equal(evaluate(expr, state(outcome)), false, outcome);
    assert.equal(evaluate(expr, state(), "stable", true), false);
    const failedBuild = state();
    failedBuild.build.result = "failure";
    assert.equal(evaluate(expr, failedBuild), false);
    const skipped = state();
    skipped.publish.result = "skipped";
    skipped["publish-dotnet"].result = "skipped";
    skipped["publish-maven"].result = "skipped";
    assert.equal(evaluate(expr, skipped), true);
    if (lane !== "publish") {
      const predecessorFailure = state();
      predecessorFailure.publish.result = "failure";
      assert.equal(evaluate(expr, predecessorFailure), false);
    }
  });
}
test("canary npm/PyPI and Windows NuGet survive skipped Kotlin jobs", () => {
  for (const lane of ["publish", "publish-dotnet"])
    assert.equal(
      evaluate(condition(job(lane)), state("skipped", "prerelease", "")),
      true,
    );
  for (const lane of ["publish-maven", "publish-kotlin"])
    assert.equal(
      evaluate(condition(job(lane)), state("skipped", "prerelease", "")),
      false,
    );
});
test("stable Kotlin detection is full scope and transfers an envelope including metadata-only retries", () => {
  const build = job("build-kotlin");
  assert.equal(evaluate(condition(build), state()), true);
  assert.doesNotMatch(condition(build), /scope/);
  assert.match(build, /staging_required:/);
  assert.doesNotMatch(build, /secrets\.(?:SONATYPE|GPG)/);
  assert.match(build, /retention-days: 90/);
  for (const path of [
    "inventory.json",
    "release-intent.json",
    "source-sha.txt",
  ])
    assert.ok(build.includes(path));
  assert.match(build, /metadataOnly/);
  assert.match(build, /head_branch/);
  assert.match(build, /workflow_id/);
  assert.match(build, /symlink|S_IFLNK/);
});
test("Kotlin publish consumes original source and deploy-only, emits packages after reconciliation", () => {
  const publish = job("publish-kotlin");
  assert.match(publish, /environment: maven/);
  assert.match(
    publish,
    /ref: \$\{\{ needs\['build-kotlin'\]\.outputs\.source_sha \}\}/,
  );
  assert.match(publish, /--deploy-only/);
  assert.match(publish, /metadata_only/);
  assert.match(publish, /verify --inventory/);
  assert.ok(
    publish.indexOf("reconcile-release.sh") <
      publish.indexOf('echo "published_packages='),
  );
  assert.ok(
    publish.indexOf("Validate release envelope") <
      publish.indexOf("secrets.SONATYPE_USERNAME"),
  );
});
test("shared stable publishers checkout actual build source SHA", () => {
  assert.match(job("build"), /source_sha:/);
  for (const lane of ["publish", "publish-dotnet", "publish-maven"])
    assert.match(
      job(lane),
      /ref: \$\{\{ needs\.build\.outputs\.source_sha \}\}/,
    );
});
test("earlier cleanup waits for no pending Kotlin and remote failures are not ignored", () => {
  for (const lane of ["publish", "publish-dotnet", "publish-maven"]) {
    const block = job(lane)
      .split("- name: Delete release/next if present")[1]
      .split("- name:")[0];
    const expr = condition(block, 8);
    const pending = state();
    pending.build.outputs.dotnet_count = "0";
    pending.build.outputs.java_count = "0";
    assert.equal(evaluate(expr, pending), false);
    pending["build-kotlin"].outputs.count = "0";
    assert.equal(evaluate(expr, pending), true);
    pending["build-kotlin"].result = "failure";
    assert.equal(evaluate(expr, pending), false);
    pending["build-kotlin"].result = "skipped";
    pending["build-kotlin"].outputs.count = "";
    assert.equal(evaluate(expr, pending), true);
    assert.match(block, /git ls-remote/);
    assert.doesNotMatch(block, /\|\| echo/);
  }
});
test("summary and notification depend on Kotlin detection and publishing", () => {
  assert.match(job("dry_run_summary"), /needs:\s*\[[^\]]*build-kotlin/);
  assert.match(job("notify"), /needs:\s*\[[^\]]*publish-kotlin/);
  assert.match(job("notify"), /KOTLIN_PACKAGES:/);
  assert.match(job("notify"), /JAVA_INTENDED/);
  assert.match(job("notify"), /KOTLIN_INTENDED/);
  assert.doesNotMatch(
    job("build"),
    /No version changes detected — nothing to publish/,
  );
});
test("Kotlin record helpers receive authenticated git configuration and identity", () => {
  const block = job("publish-kotlin");
  assert.match(block, /git config --local user.name/);
  assert.match(block, /git config --local .*insteadOf/);
  assert.ok(
    block.indexOf("Configure git for Kotlin records") <
      block.indexOf("create-tags.sh"),
  );
});
test("verified outputs follow successful remote record queries; inspection artifacts are separate", () => {
  const publish = job("publish-kotlin");
  assert.ok(
    publish.indexOf("Assert remote Kotlin records") >
      publish.indexOf("reconcile-release.sh"),
  );
  assert.ok(
    publish.indexOf("Assert remote Kotlin records") <
      publish.indexOf('echo "published_packages='),
  );
  assert.match(job("build-kotlin"), /kotlin-dry-run-/);
});

function stepBlock(lane: string, name: string): string {
  const block = job(lane).split("- name: " + name + "\n")[1];
  assert.ok(block, "missing step " + name);
  return block.split("\n      - name:")[0];
}
function pythonBlock(lane: string, name: string, index = 0): string {
  const blocks = [
    ...stepBlock(lane, name).matchAll(
      /python3 - <<'PY'\n([\s\S]*?)^          PY$/gm,
    ),
  ];
  assert.ok(blocks[index], "missing Python heredoc " + name);
  return blocks[index][1]
    .split("\n")
    .map((line) => line.slice(10))
    .join("\n");
}
function fixture(): string {
  const root = mkdtempSync(join(tmpdir(), "kotlin-workflow-"));
  mkdirSync(join(root, "kotlin-release"));
  mkdirSync(join(root, "bin"));
  return root;
}
const source = "a".repeat(40);
const package_ = { name: "kotlin-core", version: "0.4.2" };
function json(root: string, name: string, value: unknown) {
  writeFileSync(join(root, name), JSON.stringify(value));
}
function runPython(
  root: string,
  code: string,
  extra: Record<string, string> = {},
) {
  return spawnSync(
    process.env.RELEASE_TEST_PYTHON || "/usr/bin/python3",
    ["-c", code],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        RUNNER_TEMP: root,
        GITHUB_OUTPUT: join(root, "outputs"),
        GITHUB_REPOSITORY: "ag-ui-protocol/ag-ui",
        GITHUB_RUN_ID: "99",
        GITHUB_RUN_ATTEMPT: "1",
        DRY_RUN: "false",
        SOURCE_SHA: source,
        KOTLIN_PACKAGES: JSON.stringify([package_]),
        PATH: join(root, "bin") + ":" + process.env.PATH,
        ...extra,
      },
    },
  );
}
for (const malformed of ["tags", "releases", "intent-version", "manifest"]) {
  test("actual record detection rejects malformed " + malformed, () => {
    const root = fixture();
    try {
      json(root, "kotlin-tags.json", [[]]);
      json(root, "kotlin-releases.json", [
        [{ body: "", tag_name: "release/yesterday" }],
      ]);
      json(root, "kotlin-release/inventory.json", { packages: [package_] });
      json(root, "kotlin-release/release-intent.json", {
        automated: true,
        packages: malformed === "intent-version" ? [] : [package_],
      });
      json(
        root,
        "kotlin-manifest.json",
        malformed === "manifest" ? [] : [package_],
      );
      if (malformed === "tags")
        json(root, "kotlin-tags.json", [[{ wrong: "shape" }]]);
      if (malformed === "releases")
        json(root, "kotlin-releases.json", [
          [{ body: 123, tag_name: "release/x" }],
        ]);
      const run = runPython(
        root,
        pythonBlock(
          "build-kotlin",
          "Detect full Kotlin inventory and unfinished release records",
        ),
      );
      assert.notEqual(run.status, 0, run.stderr);
      assert.match(run.stderr, /Malformed|differs|does not match/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
test("actual detection reads earlier daily releases and staging_required dry-run truthfully", () => {
  const root = fixture();
  try {
    json(root, "kotlin-tags.json", [[{ ref: "refs/tags/kotlin-core@0.4.2" }]]);
    json(root, "kotlin-releases.json", [
      [],
      [
        {
          body: "<!-- ag-ui-published: kotlin-core@0.4.2 -->",
          tag_name: "release/yesterday",
        },
      ],
    ]);
    json(root, "kotlin-release/inventory.json", { packages: [package_] });
    json(root, "kotlin-release/release-intent.json", {
      automated: true,
      packages: [package_],
    });
    json(root, "kotlin-manifest.json", [package_]);
    let run = runPython(
      root,
      pythonBlock(
        "build-kotlin",
        "Detect full Kotlin inventory and unfinished release records",
      ),
    );
    assert.equal(run.status, 0, run.stderr);
    assert.deepEqual(
      JSON.parse(readFileSync(join(root, "kotlin-records.json"), "utf8")),
      {
        tags: { "kotlin-core@0.4.2": true },
        notes: { "kotlin-core@0.4.2": true },
      },
    );
    writeFileSync(join(root, "kotlin-release/source-sha.txt"), source);
    for (const [count, dry, required] of [
      [0, false, false],
      [0, true, true],
      [1, false, true],
    ] as const) {
      json(root, "kotlin-detection.json", {
        packages: count ? [package_] : [],
        count,
        metadataOnly: false,
        sourceSha: source,
      });
      writeFileSync(join(root, "outputs"), "");
      run = runPython(
        root,
        pythonBlock(
          "build-kotlin",
          "Detect full Kotlin inventory and unfinished release records",
          1,
        ),
        { DRY_RUN: String(dry) },
      );
      assert.equal(run.status, 0, run.stderr);
      const output = readFileSync(join(root, "outputs"), "utf8");
      assert.ok(output.includes("staging_required=" + required + "\n"));
      assert.ok(
        output.includes(
          "artifact_name=" +
            (dry
              ? "kotlin-dry-run-" + source + "-99-1"
              : required
                ? "kotlin-release-" + source
                : "") +
            "\n",
        ),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
for (const fault of [
  "none",
  "unreadable",
  "malformed",
  "transport",
  "wrong-tag",
]) {
  test(
    "actual final records query " + fault + " controls verified success",
    () => {
      const root = fixture();
      try {
        const marker = fault === "unreadable" ? "unreadable" : "published";
        json(
          root,
          "kotlin-final-releases.json",
          fault === "malformed"
            ? {}
            : [[{ body: "<!-- ag-ui-" + marker + ": kotlin-core@0.4.2 -->" }]],
        );
        writeFileSync(
          join(root, "bin/gh"),
          `#!/bin/sh
if [ "$RECORD_FAULT" = transport ]; then echo 'API transport failure' >&2; exit 1; fi
printf '%s' '{"object":{"type":"commit","sha":"${fault === "wrong-tag" ? "b".repeat(40) : source}"}}'
`,
          { mode: 0o755 },
        );
        const run = runPython(
          root,
          pythonBlock(
            "publish-kotlin",
            "Assert remote Kotlin records before success and cleanup",
          ),
          { RECORD_FAULT: fault },
        );
        assert.equal(run.status === 0, fault === "none", run.stderr);
        if (fault !== "none")
          assert.match(
            run.stderr,
            /Unfinished reviewed notes|Malformed release API|API transport failure|Remote tag differs/,
          );
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    },
  );
}
test("nullable GitHub release bodies are valid in detection and final records", () => {
  const root = fixture();
  try {
    const releases = [
      [
        { tag_name: "unrelated", body: null },
        {
          tag_name: "release/yesterday",
          body: "<!-- ag-ui-published: kotlin-core@0.4.2 -->",
        },
      ],
    ];
    json(root, "kotlin-releases.json", releases);
    json(root, "kotlin-tags.json", [[]]);
    json(root, "kotlin-release/inventory.json", { packages: [package_] });
    json(root, "kotlin-release/release-intent.json", {
      automated: true,
      packages: [package_],
    });
    json(root, "kotlin-manifest.json", [package_]);
    let run = runPython(
      root,
      pythonBlock(
        "build-kotlin",
        "Detect full Kotlin inventory and unfinished release records",
      ),
    );
    assert.equal(run.status, 0, run.stderr);
    json(root, "kotlin-final-releases.json", releases);
    writeFileSync(
      join(root, "bin/gh"),
      '#!/bin/sh\nprintf \'%s\' \'{"object":{"type":"commit","sha":"' +
        source +
        "\"}}'\n",
      { mode: 0o755 },
    );
    run = runPython(
      root,
      pythonBlock(
        "publish-kotlin",
        "Assert remote Kotlin records before success and cleanup",
      ),
    );
    assert.equal(run.status, 0, run.stderr);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const scenario of [
  "trusted-failed",
  "branch-untrusted",
  "workflow-untrusted",
  "expired",
  "metadata-only",
  "escape",
  "symlink",
  "source-mismatch",
  "inventory-mismatch",
  "incompatible",
  "api-failure",
  "api-malformed",
] as const) {
  test("actual original-stage recovery: " + scenario, () => {
    const root = fixture();
    try {
      const inventory = { sourceSha: source, packages: [package_] };
      const intent = {
        sourceSha: source,
        packages: [package_],
        automated: true,
      };
      json(root, "kotlin-release/inventory.json", inventory);
      json(root, "kotlin-release/release-intent.json", intent);
      writeFileSync(join(root, "kotlin-release/source-sha.txt"), source);
      json(root, "kotlin-workflow.json", {
        id: 7,
        path: ".github/workflows/publish-release.yml",
      });
      const items = [
        {
          name: "kotlin-release-" + source,
          expired: scenario === "expired",
          id: 1,
          workflow_run: { id: 1 },
        },
      ];
      if (scenario === "incompatible")
        items.push({
          name: "kotlin-release-" + source,
          expired: false,
          id: 2,
          workflow_run: { id: 2 },
        });
      json(root, "kotlin-artifacts.json", [{ artifacts: items }]);
      json(root, "run.json", {
        workflow_id: scenario === "workflow-untrusted" ? 8 : 7,
        head_branch: scenario === "branch-untrusted" ? "feature" : "main",
        event: "push",
        status: "completed",
        conclusion: "failure",
        head_sha: source,
      });
      writeFileSync(join(root, "bin/git"), "#!/bin/sh\nexit 0\n", {
        mode: 0o755,
      });
      // Mock only the separately tested Task 2 CLI; ZIP extraction, provenance,
      // matching and immutable hash comparisons are the actual workflow code.
      writeFileSync(
        join(root, "bin/python3"),
        '#!/bin/sh\necho "{\"validated\":true}"\n',
        { mode: 0o755 },
      );
      writeFileSync(
        join(root, "bin/gh"),
        `#!/bin/sh
case "$*" in
  *actions/runs/*)
    if [ "$SCENARIO" = api-failure ]; then echo 'API transport failure' >&2; exit 1; fi
    if [ "$SCENARIO" = api-malformed ]; then echo 'not-json'; else cat "$RUNNER_TEMP/run.json"; fi ;;
  *artifacts/1/zip) cat "$RUNNER_TEMP/archive1.zip" ;;
  *artifacts/2/zip) cat "$RUNNER_TEMP/archive2.zip" ;;
  *) echo 'Unexpected gh' >&2; exit 1 ;;
esac
`,
        { mode: 0o755 },
      );
      const zipScript = `
import json, os, stat, zipfile
from pathlib import Path
temp=Path(os.environ['RUNNER_TEMP'])
inventory=json.loads((temp/'kotlin-release/inventory.json').read_text())
intent=json.loads((temp/'kotlin-release/release-intent.json').read_text())
for number in (1,2):
    with zipfile.ZipFile(temp/f'archive{number}.zip','w') as archive:
        archive.writestr('inventory.json',json.dumps({} if os.environ['SCENARIO']=='inventory-mismatch' else inventory))
        archive.writestr('release-intent.json',json.dumps(intent))
        archive.writestr('source-sha.txt',('b'*40) if os.environ['SCENARIO']=='source-mismatch' else inventory['sourceSha'])
        if os.environ['SCENARIO']!='metadata-only':
            archive.writestr('repository/coordinate/file.jar',str(number))
        if os.environ['SCENARIO']=='escape': archive.writestr('../escape','bad')
        if os.environ['SCENARIO']=='symlink':
            entry=zipfile.ZipInfo('repository/link')
            entry.create_system=3
            entry.external_attr=(stat.S_IFLNK|0o777)<<16
            archive.writestr(entry,'../target')
`;
      let run = runPython(root, zipScript, { SCENARIO: scenario });
      assert.equal(run.status, 0, run.stderr);
      run = runPython(
        root,
        pythonBlock(
          "build-kotlin",
          "Recover trusted immutable original stage or stage without credentials",
        ),
        { SCENARIO: scenario },
      );
      const reject = [
        "escape",
        "symlink",
        "source-mismatch",
        "inventory-mismatch",
        "incompatible",
        "api-failure",
        "api-malformed",
      ].includes(scenario);
      assert.equal(run.status === 0, !reject, run.stderr);
      assert.equal(
        existsSync(join(root, "kotlin-stage-reused")),
        scenario === "trusted-failed",
      );
      if (scenario === "trusted-failed")
        assert.equal(
          readFileSync(
            join(root, "kotlin-release/repository/coordinate/file.jar"),
            "utf8",
          ),
          "1",
        );
      if (reject)
        assert.match(
          run.stderr,
          /Escaping ZIP|symlink forbidden|Artifact source mismatch|Artifact inventory mismatch|Incompatible original|API transport failure|JSONDecodeError/,
        );
      assert.equal(existsSync(join(root, "escape")), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}

for (const scenario of ["cross-day", "all-recorded", "malformed"] as const)
  test(`actual Kotlin record step avoids duplicate reviewed notes: ${scenario}`, () => {
    const root = fixture();
    try {
      const client = { name: "kotlin-client", version: "0.4.2" };
      const packages = [package_, client];
      json(
        root,
        "releases.json",
        scenario === "malformed"
          ? [{ body: 1 }]
          : [
              [
                {
                  body:
                    "Reviewed core once\n<!-- ag-ui-published: kotlin-core@0.4.2 -->" +
                    (scenario === "all-recorded"
                      ? "\n<!-- ag-ui-published: kotlin-client@0.4.2 -->"
                      : ""),
                },
              ],
            ],
      );
      writeFileSync(
        join(root, "bin/gh"),
        '#!/bin/sh\ncat "$RUNNER_TEMP/releases.json"\n',
        { mode: 0o755 },
      );
      writeFileSync(
        join(root, "bin/bash"),
        '#!/bin/sh\nprintf "%s\\n" "$*" >> "$RUNNER_TEMP/calls"\n',
        { mode: 0o755 },
      );
      const step = stepBlock(
        "publish-kotlin",
        "Record and reconcile verified Kotlin packages",
      );
      const code = step
        .split("        run: |\n")[1]
        .split("\n")
        .map((line) => line.slice(10))
        .join("\n");
      const result = spawnSync("/bin/bash", ["-c", code], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: join(root, "bin") + ":" + process.env.PATH,
          RUNNER_TEMP: root,
          GITHUB_REPOSITORY: "ag-ui-protocol/ag-ui",
          KOTLIN_PACKAGES: JSON.stringify(packages),
        },
      });
      if (scenario === "malformed") {
        assert.notEqual(result.status, 0);
        assert.equal(existsSync(join(root, "calls")), false);
      } else {
        assert.equal(result.status, 0, result.stderr);
        const calls = readFileSync(join(root, "calls"), "utf8")
          .trim()
          .split("\n");
        assert.ok(
          calls[0].includes(JSON.stringify(packages)),
          "tags retain full union",
        );
        assert.equal(calls.length, scenario === "all-recorded" ? 1 : 3);
        for (const call of calls.slice(1)) {
          assert.ok(
            call.includes(JSON.stringify([client])),
            "only globally missing client notes are created/reconciled",
          );
          assert.ok(!call.includes("kotlin-core"));
        }
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
