#!/usr/bin/env python3
"""Kotlin release inventory, registry completeness and immutable staging operations.

All commands emit JSON only on stdout. No command deploys artifacts or writes
release records. Registry errors fail closed; only HTTP 404 means absence.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import posixpath
import re
import shutil
import subprocess
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from pathlib import Path, PurePosixPath
from urllib.error import HTTPError
from urllib.request import urlopen

SOURCE = "sdks/community/kotlin/library/build.gradle.kts"
LIBRARY = "sdks/community/kotlin/library"
GROUP = "com.ag-ui.community"
NAMES = ("kotlin-core", "kotlin-client", "kotlin-tools")
PUBLICATIONS = {"kotlinMultiplatform", "jvm", "androidRelease", "iosArm64", "iosX64", "iosSimulatorArm64"}
ROLES = {"pom", "module", "payload", "sources", "javadoc"}
_spec = importlib.util.spec_from_file_location("gradle_version", Path(__file__).with_name("gradle-version.py"))
_parser = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(_parser)


def require(condition: bool, message: str) -> None:
    if not condition:
        raise ValueError(message)


def read_json(file: str | Path):
    return json.loads(Path(file).read_bytes().decode("utf-8"))


def sha(value) -> str:
    require(isinstance(value, str) and re.fullmatch(r"[0-9a-f]{40}", value) is not None, "Invalid source SHA")
    return value


def stable(value) -> tuple[int, int, int]:
    require(isinstance(value, str) and re.fullmatch(r"(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)", value) is not None,
            f"Invalid stable version: {value}")
    return tuple(map(int, value.split(".")))


def relative(value) -> str:
    require(isinstance(value, str) and value and "\\" not in value, f"Invalid repository path: {value}")
    path = PurePosixPath(value)
    require(not path.is_absolute() and ".." not in path.parts and str(path) == value and "?" not in value and "#" not in value,
            f"Escaping or noncanonical repository path: {value}")
    return value


def local_path(repository: Path, value: str) -> Path:
    file = repository / relative(value)
    require(file.resolve().is_relative_to(repository.resolve()), f"Escaping repository path: {value}")
    return file


def code_text(content: str, top_level: bool = False) -> str:
    """Remove comments (and optionally brace blocks), retaining literal text."""
    result = list(content)
    i, depth = 0, 0
    while i < len(content):
        if content.startswith("//", i):
            end = content.find("\n", i)
            end = len(content) if end < 0 else end
            for index in range(i, end): result[index] = " "
            i = end
        elif content.startswith("/*", i):
            start, comments = i, 1
            i += 2
            while i < len(content) and comments:
                if content.startswith("/*", i): comments += 1; i += 2
                elif content.startswith("*/", i): comments -= 1; i += 2
                else: i += 1
            require(comments == 0, "Unterminated Gradle block comment")
            for index in range(start, i):
                if result[index] not in "\r\n": result[index] = " "
        elif content[i] in ('"', "'"):
            start, delimiter = i, ('"""' if content.startswith('"""', i) else content[i])
            i += len(delimiter)
            while i < len(content) and not content.startswith(delimiter, i):
                i += 2 if delimiter != '"""' and content[i] == "\\" else 1
            require(i < len(content), "Unterminated Gradle string")
            i += len(delimiter)
            if top_level and depth:
                for index in range(start, i):
                    if result[index] not in "\r\n": result[index] = " "
        else:
            char = content[i]
            if char == "{": depth += 1
            if top_level and (depth or char == "}") and char not in "\r\n": result[i] = " "
            if char == "}": depth -= 1
            require(depth >= 0, "Unbalanced Gradle braces")
            i += 1
    require(depth == 0, "Unbalanced Gradle braces")
    return "".join(result)


def manifest(repo: Path) -> list[dict]:
    config = read_json(repo / "scripts/release/release.config.json")
    scope = config["scopes"]["sdk-kotlin"]
    require(scope.get("sharedVersion") is True and scope.get("versionSource") == SOURCE, "Kotlin shared version source mismatch")
    configured = scope["packages"]
    require(len(configured) == 3 and [p["name"] for p in configured] == list(NAMES), "Kotlin logical package names mismatch")
    content = (repo / SOURCE).read_bytes().decode("utf-8")
    version = _parser.parse_gradle_version(content)[0]
    stable(version)
    root_code = code_text(content, True)
    groups = re.findall(r'^\s*group\s*=\s*(.*)$', root_code, re.M)
    require(len(groups) == 1 and re.fullmatch(r'"' + re.escape(GROUP) + r'"\s*;?\s*', groups[0]) is not None, "Missing, duplicate, computed or incorrect root groupId")
    inherited = code_text(content)
    for field in ("group", "version"):
        require(re.search(rf"\b{field}\s*=\s*rootProject\.{field}\b", inherited) is not None,
                f"Missing inherited rootProject.{field} assignment")
    settings = code_text((repo / LIBRARY / "settings.gradle.kts").read_bytes().decode("utf-8"), True)
    includes = re.findall(r'\binclude\s*\(\s*"(:[^"]+)"\s*\)', settings)
    mappings = re.findall(r'\bproject\s*\(\s*"(:[^"]+)"\s*\)\s*\.projectDir\s*=\s*file\s*\(\s*"([^"]+)"\s*\)', settings)
    require(sorted(includes) == sorted(f":{name}" for name in NAMES), "Missing or duplicate settings includes")
    require(len(mappings) == 3 and len(dict(mappings)) == 3, "Missing or duplicate project directory mappings")
    records = []
    for pkg in configured:
        name, module = pkg["name"], pkg["name"].removeprefix("kotlin-")
        require(dict(mappings).get(f":{name}") == module and pkg["path"] == f"{LIBRARY}/{module}", f"Project directory mismatch for {name}")
        require(pkg.get("ecosystem") == "maven" and pkg.get("buildSystem") == "gradle" and pkg.get("groupId") == GROUP,
                f"Configured coordinates mismatch for {name}")
        module_code = code_text((repo / pkg["path"] / "build.gradle.kts").read_bytes().decode("utf-8"), True)
        for field in ("group", "version"):
            assignments = re.findall(rf'^\s*{field}\s*=\s*(.*)', module_code, re.M)
            require(all(re.fullmatch(rf"rootProject\.{field}\s*;?\s*", value) for value in assignments), f"Module {name} must inherit {field}")
        records.append({"name": name, "version": version, "path": pkg["path"], "file": SOURCE, "groupId": GROUP, "buildSystem": "gradle"})
    return records


def inventory(file: str) -> dict:
    data = read_json(file)
    require(isinstance(data, dict) and type(data.get("schemaVersion")) is int and data.get("schemaVersion") == 1, "Invalid inventory schemaVersion")
    sha(data.get("sourceSha"))
    packages, publications = data.get("packages"), data.get("publications")
    require(isinstance(packages, list) and len(packages) == 3 and all(isinstance(pkg, dict) for pkg in packages), "Inventory needs three logical packages")
    require([p.get("name") for p in packages] == list(NAMES), "Inventory logical package names mismatch")
    for pkg in packages:
        stable(pkg.get("version"))
        require(pkg.get("path") == f"{LIBRARY}/{pkg['name'].removeprefix('kotlin-')}" and pkg.get("file") == SOURCE
                and pkg.get("groupId") == GROUP and pkg.get("buildSystem") == "gradle", "Inventory logical coordinates mismatch")
    require(len({p["version"] for p in packages}) == 1, "Mixed inventory logical versions")
    require(isinstance(publications, list) and len(publications) == 18, "Inventory needs exactly18 publications")
    seen, seen_files = set(), set()
    by_name = {p["name"]: p for p in packages}
    for pub in publications:
        require(isinstance(pub, dict) and pub.get("packageName") in by_name, "Invalid publication packageName")
        pkg = by_name[pub["packageName"]]
        require(pub.get("projectPath") == f":{pkg['name']}" and pub.get("groupId") == pkg["groupId"]
                and pub.get("version") == pkg["version"], "Publication coordinate/version mismatch")
        artifact = pub.get("artifactId")
        require(isinstance(artifact, str) and re.fullmatch(r"[A-Za-z0-9_.-]+", artifact) is not None, "Invalid artifactId")
        coordinate = (pub["groupId"], artifact, pub["version"])
        require(coordinate not in seen, "Duplicate publication coordinate")
        seen.add(coordinate)
        files = pub.get("files")
        require(isinstance(files, list) and files, "Missing publication files")
        base = directory(pub) + "/"
        for entry in files:
            require(isinstance(entry, dict) and entry.get("role") in ROLES, "Invalid publication file role")
            path = relative(entry.get("path"))
            require(path.startswith(base) and "/" not in path[len(base):] and path[len(base):].startswith(f"{artifact}-{pub['version']}"), "File outside publication coordinate directory")
            require(path not in seen_files, "Duplicate inventory file")
            seen_files.add(path)
            require(not path.endswith((".asc", ".sha1", ".sha256", ".sha512", ".md5")), "Inventory must contain original unsigned files only")
        for role in ("pom", "module"):
            entries = [f for f in files if f["role"] == role]
            require(len(entries) == 1 and entries[0]["path"] == f"{base}{artifact}-{pub['version']}.{role}", f"Missing or incorrect {role} file")
        require(any(f["role"] == "payload" for f in files), "Missing publication payload")
    for name in NAMES:
        require({p["publicationName"] for p in publications if p["packageName"] == name} == PUBLICATIONS,
                f"Missing or duplicate publication targets for {name}")
    return data


def directory(pub: dict) -> str:
    return f"{pub['groupId'].replace('.', '/')}/{pub['artifactId']}/{pub['version']}"


def coordinate(pub: dict) -> dict:
    return {key: pub[key] for key in ("groupId", "artifactId", "version", "packageName")}


def pom(content: bytes, pub: dict) -> None:
    root = ET.fromstring(content)
    require(root.tag.rsplit("}", 1)[-1] == "project", "Invalid POM root")
    namespace = root.tag[:-len("project")]
    for field in ("groupId", "artifactId", "version"):
        require(root.findtext(namespace + field) == pub[field], f"POM {field} coordinate mismatch for {pub['artifactId']}")


def owner(data: dict, pub: dict) -> dict:
    return next(p for p in data["publications"]
                if p["packageName"] == pub["packageName"] and p["publicationName"] == "kotlinMultiplatform")


def module_metadata(content: bytes, pub: dict, root_publication: dict) -> None:
    document = json.loads(content)
    require(document.get("formatVersion") == "1.1", "Unsupported module metadata format")
    component = document["component"]
    expected = {"group": root_publication["groupId"], "module": root_publication["artifactId"], "version": root_publication["version"]}
    require(all(component.get(key) == value for key, value in expected.items()), "Module metadata root owner coordinate mismatch")
    if pub["publicationName"] == "kotlinMultiplatform":
        require("url" not in component, "Root module metadata must not redirect to another owner")
    else:
        url = component.get("url")
        require(isinstance(url, str) and url and not url.startswith("/") and "\\" not in url
                and ":" not in url and "?" not in url and "#" not in url, "Invalid module metadata root owner URL")
        expected_path = next(f["path"] for f in root_publication["files"] if f["role"] == "module")
        require(posixpath.normpath(posixpath.join(directory(pub), url)) == expected_path, "Module metadata root owner URL mismatch")


def validate(data: dict, repository: Path, source_sha: str | None = None) -> dict:
    require(repository.is_dir(), "Staging repository missing")
    if source_sha is not None:
        require(sha(Path(source_sha).read_text().strip()) == data["sourceSha"], "Source SHA mismatch")
    expected_poms = set()
    for pub in data["publications"]:
        for entry in pub["files"]:
            file = local_path(repository, entry["path"])
            require(file.is_file() and file.stat().st_size > 0, f"Missing or empty staged {entry['role']}: {entry['path']}")
            if entry["role"] == "pom":
                expected_poms.add(file.resolve()); pom(file.read_bytes(), pub)
            elif entry["role"] == "module":
                module_metadata(file.read_bytes(), pub, owner(data, pub))
            elif file.suffix in (".jar", ".aar", ".klib"):
                with zipfile.ZipFile(file) as archive:
                    require(archive.namelist() and archive.testzip() is None, f"Invalid platform archive: {entry['path']}")
                    if entry["role"] == "payload":
                        target = pub["publicationName"]
                        expected_extension = ".aar" if target == "androidRelease" else ".klib" if target.startswith("ios") else ".jar"
                        # Additional metadata JARs are payloads for native publications.
                        primary = file.name == f"{pub['artifactId']}-{pub['version']}{expected_extension}"
                        if primary:
                            require((target != "jvm" or any(name.endswith(".class") for name in archive.namelist()))
                                    and (target != "androidRelease" or {"AndroidManifest.xml", "classes.jar"}.issubset(archive.namelist()))
                                    and (not target.startswith("ios") or any(name == "manifest" or name.endswith("/manifest") for name in archive.namelist())), f"Wrong platform payload: {entry['path']}")
        target = pub["publicationName"]
        ext = ".aar" if target == "androidRelease" else ".klib" if target.startswith("ios") else ".jar"
        require(any(f["role"] == "payload" and f["path"] == f"{directory(pub)}/{pub['artifactId']}-{pub['version']}{ext}" for f in pub["files"]), "Missing primary platform payload")
    require({p.resolve() for p in repository.rglob("*.pom")} == expected_poms, "Unexpected staged POMs")
    return {"validated": True, "sourceSha": data["sourceSha"], "publications": len(data["publications"])}


def fetch(base: str, path: str) -> bytes | None:
    require(base.startswith(("https://", "http://")), "Invalid registry URL")
    try:
        with urlopen(f"{base.rstrip('/')}/{relative(path)}", timeout=30) as response:
            require(response.status == 200, f"Unexpected HTTP {response.status}")
            return response.read()
    except HTTPError as error:
        if error.code == 404: return None
        raise


def published_versions(base: str, pub: dict) -> list[tuple[int, int, int]]:
    path = f"{pub['groupId'].replace('.', '/')}/{pub['artifactId']}/maven-metadata.xml"
    content = fetch(base, path)
    if content is None: return []
    root = ET.fromstring(content)
    require(root.tag == "metadata" and root.findtext("groupId") == pub["groupId"] and root.findtext("artifactId") == pub["artifactId"], "Invalid registry metadata coordinates")
    versions = root.findall("./versioning/versions/version")
    require(versions, "Empty registry metadata versions")
    stable_versions = []
    for node in versions:
        value = (node.text or "").strip()
        if re.fullmatch(r"\d+\.\d+\.\d+-[0-9A-Za-z.-]+", value): continue
        stable_versions.append(stable(value))
    require(stable_versions, "Registry metadata has no stable versions")
    return stable_versions


def remote_complete(base: str, pub: dict, root_publication: dict, byte_identity: Path | None = None, immutable_retry: bool = False) -> bool:
    complete, present = True, 0
    for entry in pub["files"]:
        content = fetch(base, entry["path"])
        if content is None: complete = False; continue
        present += 1
        require(content, f"Empty remote file: {entry['path']}")
        if entry["role"] == "pom": pom(content, pub)
        if entry["role"] == "module":
            module_metadata(content, pub, root_publication)
        if byte_identity is not None:
            staged = local_path(byte_identity, entry["path"]).read_bytes()
            require(hashlib.sha256(content).digest() == hashlib.sha256(staged).digest(),
                    f"Immutable byte conflict: {entry['path']}; recover the original immutable staged artifact for this source SHA, do not rebuild or overwrite")
    require(not immutable_retry or complete or present == 0,
            f"Partially visible immutable coordinate: {pub['artifactId']}; wait for visibility or recover original staging")
    return complete


def detect(data: dict, intent_file: str, records_file: str, base: str) -> dict:
    intent, records = read_json(intent_file), read_json(records_file)
    require(isinstance(intent, dict) and type(intent.get("automated")) is bool and isinstance(intent.get("packages"), list), "Malformed release intent")
    require(sha(intent.get("sourceSha")) == data["sourceSha"], "Intent source SHA mismatch")
    require(isinstance(records, dict) and all(isinstance(records.get(field), dict) and all(type(value) is bool for value in records[field].values()) for field in ("tags", "notes")), "Malformed successful-query release records")
    require(not intent["packages"] if not intent["automated"] else intent["packages"] == data["packages"], "Automated intent does not match inventory versions/packages")
    versions = [published_versions(base, pub) for pub in data["publications"]]
    current = stable(data["packages"][0]["version"])
    if any(version > current for values in versions for version in values):
        return {"packages": [], "count": 0, "missingPublications": [], "metadataOnly": False, "sourceSha": data["sourceSha"]}
    missing = []
    for pub, values in zip(data["publications"], versions):
        if not remote_complete(base, pub, owner(data, pub)): missing.append(coordinate(pub))
    incomplete = {p["packageName"] for p in missing}
    pending = set()
    if intent["automated"]:
        pending = {p["name"] for p in data["packages"] if not records["tags"].get(f"{p['name']}@{p['version']}") or not records["notes"].get(f"{p['name']}@{p['version']}")}
    packages = [p for p in data["packages"] if p["name"] in incomplete | pending]
    return {"packages": packages, "count": len(packages), "missingPublications": missing, "metadataOnly": not missing and bool(pending), "sourceSha": data["sourceSha"]}


def retry(data: dict, repository: Path, output: Path, base: str) -> dict:
    validate(data, repository)
    require(not output.exists(), "Retry output repository already exists; select a fresh directory")
    require(not output.resolve().is_relative_to(repository.resolve()) and not repository.resolve().is_relative_to(output.resolve()), "Retry repositories must not overlap")
    missing = []
    # Inspect all remote bytes before creating any output; a conflict cannot leave
    # behind a deployable partial repository.
    for pub in data["publications"]:
        if not remote_complete(base, pub, owner(data, pub), repository, immutable_retry=True):
            missing.append(pub)
    if missing:
        output.mkdir(parents=True)
        for pub in missing:
            # Copy only exported unsigned files: never stale signing/checksum
            # sidecars or repository-level metadata into a retry deployment.
            for entry in pub["files"]:
                source = local_path(repository, entry["path"])
                target = local_path(output, entry["path"])
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(source, target)
    return {"missingPublications": [coordinate(pub) for pub in missing], "deployRequired": bool(missing)}


def verify(data: dict, base: str, attempts: int, interval: float) -> dict:
    require(attempts > 0 and interval >= 0, "Invalid visibility polling bounds")
    for attempt in range(attempts):
        complete = [remote_complete(base, pub, owner(data, pub)) for pub in data["publications"]]
        if all(complete): return {"verified": True, "packages": data["packages"]}
        if attempt + 1 < attempts: time.sleep(interval)
    raise ValueError("Full remote inventory not visible within bounded verification attempts")


def tests(library: Path) -> dict:
    files = sorted(library.glob("*/build/test-results/**/TEST-*.xml"))
    require(files, "Missing fresh test results")
    executed, jvm = 0, set()
    for file in files:
        root = ET.parse(file).getroot()
        suites = [root] if root.tag == "testsuite" else list(root.iter("testsuite"))
        require(suites, f"Invalid test result XML: {file}")
        for suite in suites:
            total, skipped = int(suite.get("tests", "0")), int(suite.get("skipped", "0"))
            require(int(suite.get("failures", "0")) == 0 and int(suite.get("errors", "0")) == 0, f"Test failures/errors: {file}")
            require(total >= skipped >= 0, f"Invalid test counts: {file}")
            executed += total - skipped
            if "jvmTest" in file.parts and total > skipped: jvm.add(file.relative_to(library).parts[0])
    require(executed > 0, "Zero executed tests")
    require(jvm == {"core", "client", "tools"}, "Missing executed JVM results for a logical module")
    return {"tested": True, "executed": executed, "files": len(files)}


def git(repo: Path, *args: str) -> str:
    return subprocess.run(["git", *args], cwd=repo, check=True, capture_output=True).stdout.decode("utf-8").strip()


def intent(repo: Path, head: str, prs_file: str) -> dict:
    packages = manifest(repo)
    head_sha = sha(git(repo, "rev-parse", "--verify", f"{head}^{{commit}}"))
    prs = read_json(prs_file)
    require(isinstance(prs, list), "Malformed merged PR API data")
    order = git(repo, "rev-list", "--first-parent", head_sha).splitlines()
    candidates = []
    for pr in prs:
        require(isinstance(pr, dict) and isinstance(pr.get("head"), dict) and isinstance(pr["head"].get("ref"), str) and "merged_at" in pr, "Malformed merged PR API object")
        if pr["merged_at"] is None: continue
        merge = sha(pr.get("merge_commit_sha"))
        # Missing objects/history are errors, never manual-release fallback.
        git(repo, "cat-file", "-e", f"{merge}^{{commit}}")
        if pr["head"]["ref"] != "release/next" or merge not in order: continue
        parent = git(repo, "rev-parse", f"{merge}^1")
        previous = json.loads(git(repo, "show", f"{parent}:scripts/release/release.config.json"))
        if "sdk-kotlin" not in previous["scopes"]: continue
        old = _parser.parse_gradle_version(git(repo, "show", f"{parent}:{SOURCE}"))[0]
        new = _parser.parse_gradle_version(git(repo, "show", f"{merge}:{SOURCE}"))[0]
        if old != new and new == packages[0]["version"]:
            require(stable(new) > stable(old), "Automated Kotlin version did not increase")
            candidates.append(merge)
    if candidates:
        source = min(candidates, key=order.index)
        return {"sourceSha": source, "packages": packages, "automated": True}
    return {"sourceSha": head_sha, "packages": [], "automated": False}


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    p = commands.add_parser("manifest"); p.add_argument("--repo-root", default=".")
    p = commands.add_parser("intent"); p.add_argument("--repo-root", default="."); p.add_argument("--head", default="HEAD"); p.add_argument("--merged-prs", required=True)
    p = commands.add_parser("tests"); p.add_argument("--library", required=True)
    for command in ("detect", "validate", "retry", "verify"):
        p = commands.add_parser(command); p.add_argument("--inventory", required=True)
        if command != "validate": p.add_argument("--registry-url", default="https://repo1.maven.org/maven2")
        if command in ("validate", "retry"): p.add_argument("--repository", required=True)
        if command == "validate": p.add_argument("--source-sha", required=True)
        if command == "retry": p.add_argument("--output", required=True)
        if command == "detect": p.add_argument("--intent", required=True); p.add_argument("--records", required=True)
        if command == "verify": p.add_argument("--attempts", type=int, default=60); p.add_argument("--interval", type=float, default=30)
    args = parser.parse_args()
    try:
        if args.command == "manifest": result = manifest(Path(args.repo_root))
        elif args.command == "intent": result = intent(Path(args.repo_root), args.head, args.merged_prs)
        elif args.command == "tests": result = tests(Path(args.library))
        else:
            data = inventory(args.inventory)
            if args.command == "validate": result = validate(data, Path(args.repository), args.source_sha)
            elif args.command == "detect": result = detect(data, args.intent, args.records, args.registry_url)
            elif args.command == "retry": result = retry(data, Path(args.repository), Path(args.output), args.registry_url)
            else: result = verify(data, args.registry_url, args.attempts, args.interval)
        print(json.dumps(result, separators=(",", ":")))
    except (ValueError, KeyError, TypeError, OSError, ET.ParseError, zipfile.BadZipFile, subprocess.CalledProcessError) as error:
        print(f"ERROR: {error}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
