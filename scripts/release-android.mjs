#!/usr/bin/env node
/**
 * Build, sign, tag and publish a MediCite Android release.
 *
 *   npm run release:android -- 1.0.1 [--notes "text"] [--notes-file path]
 *
 * Versioning: android/gradle.properties holds medicitVersionName and
 * medicitVersionCode. A release tag is "v" + version. The signed APK is
 * uploaded to the GitHub Release as the asset "medicit.apk", which is the
 * fixed URL the in-app updater downloads:
 *   https://github.com/augustcoding/medicit/releases/latest/download/medicit.apk
 *
 * Signing: android/keystore.properties (gitignored) or the environment
 * variables MEDICIT_KEYSTORE_FILE, MEDICIT_KEYSTORE_PASSWORD,
 * MEDICIT_KEY_ALIAS and MEDICIT_KEY_PASSWORD. Keep the keystore and its
 * passwords backed up outside the repository: Android only accepts an update
 * signed with the same key as the installed app.
 *
 * This script never reads, prints or uploads the Gemini API key in .env.
 */
import { spawnSync } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const ANDROID_DIR = join(ROOT, 'android');
const GRADLE_PROPERTIES = join(ANDROID_DIR, 'gradle.properties');
const RELEASE_DIR = join(ROOT, 'release');
const VERSION_RE = /^\d{1,4}\.\d{1,4}\.\d{1,4}$/;

function fail(message) {
  console.error(`\nError: ${message}`);
  process.exit(1);
}

function quote(value) {
  const text = String(value);
  if (process.platform === 'win32') return `"${text.replace(/"/g, '\\"')}"`;
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function spawn(commandLine, { cwd = ROOT, env = process.env, capture = false } = {}) {
  const result = spawnSync(commandLine, {
    cwd,
    env,
    shell: true,
    encoding: 'utf8',
    stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
  });
  if (result.error) throw result.error;
  return result;
}

function run(commandLine, options = {}) {
  const result = spawn(commandLine, options);
  if (result.status !== 0) {
    if (options.capture && result.stdout) process.stderr.write(result.stdout);
    if (options.capture && result.stderr) process.stderr.write(result.stderr);
    throw new Error(`Command failed (exit ${result.status}): ${commandLine}`);
  }
  return options.capture ? (result.stdout || '').trim() : '';
}

function tryRun(commandLine, options = {}) {
  return spawn(commandLine, { capture: true, ...options });
}

function readProperty(text, key) {
  const match = text.match(new RegExp(`^${key}=(.*)$`, 'm'));
  return match ? match[1].trim() : null;
}

function parseArgs(argv) {
  let version = null;
  let notes = null;
  let notesFile = null;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--notes') {
      notes = argv[i += 1];
      if (!notes) fail('--notes needs a value.');
    } else if (arg === '--notes-file') {
      notesFile = argv[i += 1];
      if (!notesFile) fail('--notes-file needs a path.');
    } else if (arg.startsWith('-')) {
      fail(`Unknown option: ${arg}`);
    } else if (!version) {
      version = arg;
    } else {
      fail(`Unexpected argument: ${arg}`);
    }
  }
  if (!version) fail('Usage: npm run release:android -- <version> [--notes "text"] [--notes-file path]');
  if (!VERSION_RE.test(version)) fail(`Version must look like 1.2.3 (got "${version}").`);
  return { version, notes, notesFile };
}

function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  for (let i = 0; i < 3; i += 1) {
    if (left[i] !== right[i]) return left[i] - right[i];
  }
  return 0;
}

function buildEnv() {
  const env = { ...process.env };
  // Convenience defaults for this development machine; all are optional.
  if (!env.JAVA_HOME && existsSync('D:/DevTools/jdk-17')) env.JAVA_HOME = 'D:/DevTools/jdk-17';
  if (!env.ANDROID_HOME && existsSync('D:/DevTools/android-sdk')) env.ANDROID_HOME = 'D:/DevTools/android-sdk';
  if (env.ANDROID_HOME && !env.ANDROID_SDK_ROOT) env.ANDROID_SDK_ROOT = env.ANDROID_HOME;
  if (!env.GRADLE_USER_HOME && existsSync('D:/DevTools/gradle-home')) env.GRADLE_USER_HOME = 'D:/DevTools/gradle-home';
  if (!env.GRADLE_OPTS && existsSync('D:/DevTools/tmp')) env.GRADLE_OPTS = '-Djava.io.tmpdir=D:/DevTools/tmp -Xmx2g';
  return env;
}

function findGradle() {
  if (process.env.GRADLE_CMD) return process.env.GRADLE_CMD;
  const machineGradle = 'D:/DevTools/gradle-8.11.1/bin/gradle.bat';
  if (process.platform === 'win32' && existsSync(machineGradle)) return machineGradle;
  return join(ANDROID_DIR, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew');
}

function findApksigner(env) {
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  if (!sdk) fail('ANDROID_HOME is not set, so apksigner cannot be located for verification.');
  const buildTools = join(sdk, 'build-tools');
  if (!existsSync(buildTools)) fail(`No Android build-tools found in ${buildTools}.`);
  const versions = readdirSync(buildTools)
    .filter((name) => existsSync(join(buildTools, name, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner')))
    .sort((a, b) => compareVersions(a, b));
  if (versions.length === 0) fail(`No apksigner found in ${buildTools}. Install Android build-tools.`);
  const latest = versions[versions.length - 1];
  return join(buildTools, latest, process.platform === 'win32' ? 'apksigner.bat' : 'apksigner');
}

function checkNoSecretsTracked() {
  const envFile = tryRun('git ls-files .env .env.*', { cwd: ROOT });
  const trackedEnv = (envFile.stdout || '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line && line !== '.env.example');
  if (trackedEnv.length > 0) fail(`Refusing to release: environment file(s) are tracked by git: ${trackedEnv.join(', ')}`);
  // Gemini keys start with "AIza"; scan all tracked text files for one.
  const scan = tryRun('git grep -I -l -E "AIza[0-9A-Za-z_-]{20,}" -- .', { cwd: ROOT });
  if (scan.status === 0 && (scan.stdout || '').trim()) {
    fail(`Refusing to release: a string that looks like a Gemini API key was found in tracked file(s): ${scan.stdout.trim().split(/\r?\n/).join(', ')}`);
  }
  const ignored = tryRun(`git check-ignore -q ${quote('.env')}`, { cwd: ROOT });
  if (ignored.status !== 0) fail('Refusing to release: .env is not ignored by .gitignore.');
}

function writeNotes(version, args, env) {
  let notes;
  if (args.notesFile) {
    const notesPath = resolve(ROOT, args.notesFile);
    if (!existsSync(notesPath)) fail(`Notes file not found: ${notesPath}`);
    notes = readFileSync(notesPath, 'utf8').trim();
  } else if (args.notes) {
    notes = args.notes.trim();
  } else {
    const previousTag = tryRun('git describe --tags --abbrev=0 --match "v*"', { cwd: ROOT });
    const range = previousTag.status === 0 && previousTag.stdout.trim()
      ? `${previousTag.stdout.trim()}..HEAD`
      : 'HEAD';
    const log = run(`git log ${quote(range)} --no-merges --pretty=format:"- %s"`, { cwd: ROOT, env, capture: true });
    notes = log ? `### Changes\n\n${log}` : `MediCite v${version}`;
  }
  if (!notes) fail('Release notes are empty.');
  mkdirSync(RELEASE_DIR, { recursive: true });
  const notesPath = join(RELEASE_DIR, `notes-v${version}.md`);
  writeFileSync(notesPath, `${notes}\n`, 'utf8');
  return notesPath;
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  const { version } = args;
  const tag = `v${version}`;
  const env = buildEnv();
  process.chdir(ROOT);

  console.log(`\nMediCite Android release ${tag}\n`);

  // --- Preconditions ---------------------------------------------------
  const status = run('git status --porcelain', { cwd: ROOT, env, capture: true });
  if (status) fail('Working tree is not clean. Commit or stash your changes before releasing.');

  const branch = run('git rev-parse --abbrev-ref HEAD', { cwd: ROOT, env, capture: true });
  if (branch !== 'main') fail(`Releases must be cut from the main branch (currently on "${branch}").`);

  const remote = tryRun('git remote get-url origin', { cwd: ROOT });
  if (remote.status !== 0 || !remote.stdout.trim()) fail('No "origin" remote is configured.');
  if (!/github\.com[:/]augustcoding\/medicit(\.git)?\s*$/i.test(remote.stdout.trim())) {
    fail(`origin must point to github.com/augustcoding/medicit (got ${remote.stdout.trim()}).`);
  }

  const auth = tryRun('gh auth status', { cwd: ROOT });
  if (auth.status !== 0) fail('GitHub CLI is not logged in. Run "gh auth login" first.');

  const hasKeystoreProps = existsSync(join(ANDROID_DIR, 'keystore.properties'));
  const hasKeystoreEnv = Boolean(process.env.MEDICIT_KEYSTORE_FILE && process.env.MEDICIT_KEYSTORE_PASSWORD
    && process.env.MEDICIT_KEY_ALIAS && process.env.MEDICIT_KEY_PASSWORD);
  if (!hasKeystoreProps && !hasKeystoreEnv) {
    fail('Release signing is not configured. Create android/keystore.properties (gitignored) with storeFile, storePassword, keyAlias and keyPassword.');
  }

  checkNoSecretsTracked();

  // --- Versioning ------------------------------------------------------
  const gradleProps = readFileSync(GRADLE_PROPERTIES, 'utf8');
  const currentVersion = readProperty(gradleProps, 'medicitVersionName');
  const currentCode = Number(readProperty(gradleProps, 'medicitVersionCode'));
  if (!currentVersion || !VERSION_RE.test(currentVersion) || !Number.isInteger(currentCode) || currentCode < 1) {
    fail('android/gradle.properties must contain medicitVersionName (x.y.z) and medicitVersionCode (integer >= 1).');
  }
  const order = compareVersions(version, currentVersion);
  if (order < 0) fail(`Version ${version} is older than the current version ${currentVersion} (versionCode ${currentCode}).`);

  const releaseExists = () => tryRun(`gh release view ${quote(tag)} --json tagName`, { cwd: ROOT, env }).status === 0;
  if (order === 0 && releaseExists()) fail(`${tag} is already published. Choose a higher version.`);
  if (order > 0 && releaseExists()) fail(`${tag} already has a GitHub release. Choose a higher version.`);

  const tagExists = () => tryRun(`git rev-parse -q --verify refs/tags/${tag}`, { cwd: ROOT }).status === 0;
  const bumping = order > 0;

  // Capture notes from the changes since the previous release before adding
  // the version-bump commit itself.
  const notesPath = writeNotes(version, args, env);

  if (bumping) {
    const nextCode = currentCode + 1;
    const updatedProps = gradleProps
      .replace(/^medicitVersionCode=.*$/m, `medicitVersionCode=${nextCode}`)
      .replace(/^medicitVersionName=.*$/m, `medicitVersionName=${version}`);
    writeFileSync(GRADLE_PROPERTIES, updatedProps, 'utf8');

    for (const name of ['package.json', 'package-lock.json']) {
      const file = join(ROOT, name);
      if (!existsSync(file)) continue;
      const json = JSON.parse(readFileSync(file, 'utf8'));
      json.version = version;
      if (json.packages && json.packages['']) json.packages[''].version = version;
      writeFileSync(file, `${JSON.stringify(json, null, 2)}\n`, 'utf8');
    }
    console.log(`Bumped version ${currentVersion} (${currentCode}) -> ${version} (${nextCode}).`);
  } else {
    console.log(`Publishing the current version ${version} (versionCode ${currentCode}).`);
  }

  // --- Build -----------------------------------------------------------
  console.log('\n1/5 Building the web app...');
  run('npm run build', { cwd: ROOT, env });

  console.log('\n2/5 Building and signing the release APK...');
  const gradle = findGradle();
  run(`${quote(gradle)} -p ${quote(ANDROID_DIR)} assembleRelease --console=plain`, { cwd: ROOT, env });

  const builtApk = join(ANDROID_DIR, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
  if (!existsSync(builtApk)) {
    fail('Signed release APK was not produced (expected app-release.apk). Check the signing configuration in android/keystore.properties.');
  }
  mkdirSync(RELEASE_DIR, { recursive: true });
  const apkPath = join(RELEASE_DIR, 'medicit.apk');
  copyFileSync(builtApk, apkPath);
  copyFileSync(builtApk, join(RELEASE_DIR, `medicit-${version}.apk`));

  const apksigner = findApksigner(env);
  const certs = run(`${quote(apksigner)} verify --print-certs ${quote(apkPath)}`, { cwd: ROOT, env, capture: true });
  console.log(certs.split(/\r?\n/).filter((line) => /Signer #1 certificate (DN|SHA-256)/.test(line)).join('\n'));

  // --- Publish ---------------------------------------------------------
  console.log('\n3/5 Committing, tagging and pushing...');
  if (bumping) {
    run('git add android/gradle.properties package.json package-lock.json', { cwd: ROOT, env });
    run(`git commit -m ${quote(`Release ${tag}`)}`, { cwd: ROOT, env });
  }
  if (!tagExists()) {
    run(`git tag -a ${quote(tag)} -m ${quote(`MediCite ${tag}`)}`, { cwd: ROOT, env });
  } else {
    console.log(`Tag ${tag} already exists locally; reusing it.`);
  }
  run('git push origin HEAD', { cwd: ROOT, env });
  run(`git push origin ${quote(`refs/tags/${tag}`)}`, { cwd: ROOT, env });

  console.log('\n4/5 Publishing the GitHub Release...');
  if (releaseExists()) {
    run(`gh release upload ${quote(tag)} ${quote(apkPath)} --clobber`, { cwd: ROOT, env });
    run(`gh release edit ${quote(tag)} --title ${quote(`MediCite ${tag}`)} --notes-file ${quote(notesPath)} --latest`, { cwd: ROOT, env });
  } else {
    run(`gh release create ${quote(tag)} ${quote(apkPath)} --title ${quote(`MediCite ${tag}`)} --notes-file ${quote(notesPath)} --latest --verify-tag`, { cwd: ROOT, env });
  }

  console.log('\n5/5 Verifying the public release...');
  const releaseJson = run(`gh release view ${quote(tag)} --json url,assets,tagName,isDraft`, { cwd: ROOT, env, capture: true });
  const release = JSON.parse(releaseJson);
  const assetNames = (release.assets || []).map((asset) => `${asset.name} (${asset.size} bytes)`);
  console.log(`Release:  ${release.url}`);
  console.log(`Assets:   ${assetNames.join(', ')}`);
  console.log(`Download: https://github.com/augustcoding/medicit/releases/latest/download/medicit.apk`);
  console.log(`Local APK copy: ${apkPath}`);
  console.log('\nDone. Installed apps will pick up this version through "Check for updates" (or on next launch).');
}

try {
  main();
} catch (error) {
  console.error(`\nRelease failed: ${error.message}`);
  process.exit(1);
}
