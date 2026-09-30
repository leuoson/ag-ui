import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync, execFileSync } from "node:child_process";
import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";

const PYTHON = process.env.RELEASE_TEST_PYTHON ?? "python3";
const SCRIPT = join(process.cwd(), "scripts/release/kotlin-release.py");
const SHA = "a".repeat(40);
const SOURCE = "sdks/community/kotlin/library/build.gradle.kts";
const CONFIG = JSON.parse(
  readFileSync("scripts/release/release.config.json", "utf8"),
);
const PUBLICATIONS = [
  "kotlinMultiplatform",
  "jvm",
  "androidRelease",
  "iosArm64",
  "iosX64",
  "iosSimulatorArm64",
];
const SUFFIXES = [
  "",
  "-jvm",
  "-android",
  "-iosarm64",
  "-iosx64",
  "-iossimulatorarm64",
];
async function runHelper(args: string[]) {
  return new Promise<{ code: number; out: string; err: string }>(
    (resolve, reject) => {
      const child = spawn(PYTHON, [SCRIPT, ...args]);
      let out = "",
        err = "";
      child.stdout.on("data", (b) => (out += b));
      child.stderr.on("data", (b) => (err += b));
      child.on("error", reject);
      child.on("close", (code) => resolve({ code: code ?? 1, out, err }));
    },
  );
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), "kotlin-release-"));
  const write = (file: string, data: string | Buffer) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), data);
  };
  const packages = CONFIG.scopes["sdk-kotlin"].packages.map((p: any) => ({
    name: p.name,
    version: "0.4.2",
    path: p.path,
    file: SOURCE,
    groupId: p.groupId,
    buildSystem: p.buildSystem,
  }));
  const publications = packages.flatMap((pkg: any) =>
    PUBLICATIONS.map((publicationName, index) => {
      const artifactId = pkg.name + SUFFIXES[index];
      const base = `com/ag-ui/community/${artifactId}/0.4.2`;
      const stem = `${artifactId}-0.4.2`;
      const extension = index === 2 ? "aar" : index >= 3 ? "klib" : "jar";
      const files = [
        { path: `${base}/${stem}.pom`, role: "pom" },
        { path: `${base}/${stem}.module`, role: "module" },
        { path: `${base}/${stem}.${extension}`, role: "payload" },
        { path: `${base}/${stem}-sources.jar`, role: "sources" },
      ];
      if (index === 1)
        files.push({ path: `${base}/${stem}-javadoc.jar`, role: "javadoc" });
      const pub = {
        packageName: pkg.name,
        projectPath: `:${pkg.name}`,
        publicationName,
        groupId: pkg.groupId,
        artifactId,
        version: pkg.version,
        files,
      };
      for (const f of files) {
        if (f.role === "pom")
          write(
            `repository/${f.path}`,
            `<project xmlns="http://maven.apache.org/POM/4.0.0"><groupId>${pub.groupId}</groupId><artifactId>${artifactId}</artifactId><version>0.4.2</version><name>Display name differs</name><dependencies><dependency><version>9.9.9</version></dependency></dependencies></project>`,
          );
        else if (f.role === "module")
          write(
            `repository/${f.path}`,
            JSON.stringify({
              formatVersion: "1.1",
              component: {
                group: pub.groupId,
                module: pkg.name,
                version: "0.4.2",
                ...(index === 0
                  ? {}
                  : {
                      url: `../../${pkg.name}/0.4.2/${pkg.name}-0.4.2.module`,
                    }),
                attributes: { "org.gradle.status": "release" },
              },
              variants: [],
            }),
          );
      }
      return pub;
    }),
  );
  // Small real ZIP payloads rather than extension-only fake binaries.
  const generated = spawnSync(
    PYTHON,
    [
      "-c",
      `import json,sys,zipfile,pathlib
root=pathlib.Path(sys.argv[1]); inventory=json.loads(sys.argv[2])
for pub in inventory:
 for f in pub['files']:
  if f['role'] not in ('payload','sources','javadoc'): continue
  path=root/'repository'/f['path']; path.parent.mkdir(parents=True,exist_ok=True)
  with zipfile.ZipFile(path,'w') as archive:
   name='AndroidManifest.xml' if path.suffix=='.aar' else 'default/manifest' if path.suffix=='.klib' else 'Fixture.class' if pub['publicationName']=='jvm' and f['role']=='payload' else 'META-INF/kotlin-project-structure-metadata.json'
   archive.writestr(name,b'fixture payload')
   if path.suffix=='.aar': archive.writestr('classes.jar',b'fixture class payload')
`,
      root,
      JSON.stringify(publications),
    ],
    { encoding: "utf8" },
  );
  assert.equal(generated.status, 0, generated.stderr);
  const inventory = {
    schemaVersion: 1,
    sourceSha: SHA,
    packages,
    publications,
  };
  write("inventory.json", JSON.stringify(inventory));
  write("source-sha.txt", SHA + "\n");
  write(
    "intent.json",
    JSON.stringify({ sourceSha: SHA, packages: [], automated: false }),
  );
  write("records.json", JSON.stringify({ tags: {}, notes: {} }));
  write("scripts/release/release.config.json", JSON.stringify(CONFIG));
  write(
    SOURCE,
    'version = "0.4.2"\ngroup = "com.ag-ui.community"\nsubprojects { group = rootProject.group; version = rootProject.version }\n',
  );
  write(
    "sdks/community/kotlin/library/settings.gradle.kts",
    packages
      .map(
        (p: any) =>
          `include(":${p.name}")\nproject(":${p.name}").projectDir = file("${p.path.split("/").at(-1)}")`,
      )
      .join("\n"),
  );
  for (const p of packages)
    write(
      `${p.path}/build.gradle.kts`,
      "// Group and version inherited\npublishing { publications { withType<MavenPublication> { version = project.version.toString() } } }\n",
    );
  const saveInventory = () =>
    write("inventory.json", JSON.stringify(inventory));
  return {
    root,
    write,
    packages,
    publications,
    inventory,
    saveInventory,
    close: () => rmSync(root, { recursive: true, force: true }),
  };
}
async function registry(
  f: ReturnType<typeof fixture>,
  handler?: (
    path: string,
    req: IncomingMessage,
    res: ServerResponse,
  ) => boolean,
) {
  const requests: string[] = [];
  const server = createServer((req, res) => {
    const path = req.url!.replace(/^\//, "");
    requests.push(path);
    if (handler?.(path, req, res)) return;
    if (path.endsWith("maven-metadata.xml")) {
      const artifactId = path.split("/").at(-2);
      res.end(
        `<metadata><groupId>com.ag-ui.community</groupId><artifactId>${artifactId}</artifactId><versioning><versions><version>0.4.2</version></versions></versioning></metadata>`,
      );
    } else {
      const file = join(f.root, "repository", path);
      if (existsSync(file)) res.end(readFileSync(file));
      else {
        res.statusCode = 404;
        res.end();
      }
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as any).port}`,
    requests,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}
const detectionArgs = (f: ReturnType<typeof fixture>) => [
  "detect",
  "--inventory",
  join(f.root, "inventory.json"),
  "--intent",
  join(f.root, "intent.json"),
  "--records",
  join(f.root, "records.json"),
];
const validationArgs = (f: ReturnType<typeof fixture>) => [
  "validate",
  "--inventory",
  join(f.root, "inventory.json"),
  "--repository",
  join(f.root, "repository"),
  "--source-sha",
  join(f.root, "source-sha.txt"),
];

test("manifest verifies settings, inherited group/version and three configured logical coordinates", async () => {
  const f = fixture();
  try {
    const r = await runHelper(["manifest", "--repo-root", f.root]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(r.out), f.packages);
    f.write(
      "sdks/community/kotlin/library/settings.gradle.kts",
      'include(":kotlin-core")\n',
    );
    assert.notEqual(
      (await runHelper(["manifest", "--repo-root", f.root])).code,
      0,
    );
  } finally {
    f.close();
  }
});
for (const mode of [
  "duplicate-mapping",
  "wrong-group",
  "computed-group",
  "module-own-version",
])
  test(`manifest rejects ${mode}`, async () => {
    const f = fixture();
    try {
      if (mode === "duplicate-mapping")
        f.write(
          "sdks/community/kotlin/library/settings.gradle.kts",
          readFileSync(
            join(f.root, "sdks/community/kotlin/library/settings.gradle.kts"),
            "utf8",
          ) + '\nproject(":kotlin-core").projectDir = file("core")',
        );
      else if (mode === "module-own-version")
        f.write(`${f.packages[0].path}/build.gradle.kts`, 'version = "8.8.8"');
      else
        f.write(
          SOURCE,
          `version = "0.4.2"\ngroup = ${mode === "computed-group" ? 'providers.gradleProperty("group")' : '"wrong.group"'}\n`,
        );
      const r = await runHelper(["manifest", "--repo-root", f.root]);
      assert.notEqual(r.code, 0);
      assert.match(r.err, /^ERROR:/);
      assert.equal(r.out, "");
    } finally {
      f.close();
    }
  });

test("detect checks all18 complete publications and keeps historical manual releases a no-op", async () => {
  const f = fixture(),
    s = await registry(f);
  try {
    const r = await runHelper([...detectionArgs(f), "--registry-url", s.url]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(r.out), {
      packages: [],
      count: 0,
      missingPublications: [],
      metadataOnly: false,
      sourceSha: SHA,
    });
    assert.equal(
      s.requests.filter((p) => p.endsWith("maven-metadata.xml")).length,
      18,
    );
    assert.ok(s.requests.some((p) => p.endsWith(".klib")));
  } finally {
    await s.close();
    f.close();
  }
});
for (const mode of [
  "missing-ios",
  "missing-binary",
  "missing-module",
  "new-version",
  "older-version",
])
  test(`detect handles ${mode} by logical module`, async () => {
    const f = fixture();
    const target = f.publications.find(
      (p: any) => p.artifactId === "kotlin-client-iosx64",
    )!;
    const s = await registry(f, (path, _req, res) => {
      if (
        mode === "new-version" ||
        (mode === "missing-ios" && path.includes("/kotlin-client-iosx64/")) ||
        (mode === "missing-binary" &&
          path ===
            target.files.find((file: any) => file.path.endsWith(".klib"))!
              .path) ||
        (mode === "missing-module" &&
          path ===
            target.files.find((file: any) => file.role === "module")!.path)
      ) {
        res.statusCode = 404;
        res.end();
        return true;
      }
      if (mode === "older-version" && path.endsWith("maven-metadata.xml")) {
        res.end(
          `<metadata><groupId>com.ag-ui.community</groupId><artifactId>${path.split("/").at(-2)}</artifactId><versioning><versions><version>0.5.0</version></versions></versioning></metadata>`,
        );
        return true;
      }
      return false;
    });
    try {
      const r = await runHelper([...detectionArgs(f), "--registry-url", s.url]);
      assert.equal(r.code, 0, r.err);
      const result = JSON.parse(r.out);
      assert.equal(
        result.count,
        mode === "older-version" ? 0 : mode === "new-version" ? 3 : 1,
      );
      assert.equal(result.count, result.packages.length);
      if (result.count === 1) {
        assert.equal(result.packages[0].name, "kotlin-client");
        assert.deepEqual(result.missingPublications, [
          {
            groupId: target.groupId,
            artifactId: target.artifactId,
            version: target.version,
            packageName: target.packageName,
          },
        ]);
      }
    } finally {
      await s.close();
      f.close();
    }
  });
for (const mode of [
  "403",
  "429",
  "500",
  "reset",
  "invalid-metadata",
  "wrong-metadata",
  "invalid-version",
  "wrong-pom",
])
  test(`registry ${mode} fails loudly`, async () => {
    const f = fixture(),
      s = await registry(f, (path, req, res) => {
        if (mode === "wrong-pom" && !path.endsWith(".pom")) return false;
        if (mode === "reset") {
          req.socket.destroy();
          return true;
        }
        if (/^\d/.test(mode)) {
          res.statusCode = Number(mode);
          res.end("failure");
        } else if (mode === "wrong-pom")
          res.end(
            "<project><groupId>wrong</groupId><artifactId>wrong</artifactId><version>0.4.2</version></project>",
          );
        else if (mode === "invalid-metadata") res.end("broken xml");
        else
          res.end(
            `<metadata><groupId>${mode === "wrong-metadata" ? "wrong" : "com.ag-ui.community"}</groupId><artifactId>${path.split("/").at(-2)}</artifactId><versioning><versions><version>${mode === "invalid-version" ? "garbage" : "0.4.2"}</version></versions></versioning></metadata>`,
          );
        return true;
      });
    try {
      const r = await runHelper([...detectionArgs(f), "--registry-url", s.url]);
      assert.notEqual(r.code, 0);
      assert.match(r.err, /^ERROR:/);
      assert.equal(r.out, "");
    } finally {
      await s.close();
      f.close();
    }
  });
for (const mode of ["unrecorded", "recorded", "mismatched-intent"])
  test(`detect reconciles automated intent ${mode}`, async () => {
    const f = fixture(),
      s = await registry(f);
    try {
      f.write(
        "intent.json",
        JSON.stringify({
          sourceSha: SHA,
          packages: f.packages.map((p: any) => ({
            ...p,
            version: mode === "mismatched-intent" ? "0.4.3" : p.version,
          })),
          automated: true,
        }),
      );
      if (mode === "recorded")
        f.write(
          "records.json",
          JSON.stringify({
            tags: Object.fromEntries(
              f.packages.map((p: any) => [`${p.name}@${p.version}`, true]),
            ),
            notes: Object.fromEntries(
              f.packages.map((p: any) => [`${p.name}@${p.version}`, true]),
            ),
          }),
        );
      const r = await runHelper([...detectionArgs(f), "--registry-url", s.url]);
      if (mode === "mismatched-intent") {
        assert.notEqual(r.code, 0);
        assert.match(r.err, /^ERROR:/);
        return;
      }
      assert.equal(r.code, 0, r.err);
      const result = JSON.parse(r.out);
      assert.equal(result.count, mode === "recorded" ? 0 : 3);
      assert.equal(result.metadataOnly, mode === "unrecorded");
    } finally {
      await s.close();
      f.close();
    }
  });

test("validate accepts exact18 platform publications with direct POM coordinates", async () => {
  const f = fixture();
  try {
    const r = await runHelper(validationArgs(f));
    assert.equal(r.code, 0, r.err);
    assert.equal(JSON.parse(r.out).validated, true);
  } finally {
    f.close();
  }
});
for (const mode of [
  "missing-publication",
  "duplicate-coordinate",
  "wrong-sha",
  "traversal",
  "wrong-pom",
  "missing-payload",
  "empty-payload",
  "fake-payload",
  "missing-module",
  "unexpected-pom",
  "mixed-version",
])
  test(`validate rejects ${mode}`, async () => {
    const f = fixture();
    try {
      const pub = f.publications[0],
        payload = pub.files.find((file: any) => file.role === "payload")!;
      if (mode === "missing-publication") f.publications.pop();
      else if (mode === "duplicate-coordinate")
        f.publications[1] = { ...f.publications[0] };
      else if (mode === "wrong-sha") f.write("source-sha.txt", "b".repeat(40));
      else if (mode === "traversal") payload.path = "../escape.jar";
      else if (mode === "wrong-pom")
        f.write(
          `repository/${pub.files[0].path}`,
          "<project><groupId>wrong</groupId><artifactId>wrong</artifactId><version>0.4.2</version></project>",
        );
      else if (mode === "missing-payload")
        rmSync(join(f.root, "repository", payload.path));
      else if (mode === "empty-payload")
        f.write(`repository/${payload.path}`, "");
      else if (mode === "fake-payload")
        f.write(`repository/${payload.path}`, "fake archive");
      else if (mode === "missing-module")
        pub.files = pub.files.filter((file: any) => file.role !== "module");
      else if (mode === "unexpected-pom")
        f.write("repository/foreign/1.0.0/foreign-1.0.0.pom", "<project/>");
      else pub.version = "0.4.3";
      f.saveInventory();
      const r = await runHelper(validationArgs(f));
      assert.notEqual(r.code, 0);
      assert.match(r.err, /^ERROR:/);
      assert.equal(r.out, "");
    } finally {
      f.close();
    }
  });
for (const mode of ["pass", "zero", "failure", "missing-jvm"])
  test(`tests XML gate handles ${mode}`, async () => {
    const f = fixture();
    try {
      for (const name of ["core", "client", "tools"])
        if (!(mode === "missing-jvm" && name === "tools"))
          f.write(
            `sdks/community/kotlin/library/${name}/build/test-results/jvmTest/TEST-Fixture.xml`,
            `<testsuite tests="${mode === "zero" ? 0 : 2}" failures="${mode === "failure" ? 1 : 0}" errors="0" skipped="0"/>`,
          );
      const r = await runHelper([
        "tests",
        "--library",
        join(f.root, "sdks/community/kotlin/library"),
      ]);
      assert.equal(r.code === 0, mode === "pass", r.err);
      if (mode === "pass") assert.equal(JSON.parse(r.out).executed, 6);
    } finally {
      f.close();
    }
  });
for (const mode of [
  "missing-ios",
  "complete",
  "conflict",
  "partial-visible",
  "pom-missing-conflict",
  "pom-missing-visible",
])
  test(`retry copies only missing coordinates or rejects ${mode}`, async () => {
    const f = fixture(),
      target = f.publications[4],
      s = await registry(f, (path, _req, res) => {
        if (
          mode === "missing-ios" &&
          path.startsWith(`com/ag-ui/community/${target.artifactId}/`)
        ) {
          res.statusCode = 404;
          res.end();
          return true;
        }
        if (
          mode.startsWith("pom-missing") &&
          path === target.files.find((file: any) => file.role === "pom")!.path
        ) {
          res.statusCode = 404;
          res.end();
          return true;
        }
        if (
          (mode === "conflict" ||
            mode === "partial-visible" ||
            mode === "pom-missing-conflict") &&
          path ===
            target.files.find((file: any) => file.role === "payload")!.path
        ) {
          if (mode === "conflict" || mode === "pom-missing-conflict")
            res.end("different immutable bytes");
          else {
            res.statusCode = 404;
            res.end();
          }
          return true;
        }
        return false;
      });
    try {
      const output = join(f.root, "repository-missing"),
        r = await runHelper([
          "retry",
          "--inventory",
          join(f.root, "inventory.json"),
          "--repository",
          join(f.root, "repository"),
          "--output",
          output,
          "--registry-url",
          s.url,
        ]);
      if (
        mode === "conflict" ||
        mode === "partial-visible" ||
        mode.startsWith("pom-missing")
      ) {
        assert.notEqual(r.code, 0);
        assert.match(r.err, /^ERROR:/);
        assert.equal(r.out, "");
        assert.equal(
          existsSync(output),
          false,
          "never partially prepare a conflicting deployment",
        );
      } else {
        assert.equal(r.code, 0, r.err);
        const result = JSON.parse(r.out);
        assert.equal(result.deployRequired, mode === "missing-ios");
        assert.equal(
          result.missingPublications.length,
          mode === "missing-ios" ? 1 : 0,
        );
        assert.equal(
          existsSync(join(output, target.files[0].path)),
          mode === "missing-ios",
        );
        assert.equal(
          existsSync(join(output, f.publications[0].files[0].path)),
          false,
        );
      }
    } finally {
      await s.close();
      f.close();
    }
  });

test("verify polls transient404 and only returns packages after every required file exists", async () => {
  const f = fixture();
  let seen = 0;
  const target = f.publications[4].files.find(
    (file: any) => file.role === "payload",
  )!.path;
  const s = await registry(f, (path, _req, res) => {
    if (path === target && seen++ === 0) {
      res.statusCode = 404;
      res.end();
      return true;
    }
    return false;
  });
  try {
    const r = await runHelper([
      "verify",
      "--inventory",
      join(f.root, "inventory.json"),
      "--registry-url",
      s.url,
      "--attempts",
      "2",
      "--interval",
      "0",
    ]);
    assert.equal(r.code, 0, r.err);
    assert.deepEqual(JSON.parse(r.out), {
      verified: true,
      packages: f.packages,
    });
    assert.equal(seen, 2);
  } finally {
    await s.close();
    f.close();
  }
});

test("intent recovers enrolled merged release/next bump across squash/merge and unrelated newer commits", async () => {
  for (const merge of [false, true]) {
    const f = fixture();
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: f.root, encoding: "utf8" }).trim();
      git("init", "-q", "--initial-branch=main");
      git("config", "user.name", "Fixture");
      git("config", "user.email", "fixture@example.com");
      git("config", "commit.gpgsign", "false");
      git("config", "tag.gpgSign", "false");
      f.write(
        SOURCE,
        'version = "0.4.1"\ngroup = "com.ag-ui.community"\nsubprojects { group = rootProject.group; version = rootProject.version }\n',
      );
      git("add", "-A");
      git("commit", "-qm", "base");
      if (merge) git("checkout", "-qb", "release/next");
      f.write(
        SOURCE,
        'version = "0.4.2"\ngroup = "com.ag-ui.community"\nsubprojects { group = rootProject.group; version = rootProject.version }\n',
      );
      git("add", "-A");
      git("commit", "-qm", "release bump");
      if (merge) {
        git("checkout", "-q", "main");
        git("merge", "--no-ff", "-qm", "merge release", "release/next");
      }
      const source = git("rev-parse", "HEAD");
      f.write("unrelated.txt", "main advanced");
      git("add", "-A");
      git("commit", "-qm", "unrelated main");
      f.write(
        "merged-prs.json",
        JSON.stringify([
          {
            merged_at: "2026-09-30T00:00:00Z",
            head: { ref: "release/next" },
            merge_commit_sha: source,
          },
        ]),
      );
      const r = await runHelper([
        "intent",
        "--repo-root",
        f.root,
        "--head",
        "HEAD",
        "--merged-prs",
        join(f.root, "merged-prs.json"),
      ]);
      assert.equal(r.code, 0, r.err);
      assert.deepEqual(JSON.parse(r.out), {
        sourceSha: source,
        packages: f.packages,
        automated: true,
      });
      // Non-release merged history is valid manual history, never invented automation.
      f.write(
        "merged-prs.json",
        JSON.stringify([
          {
            merged_at: "2026-09-30T00:00:00Z",
            head: { ref: "feature/manual" },
            merge_commit_sha: source,
          },
        ]),
      );
      const manual = await runHelper([
        "intent",
        "--repo-root",
        f.root,
        "--head",
        "HEAD",
        "--merged-prs",
        join(f.root, "merged-prs.json"),
      ]);
      assert.equal(manual.code, 0, manual.err);
      assert.deepEqual(JSON.parse(manual.out), {
        sourceSha: git("rev-parse", "HEAD"),
        packages: [],
        automated: false,
      });
    } finally {
      f.close();
    }
  }
});

for (const mode of [
  "pre-enrollment",
  "unmerged",
  "malformed-api",
  "missing-history",
])
  test(`intent ${mode} never invents automation`, async () => {
    const f = fixture();
    try {
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: f.root, encoding: "utf8" }).trim();
      git("init", "-q", "--initial-branch=main");
      git("config", "user.name", "Fixture");
      git("config", "user.email", "fixture@example.com");
      git("config", "commit.gpgsign", "false");
      const inherited =
        "\nsubprojects { group = rootProject.group; version = rootProject.version }\n";
      f.write(
        SOURCE,
        'version = "0.4.1"\ngroup = "com.ag-ui.community"' + inherited,
      );
      if (mode === "pre-enrollment") {
        const old = structuredClone(CONFIG);
        delete old.scopes["sdk-kotlin"];
        f.write("scripts/release/release.config.json", JSON.stringify(old));
      }
      git("add", "-A");
      git("commit", "-qm", "base");
      f.write("scripts/release/release.config.json", JSON.stringify(CONFIG));
      f.write(
        SOURCE,
        'version = "0.4.2"\ngroup = "com.ag-ui.community"' + inherited,
      );
      git("add", "-A");
      git("commit", "-qm", "bump");
      const source = git("rev-parse", "HEAD");
      f.write(
        "merged-prs.json",
        JSON.stringify(
          mode === "malformed-api"
            ? { error: "rate limited" }
            : [
                {
                  merged_at: mode === "unmerged" ? null : "2026-09-30",
                  head: { ref: "release/next" },
                  merge_commit_sha:
                    mode === "missing-history" ? "b".repeat(40) : source,
                },
              ],
        ),
      );
      const r = await runHelper([
        "intent",
        "--repo-root",
        f.root,
        "--head",
        "HEAD",
        "--merged-prs",
        join(f.root, "merged-prs.json"),
      ]);
      if (mode === "malformed-api" || mode === "missing-history") {
        assert.notEqual(r.code, 0);
        assert.match(r.err, /^ERROR:/);
        assert.equal(r.out, "");
      } else {
        assert.equal(r.code, 0, r.err);
        assert.deepEqual(JSON.parse(r.out), {
          sourceSha: source,
          packages: [],
          automated: false,
        });
      }
    } finally {
      f.close();
    }
  });

for (const mode of ["dry-run", "stage-only", "deploy-only"])
  test(`local publishing bridge ${mode} performs only its authorized operations`, async () => {
    const f = fixture();
    try {
      const script = join(f.root, "sdks/community/kotlin/publish.sh");
      f.write(
        "sdks/community/kotlin/publish.sh",
        readFileSync("sdks/community/kotlin/publish.sh"),
      );
      const log = join(f.root, "commands.log");
      const executable = (file: string, body: string) => {
        f.write(file, body);
        spawnSync("chmod", ["+x", join(f.root, file)]);
      };
      executable("bin/git", `#!/bin/sh\nprintf '${SHA}\\n'\n`);
      const realPython = spawnSync(
        PYTHON,
        ["-c", "import sys; print(sys.executable)"],
        { encoding: "utf8" },
      ).stdout.trim();
      executable(
        "bin/python3",
        `#!/bin/sh\nprintf 'helper %s\\n' "$*" >> '${log}'\nif [ "$1" = "-c" ]; then exec "${realPython}" "$@"; fi\ncase "$2" in retry) printf '{"missingPublications":[],"deployRequired":false}\\n';; *) printf '{}\\n';; esac\n`,
      );
      executable(
        "sdks/community/kotlin/library/gradlew",
        `#!/bin/sh\nprintf 'gradle %s\\n' "$*" >> '${log}'\ncase "$*" in *jreleaserDeploy*) echo 'unexpected deployment task' >&2;exit 91;; esac\n`,
      );
      const args =
        mode === "deploy-only"
          ? [
              "--deploy-only",
              "--repository",
              join(f.root, "repository"),
              "--inventory",
              join(f.root, "inventory.json"),
            ]
          : [`--${mode}`];
      const r = spawnSync("bash", [script, ...args], {
        encoding: "utf8",
        env: {
          PATH: `${f.root}/bin:${process.env.PATH}`,
          HOME: process.env.HOME,
        },
      });
      assert.equal(r.status, 0, r.stderr);
      const commands = readFileSync(log, "utf8");
      assert.doesNotMatch(commands, /jreleaserDeploy|--dry-run/);
      if (mode === "deploy-only") {
        assert.match(commands, /helper .* retry /);
        assert.match(commands, /helper .* verify /);
        assert.doesNotMatch(commands, /gradle|helper .* tests /);
      } else {
        assert.match(commands, /gradle clean/);
        assert.match(commands, /gradle exportReleaseInventory/);
        assert.match(commands, /gradle allTests/);
        assert.match(commands, /helper .* tests /);
        assert.match(commands, /gradle publish/);
        assert.match(commands, /helper .* validate /);
        assert.doesNotMatch(commands, /helper .* retry /);
      }
    } finally {
      f.close();
    }
  });

test("local publishing bridge rejects incompatible stage/deploy flags", async () => {
  const r = spawnSync(
    "bash",
    ["sdks/community/kotlin/publish.sh", "--stage-only", "--deploy-only"],
    { encoding: "utf8" },
  );
  assert.notEqual(r.status, 0);
  assert.match(r.stderr, /incompatible|cannot combine|exclusive/i);
});

test("exact full inventory stays a no-op when metadata404 lags file visibility", async () => {
  const f = fixture(),
    s = await registry(f, (path, _req, res) => {
      if (path.endsWith("maven-metadata.xml")) {
        res.statusCode = 404;
        res.end();
        return true;
      }
      return false;
    });
  try {
    const manual = await runHelper([
      ...detectionArgs(f),
      "--registry-url",
      s.url,
    ]);
    assert.equal(manual.code, 0, manual.err);
    assert.equal(JSON.parse(manual.out).count, 0);
    f.write(
      "intent.json",
      JSON.stringify({ sourceSha: SHA, packages: f.packages, automated: true }),
    );
    const automated = await runHelper([
      ...detectionArgs(f),
      "--registry-url",
      s.url,
    ]);
    assert.equal(automated.code, 0, automated.err);
    assert.equal(JSON.parse(automated.out).metadataOnly, true);
    assert.deepEqual(JSON.parse(automated.out).missingPublications, []);
  } finally {
    await s.close();
    f.close();
  }
});
for (const mode of ["owner", "url", "group", "version"])
  test(`module metadata rejects incorrect root ${mode}`, async () => {
    const f = fixture();
    try {
      const pub = f.publications[1],
        file = pub.files.find((entry: any) => entry.role === "module")!;
      const data = JSON.parse(
        readFileSync(join(f.root, "repository", file.path), "utf8"),
      );
      data.component[mode === "owner" ? "module" : mode] =
        mode === "url"
          ? "../../kotlin-tools/0.4.2/kotlin-tools-0.4.2.module"
          : "wrong";
      f.write(`repository/${file.path}`, JSON.stringify(data));
      const r = await runHelper(validationArgs(f));
      assert.notEqual(r.code, 0);
      assert.match(r.err, /^ERROR:/);
      assert.equal(r.out, "");
    } finally {
      f.close();
    }
  });

test("manifest rejects a later computed root group override", async () => {
  const f = fixture();
  try {
    f.write(
      SOURCE,
      readFileSync(join(f.root, SOURCE), "utf8") +
        'group = providers.gradleProperty("group")\n',
    );
    const r = await runHelper(["manifest", "--repo-root", f.root]);
    assert.notEqual(r.code, 0);
    assert.match(r.err, /^ERROR:/);
    assert.equal(r.out, "");
  } finally {
    f.close();
  }
});
for (const shape of ["boolean-schema", "package-string"])
  test(`inventory rejects malformed ${shape} with useful diagnostics`, async () => {
    const f = fixture();
    try {
      const data: any = structuredClone(f.inventory);
      if (shape === "boolean-schema") data.schemaVersion = true;
      else data.packages[0] = "not a package";
      f.write("inventory.json", JSON.stringify(data));
      const r = await runHelper(validationArgs(f));
      assert.notEqual(r.code, 0);
      assert.match(r.err, /^ERROR:/);
      assert.equal(r.out, "");
    } finally {
      f.close();
    }
  });
