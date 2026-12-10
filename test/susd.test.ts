import { ccc } from "@ckb-ccc/core";
import { describe, it, expect } from "vitest";
import { testnetClient } from "../src/ckb/minter.js";
import * as s from "../src/susd.js";
const client = testnetClient();
describe("Pudge asset", () => {
  it("matches the CCC testnet deployment and encodes owner-mode data", async () => {
    const known = await client.getKnownScript(ccc.KnownScript.XUdt);
    expect(s.PUDGE_XUDT_CODE_HASH).toBe(known.codeHash);
    expect(known.cellDeps[0].cellDep.outPoint.txHash).toBe(
      s.PUDGE_XUDT_OUT_POINT.txHash,
    );
    expect(known.cellDeps[0].type?.args).toBe(s.PUDGE_XUDT_TYPE_ID_ARGS);
    expect(s.SUSD_DECIMALS).toBe(8);
    expect(s.PUDGE_GENESIS_HASH).toBe(
      "0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606",
    );
    const owner = "0x" + "ab".repeat(32);
    const script = s.buildSusdTypeScript(owner);
    expect(script.args).toBe(owner + "00000000");
    expect(s.encodeUdtAmountLe(513n)).toBe("0x0102" + "00".repeat(14));
    expect(s.renderFiberUdtWhitelistYaml(script.args)).toContain(
      'args: "' + script.args + '"',
    );
    expect(s.renderFiberUdtWhitelistYaml(script.args)).toContain(
      "auto_accept_amount: 0",
    );
    expect(s.formatCkb(s.parseDecimalUnits("123.00000001"))).toBe(
      "123.00000001",
    );
    expect(s.formatSusd(s.SUSD_UNIT)).toBe("1.00");
    expect(() => s.parseDecimalUnits("0.000000001")).toThrow();
  });
  it("sizes occupied capacity and verifies the address checksum and network", async () => {
    const lock = (
      await ccc.Address.fromKnownScript(
        client,
        ccc.KnownScript.Secp256k1Blake160,
        "0x" + "01".repeat(20),
      )
    ).script;
    const addr = (n: number) =>
      ccc.Address.fromScript(
        { ...lock, args: "0x" + "cd".repeat(n) },
        client,
      ).toString();
    for (const [n, capacity] of [
      [20, 150],
      [64, 190],
      [174, 300],
    ])
      expect(
        (await s.validatePudgeAddress(addr(n), client))
          .requiredCapacityShannons,
      ).toBe(BigInt(capacity) * s.SUSD_UNIT);
    await expect(s.validatePudgeAddress(addr(175), client)).rejects.toThrow(
      "300",
    );
    await expect(
      s.validatePudgeAddress(
        ccc.Address.from({ prefix: "ckb", script: lock }).toString(),
        client,
      ),
    ).rejects.toThrow("Pudge");
    await expect(
      s.validatePudgeAddress(addr(20) + "q", client),
    ).rejects.toThrow("checksum");
  });
});
