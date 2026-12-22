#!/usr/bin/env node
/**
 * Sync local repository with upstream SmirnovaOyama/Oyama-s-HRT-Tracker
 * and rebuild the signed Android APK whenever upstream advances (or with --force).
 */
import { execFileSync, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');
const IS_WIN = process.platform === 'win32';

const args = new Set(process.argv.slice(2));
const forceBuild = args.has('--force');
const dryRun = args.has('--dry-run');
const remote = process.env.UPSTREAM_REMOTE || 'upstream';
const branch = process.env.UPSTREAM_BRANCH || 'main';

function git(gitArgs, capture = true) {
    if (capture) {
        return execFileSync('git', gitArgs, { cwd: ROOT, encoding: 'utf8' }).trim();
    }
    const res = spawnSync('git', gitArgs, { cwd: ROOT, stdio: 'inherit' });
    if (res.status !== 0) throw new Error(`git ${gitArgs.join(' ')} failed (${res.status})`);
    return '';
}

function main() {
    const dirty = git(['status', '--porcelain']);
    if (dirty) {
        throw new Error(`Working tree has uncommitted changes. Commit or stash before syncing:\n${dirty}`);
    }

    console.log(`==> Fetching ${remote}/${branch}...`);
    git(['fetch', remote, branch, '--tags'], false);

    const beforeHead = git(['rev-parse', 'HEAD']);
    const upstreamRef = `${remote}/${branch}`;
    const behind = Number(git(['rev-list', '--count', `HEAD..${upstreamRef}`]));
    const ahead = Number(git(['rev-list', '--count', `${upstreamRef}..HEAD`]));

    console.log(`    Local HEAD    : ${beforeHead.slice(0, 7)} (ahead ${ahead}, behind ${behind} vs ${upstreamRef})`);

    if (behind === 0) {
        console.log('==> Already up to date with upstream.');
        if (!forceBuild) {
            console.log('    Pass --force to rebuild APK anyway.');
            return;
        }
    } else if (dryRun) {
        const log = git(['log', '--oneline', `HEAD..${upstreamRef}`]);
        console.log(`==> [dry-run] Would merge ${behind} upstream commit(s):\n${log}`);
        return;
    } else {
        console.log(`==> Merging ${behind} upstream commit(s) from ${upstreamRef}...`);
        const changedFiles = git(['diff', '--name-only', `HEAD...${upstreamRef}`])
            .split(/\r?\n/)
            .filter(Boolean);
        const lockChanged = changedFiles.includes('package-lock.json') || changedFiles.includes('package.json');

        git(['merge', '--no-edit', upstreamRef], false);

        if (lockChanged) {
            console.log('==> package.json / package-lock.json changed; running npm ci...');
            const res = IS_WIN
                ? spawnSync('cmd.exe', ['/d', '/s', '/c', 'npm', 'ci'], { cwd: ROOT, stdio: 'inherit' })
                : spawnSync('npm', ['ci'], { cwd: ROOT, stdio: 'inherit' });
            if (res.status !== 0) throw new Error(`npm ci failed (${res.status})`);
        }
    }

    if (dryRun) return;

    console.log('==> Rebuilding Android APK...');
    const build = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'build-apk.mjs')], {
        cwd: ROOT,
        stdio: 'inherit',
    });
    if (build.status !== 0) throw new Error(`build-apk.mjs failed (${build.status})`);
}

main();
