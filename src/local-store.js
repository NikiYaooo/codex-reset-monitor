import { promises as fs } from "node:fs";
import path from "node:path";

export function createFileStore(filePath) {
  const resolved = path.resolve(filePath);
  return {
    filePath: resolved,
    async read() {
      let raw;
      try {
        raw = await fs.readFile(resolved, "utf8");
      } catch (error) {
        if (error?.code === "ENOENT") {
          return null;
        }
        throw error;
      }
      if (!raw.trim()) {
        return null;
      }
      try {
        return JSON.parse(raw);
      } catch (error) {
        throw new Error(`本地状态文件不是有效 JSON（${resolved}）：${error.message}`);
      }
    },
    async write(state) {
      await fs.mkdir(path.dirname(resolved), { recursive: true });
      const temporary = `${resolved}.${process.pid}.tmp`;
      await fs.writeFile(temporary, JSON.stringify(state, null, 2), "utf8");
      try {
        await fs.rename(temporary, resolved);
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
    },
  };
}
