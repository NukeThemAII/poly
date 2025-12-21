#!/usr/bin/env node
import "dotenv/config";
import { ClobClient, AssetType } from "@polymarket/clob-client";
import { JsonRpcProvider, formatEther } from "ethers";

const mode = process.env.DRY_RUN === "true"
  ? "DRY_RUN"
  : process.env.PAPER_MODE === "true"
    ? "PAPER"
    : "LIVE";

const apiKey = process.env.POLYMARKET_API_KEY;
const privateKey = process.env.POLYMARKET_PRIVATE_KEY;
const clobUrl = process.env.CLOB_REST_URL || "https://clob.polymarket.com";
const rpcUrl = process.env.POLYGON_RPC_URL;

function log(line) {
  process.stdout.write(`${line}\n`);
}

function warn(line) {
  process.stderr.write(`WARNING: ${line}\n`);
}

function fail(line) {
  process.stderr.write(`ERROR: ${line}\n`);
}

async function run() {
  log("\n7. Checking on-chain balances (SDK)...");

  if (!apiKey || !privateKey) {
    const msg = "POLYMARKET_API_KEY or POLYMARKET_PRIVATE_KEY is missing; cannot query balance/allowance.";
    if (mode === "LIVE") {
      fail(msg);
      process.exit(1);
    }
    warn(msg);
    return;
  }

  const client = new ClobClient({
    host: clobUrl,
    apiKey,
    privateKey,
  });

  let address = "";
  if (typeof client.getAddress === "function") {
    try {
      address = await client.getAddress();
      log(`   ✓ Signer address: ${address}`);
    } catch (error) {
      warn(`Failed to resolve signer address: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  try {
    const balanceAllowance = await client.getBalanceAllowance({ asset_type: AssetType.COLLATERAL });
    log(`   ✓ USDC balance (raw): ${balanceAllowance.balance}`);
    log(`   ✓ USDC allowance (raw): ${balanceAllowance.allowance}`);
    const allowanceValue = Number(balanceAllowance.allowance);
    if (Number.isFinite(allowanceValue) && allowanceValue <= 0) {
      warn("USDC allowance appears to be zero. Approvals may be required before trading.");
    }
  } catch (error) {
    const msg = `Failed to query balance/allowance: ${error instanceof Error ? error.message : String(error)}`;
    if (mode === "LIVE") {
      fail(msg);
      process.exit(1);
    }
    warn(msg);
  }

  if (!rpcUrl) {
    warn("POLYGON_RPC_URL not set; skipping gas balance check.");
    return;
  }

  if (!address) {
    warn("No signer address available; skipping gas balance check.");
    return;
  }

  try {
    const provider = new JsonRpcProvider(rpcUrl);
    const balance = await provider.getBalance(address);
    log(`   ✓ Polygon gas balance: ${formatEther(balance)} MATIC`);
  } catch (error) {
    const msg = `Failed to query gas balance: ${error instanceof Error ? error.message : String(error)}`;
    if (mode === "LIVE") {
      fail(msg);
      process.exit(1);
    }
    warn(msg);
  }
}

run().catch((error) => {
  fail(`Preflight checks failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
