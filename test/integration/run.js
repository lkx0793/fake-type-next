const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const repo = path.resolve(__dirname, '../..');
const suite = path.join(__dirname, 'suite.js');
const timeoutMs = Number(process.env.FAKE_TYPE_TEST_TIMEOUT_MS || 120000);

function findVsCode() {
    if (process.env.VSCODE_EXECUTABLE && fs.existsSync(process.env.VSCODE_EXECUTABLE)) {
        return process.env.VSCODE_EXECUTABLE;
    }
    const candidates = [];
    if (process.platform === 'win32') {
        const fromPath = spawnSync('where.exe', ['code'], { encoding: 'utf8' }).stdout || '';
        for (const line of fromPath.split(/\r?\n/).filter(Boolean)) {
            const binDir = path.dirname(line);
            candidates.push(path.join(binDir, '..', 'Code.exe'));
        }
        candidates.push(
            path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Microsoft VS Code', 'Code.exe'),
            path.join(process.env.ProgramFiles || '', 'Microsoft VS Code', 'Code.exe')
        );
    } else if (process.platform === 'darwin') {
        candidates.push('/Applications/Visual Studio Code.app/Contents/MacOS/Electron');
    } else {
        candidates.push('/usr/share/code/code', '/usr/bin/code', '/snap/code/current/usr/share/code/code');
    }
    return candidates.find(candidate => candidate && fs.existsSync(candidate));
}

async function main() {
    const executable = findVsCode();
    if (!executable) {
        throw new Error('VS Code executable not found. Set VSCODE_EXECUTABLE to the Code executable path.');
    }

    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const runDir = process.env.FAKE_TYPE_RUN_DIR || path.join(repo, '.test-runs', stamp);
    const reportDir = path.join(runDir, 'reports');
    const workspaceDir = path.join(runDir, 'workspace');
    const userDataDir = path.join(runDir, 'user-data');
    const extensionsDir = path.join(runDir, 'extensions');
    fs.mkdirSync(reportDir, { recursive: true });
    fs.mkdirSync(workspaceDir, { recursive: true });
    fs.mkdirSync(userDataDir, { recursive: true });
    fs.mkdirSync(extensionsDir, { recursive: true });
    fs.writeFileSync(path.join(workspaceDir, 'sample.ts'), '');
    fs.writeFileSync(path.join(workspaceDir, 'sample.txt'), '');

    const stdoutPath = path.join(reportDir, 'vscode.stdout.log');
    const stderrPath = path.join(reportDir, 'vscode.stderr.log');
    const stdout = fs.openSync(stdoutPath, 'w');
    const stderr = fs.openSync(stderrPath, 'w');
    const args = [
        `--user-data-dir=${userDataDir}`,
        `--extensions-dir=${extensionsDir}`,
        `--extensionDevelopmentPath=${repo}`,
        `--extensionTestsPath=${suite}`,
        '--disable-gpu',
        '--disable-workspace-trust',
        '--disable-telemetry',
        '--disable-updates',
        '--skip-welcome',
        '--skip-release-notes',
        '--new-window',
        workspaceDir
    ];

    console.log(`VS Code: ${executable}`);
    console.log(`Run directory: ${runDir}`);
    const child = spawn(executable, args, {
        cwd: workspaceDir,
        env: { ...process.env, FAKE_TYPE_TEST_REPORT_DIR: reportDir },
        stdio: ['ignore', stdout, stderr],
        windowsHide: false
    });

    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        if (process.platform === 'win32') {
            spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
        } else {
            child.kill('SIGKILL');
        }
    }, timeoutMs);

    const exitCode = await new Promise(resolve => {
        child.on('error', error => {
            fs.appendFileSync(stderrPath, `\nFailed to launch: ${error.stack || error}\n`);
            resolve(-1);
        });
        child.on('exit', (code, signal) => resolve(code === null ? `signal:${signal}` : code));
    });
    clearTimeout(timer);
    fs.closeSync(stdout);
    fs.closeSync(stderr);

    const resultsPath = path.join(reportDir, 'results.json');
    if (fs.existsSync(resultsPath)) {
        const report = JSON.parse(fs.readFileSync(resultsPath, 'utf8'));
        for (const result of report.results) {
            console.log(`${result.ok ? 'PASS' : 'FAIL'} ${result.name} (${result.durationMs}ms)`);
            if (!result.ok) {
                console.log(result.error);
            }
        }
        console.log(`VS Code ${report.vscodeVersion}; reports: ${reportDir}`);
    } else {
        console.log(`No test report was produced. Inspect:\n  ${stdoutPath}\n  ${stderrPath}`);
    }

    if (timedOut) {
        console.error(`Integration run timed out after ${timeoutMs}ms.`);
        process.exitCode = 124;
    } else if (exitCode !== 0) {
        console.error(`VS Code exited with code ${exitCode}.`);
        process.exitCode = typeof exitCode === 'number' && exitCode > 0 ? exitCode : 1;
    }
}

main().catch(error => {
    console.error(error && error.stack ? error.stack : error);
    process.exitCode = 1;
});
