// Root build script for AG-UI-4K multiplatform library
// All modules are configured individually - see each module's build.gradle.kts

import groovy.json.JsonOutput
import groovy.json.JsonSlurper
import org.gradle.api.publish.tasks.GenerateModuleMetadata
import org.gradle.api.tasks.bundling.AbstractArchiveTask
import kotlinx.kover.gradle.plugin.dsl.KoverProjectExtension
import org.gradle.api.publish.PublishingExtension
import org.gradle.api.publish.maven.MavenPublication
import org.gradle.jvm.tasks.Jar
import org.jetbrains.kotlin.gradle.plugin.mpp.KotlinNativeTarget
import org.jetbrains.kotlin.gradle.targets.jvm.KotlinJvmTarget
import org.jreleaser.gradle.plugin.tasks.JReleaserDeployTask

plugins {
    kotlin("multiplatform") version "2.1.20" apply false
    kotlin("plugin.serialization") version "2.1.20" apply false
    kotlin("plugin.compose") version "2.1.20" apply false
    id("org.jetbrains.compose") version "1.7.3" apply false
    id("com.android.library") version "8.12.0" apply false
    id("org.jetbrains.dokka") version "2.0.0"
    id("org.jetbrains.kotlinx.kover") version "0.8.3"
    id("org.jreleaser") version "1.20.0"
}

// Single source of truth for version and group (for library modules)
// Used by:
//   - All subprojects (core, client, tools) inherit these values
//   - JReleaser configuration
//   - publish.sh script (reads dynamically)
//   - GitHub Actions workflow (reads dynamically)
// Only update these values here - they propagate automatically
version = "0.4.1"
group = "com.ag-ui.community"

allprojects {
    tasks.withType<AbstractArchiveTask>().configureEach {
        isPreserveFileTimestamps = false
        isReproducibleFileOrder = true
    }
    repositories {
        google()
        mavenCentral()
    }
}

// Configure all subprojects with common settings
subprojects {

    // Apply the publishing plugin to all subprojects
    apply(plugin = "maven-publish")

    // Configure all subprojects to publish to the root staging directory
    // All artifacts (JVM, Android, iOS) publish to the same staging location
    extensions.configure<PublishingExtension> {
        repositories {
            maven {
                name = "jreleaserStaging"
                // Use rootProject.buildDir to ensure all modules publish to one
                // single /build/staging-deploy directory at the project root
                url = uri(rootProject.layout.buildDirectory.dir("staging-deploy"))
            }
        }
    }

    group = rootProject.group
    version = rootProject.version

    apply(plugin = "org.jetbrains.kotlinx.kover")
    extensions.configure<KoverProjectExtension>("kover") {
        currentProject {
            instrumentation {
                disabledForTestTasks.addAll(
                    "jvmTest",
                    "testDebugUnitTest",
                    "testReleaseUnitTest"
                )
            }
        }
    }

    tasks.withType<Test> {
        useJUnitPlatform()
    }

    afterEvaluate {
        group = rootProject.group
        version = rootProject.version
    }
    
    // Apply Dokka to all subprojects
    apply(plugin = "org.jetbrains.dokka")
        plugins.withId("org.jetbrains.dokka") {

        val dokkaTask = tasks.findByName("dokkaHtml") ?: tasks.findByName("dokkaGenerate")

        if (dokkaTask == null) {
            logger.warn("Dokka task not found in project ${project.name}; skipping javadocJar attachment.")
            return@withId
        }

        val javadocJar = tasks.register("javadocJar", Jar::class.java) {
            dependsOn(dokkaTask)
            archiveClassifier.set("javadoc")
            from(dokkaTask.outputs.files)
        }

        extensions.configure(PublishingExtension::class.java) {
            publications.withType(MavenPublication::class.java) {
                // NEW, SIMPLIFIED LOGIC:
                // ONLY attach javadoc to the 'jvm' publication.
                // All other publications (android, ios) are handled
                // by the artifactOverride rules.
                if (name.equals("jvm", ignoreCase = true)) {
                    artifact(javadocJar)
                }
            }
        }
    }
}

// Simple Dokka V2 configuration - let it use defaults for navigation

tasks.register("koverHtmlReportAll") {
    group = "verification"
    description = "Generates HTML coverage reports for all library modules."
    dependsOn(subprojects.map { "${it.path}:koverHtmlReport" })
}

// Create a task to generate unified documentation
tasks.register("dokkaHtmlMultiModule") {
    dependsOn(subprojects.map { "${it.name}:dokkaGenerate" })
    group = "documentation"
    description = "Generate unified HTML documentation for all modules"
    
    doLast {
        val outputDir = layout.buildDirectory.dir("dokka/htmlMultiModule").get().asFile
        outputDir.mkdirs()
        
        // Create master index.html
        val indexContent = """
<!DOCTYPE html>
<html>
<head>
    <title>AG-UI-4K Documentation</title>
    <style>
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif; margin: 2rem; }
        .module { margin: 1rem 0; padding: 1rem; border: 1px solid #ddd; border-radius: 8px; }
        .module h2 { margin-top: 0; color: #2563eb; }
        .module a { text-decoration: none; color: #2563eb; font-weight: 500; }
        .module a:hover { text-decoration: underline; }
        .description { color: #6b7280; margin: 0.5rem 0; }
    </style>
</head>
<body>
    <h1>AG-UI-4K Library Documentation</h1>
    <p>Welcome to the AG-UI-4K Kotlin Multiplatform library for building AI agent user interfaces.</p>
    
    <div class="module">
        <h2><a href="core/index.html">core</a></h2>
        <p class="description">Core types, events, and protocol definitions for the AG-UI protocol</p>
    </div>
    
    <div class="module">
        <h2><a href="client/index.html">client</a></h2>
        <p class="description">Client implementations, HTTP transport, SSE parsing, state management, and high-level agent SDKs</p>
    </div>
    
    <div class="module">
        <h2><a href="tools/index.html">tools</a></h2>
        <p class="description">Tool system, error handling, circuit breakers, and execution management</p>
    </div>
    
    <p style="margin-top: 2rem; color: #6b7280; font-size: 0.9rem;">
        Generated by Dokka from KDoc comments
    </p>
</body>
</html>
        """.trimIndent()
        
        val indexFile = outputDir.resolve("index.html")
        indexFile.writeText(indexContent)
        
        // Copy individual module documentation
        subprojects.forEach { project ->
            val moduleDocsDir = project.layout.buildDirectory.dir("dokka/html").get().asFile
            if (moduleDocsDir.exists()) {
                val targetDir = outputDir.resolve(project.name)
                moduleDocsDir.copyRecursively(targetDir, overwrite = true)
            }
        }
        
        println("Unified documentation generated at: ${outputDir.absolutePath}/index.html")
    }
}

// JReleaser configuration for publishing to Maven Central
// Uses artifactOverride to handle iOS .klib files (jar: false skips .jar validation)
afterEvaluate {
    jreleaser {
        gitRootSearch = true
        dependsOnAssemble.set(false)

        // Project information
        project {
            name.set("ag-ui-kotlin-sdk")
            version.set(rootProject.version.toString())
            description.set("Kotlin Multiplatform SDK for the Agent User Interaction Protocol")
            links {
                homepage.set("https://github.com/ag-ui-protocol/ag-ui")
            }
            authors.set(listOf("Mark Fogle"))
            license.set("MIT")
            inceptionYear.set("2024")

            // Java configuration - suppress deprecation warning for KMP projects
            @Suppress("DEPRECATION")
            java {
                groupId.set("com.ag-ui.community")
                multiProject.set(true)
            }
        }

        // Enable GPG signing
        signing {
            active.set(org.jreleaser.model.Active.ALWAYS)
            armored.set(true)
        }

        // Configure Maven Central deployment
        deploy {
            maven {
                // Disable PomChecker for Kotlin Multiplatform artifacts
                pomchecker {
                    version.set("1.14.0")
                    failOnWarning.set(false)
                    failOnError.set(false)
                }

                mavenCentral {
                    create("sonatype") {
                        active.set(org.jreleaser.model.Active.ALWAYS)
                        url.set("https://central.sonatype.com/api/v1/publisher")

                        stagingRepository(providers.gradleProperty("releaseStagingRepository").orElse("build/staging-deploy").get())

                        namespace.set("com.ag-ui.community")
                        sign.set(true)
                        checksums.set(true)

                        // Disable strict Maven Central rules for Kotlin Multiplatform
                        // KMP artifacts (metadata, Android, iOS) don't follow traditional JAR structure
                        applyMavenCentralRules.set(false)
                        verifyPom.set(false)
                        sourceJar.set(false)
                        javadocJar.set(false)

                        // iOS artifact overrides - disable jar validation for .klib files
                        // This allows iOS artifacts to be published to Maven Central
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-core-iosx64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-core-iosarm64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-core-iossimulatorarm64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-client-iosx64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-client-iosarm64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-client-iossimulatorarm64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-tools-iosx64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-tools-iosarm64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                        artifactOverride {
                            groupId.set("com.ag-ui.community")
                            artifactId.set("kotlin-tools-iossimulatorarm64")
                            jar.set(false)
                            sourceJar.set(false)
                            javadocJar.set(false)
                        }
                    }
                }
            }
        }
    }
    // --- End: The ENTIRE JReleaser Config ---
}


// Export configured Maven publications without building or deploying anything.
// Coordinates come from MavenPublication, never from POM display names or target
// suffix guesses (androidRelease publishes a -android artifact).
tasks.register("exportReleaseInventory") {
    group = "publishing"
    description = "Exports the complete unsigned Kotlin Maven release inventory."
    outputs.upToDateWhen { false }
    doLast {
        val sourceSha = providers.gradleProperty("releaseSourceSha").orNull
            ?: error("-PreleaseSourceSha=<40 lowercase hex SHA> is required")
        require(sourceSha.matches(Regex("[0-9a-f]{40}"))) { "Invalid release source SHA" }
        val repoDir = rootDir.resolve("../../../..").canonicalFile
        val config = JsonSlurper().parse(repoDir.resolve("scripts/release/release.config.json")) as Map<*, *>
        val scopes = config["scopes"] as Map<*, *>
        val scope = scopes["sdk-kotlin"] as? Map<*, *> ?: error("sdk-kotlin is not enrolled")
        val source = "sdks/community/kotlin/library/build.gradle.kts"
        require(scope["versionSource"] == source && scope["sharedVersion"] == true)
        val configured = scope["packages"] as List<*>
        val expectedNames = setOf("kotlin-core", "kotlin-client", "kotlin-tools")
        val expectedPublications = setOf("kotlinMultiplatform", "jvm", "androidRelease", "iosArm64", "iosX64", "iosSimulatorArm64")
        val logicalPackages = configured.map { entry ->
            val pkg = entry as Map<*, *>
            val name = pkg["name"] as String
            val project = project(":$name")
            val modulePath = project.projectDir.relativeTo(repoDir).invariantSeparatorsPath
            require(name in expectedNames && pkg["path"] == modulePath)
            require(pkg["ecosystem"] == "maven" && pkg["buildSystem"] == "gradle")
            require(pkg["groupId"] == project.group.toString() && project.group == rootProject.group)
            require(project.version == rootProject.version)
            mapOf("name" to name, "version" to project.version.toString(), "path" to modulePath,
                "file" to source, "groupId" to project.group.toString(), "buildSystem" to "gradle")
        }
        require(logicalPackages.size == 3 && logicalPackages.map { it["name"] }.toSet() == expectedNames)
        val publications = logicalPackages.flatMap { pkg ->
            val project = project(":${pkg["name"]}")
            val publishing = project.extensions.getByType(PublishingExtension::class.java)
            val configuredPublications = publishing.publications.withType(MavenPublication::class.java)
            require(configuredPublications.map { it.name }.toSet() == expectedPublications) {
                "Incomplete publication targets for ${project.path}"
            }
            configuredPublications.sortedBy { it.name }.map { publication ->
                require(publication.groupId == pkg["groupId"] && publication.version == pkg["version"])
                val base = "${publication.groupId.replace('.', '/')}/${publication.artifactId}/${publication.version}"
                val stem = "${publication.artifactId}-${publication.version}"
                val files = mutableListOf(mapOf("path" to "$base/$stem.pom", "role" to "pom"))
                val metadataTaskName = "generateMetadataFileFor${publication.name.replaceFirstChar { it.uppercaseChar() }}Publication"
                val metadataTask = project.tasks.findByName(metadataTaskName) as? GenerateModuleMetadata
                if (metadataTask?.enabled == true) {
                    files.add(mapOf("path" to "$base/$stem.module", "role" to "module"))
                }
                publication.artifacts.forEach { artifact ->
                    val classifier = artifact.classifier?.takeIf { it.isNotBlank() }?.let { "-$it" } ?: ""
                    files.add(mapOf("path" to "$base/$stem$classifier.${artifact.extension}",
                        "role" to when (artifact.classifier) { "sources" -> "sources"; "javadoc" -> "javadoc"; else -> "payload" }))
                }
                mapOf("packageName" to pkg["name"], "projectPath" to project.path,
                    "publicationName" to publication.name, "groupId" to publication.groupId,
                    "artifactId" to publication.artifactId, "version" to publication.version,
                    "files" to files.distinctBy { it["path"] }.sortedBy { it["path"] })
            }
        }
        require(publications.size == 18)
        val output = providers.gradleProperty("releaseInventory").orNull?.let { file(it) }
            ?: layout.buildDirectory.file("release/inventory.json").get().asFile
        output.parentFile.mkdirs()
        output.writeText(JsonOutput.prettyPrint(JsonOutput.toJson(mapOf("schemaVersion" to 1,
            "sourceSha" to sourceSha, "packages" to logicalPackages, "publications" to publications))) + "\n")
        logger.lifecycle("Exported ${publications.size} release publications to $output")
    }
}
