import { ccc } from "@ckb-ccc/core";
export const SUSD_DECIMALS = 8,
  SUSD_UNIT = 100_000_000n;
export const PUDGE_XUDT_CODE_HASH =
  "0x25c29dc317811a6f6f3985a7a9ebc4838bd388d19d0feeecf0bcd60f6c0975bb";
export const PUDGE_XUDT_TYPE_ID_ARGS =
  "0x44ec8b96663e06cc94c8c468a4d46d7d9af69eaf418f6390c9f11bb763dda0ae";
export const TYPE_ID_CODE_HASH =
  "0x00000000000000000000000000000000000000000000000000545950455f4944";
export const PUDGE_XUDT_OUT_POINT = {
  txHash: "0xbf6fb538763efec2a70a6a3dcb7242787087e1030c4e7d86585bc63a9d337f5f",
  index: "0x0",
};
export const PUDGE_GENESIS_HASH =
  "0x10639e0895502b5688a6be8cf69460d76541bfa4821629d86d62ba0aae3f9606";
export interface UdtScript {
  code_hash: string;
  hash_type: "type" | "data" | "data1" | "data2";
  args: string;
}
export function susdTypeArgs(ownerLockHash: string) {
  if (!/^0x[0-9a-f]{64}$/i.test(ownerLockHash))
    throw new Error("Invalid issuer lock hash");
  return ownerLockHash.toLowerCase() + "00000000";
}
export function buildSusdTypeScript(hash: string): UdtScript {
  return {
    code_hash: PUDGE_XUDT_CODE_HASH,
    hash_type: "type",
    args: susdTypeArgs(hash),
  };
}
export function cccScript(s: UdtScript) {
  return ccc.Script.from({
    codeHash: s.code_hash,
    hashType: s.hash_type,
    args: s.args,
  });
}
export function formatSusd(units: bigint) {
  const sign = units < 0n ? "-" : "";
  const abs = units < 0n ? -units : units;
  return (
    sign +
    (abs / SUSD_UNIT).toString() +
    "." +
    (abs % SUSD_UNIT)
      .toString()
      .padStart(8, "0")
      .replace(/0+$/, "")
      .padEnd(2, "0")
  );
}
export const formatCkb = formatSusd;
export function parseDecimalUnits(value: string, decimals = 8) {
  if (
    !Number.isInteger(decimals) ||
    decimals < 0 ||
    decimals > 38 ||
    !/^\d+(\.\d+)?$/.test(value)
  )
    throw new Error("Invalid amount");
  const [whole, frac = ""] = value.split(".");
  if (frac.length > decimals) throw new Error("Too many decimal places");
  return BigInt(whole + frac.padEnd(decimals, "0"));
}
export function encodeUdtAmountLe(units: bigint) {
  if (units < 0n || units >= 1n << 128n) throw new Error("Amount outside u128");
  return ccc.hexFrom(ccc.numLeToBytes(units, 16));
}
export function renderFiberUdtWhitelistYaml(
  args: string,
  autoAcceptAmount = 0n,
) {
  if (!/^0x[0-9a-f]{72}$/.test(args) || autoAcceptAmount < 0n)
    throw new Error("Invalid whitelist parameters");
  return `ckb:
  udt_whitelist:
    - name: SUSD
      script:
        code_hash: "${PUDGE_XUDT_CODE_HASH}"
        hash_type: type
        args: "${args}"
      cell_deps:
        - type_id:
            code_hash: "${TYPE_ID_CODE_HASH}"
            hash_type: type
            args: "${PUDGE_XUDT_TYPE_ID_ARGS}"
      auto_accept_amount: ${autoAcceptAmount}
`;
}
export async function validatePudgeAddress(
  address: string,
  client: ccc.Client,
) {
  if (!address.startsWith("ckt1") || client.addressPrefix !== "ckt")
    throw new Error("Enter a Pudge Testnet ckt1 address");
  let parsed: ccc.Address;
  try {
    parsed = await ccc.Address.fromString(address, client);
  } catch {
    throw new Error("Invalid Pudge address checksum or format");
  }
  const output = ccc.CellOutput.from({
    capacity: 0n,
    lock: parsed.script,
    type: cccScript(buildSusdTypeScript("0x" + "00".repeat(32))),
  });
  const occupied = BigInt(output.occupiedSize + 16) * SUSD_UNIT;
  if (occupied > 300n * SUSD_UNIT)
    throw new Error("Recipient lock exceeds 300 CKB");
  return {
    lockScript: parsed.script,
    lockHash: parsed.script.hash(),
    requiredCapacityShannons:
      occupied < 150n * SUSD_UNIT ? 150n * SUSD_UNIT : occupied,
  };
}
