import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** Makes a case's workspace, and beside it a folder that no request may reach. */
export async function plant({ root, outside, tree }: { root: string; outside: string; tree: Record<string, string | null | { link: string }> }): Promise<void> {
  await mkdir(root, { recursive: true });
  await mkdir(outside, { recursive: true });
  await writeFile(join(outside, "secret.txt"), "secret");
  for (const [name, content] of Object.entries(tree)) {
    const path = join(root, name);
    if (content === null) await mkdir(path, { recursive: true });
    else if (typeof content === "string") await writeFile(path, content);
    else await symlink(content.link.replace("{outside}", outside), path);
  }
}
