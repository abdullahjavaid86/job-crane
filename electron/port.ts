import net from "node:net";
import { portFree } from "../src/service.ts";

/** Any free port on 127.0.0.1, chosen by the system. */
function anyFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once("error", reject);
    probe.listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

/**
 * The dashboard's usual port when free (so bookmarks keep working), else one of the next 19, else
 * any free port.
 */
export async function pickPort(
  preferred = 4310,
  isFree: (port: number) => Promise<boolean> = portFree,
): Promise<number> {
  for (let port = preferred; port < preferred + 20; port++) if (await isFree(port)) return port;
  return anyFreePort();
}
