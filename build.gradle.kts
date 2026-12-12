plugins {
    java
    id("com.azuredoom.hytale-tools") version "1.+"
}

group = project.property("group").toString()

java {
    toolchain.languageVersion.set(JavaLanguageVersion.of(property("java_version").toString().toInt()))
}

hytaleTools {
    javaVersion = property("java_version").toString().toInt()
    hytaleVersion = property("hytale_version").toString()
    manifestServerVersion = property("manifestServerVersion").toString()
    manifestGroup = property("manifest_group").toString()
    modId = property("mod_id").toString()
    modDescription = property("mod_description").toString()
    modUrl = property("mod_url").toString()
    mainClass = property("main_class").toString()
    modCredits = property("mod_author").toString()
    manifestDependencies = property("manifest_dependencies").toString()
    manifestOptionalDependencies = property("manifest_opt_dependencies").toString()
    curseforgeId = property("curseforgeID").toString()
    disabledByDefault = property("disabled_by_default").toString().toBoolean()
    includesPack = property("includes_pack").toString().toBoolean()
    patchline = property("patchline").toString()
    injectServerJavadocsIntoSources = property("injectServerJavadocsIntoSources").toString().toBoolean()
    generateAssetsBinary = property("generateAssetsBinary").toString().toBoolean()
    property("hytaleHomeOverride").toString().takeIf { file(it).exists() }?.let { hytaleHomeOverride = it }
}

repositories {
    mavenCentral()
}

// No bundled libraries: the web server is the JDK's own (com.sun.net.httpserver) and JSON is
// a small hand-written reader/writer, so the jar stays tiny and has nothing to shade.

// The dev server writes Hycon's data (admins, share keys, logs, config) into src/main/resources
// (its data folder links there). Only the files the jar needs are listed, so a new data file can
// never ship by accident: a block list let sharing.json and its share key into every release.
tasks.named<ProcessResources>("processResources") {
    include("manifest.json", "defaults/**", "web/**")
    includeEmptyDirs = false
}

tasks.named<Jar>("jar") {
    archiveBaseName.set(project.property("mod_name").toString())
    archiveVersion.set(project.property("version").toString())
    // Ships the license with every jar, so a copy passed around still carries its terms.
    from(rootDir) { include("LICENSE") }
}

// Copies the jar into a test server's mods folder after every build, so the next server start
// uses it. Set the folder in your own ~/.gradle/gradle.properties (not in this repo), e.g.
//     hyconTestMods=C:/MyServer/mods
// Nothing happens when it isn't set.
val deployToTestServer by tasks.registering {
    val target = providers.gradleProperty("hyconTestMods")
    val jarFile = tasks.named<Jar>("jar").flatMap { it.archiveFile }
    onlyIf { target.isPresent && file(target.get()).isDirectory }
    doLast {
        val src = jarFile.get().asFile
        // Staged as <jar>.new: the test server's runServer swaps it in on start and removes the other
        // Hycon versions. A plain copy next to the old jar made the server stop on a duplicate plugin.
        val dest = file(target.get()).resolve(src.name + ".new")
        try {
            src.copyTo(dest, overwrite = true)
            logger.lifecycle("Hycon staged at $dest (swapped in on the next start)")
        } catch (e: Exception) {
            // A failed copy must not fail the build.
            logger.warn("Could not copy Hycon to $dest: ${e.message}")
        }
    }
}
tasks.named("build") { finalizedBy(deployToTestServer) }

// The plugin API on its own (com.hycon.api plus the JSON helper it uses), for plugins that compile
// against Hycon. Set hyconApiJar=<their libs/hycon-api.jar> in ~/.gradle/gradle.properties and every
// build refreshes that copy, so a stale API jar can never shadow a newer Hycon at runtime.
val apiJar by tasks.registering(Jar::class) {
    archiveFileName.set("hycon-api.jar")
    destinationDirectory.set(layout.buildDirectory.dir("api"))
    // Same bytes for the same classes, so copying it doesn't show up as a change in the other repo.
    isPreserveFileTimestamps = false
    isReproducibleFileOrder = true
    from(sourceSets.main.get().output) {
        include("com/hycon/api/**", "com/hycon/web/Json.class", "com/hycon/web/JsonReader.class")
    }
}
val deployApiJar by tasks.registering {
    val target = providers.gradleProperty("hyconApiJar")
    val src = apiJar.flatMap { it.archiveFile }
    dependsOn(apiJar)
    onlyIf { target.isPresent && file(target.get()).parentFile.isDirectory }
    doLast {
        try {
            src.get().asFile.copyTo(file(target.get()), overwrite = true)
            logger.lifecycle("Hycon API copied to ${target.get()}")
        } catch (e: Exception) {
            logger.warn("Could not copy the Hycon API to ${target.get()} (is a server using it running?): ${e.message}")
        }
    }
}
tasks.named("build") { finalizedBy(deployApiJar) }
