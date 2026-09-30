import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  chmodSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("Java detector routes only POM Maven packages to XML and registry probes", () => {
  const root = mkdtempSync(join(tmpdir(), "java-detector-"));
  try {
    mkdirSync(join(root, "scripts/release"), { recursive: true });
    mkdirSync(join(root, "bin"));
    const real = join(
      process.cwd(),
      "scripts/release/detect-java-version-changes.sh",
    );
    writeFileSync(
      join(root, "scripts/release/detect-java-version-changes.sh"),
      readFileSync(real),
    );
    const config = JSON.parse(
      readFileSync("scripts/release/release.config.json", "utf8"),
    );
    writeFileSync(
      join(root, "scripts/release/release.config.json"),
      JSON.stringify(config),
    );
    for (const scope of Object.values(config.scopes) as any[])
      if (
        scope.packages.some(
          (p: any) => p.ecosystem === "maven" && p.buildSystem !== "gradle",
        )
      ) {
        mkdirSync(join(root, scope.versionSource, ".."), { recursive: true });
        writeFileSync(
          join(root, scope.versionSource),
          "<project><version>1.2.3</version></project>",
        );
      }
    const log = join(root, "calls.log");
    const stub = (name: string, text: string) => {
      const file = join(root, "bin", name);
      writeFileSync(file, text);
      chmodSync(file, 0o755);
    };
    stub("node", "#!/bin/sh\nexit 0\n");
    stub(
      "python3",
      `#!/bin/sh\nprintf 'python %s\\n' "$*" >> '${log}'\ncase "$*" in *gradle*) exit 95;; esac\nprintf '1.2.3\\n'\n`,
    );
    stub(
      "curl",
      `#!/bin/sh\nprintf 'curl %s\\n' "$*" >> '${log}'\nprintf '404'\n`,
    );
    const r = spawnSync(
      "bash",
      [join(root, "scripts/release/detect-java-version-changes.sh")],
      {
        encoding: "utf8",
        env: { ...process.env, PATH: `${root}/bin:${process.env.PATH}` },
      },
    );
    assert.equal(r.status, 0, r.stderr);
    const packages = JSON.parse(r.stdout);
    const expected = Object.values(config.scopes)
      .flatMap((scope: any) => scope.packages)
      .filter((p: any) => p.ecosystem === "maven" && p.buildSystem !== "gradle")
      .map((p: any) => p.name);
    assert.deepEqual(
      packages.map((p: any) => p.name),
      expected,
    );
    assert.doesNotMatch(readFileSync(log, "utf8"), /kotlin|gradle/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
