import { spawn } from "node:child_process";

export function runProcess(command, args = [], options = {}) {
  const {
    cwd,
    env,
    input,
    silent = false,
    onStdout,
    onStderr,
  } = options;
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        stdio: ["pipe", "pipe", "pipe"],
      });
    } catch (error) {
      resolve({
        code: 127,
        stdout: "",
        stderr: error?.message || String(error),
        spawnError: error,
      });
      return;
    }

    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => {
      const text = chunk.toString();
      stdout += text;
      if (!silent) {
        process.stdout.write(text);
      }
      onStdout?.(text);
    });
    child.stderr?.on("data", (chunk) => {
      const text = chunk.toString();
      stderr += text;
      if (!silent) {
        process.stderr.write(text);
      }
      onStderr?.(text);
    });
    child.on("error", (error) => {
      resolve({
        code: 127,
        stdout,
        stderr: `${stderr}${error?.message || String(error)}`,
        spawnError: error,
      });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
    child.stdin?.on("error", () => {
      // Commands that exit before reading stdin can trigger EPIPE; the exit code is authoritative.
    });
    if (input !== undefined && input !== null) {
      child.stdin?.end(input);
    } else {
      child.stdin?.end();
    }
  });
}
