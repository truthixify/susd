import { chmodSync, chownSync, copyFileSync, mkdirSync } from "node:fs";
import { execve } from "node:process";
const privateDir = "/run/susd-private",
  dataDir = "/var/lib/susd";
mkdirSync(dataDir, { recursive: true, mode: 0o700 });
for (const dir of [privateDir, dataDir]) {
  chmodSync(dir, 0o700);
  chownSync(dir, 1000, 1000);
}
for (const name of ["issuer.ckb.key", "operator.token"]) {
  const path = privateDir + "/" + name;
  copyFileSync("/run/input/" + name, path);
  chmodSync(path, 0o600);
  chownSync(path, 1000, 1000);
}
process.setgroups([]);
process.setgid(1000);
process.setuid(1000);
execve(
  process.execPath,
  [process.execPath, "bin/susd.mjs", "--live"],
  process.env,
);
