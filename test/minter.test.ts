import { ccc } from "@ckb-ccc/core";
import { it, expect, vi } from "vitest";
import {
  FakeCkbMinter,
  LiveCkbMinter,
  testnetClient,
} from "../src/ckb/minter.js";
import {
  SUSD_UNIT as U,
  cccScript,
  encodeUdtAmountLe,
  PUDGE_XUDT_OUT_POINT,
} from "../src/susd.js";
it("counts distinct transactions across index pages for the exact issuer type", async () => {
  const client = testnetClient();
  const minter = new LiveCkbMinter({
    keyHex: "0x" + "01".repeat(32),
    clientFactory: () => client,
  });
  const rows = Array.from({ length: 113 }, (_, i) => {
    const height = BigInt(500 - Math.floor(i / 6));
    return {
      txHash: ccc.hexFrom(ccc.numLeToBytes(height, 32)),
      blockNumber: height,
      txIndex: 0n,
      cellIndex: BigInt(i % 3),
      isInput: i % 6 < 3,
    };
  });
  const index = vi
    .spyOn(client, "findTransactionsPaged")
    .mockResolvedValueOnce({
      transactions: rows.slice(0, 100),
      lastCursor: "0x01",
    })
    .mockResolvedValueOnce({
      transactions: rows.slice(100),
      lastCursor: "0x02",
    });
  const data = await minter.tokenActivity();
  const type = cccScript(await minter.susdTypeScript());
  expect(index).toHaveBeenNthCalledWith(
    2,
    {
      script: type,
      scriptType: "type",
      scriptSearchMode: "exact",
      groupByTransaction: false,
    },
    "desc",
    100,
    "0x01",
  );
  expect(data.total).toBe(19);
  expect(data.recent).toEqual(
    rows
      .filter((_, i) => i < 60 && i % 6 === 0)
      .map(({ txHash, blockNumber }) => ({ txHash, blockNumber })),
  );
  index.mockResolvedValueOnce({ transactions: [], lastCursor: "0x" });
  expect(await minter.tokenActivity()).toEqual({ total: 0, recent: [] });
});
it("mints simulated drips and hub funding while preserving the reserve", async () => {
  const m = new FakeCkbMinter(1300n * U);
  const address = await m.issuerAddress();
  const receipt = await m.mintDrip(address, U);
  expect(receipt.txHash).toMatch(/^0x[a-f0-9]{64}$/);
  expect(receipt.ckbCapacityShannons).toBe(150n * U);
  expect((await m.mintToHub(address, 5n * U)).txHash).not.toBe(receipt.txHash);
  expect((await m.treasuryBalance()).ckbShannons).toBe(1000n * U);
  await expect(m.mintDrip(address, U)).rejects.toThrow("reserve");
});
it("signs an owner-mode Pudge issuance with exact data, capacity and change", async () => {
  const client = testnetClient();
  const m = new LiveCkbMinter({
    keyHex: "0x" + "01".repeat(32),
    clientFactory: () => client,
  });
  const owner = await ccc.Address.fromString(await m.issuerAddress(), client);
  const destination = await new FakeCkbMinter().issuerAddress();
  const cell = ccc.Cell.from({
    outPoint: { txHash: "0x" + "ef".repeat(32), index: 0 },
    cellOutput: { lock: owner.script, capacity: 3000n * U },
    outputData: "0x",
  });
  vi.spyOn(client, "findCells").mockImplementation(async function* () {
    yield cell;
  });
  vi.spyOn(client, "getBalanceSingle").mockResolvedValue(3000n * U);
  vi.spyOn(client, "getCell").mockResolvedValue(cell);
  vi.spyOn(client, "getCellDeps").mockImplementation(async (...deps) =>
    deps.flat().map((d) => ccc.CellDep.from(d.cellDep)),
  );
  const send = vi
    .spyOn(client, "sendTransaction")
    .mockImplementation(async (t) => ccc.Transaction.from(t).hash());
  const r = await m.mintDrip(destination, 500n * U);
  const tx = ccc.Transaction.from(send.mock.calls[0][0]);
  expect(tx.inputs[0].previousOutput).toEqual(cell.outPoint);
  expect((await tx.inputs[0].getCell(client)).cellOutput.lock.hash()).toBe(
    owner.script.hash(),
  );
  expect(
    tx.cellDeps.some(
      (d) => d.depType === "code" && d.outPoint.eq(PUDGE_XUDT_OUT_POINT),
    ),
  ).toBe(true);
  expect(tx.outputs[0].type?.args).toBe(owner.script.hash() + "00000000");
  expect(tx.outputs[0].capacity).toBe(150n * U);
  expect(tx.outputs[0].lock.hash()).toBe(r.lockHash);
  expect(tx.outputsData[0]).toBe(encodeUdtAmountLe(500n * U));
  expect(tx.outputs[1].lock).toEqual(owner.script);
  expect(tx.witnesses[0].length).toBeGreaterThan(130);
});
