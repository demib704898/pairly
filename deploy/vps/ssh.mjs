// ssh.mjs - run commands on the VPS over ssh2 with password auth.
//
// Windows has no sshpass, and the deploy is a sequence of dependent steps
// (upload files, run the provisioner, verify) so each needs its exit code and
// output. ssh2 gives both without shelling out and without installing keys first.
//
// Password comes from the environment, never from argv (which is world-readable
// in the process list) and never from a file in the repo.
import { Client } from 'ssh2';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const HOST = process.env.VPS_HOST;
const USER = process.env.VPS_USER || 'root';
const PASS = process.env.VPS_PASS;

if (!HOST || !PASS) {
  console.error('need VPS_HOST and VPS_PASS in the environment');
  process.exit(1);
}

export function connect() {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    conn.on('ready', () => resolve(conn));
    conn.on('error', (e) => reject(new Error(`ssh: ${e.message}`)));
    conn.connect({
      host: HOST,
      port: 22,
      username: USER,
      password: PASS,
      readyTimeout: 30000,
      // A fresh Vultr image has a host key we have never seen; that is expected
      // for a one-user deployment, and the IP is pinned in the script.
      algorithms: {},
    });
  });
}

/** Run one command; resolves with {code, out, err}. */
export function exec(conn, command, { timeoutMs = 15 * 60 * 1000, echo = false } = {}) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      resolve({ code: 124, out, err: err + '\n(timed out)' });
    }, timeoutMs);

    conn.exec(command, (e, stream) => {
      if (e) {
        clearTimeout(timer);
        return resolve({ code: 1, out: '', err: e.message });
      }
      stream.on('data', (d) => {
        out += d.toString();
        if (echo) process.stdout.write(d);
      });
      stream.stderr.on('data', (d) => {
        err += d.toString();
        if (echo) process.stderr.write(d);
      });
      stream.on('close', (code) => {
        clearTimeout(timer);
        resolve({ code: code ?? 0, out, err });
      });
    });
  });
}

/** Upload a local file to a remote absolute path. */
export function upload(conn, localPath, remotePath) {
  return new Promise((resolve, reject) => {
    conn.sftp((e, sftp) => {
      if (e) return reject(e);
      sftp.fastPut(localPath, remotePath, (e2) => {
        if (e2) return reject(e2);
        resolve();
      });
    });
  });
}

/** Recursively upload a directory, preserving the relative layout. */
export async function uploadTree(conn, localDir, remoteDir) {
  const sftp = await new Promise((res, rej) => conn.sftp((e, s) => (e ? rej(e) : res(s))));
  const mkdir = (p) => new Promise((res) => sftp.mkdir(p, { mode: 0o755 }, () => res()));
  const put = (l, r) => new Promise((res, rej) => sftp.fastPut(l, r, (e) => (e ? rej(e) : res())));

  const walk = async (dir, remote) => {
    await mkdir(remote);
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const local = path.join(dir, entry.name);
      const target = `${remote}/${entry.name}`;
      if (entry.isDirectory()) {
        if (/node_modules|\.git|data$/.test(entry.name)) continue;
        await walk(local, target);
      } else if (entry.isFile()) {
        await put(local, target);
      }
    }
  };
  await walk(localDir, remoteDir);
  sftp.end();
}

const invokedDirectly = (() => {
  // process.argv[1] is undefined under `node -e`, so guard before comparing.
  const script = process.argv[1];
  if (!script) return false;
  try {
    return pathToFileURL(script).href === import.meta.url;
  } catch {
    return false;
  }
})();

if (invokedDirectly) {
  const cmd = process.argv.slice(2).join(' ') || 'echo ok; uname -sr; id -un';
  const conn = await connect();
  const r = await exec(conn, cmd);
  console.log(r.out.trim());
  if (r.err.trim()) console.error(r.err.trim());
  conn.end();
  process.exit(r.code);
}
