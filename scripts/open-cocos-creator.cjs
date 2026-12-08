const { spawn, spawnSync } = require('node:child_process');
const { createHash } = require('node:crypto');
const { readFileSync, realpathSync } = require('node:fs');
const { createServer } = require('node:net');
const { setTimeout: delay } = require('node:timers/promises');
const path = require('node:path');

function projectKey(directory) {
    return realpathSync.native(directory).toLowerCase();
}

function projectFromCommandLine(commandLine) {
    const args = (commandLine?.match(/(?:[^\s"]+|"[^"]*")+/g) || []).map(arg => arg.replace(/"/g, ''));
    if (args.some(arg => /^--type(?:=|$)/i.test(arg))) return undefined;

    const index = args.findIndex(arg => /^--(?:path|project)(?:=|$)/i.test(arg));
    if (index === -1) return undefined;
    const equals = args[index].indexOf('=');
    return equals === -1 ? args[index + 1] : args[index].slice(equals + 1);
}

function runningEditors(project) {
    const query = "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; "
        + "Get-CimInstance Win32_Process -Filter \"Name = 'CocosCreator.exe'\" -ErrorAction Stop "
        + "| Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress";
    const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', query], {
        encoding: 'utf8', windowsHide: true, timeout: 10000,
    });
    if (result.error || result.status !== 0) throw result.error || new Error(result.stderr.trim());

    const editors = result.stdout.trim() ? JSON.parse(result.stdout) : [];
    return [editors].flat().filter(editor => {
        const directory = projectFromCommandLine(editor.CommandLine);
        if (!directory || !path.isAbsolute(directory)) return false;
        try { return projectKey(directory) === project; }
        catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    });
}

async function acquireLaunchGate(id) {
    for (let attempt = 0; attempt < 40; attempt++) {
        const gate = createServer(socket => socket.destroy());
        try {
            await new Promise((resolve, reject) => {
                gate.once('error', reject);
                gate.listen('\\\\.\\pipe\\cocos-creator-launch-' + id, resolve);
            });
            return gate;
        } catch (error) {
            if (error.code !== 'EADDRINUSE') throw error;
            await delay(250);
        }
    }
    throw new Error('同一工程已有启动请求，等待启动结果超时。');
}

async function openCreator(executable) {
    if (process.platform !== 'win32') throw new Error('此启动入口用于 Windows。');
    const project = realpathSync.native(path.join(__dirname, '..', '..', '..'));
    const settings = JSON.parse(readFileSync(path.join(project, 'project.json'), 'utf8'));
    if (!/^2\.4\./.test(settings.version)) throw new Error('请从 Creator 2.4 工程内安装的 MCP Bridge 运行启动器。');
    const key = project.toLowerCase();
    const id = createHash('sha256').update(key).digest('hex').slice(0, 24);
    const gate = await acquireLaunchGate(id);
    try {
        const editors = runningEditors(key);
        if (editors.length) {
            const pids = editors.map(editor => editor.ProcessId).join('、');
            if (editors.length > 1) throw new Error(`同一工程已打开多个 Creator 实例（PID ${pids}），请正常关闭重复窗口。`);
            console.log(`工程已在 Creator 中打开（PID ${pids}），请使用现有窗口。`);
            return;
        }

        if (!executable) throw new Error('请传入 Cocos Creator 2.4.15 的 CocosCreator.exe 路径，或配置 COCOS_CREATOR_EXE。');
        const child = spawn(executable, ['--path', project], { detached: true, stdio: 'ignore' });
        await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('spawn', resolve);
        });
        child.unref();
        console.log(`已启动 Creator（PID ${child.pid}）。`);
    } finally {
        gate.close();
    }
}

function main() {
    return openCreator(process.argv[2] || process.env.COCOS_CREATOR_EXE).catch(error => {
        console.error(error.message);
        process.exitCode = 1;
    });
}

if (require.main === module) main();

module.exports = { main, projectFromCommandLine };
