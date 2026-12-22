#!/usr/bin/env node
/**
 * Cross-platform Android APK builder for Oyama's HRT Tracker.
 * Zero edits to upstream web files: builds Vite dist/ with VITE_API_ORIGIN,
 * packages it into the isolated android/ WebView wrapper, aligns and signs
 * a v1+v2+v3 APK using standard Android SDK tools.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    copyFileSync,
    cpSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const ANDROID_DIR = path.join(ROOT, 'android');
const BUILD_DIR = path.join(ANDROID_DIR, '.build');
const KEYSTORE_DIR = path.join(ANDROID_DIR, '.keystore');
const DIST_DIR = path.join(ROOT, 'dist');
const APK_OUT_DIR = path.join(ROOT, 'dist', 'apk');

const IS_WIN = process.platform === 'win32';
const SKIP_WEB_BUILD = process.argv.includes('--skip-web-build');
const API_ORIGIN = (process.env.VITE_API_ORIGIN || 'https://hrt.mahiro.uk').trim();

function run(cmd, args, opts = {}) {
    const res = spawnSync(cmd, args, {
        cwd: opts.cwd || ROOT,
        env: opts.env || process.env,
        stdio: opts.capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
        shell: false,
        encoding: 'utf8',
    });
    if (res.error) throw res.error;
    if (res.status !== 0) {
        const detail = opts.capture ? `\n${res.stderr || ''}\n${res.stdout || ''}`.trim() : '';
        throw new Error(`Command failed (${res.status}): ${cmd} ${args.join(' ')}${detail ? `\n${detail}` : ''}`);
    }
    return opts.capture ? (res.stdout || '') : '';
}

function runNpm(npmArgs, opts = {}) {
    if (IS_WIN) {
        return run('cmd.exe', ['/d', '/s', '/c', 'npm', ...npmArgs], opts);
    }
    return run('npm', npmArgs, opts);
}

function findDirMatching(base, predicate) {
    if (!base || !existsSync(base)) return null;
    const entries = readdirSync(base, { withFileTypes: true })
        .filter(e => e.isDirectory() && predicate(e.name))
        .map(e => e.name)
        .sort()
        .reverse();
    return entries.length ? path.join(base, entries[0]) : null;
}

function findJdkHome() {
    const candidates = [
        process.env.JAVA_HOME,
        path.join(os.homedir(), 'AppData', 'Local', 'Android', 'jdk-17'),
        'C:\\Program Files\\Eclipse Adoptium',
        'C:\\Program Files\\Microsoft',
        'C:\\Program Files\\Java',
        '/usr/lib/jvm/java-17-openjdk-amd64',
        '/usr/lib/jvm/temurin-17-jdk-amd64',
        '/usr/lib/jvm/java-21-openjdk-amd64',
    ].filter(Boolean);

    const javacName = IS_WIN ? 'javac.exe' : 'javac';
    for (const c of candidates) {
        if (existsSync(path.join(c, 'bin', javacName))) return c;
        const sub = findDirMatching(c, name => /jdk|temurin|zulu|corretto/i.test(name));
        if (sub && existsSync(path.join(sub, 'bin', javacName))) return sub;
    }
    throw new Error('JDK 11+ (javac) not found. Set JAVA_HOME to a valid JDK directory.');
}

function findAndroidSdk() {
    const candidates = [
        process.env.ANDROID_HOME,
        process.env.ANDROID_SDK_ROOT,
        path.join(os.homedir(), 'AppData', 'Local', 'Android', 'Sdk'),
        path.join(os.homedir(), 'Android', 'Sdk'),
        '/usr/local/lib/android/sdk',
    ].filter(Boolean);

    for (const c of candidates) {
        if (existsSync(path.join(c, 'platforms')) && existsSync(path.join(c, 'build-tools'))) {
            return c;
        }
    }
    throw new Error('Android SDK not found. Set ANDROID_HOME to a valid Android SDK directory.');
}

function pickHighestVersionDir(parentDir, prefix = '') {
    const entries = readdirSync(parentDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && (!prefix || e.name.startsWith(prefix)))
        .map(e => e.name);
    if (!entries.length) throw new Error(`No entries found in ${parentDir}`);
    entries.sort((a, b) => {
        const na = a.replace(prefix, '').split('.').map(Number);
        const nb = b.replace(prefix, '').split('.').map(Number);
        for (let i = 0; i < Math.max(na.length, nb.length); i++) {
            const diff = (nb[i] || 0) - (na[i] || 0);
            if (diff !== 0) return diff;
        }
        return b.localeCompare(a);
    });
    return path.join(parentDir, entries[0]);
}

function resolveVersion() {
    const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const baseVer = String(pkg.version || '1.0.0').trim();
    const match = baseVer.match(/^(\d+)\.(\d+)\.(\d+)/);
    const major = match ? Number(match[1]) : 1;
    const minor = match ? Number(match[2]) : 0;
    const patch = match ? Number(match[3]) : 0;

    let totalCommits = 0;
    let shortSha = 'nogit';
    try {
        shortSha = execFileSync('git', ['rev-parse', '--short=7', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim();
        totalCommits = Number(
            execFileSync('git', ['rev-list', '--count', 'HEAD'], {
                cwd: ROOT,
                encoding: 'utf8',
                stdio: ['ignore', 'pipe', 'ignore'],
            }).trim(),
        ) || 0;
    } catch {
        // Fallback when building outside a git checkout.
    }

    const versionCode = Number(
        process.env.VERSION_CODE || major * 100_000_000 + minor * 1_000_000 + patch * 10_000 + Math.min(totalCommits, 9999),
    );
    const versionName =
        process.env.VERSION_NAME || (totalCommits > 0 ? `${baseVer}-b${totalCommits}.${shortSha}` : baseVer);

    return { baseVer, versionCode, versionName, shortSha, totalCommits };
}

function generateIcons(stagedResDir) {
    const src512 = path.join(ROOT, 'public', 'pwa-512x512.png');
    const src192 = path.join(ROOT, 'public', 'pwa-192x192.png');
    const source = existsSync(src512) ? src512 : src192;
    if (!existsSync(source)) {
        throw new Error('Upstream icon not found under public/pwa-*.png');
    }

    const densities = [
        ['mipmap-mdpi', 48],
        ['mipmap-hdpi', 72],
        ['mipmap-xhdpi', 96],
        ['mipmap-xxhdpi', 144],
        ['mipmap-xxxhdpi', 192],
    ];

    let resized = false;
    if (IS_WIN) {
        const psLines = [
            'Add-Type -AssemblyName System.Drawing',
            `$src = [System.Drawing.Image]::FromFile('${source.replace(/'/g, "''")}')`,
        ];
        for (const [dirName, size] of densities) {
            const outDir = path.join(stagedResDir, dirName);
            mkdirSync(outDir, { recursive: true });
            const outPath = path.join(outDir, 'ic_launcher.png').replace(/'/g, "''");
            psLines.push(
                `$bmp = New-Object System.Drawing.Bitmap(${size}, ${size})`,
                '$g = [System.Drawing.Graphics]::FromImage($bmp)',
                '$g.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic',
                '$g.SmoothingMode = [System.Drawing.Drawing2D.SmoothingMode]::HighQuality',
                `$g.DrawImage($src, 0, 0, ${size}, ${size})`,
                `$bmp.Save('${outPath}', [System.Drawing.Imaging.ImageFormat]::Png)`,
                '$g.Dispose(); $bmp.Dispose()',
            );
        }
        psLines.push('$src.Dispose()');
        const res = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', psLines.join('; ')], {
            stdio: 'pipe',
            encoding: 'utf8',
        });
        resized = res.status === 0;
    }

    if (!resized) {
        // Fallback for Linux/CI or if System.Drawing is unavailable: Android scales xxxhdpi down cleanly.
        const xxxDir = path.join(stagedResDir, 'mipmap-xxxhdpi');
        mkdirSync(xxxDir, { recursive: true });
        copyFileSync(existsSync(src192) ? src192 : source, path.join(xxxDir, 'ic_launcher.png'));
    }
}

function copyWebAssets(srcDist, dstWeb) {
    mkdirSync(dstWeb, { recursive: true });
    for (const entry of readdirSync(srcDist, { withFileTypes: true })) {
        if (entry.name === 'apk') continue;
        if (entry.name === 'sw.js' || /^workbox-.*\.js$/i.test(entry.name) || entry.name.endsWith('.map')) {
            continue;
        }
        const from = path.join(srcDist, entry.name);
        const to = path.join(dstWeb, entry.name);
        if (entry.isDirectory()) {
            copyWebAssets(from, to);
        } else {
            copyFileSync(from, to);
        }
    }
}

// Pure-Node CRC32 for ZIP entry headers.
const CRC_TABLE = (() => {
    const tbl = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
        let c = i;
        for (let k = 0; k < 8; k++) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
        tbl[i] = c >>> 0;
    }
    return tbl;
})();

function crc32(buf) {
    let crc = 0xffffffff;
    for (let i = 0; i < buf.length; i++) crc = CRC_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Normalize Windows backslashes in ZIP entry names (aapt2.exe on Windows emits
 * `assets/web\index.html`, which Android AssetManager cannot open) and append
 * an uncompressed (STORED) entry to an existing ZIP/APK without modifying or
 * recompressing existing entries (keeping resources.arsc and classes.dex
 * ZIP_STORED so zipalign 4-byte aligns them for direct ART mmap on Android 9+).
 */
function appendStoredEntryToZip(zipPath, entryName, rawData) {
    const zipBuf = Buffer.from(readFileSync(zipPath));
    let eocdOffset = -1;
    const minSearch = Math.max(0, zipBuf.length - 65557);
    for (let i = zipBuf.length - 22; i >= minSearch; i--) {
        if (zipBuf.readUInt32LE(i) === 0x06054b50) {
            eocdOffset = i;
            break;
        }
    }
    if (eocdOffset < 0) throw new Error(`Invalid ZIP/APK (missing EOCD): ${zipPath}`);

    const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
    const cdSize = zipBuf.readUInt32LE(eocdOffset + 12);
    const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);
    const commentLen = zipBuf.readUInt16LE(eocdOffset + 20);

    // Replace '\' (0x5c) with '/' (0x2f) in every CD & Local File Header filename in place.
    let pos = cdOffset;
    const cdEnd = cdOffset + cdSize;
    while (pos + 46 <= cdEnd && zipBuf.readUInt32LE(pos) === 0x02014b50) {
        const nameLen = zipBuf.readUInt16LE(pos + 28);
        const extraLen = zipBuf.readUInt16LE(pos + 30);
        const entryCommentLen = zipBuf.readUInt16LE(pos + 32);
        const localOff = zipBuf.readUInt32LE(pos + 42);
        for (let k = 0; k < nameLen; k++) {
            if (zipBuf[pos + 46 + k] === 0x5c) zipBuf[pos + 46 + k] = 0x2f;
        }
        if (localOff + 30 <= cdOffset && zipBuf.readUInt32LE(localOff) === 0x04034b50) {
            const localNameLen = zipBuf.readUInt16LE(localOff + 26);
            for (let k = 0; k < localNameLen; k++) {
                if (zipBuf[localOff + 30 + k] === 0x5c) zipBuf[localOff + 30 + k] = 0x2f;
            }
        }
        pos += 46 + nameLen + extraLen + entryCommentLen;
    }

    const existingData = zipBuf.subarray(0, cdOffset);
    const existingCd = zipBuf.subarray(cdOffset, cdOffset + cdSize);
    const existingComment = zipBuf.subarray(eocdOffset + 22, eocdOffset + 22 + commentLen);

    const nameBytes = Buffer.from(entryName, 'utf8');
    const checksum = crc32(rawData);
    const localHeaderOffset = existingData.length;

    const localHeader = Buffer.alloc(30 + nameBytes.length);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8); // STORED (uncompressed for direct ART mmap)
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(rawData.length, 18);
    localHeader.writeUInt32LE(rawData.length, 22);
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28);
    nameBytes.copy(localHeader, 30);

    const newCdEntry = Buffer.alloc(46 + nameBytes.length);
    newCdEntry.writeUInt32LE(0x02014b50, 0);
    newCdEntry.writeUInt16LE(20, 4);
    newCdEntry.writeUInt16LE(20, 6);
    newCdEntry.writeUInt16LE(0, 8);
    newCdEntry.writeUInt16LE(0, 10); // STORED
    newCdEntry.writeUInt16LE(0, 12);
    newCdEntry.writeUInt16LE(0, 14);
    newCdEntry.writeUInt32LE(checksum, 16);
    newCdEntry.writeUInt32LE(rawData.length, 20);
    newCdEntry.writeUInt32LE(rawData.length, 24);
    newCdEntry.writeUInt16LE(nameBytes.length, 28);
    newCdEntry.writeUInt16LE(0, 30);
    newCdEntry.writeUInt16LE(0, 32);
    newCdEntry.writeUInt16LE(0, 34);
    newCdEntry.writeUInt16LE(0, 36);
    newCdEntry.writeUInt32LE(0, 38);
    newCdEntry.writeUInt32LE(localHeaderOffset, 42);
    nameBytes.copy(newCdEntry, 46);

    const newCdOffset = localHeaderOffset + localHeader.length + rawData.length;
    const newCdSize = existingCd.length + newCdEntry.length;
    const newCount = totalEntries + 1;

    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(newCount, 8);
    eocd.writeUInt16LE(newCount, 10);
    eocd.writeUInt32LE(newCdSize, 12);
    eocd.writeUInt32LE(newCdOffset, 16);
    eocd.writeUInt16LE(existingComment.length, 20);

    writeFileSync(zipPath, Buffer.concat([existingData, localHeader, rawData, existingCd, newCdEntry, eocd, existingComment]));
}

function assertApkStructure(apkPath) {
    const buf = readFileSync(apkPath);
    let eocd = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
            eocd = i;
            break;
        }
    }
    if (eocd < 0) throw new Error(`APK verification failed: missing EOCD in ${apkPath}`);
    const cdSize = buf.readUInt32LE(eocd + 12);
    const cdOffset = buf.readUInt32LE(eocd + 16);
    const entries = new Map();
    let pos = cdOffset;
    while (pos + 46 <= cdOffset + cdSize && buf.readUInt32LE(pos) === 0x02014b50) {
        const method = buf.readUInt16LE(pos + 10);
        const nameLen = buf.readUInt16LE(pos + 28);
        const extraLen = buf.readUInt16LE(pos + 30);
        const commentLen = buf.readUInt16LE(pos + 32);
        const name = buf.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
        if (name.includes('\\')) {
            throw new Error(`APK verification failed: Windows backslash entry "${name}"`);
        }
        entries.set(name, method);
        pos += 46 + nameLen + extraLen + commentLen;
    }
    for (const requiredStored of ['resources.arsc', 'classes.dex']) {
        if (!entries.has(requiredStored)) throw new Error(`APK verification failed: missing ${requiredStored}`);
        if (entries.get(requiredStored) !== 0) {
            throw new Error(`APK verification failed: ${requiredStored} must be STORED (got method ${entries.get(requiredStored)})`);
        }
    }
    if (!entries.has('assets/web/index.html')) {
        throw new Error('APK verification failed: missing assets/web/index.html');
    }
}

function collectFiles(dir, ext) {
    const out = [];
    if (!existsSync(dir)) return out;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) out.push(...collectFiles(full, ext));
        else if (entry.name.endsWith(ext)) out.push(full);
    }
    return out;
}

function pickPlatformDir(platformsDir, targetApi = 35) {
    const entries = readdirSync(platformsDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && /^android-\d+$/.test(e.name))
        .map(e => ({ name: e.name, api: Number(e.name.slice('android-'.length)) }));
    if (!entries.length) return pickHighestVersionDir(platformsDir, 'android-');
    const exact = entries.find(e => e.api === targetApi);
    if (exact) return path.join(platformsDir, exact.name);
    const stableAtOrBelow = entries.filter(e => e.api <= targetApi).sort((a, b) => b.api - a.api);
    if (stableAtOrBelow.length) return path.join(platformsDir, stableAtOrBelow[0].name);
    entries.sort((a, b) => a.api - b.api);
    return path.join(platformsDir, entries[0].name);
}

function pickBuildToolsDir(buildToolsDir, maxMajor = 36) {
    const stable = readdirSync(buildToolsDir, { withFileTypes: true })
        .filter(e => e.isDirectory() && /^\d+\.\d+\.\d+$/.test(e.name))
        .map(e => ({ name: e.name, parts: e.name.split('.').map(Number) }))
        .sort((a, b) => (b.parts[0] - a.parts[0]) || (b.parts[1] - a.parts[1]) || (b.parts[2] - a.parts[2]));
    const capped = stable.find(e => e.parts[0] <= maxMajor);
    if (capped) return path.join(buildToolsDir, capped.name);
    if (stable.length) return path.join(buildToolsDir, stable[0].name);
    return pickHighestVersionDir(buildToolsDir);
}

function main() {
    const jdkHome = findJdkHome();
    const sdkHome = findAndroidSdk();
    const platformDir = pickPlatformDir(path.join(sdkHome, 'platforms'), 35);
    const buildToolsDir = pickBuildToolsDir(path.join(sdkHome, 'build-tools'), 36);

    const androidJar = path.join(platformDir, 'android.jar');
    const javaBin = path.join(jdkHome, 'bin', IS_WIN ? 'java.exe' : 'java');
    const javacBin = path.join(jdkHome, 'bin', IS_WIN ? 'javac.exe' : 'javac');
    const keytoolBin = path.join(jdkHome, 'bin', IS_WIN ? 'keytool.exe' : 'keytool');
    const aapt2Bin = path.join(buildToolsDir, IS_WIN ? 'aapt2.exe' : 'aapt2');
    const d8Jar = path.join(buildToolsDir, 'lib', 'd8.jar');
    const apksignerJar = path.join(buildToolsDir, 'lib', 'apksigner.jar');
    const zipalignBin = path.join(buildToolsDir, IS_WIN ? 'zipalign.exe' : 'zipalign');

    const toolEnv = {
        ...process.env,
        JAVA_HOME: jdkHome,
        ANDROID_HOME: sdkHome,
        PATH: `${path.join(jdkHome, 'bin')}${path.delimiter}${process.env.PATH || ''}`,
    };

    const ver = resolveVersion();
    console.log(`==> Building Oyama's HRT Tracker APK`);
    console.log(`    versionName : ${ver.versionName}`);
    console.log(`    versionCode : ${ver.versionCode}`);
    console.log(`    API origin  : ${API_ORIGIN}`);
    console.log(`    JDK         : ${jdkHome}`);
    console.log(`    Android SDK : ${sdkHome} (${path.basename(platformDir)}, build-tools ${path.basename(buildToolsDir)})`);

    if (!SKIP_WEB_BUILD) {
        console.log('==> [1/6] Building upstream Vite web bundle...');
        runNpm(['run', 'build'], {
            cwd: ROOT,
            env: { ...toolEnv, VITE_API_ORIGIN: API_ORIGIN },
        });
    } else {
        console.log('==> [1/6] Skipping Vite web build (--skip-web-build)...');
    }

    if (!existsSync(path.join(DIST_DIR, 'index.html'))) {
        throw new Error('dist/index.html missing after web build.');
    }

    console.log('==> [2/6] Staging Android assets and launcher icons...');
    rmSync(BUILD_DIR, { recursive: true, force: true });
    const stagedRes = path.join(BUILD_DIR, 'res');
    const stagedAssets = path.join(BUILD_DIR, 'assets');
    const genDir = path.join(BUILD_DIR, 'gen');
    const classesDir = path.join(BUILD_DIR, 'classes');
    const dexDir = path.join(BUILD_DIR, 'dex');
    mkdirSync(stagedRes, { recursive: true });
    mkdirSync(genDir, { recursive: true });
    mkdirSync(classesDir, { recursive: true });
    mkdirSync(dexDir, { recursive: true });
    mkdirSync(APK_OUT_DIR, { recursive: true });
    mkdirSync(KEYSTORE_DIR, { recursive: true });

    cpSync(path.join(ANDROID_DIR, 'res'), stagedRes, { recursive: true });
    generateIcons(stagedRes);
    copyWebAssets(DIST_DIR, path.join(stagedAssets, 'web'));

    console.log('==> [3/6] Compiling resources with aapt2...');
    const resZip = path.join(BUILD_DIR, 'res.zip');
    const unsignedApk = path.join(BUILD_DIR, 'unsigned.apk');
    run(aapt2Bin, ['compile', '--dir', stagedRes, '-o', resZip], { env: toolEnv });
    run(
        aapt2Bin,
        [
            'link',
            '-o',
            unsignedApk,
            '--manifest',
            path.join(ANDROID_DIR, 'AndroidManifest.xml'),
            '-I',
            androidJar,
            '-A',
            stagedAssets,
            '--java',
            genDir,
            '--min-sdk-version',
            '26',
            '--target-sdk-version',
            '35',
            '--version-code',
            String(ver.versionCode),
            '--version-name',
            ver.versionName,
            resZip,
        ],
        { env: toolEnv },
    );

    console.log('==> [4/6] Compiling Java sources and converting to DEX...');
    const javaFiles = [
        ...collectFiles(genDir, '.java'),
        ...collectFiles(path.join(ANDROID_DIR, 'src'), '.java'),
    ];
    run(
        javacBin,
        ['--release', '11', '-encoding', 'UTF-8', '-cp', androidJar, '-d', classesDir, ...javaFiles],
        { env: toolEnv },
    );
    const classFiles = collectFiles(classesDir, '.class');
    run(
        javaBin,
        ['-cp', d8Jar, 'com.android.tools.r8.D8', '--release', '--min-api', '26', '--lib', androidJar, '--output', dexDir, ...classFiles],
        { env: toolEnv },
    );

    console.log('==> [5/6] Packaging and 4-byte aligning APK...');
    const dexBytes = readFileSync(path.join(dexDir, 'classes.dex'));
    appendStoredEntryToZip(unsignedApk, 'classes.dex', dexBytes);

    const alignedApk = path.join(BUILD_DIR, 'aligned.apk');
    run(zipalignBin, ['-f', '-p', '4', unsignedApk, alignedApk], { env: toolEnv });
    run(zipalignBin, ['-c', '4', alignedApk], { env: toolEnv });

    console.log('==> [6/6] Signing and verifying APK (v1 + v2 + v3)...');
    const keystorePath = process.env.ANDROID_KEYSTORE_PATH || path.join(KEYSTORE_DIR, 'release.p12');
    const keyAlias = process.env.ANDROID_KEY_ALIAS || 'oyama-hrt-tracker';
    const storePass = process.env.ANDROID_KEYSTORE_PASSWORD || 'oyama-hrt-local-signing';

    if (!existsSync(keystorePath)) {
        console.log(`    Creating persistent signing keystore at ${keystorePath}`);
        run(
            keytoolBin,
            [
                '-genkeypair',
                '-storetype',
                'PKCS12',
                '-keystore',
                keystorePath,
                '-storepass',
                storePass,
                '-keypass',
                storePass,
                '-alias',
                keyAlias,
                '-keyalg',
                'RSA',
                '-keysize',
                '2048',
                '-validity',
                '10000',
                '-dname',
                'CN=Oyama HRT Tracker, OU=LocalBuild, O=OyamaHRTTracker, L=Local, ST=Local, C=CN',
            ],
            { env: toolEnv },
        );
    }

    const versionedName = `Oyama-HRT-Tracker-v${ver.versionName}.apk`;
    const versionedApk = path.join(APK_OUT_DIR, versionedName);
    const latestApk = path.join(APK_OUT_DIR, 'Oyama-HRT-Tracker-latest.apk');

    run(
        javaBin,
        [
            '-jar',
            apksignerJar,
            'sign',
            '--ks',
            keystorePath,
            '--ks-type',
            'PKCS12',
            '--ks-key-alias',
            keyAlias,
            '--ks-pass',
            `pass:${storePass}`,
            '--key-pass',
            `pass:${storePass}`,
            '--v1-signing-enabled',
            'true',
            '--v2-signing-enabled',
            'true',
            '--v3-signing-enabled',
            'true',
            '--v4-signing-enabled',
            'false',
            '--out',
            versionedApk,
            alignedApk,
        ],
        { env: toolEnv },
    );

    run(javaBin, ['-jar', apksignerJar, 'verify', '--verbose', versionedApk], { env: toolEnv });
    assertApkStructure(versionedApk);
    copyFileSync(versionedApk, latestApk);

    const sha256 = createHash('sha256').update(readFileSync(versionedApk)).digest('hex');
    writeFileSync(path.join(APK_OUT_DIR, `${versionedName}.sha256`), `${sha256}  ${versionedName}\n`, 'utf8');

    const sizeMb = (statSync(versionedApk).size / (1024 * 1024)).toFixed(2);
    rmSync(BUILD_DIR, { recursive: true, force: true });

    console.log('');
    console.log(`==> APK build succeeded!`);
    console.log(`    APK    : ${versionedApk} (${sizeMb} MB)`);
    console.log(`    Latest : ${latestApk}`);
    console.log(`    SHA256 : ${sha256}`);
}

main();
